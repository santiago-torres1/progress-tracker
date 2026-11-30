/*
 * Rearranging the board, by keyboard, by mouse and by finger.
 *
 * THE KEYBOARD PATH IS THE REAL ONE. It is written first and it is what the tests drive: pick a
 * tile up with Space or Enter, move it with the arrow keys, make it bigger or smaller with + and
 * -, drop it with Space or Enter, and put it back with Escape. Nothing about that needs a pointer,
 * a drag image or a hover state, and it is the only version that works for somebody who cannot
 * hold a mouse still.
 *
 * THE POINTER PATH IS A REAL DRAG, and it is not the keyboard's machine with pointer events on the
 * front any more. That version moved the held tile from cell to cell while nothing followed the
 * hand, which the owner, on a PC and on a phone, found unintuitive — rightly.
 *
 *   PICK-UP. A mouse or pen pressed on the glass or its grip becomes a drag once it has travelled
 *   DRAG_THRESHOLD_PX, so a press that stays put is still a click and still opens the goal — and a
 *   click is swallowed after any drag, so a drag never opens one. A finger on the glass has to rest
 *   LONG_PRESS_MS first, because a finger that moves straight away is scrolling the page and must be
 *   left to. A finger on the grip picks up at once: the grip is `touch-action: none`, so it was never
 *   going to scroll anything.
 *
 *   CARRIED. The glass follows the pointer exactly, by a transform on one element per cell — the
 *   CARRIER, `[data-carrier]` — and never by moving it in the layout, so nothing reflows under the
 *   finger. The transform is written straight onto `style.transform`, not through React.
 *
 *   THE LANDING SLOT is whichever cell's centre is nearest the carried glass's centre. When that
 *   changes, the board really is reordered (`moveTile`, applied locally), the other glasses slide
 *   aside to show where it will land (FLIP, on their own carriers), and the carried glass's transform
 *   absorbs its own layout jump — so it never leaves the finger.
 *
 *   DROP. The glass settles from the pointer into its slot, and the gesture is saved.
 *
 *   ESCAPE, `pointercancel`, or the window losing focus: everything goes back where it started, and
 *   nothing is sent.
 *
 *   NEAR AN EDGE the page scrolls, so a long board can be rearranged on a phone.
 *
 * A drag says where it is through the same live-region sentences the keyboard uses.
 *
 * ONE GESTURE IS ONE REQUEST. Everything between picking a tile up and putting it down — however
 * many positions it travelled through, and whether it was resized on the way — is diffed once
 * against the board as it was, and sent as a single PATCH /api/goals/layout. The write quota is
 * sixty a minute; a drag across five positions must not spend five of them.
 */

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type Dispatch,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type SetStateAction,
} from 'react';
import { flushSync } from 'react-dom';
import {
  edgeScrollSpeed,
  layoutDiff,
  moveTile,
  nearestSlot,
  positionMessage,
  resizeTile,
  type EdgeZones,
} from './layout';
import type { GoalLayoutInput, GoalSummary } from '../types/api';

export interface ArrangeOptions {
  goals: readonly GoalSummary[];
  /** Moves the tiles on screen at once. The board is optimistic; only the numbers are not. */
  applyLocal: (goals: readonly GoalSummary[]) => void;
  /** Sends the whole gesture. `revertTo` is where the board goes if the batch is refused. */
  commit: (tiles: readonly GoalLayoutInput[], revertTo: readonly GoalSummary[]) => Promise<boolean>;
}

export interface ArrangeHandleProps {
  'aria-pressed': boolean;
  'aria-label': string;
  style: CSSProperties;
  onKeyDown: (event: ReactKeyboardEvent<HTMLElement>) => void;
  onPointerDown: (event: ReactPointerEvent<HTMLElement>) => void;
  /*
   * Not supplied by `useArrange` any more: once a press starts, the gesture is followed at the
   * window, where a pointer that has left the grip can still be heard. Optional rather than gone so
   * a still stand-in that passes them — the gallery's — keeps type-checking.
   */
  onPointerMove?: (event: ReactPointerEvent<HTMLElement>) => void;
  onPointerUp?: (event: ReactPointerEvent<HTMLElement>) => void;
  onPointerCancel?: (event: ReactPointerEvent<HTMLElement>) => void;
}

/** What a carrier is doing: following the pointer, or settling into its slot after a drop. */
export type CarrierState = 'following' | 'landing';

