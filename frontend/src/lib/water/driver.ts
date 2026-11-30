/*
 * One animation loop for every glass on the board.
 *
 * A board can hold a hundred tiles. A hundred `requestAnimationFrame` loops, each measuring its
 * own element and then drawing into its own canvas, is a hundred interleaved read/write pairs —
 * and a read after a write is what forces the browser to redo layout mid-frame. So there is one
 * loop, and it runs in two phases: MEASURE EVERYTHING, then DRAW EVERYTHING. Nothing is read
 * after anything is written.
 *
 * The loop also stops. A glass that has gone still is not redrawn, and when every glass is still
 * the frame request is cancelled outright — a board nobody is touching costs nothing at all,
 * which is the difference between an idle laptop fan and a warm one.
 *
 * WHICH MAKES KNOWING WHEN SOMEBODY *IS* TOUCHING IT LOAD-BEARING. Movement is detected by
 * measuring, and measuring only happens inside this loop, so a loop that has stopped can never
 * notice a tile being dragged — it has switched off the only sense it has. In 0.3.0-alpha nothing
 * woke it but a change of level, so the water sloshed for a second or two after a tap and then lay
 * dead flat for the rest of the session however hard anything was dragged. The pointer listeners
 * below are the fix: while a pointer is down the loop runs regardless of whether the water is
 * already moving, because that is exactly when it is about to be.
 *
 * BOTH AXES (round three). A glass may also ask for its ACCELERATION, x and y, which is what the
 * modal slosh (`slosh.ts`) is driven by. Three things decide how that is measured:
 *
 *   - The LAYOUT position, not the drawn one: the chain of `offsetLeft`/`offsetTop`, which no
 *     transform touches. A picked-up tile is lifted by `translateY(-2px) scale(1.015)`, hovered by
 *     `translateY(-2px)`, pressed by `scale(0.988)` — all transforms, all decoration, and none of
 *     them is the glass being moved. Measured from the client rect, the lift read as a 2 px jump
 *     upward, and every scroll of the page read as every glass being thrown vertically.
 *   - A keyboard move IS a layout change: `useArrange` reorders the grid, so the tile jumps from
 *     cell to cell. Differenced, a jump is an infinite acceleration, so the glass is CARRIED there
 *     by `Carry` (motion.ts), as a hand would carry it, and the water feels the hand.
 *   - A pointer drag is a TRANSFORM, on the CARRIER (round five): one element per cell,
 *     `[data-carrier]`, that `useArrange` translates to follow the pointer and slides — it and its
 *     neighbours — into place with the Web Animations API. A glass hands its carrier in, and the
 *     carrier's translation is added to the layout position. Every reorder under a carried glass
 *     moves its layout one way and its transform the other by the same amount, so the sum — what
 *     the water feels — never jumps. Decoration (the lift, the scale) is on the glass inside the
 *     carrier, where it is ignored.
 *
 * READING A CARRIER IS NOT FREE, so an idle one is never read. Its transform is only asked for
 * (`getComputedStyle`) while it can be moving: while it has an inline transform — which is the
 * pointer — or while an animation is running on it — which is a slide. Both are known without a
 * style read: the inline transform is the element's own attribute, and the animations are one
 * `document.getAnimations()` per frame for the whole board. A board of a hundred glasses, one of
 * them pouring, asks for one computed style a frame: none.
 */

import { CARRIED_GAIN, CARRY_S, Carry, FOLLOW_S, SLIDE_S } from './motion';

export interface Glass {
  /** The element whose movement sloshes the water: where the liquid is drawn. */
  element: HTMLElement;
  /**
   * Advance by `elapsedMs` and paint — unless `onScreen` is false, when the water should still be
   * stepped (so it settles and sleeps) but not drawn. Returns false when nothing is left to animate.
   */
  render(elapsedMs: number, onScreen: boolean): boolean;
  /**
   * Called each frame with the glass's acceleration, CSS px/s², x to the right and y UP: the layout
   * position carried by a hand (see the note at the top).
   */
  accelerated?(ax: number, ay: number): void;
  /**
   * An element whose transform IS motion — a drag that follows the pointer by translating it — so
   * its translation counts. Decoration (lift, hover, press) must not be on it. Read only while it
   * has an inline transform or a running animation (see the note at the top).
   */
  carrier?: HTMLElement;
}

