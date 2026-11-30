/*
 * Turning where a glass IS into what its water FEELS: an acceleration, in both axes.
 *
 * Two ways, for two kinds of input.
 *
 *   Motion  a measured position that moves smoothly — the bench's gestures, a transform following a
 *           pointer. The acceleration is the second difference, with the velocity smoothed once so
 *           the quantisation of a measured rectangle does not come through as noise.
 *
 *   Carry   a position that JUMPS, or that starts moving all at once. A keyboard move reorders the
 *           grid, so the glass is in one cell this frame and the next cell along the next; a slide
 *           aside (`useArrange`'s FLIP) starts at full speed, because an ease-out curve does.
 *           Differenced, the first is an infinite acceleration for one frame and the second a step
 *           in velocity. So the glass is CARRIED instead: a critically damped follower chases the
 *           measured position, as a hand would, and its acceleration is what the water feels. A
 *           jump of 150 px — about one glass along a shelf — then pushes the water at about 0.43 g,
 *           the bench's own drag (0.36 g), rather than at forty.
 *
 *           The same follower, quicker (`FOLLOW_S`), takes a glass on the end of a pointer. That
 *           glass really is where the pointer is, so its water should feel nearly all of the hand —
 *           but a pointer is sampled, and the samples land unevenly on frames, and differenced twice
 *           that unevenness is noise as large as the drag itself. The quick follower keeps the drag
 *           and drops the noise.
 */

/**
 * Feed a position, get the acceleration of that position. Positions in any unit; the acceleration
 * comes back in the same unit per s².
 */
export class Motion {
  private x: number | null = null;
  private y: number | null = null;
  private vx = 0;
  private vy = 0;

  /** Feed a position, get the acceleration. `dt` in seconds. */
  feed(x: number, y: number, dt: number): { ax: number; ay: number } {
    if (this.x === null || this.y === null || dt <= 0) {
      this.x = x;
      this.y = y;
      return { ax: 0, ay: 0 };
    }

    const rawX = (x - this.x) / dt;
    const rawY = (y - this.y) / dt;
    this.x = x;
    this.y = y;

    const blend = Math.min(1, dt / VELOCITY_LAG);
    const nextX = this.vx + (rawX - this.vx) * blend;
    const nextY = this.vy + (rawY - this.vy) * blend;
    const ax = (nextX - this.vx) / dt;
    const ay = (nextY - this.vy) / dt;
    this.vx = nextX;
    this.vy = nextY;
    return { ax, ay };
  }

  reset(): void {
    this.x = null;
    this.y = null;
    this.vx = 0;
    this.vy = 0;
  }
}

/** How much the measured velocity is smoothed before it is differenced, in seconds. */
const VELOCITY_LAG = 0.012;

/**
 * How long the carrying hand takes, s: the time constant of the follower.
 *
 * A critically damped follower given a jump `D` accelerates at most `D / τ²`, at the start. At
 * 0.12 s a 150 px jump peaks at 10,400 px/s², 0.43 g at the drive's 0.4 mm/px — the bench's drag.
 * Shorter and every rearrange is a flick; longer and the water answers a beat after the glass moved.
 */
export const CARRY_S = 0.12;

/**
 * How long the hand takes when the glass is ON the pointer, s (see the note at the top).
 *
 * MEASURED on the board (`lab.html?board=1&scene=drag`, a 125 Hz mouse sampled into 60 Hz frames):
 * every twelfth frame carries one report more than the rest, a jolt in the measured position that
 * is not in the hand. At 0.04 s those jolts were the largest thing the water felt (0.34 g against a
 * drag of 0.2 g); at 0.08 s they add 14% to the peak and the swing is the same to the per cent as
 * for a perfectly sampled pointer. `carried.test.ts` fails at 0.04.
 */
export const FOLLOW_S = 0.08;