/**
 * Spread onto each cell's carrier: the one element per cell whose transform IS the drag.
 *
 * `data-drag` says what the carrier is doing, for styling and for nothing else — `following` while
 * the glass is under the pointer, `landing` while it settles into its slot, absent the rest of the
 * time. The transform is written onto `style.transform` by this hook, up to sixty times a second and
 * never through React, so the carrier must not have a `style` prop of its own, and decoration (a
 * lift, a shadow) belongs on something inside it: the water reads the carrier's transform as the
 * glass being moved.
 */
export interface ArrangeCarrierProps {
  ref: (element: HTMLElement | null) => void;
  'data-drag': CarrierState | undefined;
  onPointerDown: (event: ReactPointerEvent<HTMLElement>) => void;
}

export interface Arrange {
  /** The tile currently picked up, if any — by the keyboard or by a pointer. */
  heldId: string | null;
  /** One sentence for the live region: where the held tile is now. */
  message: string;
  handleProps: (goal: GoalSummary, index: number) => ArrangeHandleProps;
  /** Cells register themselves: a cell's box is a slot a carried glass can land in. */
  registerCell: (id: string) => (element: HTMLElement | null) => void;
  /** The pointer drag. Optional so a still board — the gallery's — need not supply one. */
  carrierProps?: (goal: GoalSummary) => ArrangeCarrierProps;
  /**
   * The list the cells sit in. It carries the one listener that stops a finger which has picked a
   * glass up from also scrolling the page, and that listener has to be there before the finger
   * lands — a browser decides whether a touch can scroll when it starts — so it lives with the board
   * rather than being added when a drag begins.
   */
  registerBoard?: (element: HTMLElement | null) => (() => void) | undefined;
}

/** Keys that move a tile one place, in both axes, because the canvas wraps. */
const BACKWARD = new Set(['ArrowLeft', 'ArrowUp']);
const FORWARD = new Set(['ArrowRight', 'ArrowDown']);
const SMALLER = new Set(['-', '_', '[']);
const BIGGER = new Set(['+', '=', ']']);
const PICK_UP = new Set([' ', 'Enter', 'Spacebar']);

/* What the live region says when a gesture ends. Shared by both paths, so they say the same thing. */
const LEFT_WHERE_IT_WAS = 'Left where it was.';
const SAVING = 'Saving where everything sits…';
const SAVED = 'Saved where you put it.';
const NOT_SAVED = 'Put back where it was — that did not save.';
const PUT_BACK = 'Put back where it was.';

/** How far a mouse or pen travels with the button down before a press becomes a drag, px. */
const DRAG_THRESHOLD_PX = 6;
/** How long a finger rests on a glass before it is picked up, ms. Any less and nothing scrolls. */
const LONG_PRESS_MS = 250;
/** How far a resting finger may wander and still be resting, px. Further, and it is a swipe. */
const TOUCH_SLOP_PX = 8;
/** How much nearer another slot has to be before a carried glass changes its mind, px. */
const SLOT_HYSTERESIS_PX = 12;
/**
 * Where the page starts scrolling under a carried glass, px from the window's edges. The top zone is
 * the larger because the sticky top bar (3.5rem) covers the first 56px of it.
 */
const SCROLL_ZONES: EdgeZones = { top: 120, bottom: 72 };
/** The fastest the page scrolls under a carried glass, px/s. */
const SCROLL_MAX_PX_S = 900;
/** How long after a drag a stray click is still taken to be the drag's own, ms. */
const SWALLOW_CLICK_MS = 600;

/*
 * The slides' timing is the design tokens' — `--mo` for the others moving aside, `--mo-slow` for the
 * glass settling, `--ease-out` for both — read off the element when it moves, so design-agent can
 * retune the motion without touching this file. These are only what is used if a token is missing.
 */
const SHIFT_MS = 200;
const LAND_MS = 320;
const EASE_OUT = 'cubic-bezier(0.22, 0.61, 0.36, 1)';

/**
 * What a press may start on and still pick the glass up: anything that is not a control, plus the
 * one control that is the glass — its open target, which `GoalTile` marks `data-tile-open`. The
 * grip has its own handler; the tick, undo and log buttons are left alone, so a press on the most
 * pressed control in the app can never turn into a drag.
 */
const CONTROLS = 'button, a[href], input, select, textarea, label, [role="button"]';

function startsOnGlass(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  const control = target.closest(CONTROLS);
  return control === null || control.hasAttribute('data-tile-open');
}