interface Entry {
  glass: Glass;
  /** The hand carrying the glass, for a glass that asks for its acceleration. */
  carry: Carry | null;
}

/** What the last frame cost, for the bench: ms reading, ms drawing, and how many glasses. */
const last = { readMs: 0, drawMs: 0, glasses: 0, moving: 0, carriersRead: 0, awake: false };

const entries = new Set<Entry>();
const byGlass = new WeakMap<Glass, Entry>();

let frame: number | null = null;
let previous = 0;

/**
 * A pointer is down somewhere. While it is, the loop keeps running even over still water: the
 * next frame is where the drag will show up, and a loop that stopped cannot see it arrive.
 */
let touching = false;
let listening = false;

function onPointerDown(): void {
  touching = true;
  wake();
}

/**
 * A pointer moving with a button down is a press — even one whose `pointerdown` this never heard,
 * because the board mounted under it. Moving with every button up, it was released somewhere that
 * did not say so (outside the window), and a press that is never let go would keep the loop running
 * over still water for the rest of the session.
 */
function onPointerMove(event: PointerEvent): void {
  const pressed = event.buttons > 0;
  if (pressed === touching) return;
  touching = pressed;
  if (pressed) wake();
}

/** Keyboard rearranging is the real way to move a tile; a key wakes the loop so it can measure. */
function onKeyDown(): void {
  wake();
}

/** A glass scrolled back into view may have settled while it was away: one frame repaints it. */
function onScroll(): void {
  wake();
}

function onPointerUp(): void {
  touching = false;
  // Not stopped here: whatever the drag started is still moving, and the loop winds itself down.
}

/** A window that has lost focus hears no `pointerup`: whatever was pressed has been let go. */
function onBlur(): void {
  touching = false;
}

function listen(): void {
  if (listening) return;
  listening = true;
  // Capture and passive: this only ever reads that something happened, and must not be prevented
  // from hearing it by a handler further in that stops the event.
  const options = { capture: true, passive: true } as const;
  window.addEventListener('pointerdown', onPointerDown, options);
  window.addEventListener('pointermove', onPointerMove, options);
  window.addEventListener('pointerup', onPointerUp, options);
  window.addEventListener('pointercancel', onPointerUp, options);
  window.addEventListener('keydown', onKeyDown, options);
  window.addEventListener('scroll', onScroll, options);
  window.addEventListener('blur', onBlur, options);
}

function unlisten(): void {
  if (!listening) return;
  listening = false;
  touching = false;
  const options = { capture: true } as const;
  window.removeEventListener('pointerdown', onPointerDown, options);
  window.removeEventListener('pointermove', onPointerMove, options);
  window.removeEventListener('pointerup', onPointerUp, options);
  window.removeEventListener('pointercancel', onPointerUp, options);
  window.removeEventListener('keydown', onKeyDown, options);
  window.removeEventListener('scroll', onScroll, options);
  window.removeEventListener('blur', onBlur, options);
}

/**
 * Where an element's centre sits in the document's layout, CSS px: transforms and scrolling ignored.
 * Each offset parent's border is added, because `offsetLeft` is measured inside it — and a held
 * cell becomes `position: relative`, which makes it the tile's offset parent mid-gesture.
 */
export function layoutCentre(
  element: HTMLElement,
  carrier?: HTMLElement,
): { x: number; y: number } {
  let x = element.offsetWidth / 2;
  let y = element.offsetHeight / 2;
  // Up the chain of offset parents to the document; the chain is finite, and ends at null.
  for (let node: Element | null = element; node instanceof HTMLElement;) {
    x += node.offsetLeft;
    y += node.offsetTop;
    const parent: Element | null = node.offsetParent;
    if (parent instanceof HTMLElement) {
      x += parent.clientLeft;
      y += parent.clientTop;
    }
    node = parent;
  }
  if (carrier !== undefined) {
    const shift = translationOf(carrier);
    x += shift.x;
    y += shift.y;
  }
  return { x, y };
}

