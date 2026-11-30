/*
 * Moving and resizing tiles, as arithmetic with no DOM in it.
 *
 * The canvas is unsorted by design and size is the owner's own statement of importance, so both
 * gestures are ordinary edits rather than anything clever: an array move, and a step along three
 * sizes. Keeping them here means the keyboard path and the pointer path do exactly the same thing
 * to the board, and the tests can check that without a browser.
 *
 * `layoutDiff` is what keeps one gesture to one request. Renumbering is deliberate — a board is
 * normalised to 10, 20, 30… as it is rearranged — and the diff then sends only the tiles that
 * actually ended up somewhere new.
 *
 * The pointer drag's geometry lives here for the same reason: `nearestSlot` decides where a carried
 * glass would land and `edgeScrollSpeed` how fast the page moves under it, from plain numbers, so
 * both are tested without a layout engine — which jsdom does not have.
 */

import type { GoalLayoutInput, GoalSize, GoalSummary } from '../types/api';

/** Small to large, in the order the resize control steps through them. */
export const SIZE_ORDER: readonly GoalSize[] = ['small', 'medium', 'large'];

/** The gap between adjacent tiles, leaving room to insert one without renumbering everything. */
const SORT_STEP = 10;

/** How a size reads in the sentence a screen reader hears. */
export const SIZE_LABEL: Readonly<Record<GoalSize, string>> = {
  small: 'small',
  medium: 'medium',
  large: 'large',
};

function renumber(goals: readonly GoalSummary[]): GoalSummary[] {
  return goals.map((goal, index) => {
    const sortOrder = (index + 1) * SORT_STEP;
    return goal.sortOrder === sortOrder ? goal : { ...goal, sortOrder };
  });
}

/**
 * The board with one tile moved to a new index.
 *
 * Out-of-range indices return the board untouched rather than throwing: "move the first tile left"
 * is a thing a person will ask for, and the honest answer is that nothing happens.
 */
export function moveTile(
  goals: readonly GoalSummary[],
  from: number,
  to: number,
): readonly GoalSummary[] {
  if (from === to) return goals;
  if (from < 0 || from >= goals.length) return goals;
  if (to < 0 || to >= goals.length) return goals;

  const next = [...goals];
  const [moved] = next.splice(from, 1);
  if (moved === undefined) return goals;

  next.splice(to, 0, moved);
  return renumber(next);
}

/** The board with one tile a step bigger or smaller. At either end, nothing happens. */
export function resizeTile(
  goals: readonly GoalSummary[],
  index: number,
  step: -1 | 1,
): readonly GoalSummary[] {
  const goal = goals[index];
  if (goal === undefined) return goals;

  const at = SIZE_ORDER.indexOf(goal.size);
  const size = SIZE_ORDER[at + step];
  if (size === undefined) return goals;

  return goals.map((item, at2) => (at2 === index ? { ...item, size } : item));
}

/**
 * What changed between two boards, as the body of one PATCH /api/goals/layout.
 *
 * Only tiles that genuinely moved or changed size are in it. A gesture that ended where it started
 * produces an empty array, and the caller sends nothing at all — the write quota is 60 a minute,
 * and a no-op drag should not spend one of them.
 */
export function layoutDiff(
  before: readonly GoalSummary[],
  after: readonly GoalSummary[],
): GoalLayoutInput[] {
  const previous = new Map(before.map((goal) => [goal.id, goal]));
  const changes: GoalLayoutInput[] = [];

  for (const goal of after) {
    const was = previous.get(goal.id);
    if (was === undefined) continue;

    const movedTo = was.sortOrder === goal.sortOrder ? undefined : goal.sortOrder;
    const resizedTo = was.size === goal.size ? undefined : goal.size;
    if (movedTo === undefined && resizedTo === undefined) continue;

    const change: GoalLayoutInput = { id: goal.id };
    if (movedTo !== undefined) change.sortOrder = movedTo;
    if (resizedTo !== undefined) change.size = resizedTo;
    changes.push(change);
  }

  return changes;
}

/** A point on the screen, CSS px. */
export interface Point {
  x: number;
  y: number;
}

/** A box on the screen, CSS px — the four numbers of a `DOMRect` this arithmetic reads. */
export interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

function distanceToCentre(point: Point, box: Box): number {
  return Math.hypot(box.left + box.width / 2 - point.x, box.top + box.height / 2 - point.y);
}

/**
 * Where a glass being carried would land: the slot whose centre is nearest the glass's own centre.
 *
 * `slots[i]` is where the i-th cell on the board sits now — null for one that has no box (it is
 * unmounting) — and `current` is the slot the carried glass already occupies. The answer is an
 * index into the board, so it goes straight into `moveTile`.
 *
 * `hysteresis` is how much nearer another slot has to be before the glass changes its mind. Without
 * it a glass held exactly between two slots swaps back and forth on every pixel of tremor, and every
 * swap moves a whole row of other glasses aside and back.
 */
export function nearestSlot(
  centre: Point,
  slots: readonly (Box | null)[],
  current: number,
  hysteresis = 0,
): number {
  let best = -1;
  let bestDistance = Infinity;
  slots.forEach((slot, index) => {
    if (slot === null) return;
    const distance = distanceToCentre(centre, slot);
    if (distance < bestDistance) {
      best = index;
      bestDistance = distance;
    }
  });

  if (best < 0 || best === current) return current;
  const here = slots[current];
  if (here === undefined || here === null) return best;
  return bestDistance + hysteresis < distanceToCentre(centre, here) ? best : current;
}

/** The slowest an edge scroll goes, as a share of its fastest. See `edgeScrollSpeed`. */
const EDGE_SCROLL_FLOOR = 0.1;

/** How close to the window's edges a carried glass has to come before the page scrolls, px. */
export interface EdgeZones {
  top: number;
  bottom: number;
}

/**
 * How fast to scroll the page while a glass is carried near an edge, px/s: negative is up.
 *
 * Nothing until the pointer is inside a zone, then faster the deeper it goes, reaching `max` at the
 * window's very edge. A finger can only get so close to the edge of a phone, so the ramp is what
 * lets it choose between nudging a row into view and travelling the length of a long board.
 *
 * It starts at a tenth of `max` rather than at zero: a browser rounds a scroll to whole device
 * pixels, and a speed that works out at a fraction of one per frame never moves the page at all.
 */
export function edgeScrollSpeed(
  y: number,
  viewportHeight: number,
  zones: EdgeZones,
  max: number,
): number {
  const ramp = (depth: number): number => max * Math.max(EDGE_SCROLL_FLOOR, Math.min(1, depth));
  if (y < zones.top) return -ramp((zones.top - y) / zones.top);
  const lower = viewportHeight - zones.bottom;
  if (y > lower) return ramp((y - lower) / zones.bottom);
  return 0;
}

/** "Position 2 of 5, medium" — the whole state of a grabbed tile, in one sentence. */
export function positionMessage(
  title: string,
  index: number,
  total: number,
  size: GoalSize,
): string {
  return `${title}, position ${index + 1} of ${total}, ${SIZE_LABEL[size]}.`;
}