/**
 * Takes or releases the pointer, where the environment has pointer capture at all.
 *
 * jsdom does not implement it, and neither does every browser we might end up in. It is a nicety:
 * the gesture is followed at the window, which hears a pointer wherever it goes on the page.
 */
function capture(element: HTMLElement, pointerId: number, take: boolean): void {
  try {
    if (take) element.setPointerCapture(pointerId);
    else element.releasePointerCapture(pointerId);
  } catch {
    // No pointer capture here. The window still hears the gesture.
  }
}

/**
 * Whether glasses slide into place or simply arrive: not for a reader who asked for less motion, and
 * not where there is no Web Animations API (jsdom), where measuring for a slide would be wasted.
 * `matchMedia` is widened because the DOM types say it is always there, and in jsdom it is not.
 */
function canAnimate(): boolean {
  const ask = (globalThis as { matchMedia?: (query: string) => MediaQueryList }).matchMedia;
  if (ask?.('(prefers-reduced-motion: reduce)').matches === true) return false;
  return 'animate' in document.documentElement;
}

/**
 * A duration token (`200ms`, `0.32s`) in ms, or `fallback` when it is missing or unreadable — as it
 * is in jsdom, which loads no stylesheet. Shared with GoalCanvas, which times the board's entrance.
 */
export function tokenMs(element: Element, name: string, fallback: number): number {
  const match = /^(\d*\.?\d+)(ms|s)$/.exec(getComputedStyle(element).getPropertyValue(name).trim());
  const value = Number(match?.[1]);
  if (match === null || !Number.isFinite(value)) return fallback;
  return match[2] === 's' ? value * 1000 : value;
}

/**
 * Slides an element from `from` (a transform) to where the layout has it. Null where there is no
 * Web Animations API (jsdom) or the stylesheet's easing is one the browser refuses — and null means
 * it simply arrives, which is always right, just not smooth.
 *
 * Web Animations rather than a CSS transition: it needs no stylesheet, it composes over the inline
 * transform instead of fighting it, and `getComputedStyle` reports it — which is how the water,
 * reading the carrier, feels a neighbour slide aside rather than jump.
 */
function slide(element: HTMLElement, from: string, duration: number, easing: string) {
  if (!('animate' in element)) return null;
  try {
    return element.animate([{ transform: from }, { transform: 'none' }], { duration, easing });
  } catch {
    return null;
  }
}

/** Saves a whole gesture, once, and says how it went. */
async function save(
  before: readonly GoalSummary[],
  after: readonly GoalSummary[],
  commit: ArrangeOptions['commit'],
  say: (message: string) => void,
): Promise<void> {
  const changes = layoutDiff(before, after);
  if (changes.length === 0) {
    say(LEFT_WHERE_IT_WAS);
    return;
  }

  say(SAVING);
  const saved = await commit(changes, before);
  say(saved ? SAVED : NOT_SAVED);
}

/* --- the pointer drag --------------------------------------------------------------------------- */

/** Whatever the pointer engine needs from the latest render. */
interface Latest {
  goals: readonly GoalSummary[];
  applyLocal: ArrangeOptions['applyLocal'];
  commit: ArrangeOptions['commit'];
}

interface Carried {
  goalId: string;
  state: CarrierState;
}

/** Pressed, and not yet a drag: a mouse under its threshold, or a finger still resting. */
interface Pressing {
  phase: 'pressing';
  goalId: string;
  pointerId: number;
  pointerType: string;
  startX: number;
  startY: number;
  x: number;
  y: number;
  /** The long press, for a finger on the glass. */
  timer: ReturnType<typeof setTimeout> | null;
}

/** Picked up, and following the pointer. */
interface Carrying {
  phase: 'carrying';
  goalId: string;
  pointerId: number;
  pointerType: string;
  /** Where the pointer took hold of the glass, measured from its cell's top-left corner. */
  grabX: number;
  grabY: number;
  /** Where the pointer is now, client px. */
  x: number;
  y: number;
  /** The board as it was: what a cancel goes back to, and what the save is diffed against. */
  before: readonly GoalSummary[];
}

type Gesture = Pressing | Carrying;

interface EngineEnv {
  latest: { readonly current: Latest };
  cells: ReadonlyMap<string, HTMLElement>;
  carriers: ReadonlyMap<string, HTMLElement>;
  setHeldId: (id: string | null) => void;
  setMessage: (message: string) => void;
  setCarried: Dispatch<SetStateAction<Carried | null>>;
}

