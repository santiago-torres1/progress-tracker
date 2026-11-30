/*
 * `lab.html?board=1&scene=drag|fling`: a glass picked up by a pointer, carried across the board and
 * dropped, on the REAL board — `GoalCanvas` with the real `useArrange` — one frame at a time.
 *
 * The pointer is scripted: synthetic `PointerEvent`s, dispatched where a browser would send them —
 * the press on the glass, every move and the release at the window, where `useArrange` listens — so
 * the hook's own code picks the glass up, writes its transform, reorders the board, slides the
 * neighbours and settles the glass into its slot. Only three things are the bench's:
 *
 *   - THE CLOCK. Headless Chrome under a virtual-time budget does not advance its clock inside
 *     animation frames, so the bench steps the water's loop itself (`frameForBench`) and moves every
 *     running animation — the slides, and the CSS transitions on the carried glass — to the bench's
 *     time by hand (`currentTime`), so a slide 100 ms in is drawn and read 100 ms in.
 *   - THE POINTER'S SAMPLING. A mouse reports at 125 Hz and a browser hands the latest report to the
 *     next frame, so the distance moved per frame is uneven: 2 reports one frame, 3 the next. That
 *     unevenness is noise in the acceleration, and the water has to be shown not to feel it.
 *   - REACT'S SCHEDULING. Each event is dispatched inside `flushSync`, so the state it sets (which
 *     glass is held, `data-drag`) is on the page before the frame that reads it, as it would be by
 *     the next frame in a browser.
 *
 *   &carry=g-move   the goal to pick up (default: "Move your body", a third full, first on the shelf)
 *   &to=3           the slot to carry it to (default: three along — the same shelf, on a 5-wide board)
 *   &ms= &hold= &release=   override the plan: travel time, rest before letting go, where it lets go
 *   &frame=N        stop after N frames of the scene, every animation paused where it is
 *   &entrance=replay   let a moved tile's entrance animation replay, as a browser does today
 *   &even=1         a pointer sampled perfectly, to compare with the 125 Hz mouse
 *   &trace=1        the carried glass's measured position and transform, frame by frame
 *   &run=240        frames to keep stepping after the drop
 *
 * Measured per frame: the carried glass's hand (the acceleration the loop handed its water, in g at
 * the drive scale, before strength), its swing as a share of the room above its water, and the same
 * for the busiest of the glasses it pushed aside.
 */

import { createElement, useState } from 'react';
import { flushSync } from 'react-dom';
import { GoalCanvas } from '../components/GoalCanvas';
import { useArrange } from '../lib/useArrange';
import { layoutCentre } from '../lib/water/driver';
import { DEFAULT_STRENGTH, type Slosh } from '../lib/water/slosh';
import { glassIn } from '../lib/water/vessel';
import type { GoalSummary } from '../types/api';

/** The real board, rearrangeable: the dashboard's wiring with the network taken out. */
export function ArrangedBoard({ initial }: { initial: readonly GoalSummary[] }) {
  const [goals, setGoals] = useState<readonly GoalSummary[]>(initial);
  const arrange = useArrange({
    goals,
    applyLocal: setGoals,
    commit: () => Promise.resolve(true),
  });
  return createElement(
    'div',
    { className: 'lab-board' },
    createElement(GoalCanvas, { goals, arrange, onSelectGoal: () => undefined }),
  );
}

export interface DragPlan {
  /** How long the hand takes from the press to the far slot, ms. */
  moveMs: number;
  /** How long it rests on the slot before letting go, ms. */
  holdMs: number;
  /** How far along the path it lets go, 0–1: 1 is at rest over the slot, less is a throw. */
  releaseAt: number;
}

/** An ordinary drag, and a fast throw let go while still moving. */
export const DRAGS: Readonly<Record<string, DragPlan>> = {
  drag: { moveMs: 900, holdMs: 250, releaseAt: 1 },
  fling: { moveMs: 280, holdMs: 0, releaseAt: 0.78 },
};

/** How often a mouse reports, ms: 125 Hz. */
const REPORT_MS = 8;
const POINTER = 7;

