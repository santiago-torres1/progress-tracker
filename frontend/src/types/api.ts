/*
 * The product API contract, as the UI imports it.
 *
 * This file is not the contract. backend/src/types/api.ts is, and this re-exports it as it is, so
 * the frontend and the backend are compiled against the same declarations and there is no second
 * copy to fall out of step. Every component keeps importing from '../types/api'.
 *
 * TYPE-ONLY, AND IT MUST STAY THAT WAY. `frontend/` and `backend/` are independent npm packages,
 * and the only thing that may cross between them is a type. `export type *` is erased whole by
 * the compiler and by Vite, so no backend module is ever loaded, bundled or shipped; and the
 * compiler refuses to let anything imported through it be used as a value. Note that
 * `export { type X } from …` is NOT the same: under `verbatimModuleSyntax` it compiles to
 * `export {} from …`, which still loads the module at runtime.
 *
 * Nothing else goes in here. A type only the UI needs is not part of the wire contract and lives
 * in a module of its own (`TimedEntry` and `UntimedEntry` are in ./calendar.ts). ./api.test.ts
 * fails if this file becomes anything but type-only re-exports of the backend's contract, or if
 * any other file in frontend/ reaches into backend/.
 *
 * The client still validates every response (lib/api.ts): the type is the backend's own, but the
 * backend a browser is talking to is a deployment, and during a deploy, after a backend-only
 * rollback, or in a tab left open for a week it is a different commit from this bundle.
 */

export type * from '../../../backend/src/types/api';
