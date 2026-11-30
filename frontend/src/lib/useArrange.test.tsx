/*
 * The pointer drag, driven the way a hand drives it.
 *
 * jsdom has no layout, so every cell is given one: three glasses to a shelf, 200 x 300 each, worked
 * out from the cell's place in the list at the moment it is measured. That is what a grid does, and
 * it means a reorder moves a cell's box exactly as it would in a browser — which is the thing the
 * carried glass has to compensate for.
 *
 * The board behind the canvas is the real one (`useGoalBoard`), talking to a stubbed API, so "one
 * PATCH per gesture" is counted as requests and not as calls to a mock.
 */

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useEffect } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GoalCanvas } from '../components/GoalCanvas';
import { goalsPayload, jsonResponse, stubFetch, type ApiStub } from '../test/fixtures';
import type { GoalSummary } from '../types/api';
import type { AuthorizedCall } from './sessionContext';
import { useArrange } from './useArrange';
import { useGoalBoard } from './useGoalBoard';

const call: AuthorizedCall = (run) => run({ accessToken: 'test-token' });

const COLUMNS = 3;
const WIDTH = 200;
const HEIGHT = 300;

/** How far the page has scrolled: every box on it is drawn this much higher. */
let scrolled = 0;

function rect(left: number, top: number, width: number, height: number): DOMRect {
  return {
    x: left,
    y: top,
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
    toJSON: () => ({}),
  };
}

/** The i-th slot on the shelves, where a grid would put it. */
function slot(index: number): DOMRect {
  return rect(
    (index % COLUMNS) * WIDTH,
    Math.floor(index / COLUMNS) * HEIGHT - scrolled,
    WIDTH,
    HEIGHT,
  );
}

const HELD = 'goal-canvas__cell--held';
const RUN = 'Run three times a week';
const START = [
  RUN,
  'Morning pages',
  'Save for a new bike',
  'Finish the Spanish course',
  'See friends more often',
];

function Board({ onOpen }: { onOpen: (goal: GoalSummary) => void }) {
  const board = useGoalBoard(call);
  const { reset } = board;
  useEffect(() => {
    reset(goalsPayload().goals);
  }, [reset]);

  const arrange = useArrange({
    goals: board.goals,
    applyLocal: board.applyLocalLayout,
    commit: board.commitLayout,
  });

  return (
    <GoalCanvas
      goals={board.goals}
      arrange={arrange}
      onSelectGoal={onOpen}
      actionFor={(goal) => (
        <button type="button" className="goal-tile__action" aria-label={`Tick ${goal.title}`}>
          ✓
        </button>
      )}
    />
  );
}

/** The titles on the board, in the order the cells are in the document. */
function order(): (string | null)[] {
  return Array.from(document.querySelectorAll('[data-tile-open]'), (button) =>
    button.getAttribute('aria-label'),
  );
}

function glass(title: string) {
  const open = screen.getByRole('button', { name: title });
  const carrier = open.closest<HTMLElement>('[data-carrier]');
  const cell = open.closest('li');
  if (carrier === null || cell === null) throw new Error(`${title} has no carrier or no cell`);
  return { open, carrier, cell };
}

let pointers = 0;

/** One pointer: a mouse or a finger, with the ids and buttons a browser would give it. */
function pointer(pointerType: 'mouse' | 'touch') {
  pointers += 1;
  const base = { pointerId: pointers, pointerType, isPrimary: true };
  return {
    down(target: Element, clientX: number, clientY: number) {
      fireEvent.pointerDown(target, { ...base, button: 0, buttons: 1, clientX, clientY });
    },
    move(clientX: number, clientY: number) {
      fireEvent.pointerMove(document.body, { ...base, buttons: 1, clientX, clientY });
    },
    up(clientX: number, clientY: number) {
      fireEvent.pointerUp(document.body, { ...base, button: 0, buttons: 0, clientX, clientY });
    },
    cancel() {
      fireEvent.pointerCancel(document.body, base);
    },
  };
}

function layoutWrites(stub: ApiStub) {
  return stub.writes().filter((request) => request.path === '/api/goals/layout');
}

