/*
 * ONE CONTRACT, AND NOTHING AT RUNTIME CROSSES IT.
 *
 * `types/api.ts` re-exports backend/src/types/api.ts, so the two packages compile against one set
 * of declarations instead of a hand-kept mirror. That is safe for exactly one reason: the
 * re-export is `export type`, which the compiler and Vite erase whole, so no backend module is
 * ever loaded, bundled or shipped. This reads the source — with the compiler's own parser, not a
 * regex — to keep it that way:
 *
 * 1. `types/api.ts` is type-only re-exports of the backend's contract, and nothing else.
 *    `export { type X } from …` does not count: under `verbatimModuleSyntax` it compiles to
 *    `export {} from …`, which loads the module.
 * 2. No other file in frontend/ names a module in backend/ — imports, re-exports, `import()`
 *    (in code or in a type), `require`, `import.meta.glob`, `new URL(…, import.meta.url)`, a
 *    triple-slash reference, or an HTML page's `src`/`href`. `?raw` and `?url` count: they would
 *    ship backend source as a string or an asset.
 * 3. The contract itself imports nothing but sibling type modules, type-only. The frontend
 *    compiles those files with its own options, and its CI job never installs backend/node_modules,
 *    so even `import type … from 'express'` there would typecheck on a laptop and fail in CI.
 */

import ts from 'typescript';
import { beforeAll, describe, expect, it } from 'vitest';

// As in benchOnly.test.ts: the app's TypeScript has no Node types, so these come in untyped.
interface Fs {
  readdirSync(
    path: string,
    options: { withFileTypes: true },
  ): { name: string; isDirectory(): boolean }[];
  readFileSync(path: string, encoding: 'utf8'): string;
  existsSync(path: string): boolean;
  statSync(path: string): { isFile(): boolean };
}

interface Path {
  resolve(...segments: string[]): string;
  join(...segments: string[]): string;
  dirname(path: string): string;
  relative(from: string, to: string): string;
  isAbsolute(path: string): boolean;
}

/** The one specifier in frontend/ allowed to name a backend module. */
const CONTRACT_SPECIFIER = '../../../backend/src/types/api';

const CODE = /\.(?:[cm]?[jt]s|[jt]sx)$/;
const SKIP_DIRS = new Set(['node_modules', 'dist', 'coverage']);

/*
 * A literal path can only land in backend/ by naming it, or by a wildcard in a glob. A file with
 * neither cannot cross, so it is not parsed: this runs beside the screen tests, which time out
 * when the machine is busy (see test/asyncTimeout.ts), and parsing every file in frontend/ with the
 * compiler took over five seconds under a parallel run.
 */
const MIGHT_CROSS = /backend|\.glob/;

let fs: Fs;
let path: Path;
/** Absolute paths, resolved from the package root — where vitest runs, as in benchOnly.test.ts. */
let frontendDir = '';
let backendDir = '';
let reexportFile = '';
let contractFile = '';
let backendPackage = '';

interface Reference {
  specifier: string;
  line: number;
}

beforeAll(async () => {
  const nodeFs = 'node:fs';
  const nodePath = 'node:path';
  fs = (await import(/* @vite-ignore */ nodeFs)) as Fs;
  path = (await import(/* @vite-ignore */ nodePath)) as Path;

  frontendDir = path.resolve('.');
  backendDir = path.resolve(frontendDir, '..', 'backend');
  reexportFile = path.join(frontendDir, 'src', 'types', 'api.ts');
  contractFile = path.join(backendDir, 'src', 'types', 'api.ts');

  const manifest: unknown = JSON.parse(
    fs.readFileSync(path.join(backendDir, 'package.json'), 'utf8'),
  );
  if (typeof manifest === 'object' && manifest !== null && 'name' in manifest) {
    if (typeof manifest.name === 'string') backendPackage = manifest.name;
  }
  if (backendPackage === '') throw new Error('backend/package.json has no name');
});