/** Minimum jerk: how a hand moves from rest to rest. */
function minJerk(t: number): number {
  const s = Math.min(1, Math.max(0, t));
  return s * s * s * (10 - 15 * s + 6 * s * s);
}

interface Track {
  hand: number;
  swing: number;
  thrown: number;
  airborne: number;
}

const empty = (): Track => ({ hand: 0, swing: 0, thrown: 0, airborne: 0 });

export interface DragResult {
  plan: DragPlan & { name: string };
  goal: string;
  from: number;
  to: number;
  path: { from: [number, number]; to: [number, number]; px: number };
  /** Frame numbers: pick-up (the threshold crossed), release, every glass asleep again. */
  pickedUpAt: number | null;
  releasedAt: number | null;
  sleptAt: number | null;
  loopStoppedAt: number | null;
  carried: { carrying: Track; landing: Track; worstFrame: number };
  pushed: { carrying: Track; landing: Track; each: string[] };
  slides: number[];
  /** Every 3rd frame: the carried glass's hand (g) and swing (% of room), for a curve. */
  curve: string[];
  order: string[];
  styleReadsPerFrame: number;
  strength: number;
}

/** The glass's swing as a share of the room above its water: the tests' own measure. */
function swingOf(model: Slosh, height: number): number {
  const frame = model.surface();
  const room = Math.max(1, height - frame.depth);
  let peak = 0;
  for (let j = 0; j < frame.count; j += 1) {
    peak = Math.max(peak, Math.abs((frame.hs[j] ?? 0) - frame.depth));
  }
  return peak / room;
}

function centre(element: Element): [number, number] {
  const box = element.getBoundingClientRect();
  return [box.left + box.width / 2, box.top + box.height / 2];
}

function pointer(type: string, x: number, y: number, buttons: number): PointerEvent {
  return new PointerEvent(type, {
    bubbles: true,
    cancelable: true,
    composed: true,
    pointerId: POINTER,
    pointerType: 'mouse',
    isPrimary: true,
    button: type === 'pointermove' ? -1 : 0,
    buttons,
    clientX: x,
    clientY: y,
  });
}

/**
 * A scripted drag over the board mounted in `host`. `before(frame, now)` sends that frame's pointer
 * event and moves the animations to `now`; `after(frame, reads)` measures the frame just drawn.
 */