/**
 * The translation part of an element's computed transform, px; none where there is none.
 *
 * Read off the string rather than through `DOMMatrixReadOnly`: a computed transform is always
 * `none`, `matrix(a, b, c, d, e, f)` or `matrix3d(…16…)`, and the translation is two of those
 * numbers — the 5th and 6th, or the 13th and 14th. No object is built, and it works where there is
 * no DOMMatrix (jsdom).
 */
export function translationOf(element: HTMLElement): { x: number; y: number } {
  return translationIn(getComputedStyle(element).transform);
}

export function translationIn(transform: string): { x: number; y: number } {
  const open = transform.indexOf('(');
  if (open < 0) return { x: 0, y: 0 };
  const values = transform.slice(open + 1, -1).split(',');
  const at = transform.startsWith('matrix3d') ? 12 : 4;
  const x = Number.parseFloat(values[at] ?? '');
  const y = Number.parseFloat(values[at + 1] ?? '');
  return { x: Number.isFinite(x) ? x : 0, y: Number.isFinite(y) ? y : 0 };
}

/**
 * The elements something is animating right now — CSS transitions and animations as well as
 * scripted ones — once for the whole board. Null where there is no Web Animations API (jsdom).
 */
function animatedElements(): Set<Element> | null {
  const doc = document as { getAnimations?: () => Animation[] };
  if (doc.getAnimations === undefined) return null;
  const targets = new Set<Element>();
  for (const animation of doc.getAnimations()) {
    const effect = animation.effect;
    const target: unknown = effect !== null && 'target' in effect ? effect.target : null;
    if (target instanceof Element) targets.add(target);
  }
  return targets;
}

/**
 * Is this carrier moving — following a pointer (an inline transform) or sliding (an animation)?
 * Answered without a style read, which is the point: an idle carrier costs one attribute check.
 */
function carrierMoving(carrier: HTMLElement, animated: Set<Element> | null): boolean {
  return carrier.style.transform !== '' || animated?.has(carrier) === true;
}

/** How many computed styles the loop has asked for, ever. For the tests: an idle board asks none. */
let styleReads = 0;

/**
 * The bench has the loop: nothing runs but `frameForBench`. Set only by pages the production build
 * does not include — `lab.html`, and the gallery's `?clock=stepped` — and `benchOnly.test.ts` fails
 * if anything else imports either hook.
 */
let heldForBench = false;