function parse(file: string): ts.SourceFile {
  return ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
}

function lineOf(source: ts.SourceFile, node: ts.Node): number {
  return source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
}

function isImportMeta(node: ts.Node): boolean {
  return (
    ts.isMetaProperty(node) &&
    node.keywordToken === ts.SyntaxKind.ImportKeyword &&
    node.name.text === 'meta'
  );
}

/** Every string a file hands to the module system, wherever it is written. */
function referencesIn(file: string, text = fs.readFileSync(file, 'utf8')): Reference[] {
  const found: Reference[] = [];

  if (file.endsWith('.html')) {
    text.split('\n').forEach((content, index) => {
      for (const match of content.matchAll(/\b(?:src|href)\s*=\s*["']([^"']+)["']/g)) {
        if (match[1] !== undefined) found.push({ specifier: match[1], line: index + 1 });
      }
    });
    return found;
  }

  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const add = (node: ts.Node | undefined): void => {
    if (node === undefined) return;
    if (ts.isArrayLiteralExpression(node)) {
      node.elements.forEach(add);
    } else if (ts.isStringLiteralLike(node)) {
      found.push({ specifier: node.text, line: lineOf(source, node) });
    }
  };

  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      add(node.moduleSpecifier);
    } else if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference)
    ) {
      add(node.moduleReference.expression);
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) {
      add(node.argument.literal);
    } else if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const dynamicImport = callee.kind === ts.SyntaxKind.ImportKeyword;
      const isRequire = ts.isIdentifier(callee) && callee.text === 'require';
      const glob =
        ts.isPropertyAccessExpression(callee) &&
        callee.name.text.startsWith('glob') &&
        isImportMeta(callee.expression);
      if (dynamicImport || isRequire || glob) add(node.arguments[0]);
    } else if (ts.isNewExpression(node)) {
      // `new URL('./x', import.meta.url)` is how Vite is asked to emit a file as an asset.
      const [first, second] = node.arguments ?? [];
      if (
        ts.isIdentifier(node.expression) &&
        node.expression.text === 'URL' &&
        second !== undefined &&
        ts.isPropertyAccessExpression(second) &&
        isImportMeta(second.expression)
      ) {
        add(first);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);

  const directives = ts.preProcessFile(text, true, true);
  for (const reference of [...directives.referencedFiles, ...directives.typeReferenceDirectives]) {
    found.push({
      specifier: reference.fileName,
      line: source.getLineAndCharacterOfPosition(reference.pos).line + 1,
    });
  }
  return found;
}

