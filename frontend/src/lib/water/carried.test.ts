/*
 * A glass carried by a pointer, off the board: the same hand the driver gives a carrier
 * (`Carry` at `FOLLOW_S`, `CARRIED_GAIN`), the same glass `GoalWater` builds, and the same gesture
 * `lab.html?board=1&scene=drag` scripts on the real board — so these numbers are the bench's, and
 * the bench is where they were calibrated (round five, 2026-11-27):
 *
 *                          board bench        here
 *   ordinary drag 700 ms   15% of the room    see the report below
 *   brisk drag 500 ms      26%
 *   fling 280 ms           thrown 17, 34%, within the cap
 *   one-slot slide         6% (12% at CARRY_S)
 */

import { describe, expect, it } from 'vitest';
import { CARRIED_GAIN, CARRY_S, Carry, FOLLOW_S, SLIDE_S } from './motion';
import type { Slosh } from './slosh';
import { DropletBudget } from './spray';
import { VESSEL_FALLBACK, createGlass } from './vessel';

const FRAME_S = 1 / 60;
const REPORT_S = 0.008;

/** The board's medium glass ("Move your body", a third full) and its large one (62%). */
function glass(size: 'medium' | 'large', level: number): Slosh {
  const { width, height } = VESSEL_FALLBACK[size];
  const model = createGlass(
    { width, height, taper: VESSEL_FALLBACK.taper, radius: VESSEL_FALLBACK.floorRadius * width },
    { budget: new DropletBudget() },
  );
  model.setLevel(level, false);
  return model;
}

function minJerk(t: number): number {
  const s = Math.min(1, Math.max(0, t));
  return s * s * s * (10 - 15 * s + 6 * s * s);
}

/** CSS `cubic-bezier(x1, y1, x2, y2)` at progress `x`. */
function bezier(x1: number, y1: number, x2: number, y2: number, x: number): number {
  const at = (a: number, b: number, t: number): number =>
    3 * a * t * (1 - t) ** 2 + 3 * b * t * t * (1 - t) + t ** 3;
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 40; i += 1) {
    const mid = (lo + hi) / 2;
    if (at(x1, x2, mid) < x) lo = mid;
    else hi = mid;
  }
  return at(y1, y2, (lo + hi) / 2);
}

/** `--ease-out`, which the slides use. */
const easeOut = (x: number): number => bezier(0.22, 0.61, 0.36, 1, x);

interface Run {
  /** Largest swing of the body, as a share of the room above the water. */
  swing: number;
  /** Largest drive, g at the drive scale, before strength. */
  hand: number;
  thrown: number;
  model: Slosh;
}

function swingOf(model: Slosh, height: number): number {
  const frame = model.surface();
  const room = Math.max(1, height - frame.depth);
  let peak = 0;
  for (let j = 0; j < frame.count; j += 1) {
    peak = Math.max(peak, Math.abs((frame.hs[j] ?? 0) - frame.depth));
  }
  return peak / room;
}

/**
 * Frame by frame: `where(t)` is the glass's position, px; `pace` and `gain` are the hand's, and may
 * change with time (on the pointer, then sliding into the slot).
 */
function carry(
  model: Slosh,
  height: number,
  seconds: number,
  where: (t: number) => number,
  hand: (t: number) => { pace: number; gain: number },
): Run {
  const follower = new Carry(CARRY_S);
  const out: Run = { swing: 0, hand: 0, thrown: 0, model };
  follower.feed(where(0), 0, 0);
  for (let t = FRAME_S; t <= seconds; t += FRAME_S) {
    const { pace, gain } = hand(t);
    follower.pace(pace);
    const { ax } = follower.feed(where(t), 0, FRAME_S);
    model.drive(ax * gain, 0);
    model.advance(FRAME_S * 1000);
    out.swing = Math.max(out.swing, swingOf(model, height));
    out.hand = Math.max(out.hand, model.hand);
  }
  out.thrown = model.droplets.thrown;
  return out;
}

/**
 * The bench's drag: 581 px (three slots of a 960 px board) along a minimum-jerk path, starting two
 * frames after the press, sampled as a 125 Hz mouse is — each frame gets the latest report — and
 * picked up once it has travelled 6 px.
 */
function pointerDrag(px: number, ms: number, even = false): (t: number) => number {
  const start = 2 * FRAME_S;
  let picked = false;
  return (t) => {
    const reported = even ? t : Math.floor(t / REPORT_S) * REPORT_S;
    const x = px * minJerk((reported - start) / (ms / 1000));
    if (x > 6) picked = true;
    return picked ? x : 0;
  };
}

const onPointer =
  (gain = CARRIED_GAIN, pace = FOLLOW_S) =>
  () => ({ pace, gain });

/**
 * The bench's fling: three slots in 280 ms, let go 78% of the way while still moving, then slid the
 * rest of the way into the slot (320 ms, `--ease-out`) in the slow hand.
 */