/** An API that accepts every layout batch, answering with each tile where it was sent. */
function acceptLayout(): ApiStub {
  const board = new Map(goalsPayload().goals.map((goal) => [goal.id, goal]));
  return stubFetch({
    write: (request) => {
      if (request.path !== '/api/goals/layout') return undefined;
      const body = request.body as { tiles: { id: string; sortOrder?: number }[] };
      return jsonResponse({
        tiles: body.tiles.map((tile) => ({
          id: tile.id,
          sortOrder: tile.sortOrder ?? board.get(tile.id)?.sortOrder ?? 0,
          size: board.get(tile.id)?.size ?? 'medium',
        })),
      });
    },
  });
}

describe('useArrange — dragging with a pointer', () => {
  let onOpen: ReturnType<typeof vi.fn<(goal: GoalSummary) => void>>;

  beforeEach(() => {
    scrolled = 0;
    onOpen = vi.fn<(goal: GoalSummary) => void>();
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: Element,
    ) {
      // A cell is its slot; anything inside one (the carrier, before any transform) is drawn there.
      const cell = this.closest('.goal-canvas__cell');
      if (cell === null) return rect(0, 0, 0, 0);
      return slot(Array.from(cell.parentElement?.children ?? []).indexOf(cell));
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('still opens the goal on a press that does not travel', () => {
    const stub = stubFetch();
    render(<Board onOpen={onOpen} />);
    const { open, carrier, cell } = glass(RUN);

    const mouse = pointer('mouse');
    mouse.down(open, 100, 150);
    mouse.move(103, 152);
    mouse.up(103, 152);
    fireEvent.click(open);

    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(onOpen.mock.calls[0]?.[0].id).toBe('goal-run');
    expect(cell).not.toHaveClass(HELD);
    expect(carrier.style.transform).toBe('');
    expect(layoutWrites(stub)).toHaveLength(0);
  });

  it('picks the glass up past the threshold, and carries it exactly as far as the pointer went', () => {
    stubFetch();
    render(<Board onOpen={onOpen} />);
    const { open, carrier, cell } = glass(RUN);

    const mouse = pointer('mouse');
    mouse.down(open, 100, 150);
    mouse.move(104, 150);
    // Four pixels is a hand that is not quite still, not a drag.
    expect(cell).not.toHaveClass(HELD);
    expect(carrier.style.transform).toBe('');

    mouse.move(130, 190);
    expect(cell).toHaveClass(HELD);
    expect(carrier).toHaveAttribute('data-drag', 'following');
    expect(carrier.style.transform).toBe('translate(30px, 40px)');
    // Nothing reflowed: it is still in its own slot, only drawn somewhere else.
    expect(order()).toEqual(START);
  });

  it('never opens the goal it just carried, and the next real click does', () => {
    const stub = stubFetch();
    render(<Board onOpen={onOpen} />);
    const { open, carrier } = glass(RUN);

    const mouse = pointer('mouse');
    mouse.down(open, 100, 150);
    mouse.move(130, 190);
    mouse.up(130, 190);
    // A browser fires a click on the glass the mouse was released over: the one it was carrying.
    fireEvent.click(open);

    expect(onOpen).not.toHaveBeenCalled();
    expect(carrier.style.transform).toBe('');
    expect(carrier).not.toHaveAttribute('data-drag');
    expect(screen.getByText('Left where it was.')).toBeInTheDocument();
    expect(layoutWrites(stub)).toHaveLength(0);

    const again = pointer('mouse');
    again.down(open, 100, 150);
    again.up(100, 150);
    fireEvent.click(open);
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it('lands in the slot nearest the glass, moves the others aside, and keeps it under the pointer', () => {
    stubFetch();
    render(<Board onOpen={onOpen} />);
    const { open, carrier } = glass(RUN);

    const mouse = pointer('mouse');
    mouse.down(open, 100, 150);
    mouse.move(290, 160);

    // Nearest slot 1: the glass takes it, and Morning pages steps back into slot 0.
    expect(order()).toEqual([
      'Morning pages',
      RUN,
      'Save for a new bike',
      'Finish the Spanish course',
      'See friends more often',
    ]);
    // Its cell moved 200px right under it, so its transform gave those 200px back.
    expect(carrier.style.transform).toBe('translate(-10px, 10px)');
    expect(screen.getByText(`${RUN}, position 2 of 5, large.`)).toBeInTheDocument();

    // Down a shelf: nearest the last slot.
    mouse.move(480, 440);
    expect(order()).toEqual([
      'Morning pages',
      'Save for a new bike',
      'Finish the Spanish course',
      'See friends more often',
      RUN,
    ]);
    expect(carrier.style.transform).toBe('translate(180px, -10px)');
    expect(screen.getByText(`${RUN}, position 5 of 5, large.`)).toBeInTheDocument();
  });

  it('saves the whole gesture as one PATCH, however many slots it crossed', async () => {
    const stub = acceptLayout();
    render(<Board onOpen={onOpen} />);
    const { open } = glass(RUN);

    const mouse = pointer('mouse');
    mouse.down(open, 100, 150);
    mouse.move(290, 160);
    mouse.move(480, 440);
    mouse.move(500, 150);
    mouse.up(500, 150);

    await waitFor(() => {
      expect(screen.getByText('Saved where you put it.')).toBeInTheDocument();
    });
    expect(layoutWrites(stub)).toHaveLength(1);
    expect(layoutWrites(stub)[0]?.method).toBe('PATCH');

    // Three slots crossed; one batch, diffed against the board as it was: three tiles moved.
    const body = layoutWrites(stub)[0]?.body as { tiles: { id: string; sortOrder?: number }[] };
    expect(body.tiles).toEqual(
      expect.arrayContaining([
        { id: 'goal-pages', sortOrder: 10 },
        { id: 'goal-bike', sortOrder: 20 },
        { id: 'goal-run', sortOrder: 30 },
      ]),
    );
    expect(body.tiles).toHaveLength(3);
    expect(order()).toEqual([
      'Morning pages',
      'Save for a new bike',
      RUN,
      'Finish the Spanish course',
      'See friends more often',
    ]);
  });

  it('puts every glass back when the batch is refused', async () => {
    stubFetch({
      write: (request) =>
        request.path === '/api/goals/layout'
          ? jsonResponse({ error: 'not_found', reason: 'goal' }, 404)
          : undefined,
    });
    render(<Board onOpen={onOpen} />);
    const { open } = glass(RUN);

    const mouse = pointer('mouse');
    mouse.down(open, 100, 150);
    mouse.move(290, 160);
    mouse.up(290, 160);

    await waitFor(() => {
      expect(screen.getByText('Put back where it was — that did not save.')).toBeInTheDocument();
    });
    expect(order()).toEqual(START);
  });

  it('puts everything back on Escape, sends nothing, and opens nothing when the button comes up', () => {
    const stub = stubFetch();
    render(<Board onOpen={onOpen} />);
    const { open, carrier, cell } = glass(RUN);

    const mouse = pointer('mouse');
    mouse.down(open, 100, 150);
    mouse.move(290, 160);
    expect(order()[1]).toBe(RUN);

    fireEvent.keyDown(document.body, { key: 'Escape' });

    expect(order()).toEqual(START);
    expect(cell).not.toHaveClass(HELD);
    expect(carrier.style.transform).toBe('');
    expect(screen.getByText('Put back where it was.')).toBeInTheDocument();

    mouse.move(300, 170);
    mouse.up(300, 170);
    fireEvent.click(open);
    expect(order()).toEqual(START);
    expect(onOpen).not.toHaveBeenCalled();
    expect(layoutWrites(stub)).toHaveLength(0);
  });

  it('picks up at once from the grip under a finger, and puts it all back on pointercancel', () => {
    const stub = stubFetch();
    render(<Board onOpen={onOpen} />);
    const { carrier, cell } = glass(RUN);
    const grip = screen.getByRole('button', { name: `Rearrange ${RUN}` });

    const finger = pointer('touch');
    finger.down(grip, 150, 260);
    // No long press on the grip: it is `touch-action: none`, so it was never going to scroll.
    expect(cell).toHaveClass(HELD);

    finger.move(350, 260);
    expect(order()[1]).toBe(RUN);

    finger.cancel();
    expect(order()).toEqual(START);
    expect(cell).not.toHaveClass(HELD);
    expect(carrier.style.transform).toBe('');
    expect(layoutWrites(stub)).toHaveLength(0);
  });

  it('lets a quick swipe scroll the page, and picks the glass up after a finger rests on it', () => {
    vi.useFakeTimers();
    stubFetch();
    render(<Board onOpen={onOpen} />);
    const { open, carrier, cell } = glass(RUN);

    // A swipe: the finger is moving before the long press is up. Nothing is picked up, and the
    // board does not stand in the way of the scroll.
    const swipe = pointer('touch');
    swipe.down(open, 100, 150);
    swipe.move(100, 125);
    act(() => {
      vi.advanceTimersByTime(400);
    });
    expect(cell).not.toHaveClass(HELD);
    expect(fireEvent.touchMove(open)).toBe(true);
    swipe.cancel();

    // A rest: still for a quarter of a second, and then it is in the hand.
    const rest = pointer('touch');
    rest.down(open, 100, 150);
    act(() => {
      vi.advanceTimersByTime(249);
    });
    expect(cell).not.toHaveClass(HELD);
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(cell).toHaveClass(HELD);
    expect(carrier).toHaveAttribute('data-drag', 'following');

    // From here the finger moves the glass, not the page.
    expect(fireEvent.touchMove(open)).toBe(false);
    rest.move(130, 170);
    expect(carrier.style.transform).toBe('translate(30px, 20px)');
    rest.up(130, 170);
    expect(cell).not.toHaveClass(HELD);
  });

  it('leaves a press on one of the glass’s own controls alone', () => {
    stubFetch();
    render(<Board onOpen={onOpen} />);
    const { carrier, cell } = glass(RUN);

    const mouse = pointer('mouse');
    mouse.down(screen.getByRole('button', { name: `Tick ${RUN}` }), 100, 280);
    mouse.move(160, 300);
    mouse.up(160, 300);

    expect(cell).not.toHaveClass(HELD);
    expect(carrier.style.transform).toBe('');
  });

  it('scrolls the page under a glass carried to the bottom edge, and keeps the glass on the pointer', async () => {
    stubFetch();
    const scrollBy = vi.spyOn(window, 'scrollBy').mockImplementation((_x: number, y: number) => {
      scrolled += y;
    });
    render(<Board onOpen={onOpen} />);
    const { open, carrier, cell } = glass(RUN);

    const mouse = pointer('mouse');
    mouse.down(open, 100, 150);
    mouse.move(100, window.innerHeight - 20);

    await waitFor(() => {
      expect(scrolled).toBeGreaterThan(0);
    });
    // However far the page went, the glass is exactly under the pointer.
    const box = cell.getBoundingClientRect();
    expect(carrier.style.transform).toBe(
      `translate(${100 - 100 - box.left}px, ${window.innerHeight - 20 - 150 - box.top}px)`,
    );

    mouse.up(100, window.innerHeight - 20);
    const calls = scrollBy.mock.calls.length;
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(scrollBy.mock.calls.length).toBe(calls);
  });
});

describe('useArrange — the keyboard path', () => {
  beforeEach(() => {
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(() => rect(0, 0, 0, 0));
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('is unchanged: Space, arrows, Space — one PATCH, and nothing is carried', async () => {
    const stub = acceptLayout();
    render(<Board onOpen={() => undefined} />);
    const { carrier } = glass(RUN);
    const grip = screen.getByRole('button', { name: `Rearrange ${RUN}` });
    grip.focus();

    fireEvent.keyDown(grip, { key: ' ' });
    expect(
      screen.getByText(
        `${RUN}, position 1 of 5, large. Arrow keys move it, plus and minus resize it, Space sets it down, Escape puts it back.`,
      ),
    ).toBeInTheDocument();
    fireEvent.keyDown(screen.getByRole('button', { name: `Moving ${RUN}` }), { key: 'ArrowRight' });
    fireEvent.keyDown(screen.getByRole('button', { name: `Moving ${RUN}` }), { key: 'ArrowRight' });
    expect(order()[2]).toBe(RUN);
    // The keyboard moves the layout and nothing else: no transform, no drag state.
    expect(carrier.style.transform).toBe('');
    expect(carrier).not.toHaveAttribute('data-drag');

    fireEvent.keyDown(screen.getByRole('button', { name: `Moving ${RUN}` }), { key: ' ' });
    await waitFor(() => {
      expect(screen.getByText('Saved where you put it.')).toBeInTheDocument();
    });
    expect(layoutWrites(stub)).toHaveLength(1);
  });
});