/** Where a specifier points on disk, if it points at a path at all (a bare package does not). */
function targetsOf(file: string, specifier: string): string[] {
  const bare = specifier.replace(/^!/, '').replace(/[?#].*$/, '');
  if (bare.startsWith('/@fs/')) return [bare.slice('/@fs'.length)];
  if (bare.startsWith('.')) return [path.resolve(path.dirname(file), bare)];
  // In Vite a leading `/` is the frontend's root; to the compiler and Node it is the filesystem's.
  if (bare.startsWith('/')) return [bare, path.join(frontendDir, bare)];
  return [];
}

function isInside(dir: string, target: string): boolean {
  const relative = path.relative(dir, target);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

function namesTheBackend(file: string, specifier: string): boolean {
  const bare = specifier.replace(/[?#].*$/, '');
  if (bare === backendPackage || bare.startsWith(`${backendPackage}/`)) return true;

  const wildcard = bare.search(/[*[{]/);
  if (wildcard < 0)
    return targetsOf(file, specifier).some((target) => isInside(backendDir, target));

  // A glob reaches everything under its fixed part, so it crosses if backend/ is under that part.
  const fixed = bare.slice(0, bare.lastIndexOf('/', wildcard) + 1);
  return targetsOf(file, fixed).some(
    (target) => isInside(backendDir, target) || isInside(target, backendDir),
  );
}

function filesUnder(dir: string): string[] {
  const files: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.') || SKIP_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...filesUnder(full));
    else if (CODE.test(entry.name) || entry.name.endsWith('.html')) files.push(full);
  }
  return files;
}

/** `./database.js` -> the `.ts` file the compiler reads for it. */
function sourceFor(target: string): string | null {
  const candidates = [target, target.replace(/\.js$/, '.ts'), `${target}.ts`];
  return candidates.find((file) => fs.existsSync(file) && fs.statSync(file).isFile()) ?? null;
}

describe('the API contract', { timeout: 20_000 }, () => {
  it('reaches the frontend as type-only re-exports of the backend file, and nothing else', () => {
    const source = parse(reexportFile);
    expect(source.statements.length).toBeGreaterThan(0);

    const offending = source.statements
      .filter(
        (statement) =>
          !(
            ts.isExportDeclaration(statement) &&
            statement.isTypeOnly &&
            statement.moduleSpecifier !== undefined &&
            ts.isStringLiteral(statement.moduleSpecifier) &&
            statement.moduleSpecifier.text === CONTRACT_SPECIFIER
          ),
      )
      .map((statement) => `line ${lineOf(source, statement)}: ${statement.getText(source)}`);
    expect(offending, 'only `export type … from` the backend contract').toEqual([]);

    expect(sourceFor(path.resolve(path.dirname(reexportFile), CONTRACT_SPECIFIER))).toBe(
      contractFile,
    );
  });

  it('is the only thing in frontend/ that names a backend module', () => {
    const files = filesUnder(frontendDir);
    // A walker that found nothing would pass this vacuously.
    expect(files).toContain(path.join(frontendDir, 'src', 'main.tsx'));
    expect(files).toContain(path.join(frontendDir, 'vite.config.ts'));
    expect(files).toContain(path.join(frontendDir, 'index.html'));

    const crossings = files
      .filter((file) => file !== reexportFile)
      .flatMap((file) => {
        const text = fs.readFileSync(file, 'utf8');
        if (!MIGHT_CROSS.test(text)) return [];
        return referencesIn(file, text)
          .filter(({ specifier }) => namesTheBackend(file, specifier))
          .map(({ specifier, line }) => `${path.relative(frontendDir, file)}:${line} ${specifier}`);
      });
    expect(crossings, 'import API types from ../types/api instead').toEqual([]);
  });

  it('imports nothing but sibling type modules, so the frontend can compile it alone', () => {
    const home = path.dirname(contractFile);
    const seen = new Set<string>();
    const problems: string[] = [];
    const queue = [contractFile];

    for (let file = queue.shift(); file !== undefined; file = queue.shift()) {
      if (seen.has(file)) continue;
      seen.add(file);
      const where = path.relative(backendDir, file);
      const source = parse(file);

      for (const statement of source.statements) {
        const typeOnly =
          (ts.isImportDeclaration(statement) &&
            statement.importClause?.phaseModifier === ts.SyntaxKind.TypeKeyword) ||
          (ts.isExportDeclaration(statement) && statement.isTypeOnly);
        const importing =
          ts.isImportDeclaration(statement) ||
          (ts.isExportDeclaration(statement) && statement.moduleSpecifier !== undefined);
        if (importing && !typeOnly) {
          problems.push(
            `${where}:${lineOf(source, statement)} is not \`import type\`/\`export type\``,
          );
        }
      }

      for (const { specifier, line } of referencesIn(file)) {
        const [target] = targetsOf(file, specifier);
        const resolved = target === undefined ? null : sourceFor(target);
        if (resolved === null || !isInside(home, resolved)) {
          problems.push(`${where}:${line} imports '${specifier}', outside backend/src/types/`);
        } else {
          queue.push(resolved);
        }
      }
    }

    expect(seen).toContain(contractFile);
    expect(problems).toEqual([]);
  });
});
