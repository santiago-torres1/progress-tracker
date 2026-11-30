/*
 * Narrowed views of the API's `CalendarEntry`, for code that has already picked a branch.
 *
 * These are the UI's own conveniences, not part of the wire contract: nothing is sent or received
 * as a `TimedEntry`, and the backend has no use for the name. That is why they live here rather
 * than in types/api.ts, which is the backend's contract re-exported as it is and nothing else.
 */

import type { CalendarEntry } from './api';

/** A timed occurrence on its own: `startAt` and `endAt` are both strings. */
export type TimedEntry = Extract<CalendarEntry, { timing: 'timed' }>;

/** An untimed occurrence on its own: `startAt` and `endAt` are both null. */
export type UntimedEntry = Extract<CalendarEntry, { timing: 'untimed' }>;
