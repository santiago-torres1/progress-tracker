import { afterEach, describe, expect, it, vi } from 'vitest';
import { driverState, join, layoutCentre, translationIn, wake } from './driver';
import { CARRY_S } from './motion';

/** Runs the loop for a handful of frames, since jsdom's rAF is a timer. */
async function frames(count: number): Promise<void> {
  for (let i = 0; i < count; i += 1) {
    await new Promise((resolve) => {
      requestAnimationFrame(() => {
        resolve(null);
      });
    });
  }
}

function element(left = 0): HTMLElement {
  const node = document.createElement('div');
  node.getBoundingClientRect = () =>
    ({
      left,
      top: 0,
      right: left + 100,
      bottom: 100,
      width: 100,
      height: 100,
      x: left,
      y: 0,
    }) as DOMRect;
  document.body.appendChild(node);
  return node;
}

describe('the water driver', () => {
  afterEach(() => {
    document.body.replaceChildren();
  });

  it('carries a glass and lets it go', () => {
    const leave = join({ element: element(), render: () => false });
    expect(driverState().glasses).toBe(1);

    leave();
    expect(driverState().glasses).toBe(0);
  });

  /*
   * A board nobody is touching must cost nothing. If the loop kept requesting frames for still
   * water, a laptop would spin its fan over a page that is not moving.
   */
  it('stops asking for frames once every glass is still', async () => {
    const leave = join({ element: element(), render: () => false });
    await frames(3);

    expect(driverState().running).toBe(false);
    leave();
  });

  it('keeps going while something is still moving', async () => {
    const render = vi.fn(() => true);
    const leave = join({ element: element(), render });
    await frames(3);

    expect(render.mock.calls.length).toBeGreaterThan(1);
    expect(driverState().running).toBe(true);
    leave();
    await frames(1);
  });

  it('reports a glass moving, and says nothing when it did not', async () => {
    const layout = { left: 0 };
    const node = element(0);
    Object.defineProperty(node, 'offsetLeft', { get: () => layout.left });
    const accelerated = vi.fn();
    const leave = join({ element: node, render: () => true, accelerated });

    await frames(2);
    expect(accelerated.mock.calls.every(([ax, ay]) => ax === 0 && ay === 0)).toBe(true);

    layout.left = 24;
    await frames(2);

    expect(accelerated.mock.calls.some(([ax]) => (ax as number) > 0)).toBe(true);
    leave();
    await frames(1);
  });

  /*
   * The bug this exists to prevent, reported from the live app: "the water only works when logging
   * a value, and only for 30 seconds or so".
   *
   * Movement is detected by measuring, and measuring only happens inside this loop — so once the
   * loop stops over still water it has switched off the only sense it has, and no amount of
   * dragging will ever wake it. Everything else about the feature worked; it was simply asleep.
   */
  it('wakes when a pointer goes down, so a drag on still water is seen', async () => {
    const layout = { left: 0 };
    const node = element(0);
    Object.defineProperty(node, 'offsetLeft', { get: () => layout.left });
    const accelerated = vi.fn();
    const leave = join({ element: node, render: () => false, accelerated });

    await frames(3);
    expect(driverState().running).toBe(false);

    window.dispatchEvent(new Event('pointerdown'));
    expect(driverState().running).toBe(true);

    /*
     * The pause is the whole test. A finger goes down and rests for a moment before it moves, and
     * over still water those frames give the loop every reason to stop. Waking on `pointerdown`
     * alone is not enough — it has to KEEP running for as long as the pointer is down, because the
     * movement it exists to notice has not happened yet.
     */
    await frames(4);
    expect(driverState().running).toBe(true);

    layout.left = 18;
    await frames(2);

    expect(accelerated.mock.calls.some(([ax]) => (ax as number) > 0)).toBe(true);

    window.dispatchEvent(new Event('pointerup'));
    // The hand that carried the glass 18 px has to arrive before the loop may stop: about a second.
    for (let i = 0; i < 150 && driverState().running; i += 1) await frames(1);
    expect(driverState().running).toBe(false);

    leave();
  });

  it('can be woken again after everything went quiet', async () => {
    let moving = false;
    const leave = join({ element: element(), render: () => moving });
    await frames(3);
    expect(driverState().running).toBe(false);

    moving = true;
    wake();
    await frames(2);
    expect(driverState().running).toBe(true);

    moving = false;
    leave();
    await frames(2);
  });

  describe('acceleration, both axes', () => {
    /** An element whose LAYOUT position is ours to set, and whose drawn rect is set separately. */
    function placed(layout: { left: number; top: number }): HTMLElement {
      const node = element(0);
      Object.defineProperty(node, 'offsetLeft', { get: () => layout.left });
      Object.defineProperty(node, 'offsetTop', { get: () => layout.top });
      Object.defineProperty(node, 'offsetWidth', { get: () => 100 });
      Object.defineProperty(node, 'offsetHeight', { get: () => 150 });
      Object.defineProperty(node, 'offsetParent', { get: () => null });
      return node;
    }

    it('measures a move in both axes, y up, as a hand carrying the glass', async () => {
      const layout = { left: 0, top: 0 };
      const calls: [number, number][] = [];
      const leave = join({
        element: placed(layout),
        render: () => true,
        accelerated: (ax, ay) => calls.push([ax, ay]),
      });
      await frames(3);
      expect(calls.every(([ax, ay]) => ax === 0 && ay === 0)).toBe(true);

      // Reordered one cell to the right: the layout jumps, the hand sets off right.
      layout.left = 150;
      calls.length = 0;
      await frames(3);
      expect(Math.max(...calls.map(([ax]) => ax))).toBeGreaterThan(0);
      expect(calls.every(([, ay]) => Math.abs(ay) < 1e-9)).toBe(true);
      // Never harder than the hand's own limit: a jump D peaks at D / τ².
      expect(Math.max(...calls.map(([ax]) => Math.abs(ax)))).toBeLessThanOrEqual(
        (150 / CARRY_S ** 2) * 1.01,
      );

      // A row down: layout y grows downwards, so the water feels the glass accelerate DOWN.
      layout.top = 150;
      calls.length = 0;
      await frames(3);
      expect(Math.min(...calls.map(([, ay]) => ay))).toBeLessThan(0);
      leave();
      await frames(1);
    });

    /*
     * A picked-up tile is lifted by `translateY(-2px) scale(1.015)`, a hovered one by
     * `translateY(-2px)`, and the page scrolls. All of it moves the CLIENT rect and none of it is
     * the glass being moved, so none of it may reach the water.
     */
    it('ignores the lift, the hover, the press and the page scrolling', async () => {
      const layout = { left: 40, top: 300 };
      const node = placed(layout);
      const calls: [number, number][] = [];
      const leave = join({
        element: node,
        render: () => true,
        accelerated: (ax, ay) => calls.push([ax, ay]),
      });
      await frames(2);
      for (const [dy, scale] of [
        [-2, 1.015],
        [-2, 1],
        [0, 0.988],
        [-480, 1],
      ] as const) {
        node.getBoundingClientRect = () =>
          ({
            left: 40 - (scale - 1) * 50,
            top: 300 + dy - (scale - 1) * 75,
            right: 140 + (scale - 1) * 50,
            bottom: 450 + dy + (scale - 1) * 75,
            width: 100 * scale,
            height: 150 * scale,
            x: 40,
            y: 300 + dy,
          }) as DOMRect;
        await frames(2);
      }
      expect(calls.length).toBeGreaterThan(4);
      expect(calls.every(([ax, ay]) => ax === 0 && ay === 0)).toBe(true);
      leave();
      await frames(1);
    });

    it('keeps the loop running until the hand has arrived, then lets it stop', async () => {
      const layout = { left: 0, top: 0 };
      const leave = join({
        element: placed(layout),
        render: () => false,
        accelerated: () => undefined,
      });
      await frames(3);
      expect(driverState().running).toBe(false);

      layout.left = 150;
      // A key: the keyboard is the real way to rearrange, and it has to wake the loop.
      window.dispatchEvent(new Event('keydown'));
      await frames(4);
      expect(driverState().running).toBe(true);
      leave();
      await frames(1);
    });

    it('counts the border of each offset parent, so a cell becoming positioned is not a move', () => {
      const parent = document.createElement('div');
      Object.defineProperty(parent, 'offsetLeft', { get: () => 100 });
      Object.defineProperty(parent, 'offsetTop', { get: () => 50 });
      Object.defineProperty(parent, 'clientLeft', { get: () => 2 });
      Object.defineProperty(parent, 'clientTop', { get: () => 3 });
      Object.defineProperty(parent, 'offsetParent', { get: () => null });
      const child = document.createElement('div');
      Object.defineProperty(child, 'offsetLeft', { get: () => 10 });
      Object.defineProperty(child, 'offsetTop', { get: () => 20 });
      Object.defineProperty(child, 'offsetWidth', { get: () => 96 });
      Object.defineProperty(child, 'offsetHeight', { get: () => 150 });
      Object.defineProperty(child, 'offsetParent', { get: () => parent });
      expect(layoutCentre(child)).toEqual({ x: 10 + 2 + 100 + 48, y: 20 + 3 + 50 + 75 });
    });
  });
  /*
   * Round five: a pointer drag is a transform on the cell's CARRIER (`useArrange`), and the water
   * feels it. But a carrier is read through `getComputedStyle`, and a board of a hundred glasses
   * must not ask a hundred times a frame for transforms that are not there.
   */
  describe('carriers', () => {
    /** A glass at a fixed layout position, inside a carrier whose computed transform we set. */
    function carried(layout = { left: 40 }): {
      node: HTMLElement;
      carrier: HTMLElement;
      shift: { x: number; y: number };
      reads: () => number;
    } {
      const carrier = document.createElement('div');
      carrier.setAttribute('data-carrier', '');
      document.body.appendChild(carrier);
      const node = element(0);
      carrier.appendChild(node);
      Object.defineProperty(node, 'offsetLeft', { get: () => layout.left });
      for (const [key, value] of [
        ['offsetTop', 60],
        ['offsetWidth', 96],
        ['offsetHeight', 150],
      ] as const) {
        Object.defineProperty(node, key, { get: () => value });
      }
      Object.defineProperty(node, 'offsetParent', { get: () => null });
      const shift = { x: 0, y: 0 };
      let count = 0;
      const original = window.getComputedStyle.bind(window);
      vi.spyOn(window, 'getComputedStyle').mockImplementation((target, pseudo) => {
        if (target !== carrier) return original(target, pseudo);
        count += 1;
        return {
          transform: `matrix(1, 0, 0, 1, ${String(shift.x)}, ${String(shift.y)})`,
        } as CSSStyleDeclaration;
      });
      return { node, carrier, shift, reads: () => count };
    }

    afterEach(() => {
      vi.restoreAllMocks();
      Reflect.deleteProperty(document, 'getAnimations');
    });

    it('reads the translation off a computed transform, and nothing off none', () => {
      expect(translationIn('matrix(1, 0, 0, 1, 12.5, -3)')).toEqual({ x: 12.5, y: -3 });
      expect(translationIn('matrix3d(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 7, 8, 0, 1)')).toEqual({
        x: 7,
        y: 8,
      });
      expect(translationIn('none')).toEqual({ x: 0, y: 0 });
      expect(translationIn('')).toEqual({ x: 0, y: 0 });
    });

    it('feels a carrier following the pointer, in both axes', async () => {
      const { node, carrier, shift } = carried();
      const calls: [number, number][] = [];
      const leave = join({
        element: node,
        carrier,
        render: () => true,
        accelerated: (ax, ay) => calls.push([ax, ay]),
      });
      await frames(3);
      expect(calls.every(([ax, ay]) => ax === 0 && ay === 0)).toBe(true);

      // The pointer takes it right and down: an inline transform, as `useArrange` writes it.
      calls.length = 0;
      for (let i = 1; i <= 4; i += 1) {
        shift.x = 20 * i;
        shift.y = 10 * i;
        carrier.style.transform = `translate(${String(shift.x)}px, ${String(shift.y)}px)`;
        await frames(1);
      }
      expect(Math.max(...calls.map(([ax]) => ax))).toBeGreaterThan(0);
      // Layout y points down and the water's y points up: carried down, it feels the glass go down.
      expect(Math.min(...calls.map(([, ay]) => ay))).toBeLessThan(0);
      leave();
      await frames(1);
    });

    /*
     * The board reorders under a carried glass, and `useArrange` moves the carrier's transform the
     * other way by exactly as much, so it stays under the pointer. Layout plus transform never
     * moved: the water must not feel the reorder as a throw.
     */
    it('does not feel a reorder that the carrier absorbs', async () => {
      const layout = { left: 40 };
      const { node, carrier, shift } = carried(layout);
      const calls: [number, number][] = [];
      shift.x = 30;
      carrier.style.transform = 'translate(30px, 0px)';
      const leave = join({
        element: node,
        carrier,
        render: () => true,
        accelerated: (ax, ay) => calls.push([ax, ay]),
      });
      await frames(3);
      calls.length = 0;
      layout.left = 40 + 179;
      shift.x = 30 - 179;
      carrier.style.transform = `translate(${String(shift.x)}px, 0px)`;
      await frames(4);
      expect(calls.every(([ax, ay]) => Math.abs(ax) < 1e-6 && Math.abs(ay) < 1e-6)).toBe(true);
      leave();
      await frames(1);
    });

    it('feels a slide while it runs, from the animation alone', async () => {
      const { node, carrier, shift, reads } = carried();
      const running: { effect: { target: Element } }[] = [];
      Object.defineProperty(document, 'getAnimations', {
        configurable: true,
        value: () => running,
      });
      const calls: number[] = [];
      const leave = join({
        element: node,
        carrier,
        render: () => true,
        accelerated: (ax) => calls.push(ax),
      });
      await frames(3);
      expect(reads()).toBe(0);

      // FLIP: the layout has already moved; the animation starts where the glass was drawn.
      running.push({ effect: { target: carrier } });
      for (const x of [-120, -60, -20, 0]) {
        shift.x = x;
        await frames(1);
      }
      expect(reads()).toBeGreaterThan(0);
      expect(calls.some((ax) => ax > 0)).toBe(true);

      // Finished: no animation, no inline transform, and it is not read again.
      running.length = 0;
      const after = reads();
      await frames(3);
      expect(reads()).toBe(after);
      leave();
      await frames(1);
    });

    it('never reads a carrier that is not moving, however long the loop runs', async () => {
      const { node, carrier, reads } = carried();
      Object.defineProperty(document, 'getAnimations', { configurable: true, value: () => [] });
      const before = driverState().styleReads;
      // Something on the board keeps the loop running: a pour, say.
      const leave = join({ element: node, carrier, render: () => true, accelerated: () => 0 });
      await frames(8);
      expect(driverState().running).toBe(true);
      expect(reads()).toBe(0);
      expect(driverState().styleReads).toBe(before);
      leave();
      await frames(1);
    });

    it('keeps the loop running while a carrier moves, and lets it sleep once it has stopped', async () => {
      const { node, carrier, shift } = carried();
      const leave = join({ element: node, carrier, render: () => false, accelerated: () => 0 });
      await frames(3);
      expect(driverState().running).toBe(false);

      // Picked up: the press wakes the loop, and the drag is on the carrier.
      window.dispatchEvent(new Event('pointerdown'));
      shift.x = 50;
      carrier.style.transform = 'translate(50px, 0px)';
      window.dispatchEvent(new Event('pointerup'));
      await frames(6);
      // The pointer is up, the water is still, but the carrier is still carried: running.
      expect(driverState().running).toBe(true);

      shift.x = 0;
      carrier.style.transform = '';
      for (let i = 0; i < 150 && driverState().running; i += 1) await frames(1);
      expect(driverState().running).toBe(false);
      leave();
    });
  });

  describe('pressing', () => {
    it('wakes on a pointer moving with a button down, though it never heard the press', async () => {
      const leave = join({ element: element(), render: () => false });
      await frames(3);
      expect(driverState().running).toBe(false);

      window.dispatchEvent(new MouseEvent('pointermove', { buttons: 1 }));
      expect(driverState()).toMatchObject({ running: true, touching: true });

      // Moving with every button up: it was let go somewhere that did not say so.
      window.dispatchEvent(new MouseEvent('pointermove', { buttons: 0 }));
      expect(driverState().touching).toBe(false);
      await frames(3);
      expect(driverState().running).toBe(false);
      leave();
    });

    it('lets go of a press when the window loses focus, so the loop can sleep', async () => {
      const leave = join({ element: element(), render: () => false });
      window.dispatchEvent(new Event('pointerdown'));
      await frames(3);
      expect(driverState().running).toBe(true);

      window.dispatchEvent(new Event('blur'));
      expect(driverState().touching).toBe(false);
      await frames(3);
      expect(driverState().running).toBe(false);
      leave();
    });
  });
});