interface PointerEngine {
  press: (event: PointerEvent, goalId: string, from: 'glass' | 'grip') => void;
  /** A pointer is pressing or carrying: the keyboard waits. */
  busy: () => boolean;
  touchMoved: (event: TouchEvent) => void;
  dispose: () => void;
}

/**
 * The pointer drag, as plain listeners on the window.
 *
 * Plain rather than React's for two reasons. A pointer that has left the glass — which a carried
 * glass's pointer does all the time, the moment the layout moves under it — is only heard at the
 * window. And every reorder moves DOM nodes, which in Chrome releases pointer capture from whatever
 * was inside them; the window does not care.
 *
 * Everything that changes the board goes through `flushSync`, so the layout the next measurement
 * reads is the layout the change produced.
 */
function createPointerEngine(env: EngineEnv): PointerEngine {
  let gesture: Gesture | null = null;
  let frame: number | null = null;
  let frameAt = 0;
  /** Slides in flight, one per carrier. A new slide for the same glass replaces the old. */
  const slides = new Map<string, Animation>();
  let swallowTimer: ReturnType<typeof setTimeout> | null = null;

  function listen(): void {
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('contextmenu', onContextMenu, true);
    window.addEventListener('blur', onBlur);
    window.addEventListener('scroll', onScroll, { passive: true });
    document.addEventListener('selectstart', onSelectStart);
  }

  function unlisten(): void {
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    window.removeEventListener('pointercancel', onCancel);
    window.removeEventListener('keydown', onKey, true);
    window.removeEventListener('contextmenu', onContextMenu, true);
    window.removeEventListener('blur', onBlur);
    window.removeEventListener('scroll', onScroll);
    document.removeEventListener('selectstart', onSelectStart);
  }

  function press(event: PointerEvent, goalId: string, from: 'glass' | 'grip'): void {
    if (gesture !== null || !event.isPrimary) return;
    if (event.pointerType === 'mouse' && event.button !== 0) return;

    const pressing: Pressing = {
      phase: 'pressing',
      goalId,
      pointerId: event.pointerId,
      pointerType: event.pointerType,
      startX: event.clientX,
      startY: event.clientY,
      x: event.clientX,
      y: event.clientY,
      timer: null,
    };
    gesture = pressing;
    listen();

    if (event.pointerType !== 'touch') return;
    if (from === 'grip') {
      pickUp(pressing);
      return;
    }
    pressing.timer = setTimeout(() => {
      if (gesture === pressing) pickUp(pressing);
    }, LONG_PRESS_MS);
  }

  /** A press that never became a drag. Nothing was shown, so nothing is undone. */
  function release(): void {
    const current = gesture;
    if (current?.phase === 'pressing' && current.timer !== null) clearTimeout(current.timer);
    gesture = null;
    unlisten();
  }

  function pickUp(pressing: Pressing): void {
    if (pressing.timer !== null) clearTimeout(pressing.timer);
    const { goals } = env.latest.current;
    const index = goals.findIndex((goal) => goal.id === pressing.goalId);
    const goal = goals[index];
    const cell = env.cells.get(pressing.goalId);
    const carrier = env.carriers.get(pressing.goalId);
    if (goal === undefined || cell === undefined || carrier === undefined) {
      release();
      return;
    }

    // Still settling from the last drop: it is picked up from where it is drawn.
    stopSlide(goal.id);
    const box = cell.getBoundingClientRect();
    const carrying: Carrying = {
      phase: 'carrying',
      goalId: goal.id,
      pointerId: pressing.pointerId,
      pointerType: pressing.pointerType,
      grabX: pressing.startX - box.left,
      grabY: pressing.startY - box.top,
      x: pressing.x,
      y: pressing.y,
      before: goals,
    };
    gesture = carrying;

    capture(carrier, carrying.pointerId, true);
    window.getSelection()?.removeAllRanges();
    env.setHeldId(goal.id);
    env.setCarried({ goalId: goal.id, state: 'following' });
    env.setMessage(positionMessage(goal.title, index, goals.length, goal.size));
    follow(carrying);
    // The move that crossed the threshold may already have crossed into another slot.
    reslot(carrying);
    scrollNearEdge();
  }

  /**
   * Puts the carried glass under the pointer: the pointer's position, less where it took hold,
   * less where the glass's own cell sits now. That last term is what keeps it under the finger when
   * the layout moves its cell, and when the page scrolls.
   */
  function follow(carrying: Carrying): void {
    const cell = env.cells.get(carrying.goalId);
    const carrier = env.carriers.get(carrying.goalId);
    if (cell === undefined || carrier === undefined) return;
    const box = cell.getBoundingClientRect();
    const dx = carrying.x - carrying.grabX - box.left;
    const dy = carrying.y - carrying.grabY - box.top;
    carrier.style.transform = `translate(${dx}px, ${dy}px)`;
  }

  /** Moves the carried glass's place on the board to the slot nearest it, if that has changed. */
  function reslot(carrying: Carrying): void {
    const { goals, applyLocal } = env.latest.current;
    const at = goals.findIndex((goal) => goal.id === carrying.goalId);
    const goal = goals[at];
    const cell = env.cells.get(carrying.goalId);
    if (goal === undefined || cell === undefined) return;

    const own = cell.getBoundingClientRect();
    const centre = {
      x: carrying.x - carrying.grabX + own.width / 2,
      y: carrying.y - carrying.grabY + own.height / 2,
    };
    const slots = goals.map((item) => env.cells.get(item.id)?.getBoundingClientRect() ?? null);
    const to = nearestSlot(centre, slots, at, SLOT_HYSTERESIS_PX);
    if (to === at) return;
    const next = moveTile(goals, at, to);
    if (next === goals) return;

    rearrange(carrying.goalId, 'carry', () => {
      applyLocal(next);
      env.setMessage(positionMessage(goal.title, to, next.length, goal.size));
    });
    follow(carrying);
  }

  /**
   * Changes the layout, and slides every glass that moved from where it was drawn to where it now is
   * (FLIP: first, last, invert, play).
   *
   * While carrying, the carried glass is left out — it is on the pointer. Landing, it is included:
   * it was drawn at the pointer, its transform is dropped, and it slides home from there like the
   * rest. A drop is a landing with no layout change; a cancel is a landing on the board it started
   * from.
   */
  function rearrange(heldId: string, mode: 'carry' | 'land', change: () => void): void {
    const animate = canAnimate();
    const first = new Map<string, DOMRect>();
    if (animate) {
      for (const [id, carrier] of env.carriers) {
        if (mode === 'carry' && id === heldId) continue;
        first.set(id, carrier.getBoundingClientRect());
      }
    }

    flushSync(change);

    const held = env.carriers.get(heldId);
    if (mode === 'land' && held !== undefined) held.style.transform = '';
    if (!animate) {
      if (mode === 'land') home(heldId);
      return;
    }

    // Every write, then every read, then every write: one layout, not one per glass.
    for (const id of first.keys()) stopSlide(id);
    const moves: { id: string; carrier: HTMLElement; dx: number; dy: number }[] = [];
    for (const [id, was] of first) {
      const carrier = env.carriers.get(id);
      if (carrier === undefined) continue;
      const now = carrier.getBoundingClientRect();
      moves.push({ id, carrier, dx: was.left - now.left, dy: was.top - now.top });
    }

    const moving = moves.filter((move) => Math.abs(move.dx) >= 0.5 || Math.abs(move.dy) >= 0.5);
    const sample = moving[0]?.carrier;
    if (sample === undefined) {
      if (mode === 'land') home(heldId);
      return;
    }
    // Read once, before the first animation starts: a style read after it would cost a recalc each.
    const shiftMs = tokenMs(sample, '--mo', SHIFT_MS);
    const landMs = tokenMs(sample, '--mo-slow', LAND_MS);
    const ease = getComputedStyle(sample).getPropertyValue('--ease-out').trim() || EASE_OUT;

    let landing = false;
    for (const move of moving) {
      const isHeld = move.id === heldId;
      const animation = slide(
        move.carrier,
        `translate(${move.dx}px, ${move.dy}px)`,
        isHeld ? landMs : shiftMs,
        ease,
      );
      if (animation === null) continue;
      slides.set(move.id, animation);
      const done = (): void => {
        if (slides.get(move.id) === animation) slides.delete(move.id);
        if (isHeld) settled(move.id);
      };
      animation.addEventListener('finish', done);
      animation.addEventListener('cancel', done);
      if (isHeld) landing = true;
    }

    if (mode !== 'land') return;
    if (landing) env.setCarried({ goalId: heldId, state: 'landing' });
    else home(heldId);
  }

  /** Put down with nothing left to animate: it is home at once, whatever it was doing. */
  function home(goalId: string): void {
    env.setCarried((current) => (current?.goalId === goalId ? null : current));
  }

  /**
   * A landing slide has ended. Only a landing ends this way: if the glass was picked up again
   * mid-slide, that cancelled the slide, and the fresh pick-up is left alone.
   */
  function settled(goalId: string): void {
    env.setCarried((current) =>
      current?.goalId === goalId && current.state === 'landing' ? null : current,
    );
  }

  function stopSlide(id: string): void {
    const running = slides.get(id);
    if (running === undefined) return;
    slides.delete(id);
    running.cancel();
  }

  /**
   * Ends a carry. `back` is Escape or a cancelled pointer: every glass returns to where the gesture
   * found it and nothing is sent. Otherwise it is a drop, and the whole gesture is one PATCH.
   * `released` is false only for Escape, which ends a drag with the button still down.
   */
  function land(carrying: Carrying, back: boolean, released = true): void {
    gesture = null;
    unlisten();
    stopScrolling();
    swallowClick(released);
    const carrier = env.carriers.get(carrying.goalId);
    if (carrier !== undefined) capture(carrier, carrying.pointerId, false);

    const { goals, applyLocal, commit } = env.latest.current;
    rearrange(carrying.goalId, 'land', () => {
      if (back) applyLocal(carrying.before);
      env.setHeldId(null);
      if (back) env.setMessage(PUT_BACK);
    });
    if (!back) void save(carrying.before, goals, commit, env.setMessage);
  }

  /* --- the edges ------------------------------------------------------------------------------- */

  function scrollNearEdge(): void {
    const current = gesture;
    if (frame !== null || current?.phase !== 'carrying') return;
    if (edgeScrollSpeed(current.y, window.innerHeight, SCROLL_ZONES, SCROLL_MAX_PX_S) === 0) return;
    frameAt = 0;
    frame = requestAnimationFrame(scrollStep);
  }

  function scrollStep(now: number): void {
    frame = null;
    const current = gesture;
    if (current?.phase !== 'carrying') return;
    const speed = edgeScrollSpeed(current.y, window.innerHeight, SCROLL_ZONES, SCROLL_MAX_PX_S);
    if (speed === 0) return;

    // Real time between frames, so the speed is the same at 60Hz and 120Hz; capped, so a frame
    // after a stall does not throw the page half a screen.
    const elapsed = frameAt === 0 ? 1000 / 60 : Math.min(now - frameAt, 100);
    frameAt = now;
    window.scrollBy(0, (speed * elapsed) / 1000);
    follow(current);
    reslot(current);
    frame = requestAnimationFrame(scrollStep);
  }

  function stopScrolling(): void {
    if (frame !== null) cancelAnimationFrame(frame);
    frame = null;
  }

  /* --- the click a drag leaves behind ---------------------------------------------------------- */

  /*
   * A mouse released over the glass it carried — which is where a carried glass always is — fires a
   * click on it, and that click would open the goal. So the next click after any drag is the drag's,
   * and is swallowed, at the window, before React sees it. The next press disarms this, so a real
   * click straight afterwards is never lost.
   *
   * The window is counted from the release: Escape ends a drag while the button is still down, and
   * the click that matters comes whenever the button does.
   */
  function swallowClick(released: boolean): void {
    stopSwallowing();
    window.addEventListener('click', onSwallowedClick, true);
    window.addEventListener('pointerdown', stopSwallowing, true);
    window.addEventListener('pointerup', restartSwallowing, true);
    if (released) restartSwallowing();
  }

  function restartSwallowing(): void {
    if (swallowTimer !== null) clearTimeout(swallowTimer);
    swallowTimer = setTimeout(stopSwallowing, SWALLOW_CLICK_MS);
  }

  function onSwallowedClick(event: MouseEvent): void {
    event.preventDefault();
    event.stopPropagation();
    stopSwallowing();
  }

  function stopSwallowing(): void {
    if (swallowTimer !== null) clearTimeout(swallowTimer);
    swallowTimer = null;
    window.removeEventListener('click', onSwallowedClick, true);
    window.removeEventListener('pointerdown', stopSwallowing, true);
    window.removeEventListener('pointerup', restartSwallowing, true);
  }

  /* --- listeners ------------------------------------------------------------------------------- */

  function onMove(event: PointerEvent): void {
    const current = gesture;
    if (current?.pointerId !== event.pointerId) return;
    current.x = event.clientX;
    current.y = event.clientY;
    // A mouse whose button is no longer down was released somewhere this did not hear.
    const released = current.pointerType === 'mouse' && event.buttons === 0;

    if (current.phase === 'pressing') {
      const travelled = Math.hypot(current.x - current.startX, current.y - current.startY);
      if (released) {
        release();
      } else if (current.pointerType === 'touch') {
        // A finger that moves before the long press is up is scrolling the page. Let it.
        if (travelled > TOUCH_SLOP_PX) release();
      } else if (travelled > DRAG_THRESHOLD_PX) {
        pickUp(current);
      }
      return;
    }

    if (released) {
      land(current, false);
      return;
    }
    follow(current);
    reslot(current);
    scrollNearEdge();
  }

  function onUp(event: PointerEvent): void {
    const current = gesture;
    if (current?.pointerId !== event.pointerId) return;
    // Never travelled: that was a click, and the click goes through.
    if (current.phase === 'pressing') release();
    else land(current, false);
  }

  function onCancel(event: PointerEvent): void {
    const current = gesture;
    if (current?.pointerId !== event.pointerId) return;
    if (current.phase === 'pressing') release();
    else land(current, true);
  }

  function onKey(event: KeyboardEvent): void {
    const current = gesture;
    if (current === null || event.key !== 'Escape') return;
    if (current.phase === 'pressing') {
      release();
      return;
    }
    // Heard first, at the window, and kept from the grip — whose own Escape is the keyboard's.
    event.preventDefault();
    event.stopPropagation();
    land(current, true, false);
  }

  function onBlur(): void {
    const current = gesture;
    if (current === null) return;
    if (current.phase === 'pressing') release();
    else land(current, true);
  }

  function onScroll(): void {
    const current = gesture;
    if (current?.phase !== 'carrying') return;
    follow(current);
    reslot(current);
  }

  /** A long press is a context menu on Android and a callout on iOS. Neither, while one is a drag. */
  function onContextMenu(event: Event): void {
    const current = gesture;
    if (current === null) return;
    if (current.phase === 'carrying' || current.pointerType === 'touch') event.preventDefault();
  }

  function onSelectStart(event: Event): void {
    if (gesture?.phase === 'carrying') event.preventDefault();
  }

  function touchMoved(event: TouchEvent): void {
    const current = gesture;
    if (current?.phase === 'carrying' && current.pointerType === 'touch' && event.cancelable) {
      event.preventDefault();
    }
  }

  function dispose(): void {
    const current = gesture;
    if (current?.phase === 'pressing' && current.timer !== null) clearTimeout(current.timer);
    gesture = null;
    unlisten();
    stopScrolling();
    stopSwallowing();
    for (const id of [...slides.keys()]) stopSlide(id);
  }

  return { press, busy: () => gesture !== null, touchMoved, dispose };
}