export function createDrag(
  host: HTMLElement,
  goals: readonly GoalSummary[],
  name: string,
  params: URLSearchParams,
) {
  const preset = DRAGS[name] ?? DRAGS.drag ?? { moveMs: 900, holdMs: 250, releaseAt: 1 };
  const number = (key: string, fallback: number): number => {
    const value = Number.parseFloat(params.get(key) ?? '');
    return Number.isFinite(value) ? value : fallback;
  };
  const plan: DragPlan = {
    moveMs: number('ms', preset.moveMs),
    holdMs: number('hold', preset.holdMs),
    releaseAt: number('release', preset.releaseAt),
  };
  const goalId = params.get('carry') ?? 'g-move';
  const from = Math.max(
    0,
    goals.findIndex((goal) => goal.id === goalId),
  );
  const asked = Number.parseInt(params.get('to') ?? '', 10);
  const to = Math.max(0, Math.min(goals.length - 1, Number.isFinite(asked) ? asked : from + 3));

  const cells = Array.from(host.querySelectorAll<HTMLElement>('.goal-canvas__cell'));
  const startCell = cells[from];
  const endCell = cells[to];
  const startGlass = startCell?.querySelector('.goal-glass');
  if (startCell === undefined || endCell === undefined || startGlass == null) {
    throw new Error('drag bench: no such cells');
  }
  // Taken by the middle of the glass, and carried until that point is over the same point of the
  // far cell: the glass ends exactly on its new slot.
  const grab = centre(startGlass);
  const startBox = startCell.getBoundingClientRect();
  const endBox = endCell.getBoundingClientRect();
  const target: [number, number] = [
    grab[0] + (endBox.left - startBox.left),
    grab[1] + (endBox.top - startBox.top),
  ];
  const px = Math.hypot(target[0] - grab[0], target[1] - grab[1]);

  const frameMs = 1000 / 60;
  /** The press is held still for two frames, as a hand does, before it starts to move. */
  const startMs = 2 * frameMs;
  const releaseMs = startMs + plan.moveMs * Math.min(1, plan.releaseAt) + plan.holdMs;
  const releaseFrame = Math.round(releaseMs / frameMs);

  const seen = new Map<Animation, number>();
  const carriedTrack = { carrying: empty(), landing: empty() };
  /** Each pushed glass's worst swing and hand, by title. */
  const each = new Map<string, { swing: number; hand: number }>();
  const pushedTrack = { carrying: empty(), landing: empty() };
  let worstFrame = 0;
  let worstSwing = 0;
  let pickedUpAt: number | null = null;
  let sleptAt: number | null = null;
  /** The first frame after the drop on which the shared loop would not have asked for another. */
  let loopStoppedAt: number | null = null;
  let reads = 0;
  let readFrames = 0;
  const curve: string[] = [];
  /** The frames a carrier started to slide on: a reorder (neighbours), or the landing. */
  const slides: number[] = [];

  const at = (ms: number): [number, number] => {
    const t = (ms - startMs) / plan.moveMs;
    const s = minJerk(t);
    return [grab[0] + (target[0] - grab[0]) * s, grab[1] + (target[1] - grab[1]) * s];
  };

  /** Every glass's water, keyed by goal title, with its slot's height. */
  const waters = (): { title: string; model: Slosh; height: number }[] => {
    const out: { title: string; model: Slosh; height: number }[] = [];
    for (const cell of host.querySelectorAll<HTMLElement>('.goal-canvas__cell')) {
      const water = cell.querySelector<HTMLElement>('.goal-tile__water');
      const model = water === null ? undefined : glassIn(water);
      if (water === null || model === undefined) continue;
      const title = cell.querySelector('.goal-tile__name')?.textContent ?? '?';
      out.push({ title, model, height: water.offsetHeight });
    }
    return out;
  };
  const carriedTitle = goals[from]?.title ?? '';

  function step(animations: (a: Animation) => void): void {
    for (const animation of document.getAnimations()) animations(animation);
  }

  return {
    releaseFrame,
    before: (frame: number, now: number): void => {
      const ms = frame * frameMs;
      if (frame === 0) {
        // On whatever is on top at that point — on the dashboard, the tile's open target.
        const under = document.elementFromPoint(grab[0], grab[1]) ?? startGlass;
        flushSync(() => under.dispatchEvent(pointer('pointerdown', grab[0], grab[1], 1)));
      } else if (frame < releaseFrame) {
        // The latest report the mouse made before this frame (or, with `&even=1`, the frame's own
        // instant: a pointer sampled perfectly, to show what the sampling adds).
        const reported = params.get('even') === null ? Math.floor(ms / REPORT_MS) * REPORT_MS : ms;
        const [x, y] = at(reported);
        flushSync(() => window.dispatchEvent(pointer('pointermove', x, y, 1)));
      } else if (frame === releaseFrame) {
        const [x, y] = at(Math.floor(ms / REPORT_MS) * REPORT_MS);
        flushSync(() => window.dispatchEvent(pointer('pointerup', x, y, 0)));
      }
      if (pickedUpAt === null && host.querySelector('[data-drag="following"]') !== null) {
        pickedUpAt = frame;
      }
      // Every animation running on the page, at the bench's time since it began.
      step((animation) => {
        // A tile's entrance (`pt-settle`) starts again whenever React moves its node, which a
        // reorder does — a defect of its own, reported, and shown with `&entrance=replay`. Skipped
        // otherwise, so the strips show the water rather than a glass fading back in.
        if (
          params.get('entrance') !== 'replay' &&
          'animationName' in animation &&
          animation.animationName === 'pt-settle'
        ) {
          animation.finish();
          return;
        }
        const began = seen.get(animation);
        if (began === undefined) {
          seen.set(animation, now);
          const effect = animation.effect;
          const target: unknown = effect !== null && 'target' in effect ? effect.target : null;
          if (target instanceof HTMLElement && target.hasAttribute('data-carrier')) {
            slides.push(frame);
          }
        }
        animation.currentTime = now - (began ?? now);
      });
    },
    after: (frame: number, carriersRead: number, awake: boolean): void => {
      if (loopStoppedAt === null && frame > releaseFrame && !awake) loopStoppedAt = frame;
      reads += carriersRead;
      readFrames += 1;
      const phase = pickedUpAt === null ? null : frame < releaseFrame ? 'carrying' : 'landing';
      let anyAwake = false;
      for (const { title, model, height } of waters()) {
        const swing = swingOf(model, height);
        if (!model.asleep) anyAwake = true;
        if (phase === null) continue;
        const track = title === carriedTitle ? carriedTrack[phase] : pushedTrack[phase];
        if (title !== carriedTitle) {
          const mine = each.get(title) ?? { swing: 0, hand: 0 };
          each.set(title, {
            swing: Math.max(mine.swing, swing),
            hand: Math.max(mine.hand, model.hand),
          });
        }
        track.hand = Math.max(track.hand, model.hand);
        track.swing = Math.max(track.swing, swing);
        track.thrown = Math.max(track.thrown, model.droplets.thrown);
        track.airborne = Math.max(track.airborne, model.droplets.count);
        if (title === carriedTitle) {
          if (swing > worstSwing) {
            worstSwing = swing;
            worstFrame = frame;
          }
          if (params.get('trace') !== null) {
            const water = host.querySelectorAll<HTMLElement>('.goal-tile__water');
            const mine = Array.from(water).find((w) => glassIn(w) === model);
            const carrier = mine?.closest<HTMLElement>('[data-carrier]') ?? undefined;
            const p = mine === undefined ? { x: 0, y: 0 } : layoutCentre(mine, carrier);
            curve.push(
              `${String(frame)}:${model.hand.toFixed(2)}g x${p.x.toFixed(1)} y${p.y.toFixed(1)} t${carrier?.style.transform ?? ''}`,
            );
          } else if (frame % 3 === 0) {
            curve.push(`${String(frame)}:${model.hand.toFixed(2)}g/${(swing * 100).toFixed(0)}%`);
          }
        }
      }
      if (sleptAt === null && frame > releaseFrame + 2 && !anyAwake) sleptAt = frame;
    },
    /** Stop here: every animation paused where the bench has it, for a frozen screenshot. */
    freeze: (): void => {
      step((animation) => {
        animation.pause();
      });
    },
    result: (): DragResult => {
      const round = (track: Track): Track => ({
        hand: Math.round(track.hand * 100) / 100,
        swing: Math.round(track.swing * 100) / 100,
        thrown: track.thrown,
        airborne: track.airborne,
      });
      return {
        plan: { name, ...plan },
        goal: carriedTitle,
        from,
        to,
        path: {
          from: [Math.round(grab[0]), Math.round(grab[1])],
          to: [Math.round(target[0]), Math.round(target[1])],
          px: Math.round(px),
        },
        pickedUpAt,
        releasedAt: releaseFrame,
        sleptAt,
        loopStoppedAt,
        carried: {
          carrying: round(carriedTrack.carrying),
          landing: round(carriedTrack.landing),
          worstFrame,
        },
        pushed: {
          carrying: round(pushedTrack.carrying),
          landing: round(pushedTrack.landing),
          each: Array.from(
            each,
            ([title, worst]) =>
              `${title}: ${worst.hand.toFixed(2)}g ${(worst.swing * 100).toFixed(0)}%`,
          ),
        },
        curve,
        slides: [...new Set(slides)],
        order: Array.from(host.querySelectorAll('.goal-canvas__cell .goal-tile__name')).map(
          (title) => title.textContent,
        ),
        styleReadsPerFrame: Math.round((reads / Math.max(1, readFrames)) * 100) / 100,
        strength: DEFAULT_STRENGTH,
      };
    },
  };
}
