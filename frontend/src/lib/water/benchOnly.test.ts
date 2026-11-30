/*
 * THE BENCH HOOKS STAY ON THE BENCHES.
 *
 * `holdForBench` and `frameForBench` (driver.ts) take the shared loop away from
 * `requestAnimationFrame` so a page can step it — the board bench in `lab.html`, and the gallery's
 * `?clock=stepped`, which steps it from a timer so a virtual-time screenshot shows the pour where it
 * really is. Held on the real board, every glass would stop dead. Nothing the production build
 * includes may call them, and this reads the source to say so.
 */

import { beforeAll, describe, expect, it } from 'vitest';

interface Fs {
  readdirSync(
    path: string,
    options: { withFileTypes: true },
  ): {
    name: string;
    isDirectory(): boolean;
  }[];
  readFileSync(path: string, encoding: 'utf8'): string;
}

/** The pages the production build does not include: `lab.html`'s and `gallery.html`'s. */
const BENCHES = ['src/lab/', 'src/gallery/'];

let callers: string[] = [];

beforeAll(async () => {
  // As in stillRecipe.test.ts: the app's TypeScript has no Node types, so `fs` comes in untyped.
  const name = 'node:fs';
  const fs = (await import(/* @vite-ignore */ name)) as Fs;
  const files: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const path = `${dir}/${entry.name}`;
      if (entry.isDirectory()) walk(path);
      else if (/\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) files.push(path);
    }
  };
  walk('src');
  callers = files.filter((file) =>
    /\b(holdForBench|frameForBench)\b/.test(fs.readFileSync(file, 'utf8')),
  );
});

describe('the bench hooks', () => {
  it('are used by the benches, and by nothing the app ships', () => {
    expect(callers.length).toBeGreaterThan(1);
    const shipped = callers.filter(
      (file) => file !== 'src/lib/water/driver.ts' && !BENCHES.some((dir) => file.startsWith(dir)),
    );
    expect(shipped).toEqual([]);
  });
});