/* --- the hook ----------------------------------------------------------------------------------- */

export function useArrange({ goals, applyLocal, commit }: ArrangeOptions): Arrange {
  const [heldId, setHeldId] = useState<string | null>(null);
  const [message, setMessage] = useState('');
  const [carried, setCarried] = useState<Carried | null>(null);

  /** The board as it was when the gesture started — what Escape and a refusal both go back to. */
  const startedFrom = useRef<readonly GoalSummary[] | null>(null);
  const cells = useRef(new Map<string, HTMLElement>());
  const carriers = useRef(new Map<string, HTMLElement>());

  /*
   * The pointer engine listens at the window, outside React, so it reads the board through this
   * rather than through a closure that would be one reorder out of date. Written in a layout effect,
   * which `flushSync` runs before it returns: a reorder is visible here by the time the next
   * measurement is taken.
   */
  const latest = useRef<Latest>({ goals, applyLocal, commit });
  useLayoutEffect(() => {
    latest.current = { goals, applyLocal, commit };
  });

  const engine = useRef<PointerEngine | null>(null);
  useEffect(
    () => () => {
      engine.current?.dispose();
      engine.current = null;
    },
    [],
  );

  /** Made on the first press rather than on mounting: a board nobody drags never listens. */
  const getEngine = useCallback((): PointerEngine => {
    engine.current ??= createPointerEngine({
      latest,
      cells: cells.current,
      carriers: carriers.current,
      setHeldId,
      setMessage,
      setCarried,
    });
    return engine.current;
  }, []);

  const registerCell = useCallback(
    (id: string) => (element: HTMLElement | null) => {
      if (element === null) cells.current.delete(id);
      else cells.current.set(id, element);
    },
    [],
  );

  const registerCarrier = useCallback(
    (id: string) => (element: HTMLElement | null) => {
      if (element === null) carriers.current.delete(id);
      else carriers.current.set(id, element);
    },
    [],
  );

  const registerBoard = useCallback((element: HTMLElement | null) => {
    if (element === null) return undefined;
    // Not passive: preventing the default is the whole point. It does so only while a finger is
    // carrying a glass, so every other touch on the board scrolls exactly as it always did.
    const onTouchMove = (event: TouchEvent): void => {
      engine.current?.touchMoved(event);
    };
    element.addEventListener('touchmove', onTouchMove, { passive: false });
    return () => {
      element.removeEventListener('touchmove', onTouchMove);
    };
  }, []);

  const announce = useCallback((board: readonly GoalSummary[], id: string) => {
    const index = board.findIndex((goal) => goal.id === id);
    const goal = board[index];
    if (goal === undefined) return;
    setMessage(positionMessage(goal.title, index, board.length, goal.size));
  }, []);

  const pickUp = useCallback(
    (goal: GoalSummary, index: number) => {
      startedFrom.current = goals;
      setHeldId(goal.id);
      setMessage(
        `${positionMessage(goal.title, index, goals.length, goal.size)} ` +
          'Arrow keys move it, plus and minus resize it, Space sets it down, Escape puts it back.',
      );
    },
    [goals],
  );

  const drop = useCallback(async () => {
    const before = startedFrom.current;
    startedFrom.current = null;
    setHeldId(null);
    if (before === null) return;
    await save(before, goals, commit, setMessage);
  }, [goals, commit]);

  const cancel = useCallback(() => {
    const before = startedFrom.current;
    startedFrom.current = null;
    setHeldId(null);
    if (before !== null) applyLocal(before);
    setMessage(PUT_BACK);
  }, [applyLocal]);

  const step = useCallback(
    (goal: GoalSummary, index: number, direction: -1 | 1) => {
      const next = moveTile(goals, index, index + direction);
      if (next === goals) {
        setMessage(`${goal.title} is already at the ${direction === -1 ? 'start' : 'end'}.`);
        return;
      }
      applyLocal(next);
      announce(next, goal.id);
    },
    [goals, applyLocal, announce],
  );

  const resize = useCallback(
    (goal: GoalSummary, index: number, direction: -1 | 1) => {
      const next = resizeTile(goals, index, direction);
      if (next === goals) {
        setMessage(
          `${goal.title} is already as ${direction === -1 ? 'small' : 'large'} as it goes.`,
        );
        return;
      }
      applyLocal(next);
      announce(next, goal.id);
    },
    [goals, applyLocal, announce],
  );

  const handleProps = useCallback(
    (goal: GoalSummary, index: number): ArrangeHandleProps => {
      const held = heldId === goal.id;

      return {
        'aria-pressed': held,
        'aria-label': held ? `Moving ${goal.title}` : `Rearrange ${goal.title}`,
        // A behaviour, not an appearance: without it a touch on the grip scrolls the page.
        style: { touchAction: 'none' },

        onKeyDown(event) {
          // A pointer has hold of a glass. The keys wait for it; its Escape is heard at the window.
          if (engine.current?.busy() === true) return;

          if (PICK_UP.has(event.key)) {
            event.preventDefault();
            if (held) void drop();
            else pickUp(goal, index);
            return;
          }
          if (event.key === 'Escape' && held) {
            event.preventDefault();
            cancel();
            return;
          }
          if (!held) return;

          if (BACKWARD.has(event.key)) {
            event.preventDefault();
            step(goal, index, -1);
          } else if (FORWARD.has(event.key)) {
            event.preventDefault();
            step(goal, index, 1);
          } else if (SMALLER.has(event.key)) {
            event.preventDefault();
            resize(goal, index, -1);
          } else if (BIGGER.has(event.key)) {
            event.preventDefault();
            resize(goal, index, 1);
          }
        },

        onPointerDown(event) {
          // The keyboard is holding a glass; a pointer does not take it from it.
          if (heldId !== null) return;
          getEngine().press(event.nativeEvent, goal.id, 'grip');
        },
      };
    },
    [heldId, pickUp, drop, cancel, step, resize, getEngine],
  );

  const carrierProps = useCallback(
    (goal: GoalSummary): ArrangeCarrierProps => ({
      ref: registerCarrier(goal.id),
      'data-drag': carried?.goalId === goal.id ? carried.state : undefined,
      onPointerDown(event) {
        if (heldId !== null || !startsOnGlass(event.target)) return;
        getEngine().press(event.nativeEvent, goal.id, 'glass');
      },
    }),
    [carried, heldId, registerCarrier, getEngine],
  );

  return { heldId, message, handleProps, registerCell, carrierProps, registerBoard };
}