/**
 * How long the hand takes when the glass SLIDES — aside for another, or into its slot after a drop.
 *
 * A slide is `useArrange`'s FLIP on `--ease-out`, which starts at full speed: a step in velocity,
 * which the steady hand (CARRY_S) passed on as a jolt. MEASURED on the board: a neighbour moved one
 * slot rocked the 62% glass by 12% of its room at 0.12 s — more than the glass being carried — and
 * by 6% at 0.2 s. A neighbour sent down to the next shelf (900 px in 200 ms) still peaks near 1 g of
 * hand, and a 90% glass then uses most of its little room, inside the cap.
 */
export const SLIDE_S = 0.2;

/**
 * How much harder a glass on the pointer is driven than the drive scale alone would push it.
 *
 * The drive scale (0.4 mm/px) and the strength (0.5) were chosen on the bench's drag: 300 px in
 * 450 ms, 0.36 g, which rocked an 8 cm glass by 17–21% of its room. A real drag across the board is
 * gentler — 581 px (three slots) in 700 ms peaks at 0.2 g once the hand has smoothed it — and at
 * gain 1 rocked the board's medium glass by 6% of its room, about 4 px: a drag that showed nothing,
 * against the owner's "while you're moving it the water has animation". MEASURED at 2.5 on the
 * board: 9% / 15% / 26% for the same three slots in 900 / 700 / 500 ms, and a 280 ms fling throws 17
 * droplets and peaks at 34%, inside the cap. Only a glass on the pointer: slides and keyboard moves
 * keep the drive's own scale.
 */
export const CARRIED_GAIN = 2.5;

function rate(seconds: number): number {
  return 1 / Math.max(1e-3, seconds);
}

/** Below this, px and px/s, the follower has arrived and is reported still. */
const CARRY_QUIET = 0.05;

/**
 * A hand carrying the glass to wherever it was measured. Critically damped, so it never overshoots:
 * the glass arrives and stops, and the slosh is the water's own.
 */
export class Carry {
  private x: number | null = null;
  private y = 0;
  private vx = 0;
  private vy = 0;
  private tx = 0;
  private ty = 0;
  private w: number;

  constructor(seconds = CARRY_S) {
    this.w = rate(seconds);
  }

  /**
   * Change how quickly the hand follows, keeping where it is and how fast it is going — so a glass
   * picked up off a slide, or put down onto one, changes hands without a jolt.
   */
  pace(seconds: number): void {
    this.w = rate(seconds);
  }

  /**
   * Feed where the glass is now, get the hand's acceleration in the same unit per s². `dt` in
   * seconds; a frame that is long (a tab coming back) is stepped in pieces so the hand stays stable.
   */
  feed(x: number, y: number, dt: number): { ax: number; ay: number } {
    if (this.x === null) {
      this.x = x;
      this.y = y;
      this.tx = x;
      this.ty = y;
      return { ax: 0, ay: 0 };
    }
    this.tx = x;
    this.ty = y;
    if (dt <= 0) return { ax: 0, ay: 0 };

    const pieces = Math.max(1, Math.ceil((dt * this.w) / 0.25));
    const h = dt / pieces;
    const w2 = this.w * this.w;
    let sumX = 0;
    let sumY = 0;
    for (let i = 0; i < pieces; i += 1) {
      const ax = w2 * (this.tx - this.x) - 2 * this.w * this.vx;
      const ay = w2 * (this.ty - this.y) - 2 * this.w * this.vy;
      this.vx += ax * h;
      this.vy += ay * h;
      this.x += this.vx * h;
      this.y += this.vy * h;
      sumX += ax;
      sumY += ay;
    }
    return { ax: sumX / pieces, ay: sumY / pieces };
  }

  /** Has the hand arrived? A loop may stop once every glass's hand has. */
  get still(): boolean {
    if (this.x === null) return true;
    return (
      Math.abs(this.tx - this.x) < CARRY_QUIET &&
      Math.abs(this.ty - this.y) < CARRY_QUIET &&
      Math.abs(this.vx) < CARRY_QUIET &&
      Math.abs(this.vy) < CARRY_QUIET
    );
  }

  reset(): void {
    this.x = null;
    this.vx = 0;
    this.vy = 0;
  }
}