function fling(): Run {
  const model = glass('medium', 1 / 3);
  const ms = 280;
  const pointer = pointerDrag(581, ms);
  const release = 2 * FRAME_S + (ms / 1000) * 0.78;
  const from = 581 * minJerk(0.78);
  const where = (t: number): number =>
    t < release ? pointer(t) : from + (581 - from) * easeOut(Math.min(1, (t - release) / 0.32));
  return carry(model, 125, 5, where, (t) =>
    t < release ? { pace: FOLLOW_S, gain: CARRIED_GAIN } : { pace: SLIDE_S, gain: 1 },
  );
}

const report = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process
  ?.env?.SLOSH_REPORT;

describe('a glass carried by the pointer', () => {
  it('prints what the board bench measured, when asked (SLOSH_REPORT=1)', () => {
    if (report === undefined) return;
    const rows: string[] = [];
    for (const ms of [500, 700, 900]) {
      const run = carry(glass('medium', 1 / 3), 125, 3, pointerDrag(581, ms), onPointer());
      rows.push(
        `drag ${String(ms)} ms: hand ${run.hand.toFixed(2)} g, swing ${(run.swing * 100).toFixed(0)}% of the room`,
      );
    }
    const slide = (pace: number): Run =>
      carry(
        glass('large', 0.62),
        150,
        2,
        (t) => 179 * (1 - easeOut(Math.min(1, t / 0.2))),
        () => ({ pace, gain: 1 }),
      );
    for (const pace of [SLIDE_S, CARRY_S]) {
      const run = slide(pace);
      rows.push(
        `slide aside at ${String(pace)} s: hand ${run.hand.toFixed(2)} g, swing ${(run.swing * 100).toFixed(0)}%`,
      );
    }
    const flung = fling();
    rows.push(
      `fling: hand ${flung.hand.toFixed(2)} g, swing ${(flung.swing * 100).toFixed(0)}%, thrown ${String(flung.thrown)}`,
    );
    console.log(`\n${rows.join('\n')}`);
  });

  /*
   * The owner: "while you're moving it the water has animation". At the drive's own scale and the
   * chosen strength an ordinary drag rocked the glass by 5–8% of its room — a few pixels, which
   * reads as nothing. CARRIED_GAIN brings it to the bench's approved drag (17–21%).
   */
  it('rocks visibly on an ordinary drag, which the drive scale alone did not', () => {
    const ordinary = carry(glass('medium', 1 / 3), 125, 3, pointerDrag(581, 700), onPointer());
    expect(ordinary.swing).toBeGreaterThan(0.11);
    expect(ordinary.swing).toBeLessThan(0.25);
    expect(ordinary.thrown).toBe(0);

    const ungained = carry(glass('medium', 1 / 3), 125, 3, pointerDrag(581, 700), onPointer(1));
    expect(ungained.swing).toBeLessThan(0.09);
  });

  /*
   * A mouse reports at 125 Hz and a frame takes the latest report, so every twelfth frame carries
   * one report more than the rest: a jolt in the measured position that is not in the hand. At the
   * pace first tried (0.04 s) the jolts were the largest thing the water felt.
   */
  it('feels the drag and not the mouse sampling it', () => {
    const peak = (pace: number, even: boolean): number =>
      carry(glass('medium', 1 / 3), 125, 2, pointerDrag(581, 700, even), onPointer(1, pace)).hand;
    expect(peak(FOLLOW_S, false) / peak(FOLLOW_S, true)).toBeLessThan(1.25);
    expect(peak(0.04, false) / peak(0.04, true)).toBeGreaterThan(1.25);
  });

  it('breaks up on a fling, keeps every drop, and never goes past the cap', () => {
    const run = fling();
    const { model } = run;
    const level = 1 / 3;
    expect(run.thrown).toBeGreaterThan(0);
    expect(run.swing).toBeLessThan(0.85);
    expect(model.level).toBe(level);
    // And it is a moment: within five seconds the glass is still again.
    expect(model.asleep).toBe(true);
  });
});

describe('a glass pushed aside', () => {
  /*
   * A neighbour slides one slot (179 px) over 200 ms on `--ease-out`, which starts at full speed: a
   * step in velocity. In the steady hand (CARRY_S) that rocked the 62% glass by 12% of its room —
   * more than the glass being carried. The slow hand makes way without a jolt.
   */
  it('slides aside gently', () => {
    const slide = (pace: number): number =>
      carry(
        glass('large', 0.62),
        150,
        2,
        (t) => 179 * (1 - easeOut(Math.min(1, t / 0.2))),
        () => ({ pace, gain: 1 }),
      ).swing;
    expect(slide(SLIDE_S)).toBeLessThan(0.08);
    expect(slide(CARRY_S)).toBeGreaterThan(0.08);
  });
});