function tick(now: number): void {
  if (heldForBench && !inBenchFrame) {
    frame = null;
    return;
  }
  const elapsed = previous === 0 ? 0 : now - previous;
  previous = now;

  // Phase 1: read. Nothing below this line has written to the DOM yet, so every
  // getBoundingClientRect answers from the same layout.
  const started = performance.now();
  const work: { glass: Glass; onScreen: boolean }[] = [];
  let carrying = false;
  let carriersRead = 0;
  let animated: Set<Element> | null | undefined;
  for (const entry of entries) {
    const box = entry.glass.element.getBoundingClientRect();
    const { carry, glass } = entry;
    if (carry !== null && glass.accelerated !== undefined) {
      let carrier: HTMLElement | undefined;
      if (glass.carrier !== undefined) {
        // Asked for once a frame, and only on a board whose glasses have carriers; after the first
        // layout read, so it finds the style already up to date.
        if (animated === undefined) animated = animatedElements();
        if (carrierMoving(glass.carrier, animated)) {
          carrier = glass.carrier;
          carriersRead += 1;
          // A moving carrier keeps the loop alive even where the hand has caught up for a moment.
          carrying = true;
        }
      }
      // On the pointer: the quick hand, and the carried gain. Sliding: the slow one. A jump: the
      // steady one.
      const following = carrier !== undefined && carrier.style.transform !== '';
      carry.pace(following ? FOLLOW_S : carrier !== undefined ? SLIDE_S : CARRY_S);
      const gain = following ? CARRIED_GAIN : 1;
      const at = layoutCentre(glass.element, carrier);
      // y UP for the water; layout y points down.
      const { ax, ay } = carry.feed(at.x, -at.y, elapsed / 1000);
      glass.accelerated(ax * gain, ay * gain);
      if (!carry.still) carrying = true;
    }

    // Judged from the drawn box, which a transform does move: what matters here is what is seen.
    // A tile nobody can see needs no waves, and asking for a second rectangle to find that out
    // would cost more than the drawing does.
    const onScreen =
      box.bottom > 0 &&
      box.top < window.innerHeight &&
      box.right > 0 &&
      box.left < window.innerWidth;
    work.push({ glass, onScreen });
  }

  // Phase 2: write.
  const read = performance.now();
  let anyMoving = false;
  let moving = 0;
  for (const { glass, onScreen } of work) {
    /*
     * Real time for every glass, seen or not. A glass off screen used to be handed no time at all,
     * so one scrolled away mid-slosh never settled: it kept the loop running and was redrawn every
     * frame, unseen, for as long as the page was open. Now it steps until it sleeps, cheaply, and is
     * not painted until it is back.
     */
    if (glass.render(elapsed, onScreen)) {
      anyMoving = true;
      moving += 1;
    }
  }
  last.readMs = read - started;
  last.drawMs = performance.now() - read;
  last.glasses = work.length;
  last.moving = moving;
  last.carriersRead = carriersRead;
  styleReads += carriersRead;

  // A hand still carrying a glass somewhere keeps the loop alive: it is about to slosh.
  // Held for the bench, nothing is scheduled: `frameForBench` takes the next frame itself.
  last.awake = (anyMoving || touching || carrying) && entries.size > 0;
  if (last.awake) {
    if (!heldForBench) frame = requestAnimationFrame(tick);
  } else {
    frame = null;
    previous = 0;
  }
}

/** Start the loop if it is not already running. Safe to call on every disturbance. */
export function wake(): void {
  if (heldForBench || frame !== null || entries.size === 0) return;
  previous = 0;
  frame = requestAnimationFrame(tick);
}

export function join(glass: Glass): () => void {
  const entry: Entry = {
    glass,
    carry: glass.accelerated === undefined ? null : new Carry(),
  };
  entries.add(entry);
  byGlass.set(glass, entry);
  listen();
  wake();

  return () => {
    entries.delete(entry);
    byGlass.delete(glass);
    if (entries.size === 0) {
      unlisten();
      if (frame !== null) {
        cancelAnimationFrame(frame);
        frame = null;
        previous = 0;
      }
    }
  };
}

/**
 * For the tests: how many glasses the loop is carrying, whether it is running, whether it thinks a
 * pointer is down, and how many carriers' computed styles it has ever read.
 */
export function driverState(): {
  glasses: number;
  running: boolean;
  touching: boolean;
  styleReads: number;
} {
  return { glasses: entries.size, running: frame !== null, touching, styleReads };
}

/**
 * For the bench (`lab.html?board=1`): one frame of the loop, now, at a given timestamp, and what it
 * cost. Headless Chrome's clock does not advance inside animation frames under a virtual-time
 * budget, so the bench drives the real loop synchronously instead and times it itself.
 */
export function frameForBench(now: number): {
  readMs: number;
  drawMs: number;
  glasses: number;
  moving: number;
  carriersRead: number;
  /** Whether the loop would have asked for another frame: false is the board going to sleep. */
  awake: boolean;
} {
  if (frame !== null) cancelAnimationFrame(frame);
  frame = null;
  inBenchFrame = true;
  tick(now);
  inBenchFrame = false;
  return { ...last };
}

let inBenchFrame = false;

/**
 * For the bench: hold the loop, so that only `frameForBench` advances it and a frame can be frozen
 * for a screenshot of the real board. Released, the loop is woken as usual.
 */
export function holdForBench(held: boolean): void {
  heldForBench = held;
  if (held && frame !== null) {
    cancelAnimationFrame(frame);
    frame = null;
  }
  if (!held) wake();
}
