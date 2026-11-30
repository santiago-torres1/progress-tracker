/*
 * The board's entrance plays once, and never again for that mounted board.
 *
 * A browser restarts a CSS animation whenever its element is put back into the document, and every
 * reorder makes React move tiles' nodes — so without this a carried glass blinked out and faded back
 * in each time it crossed a slot. jsdom runs no CSS animations and loads no stylesheets, so this
 * tests the two halves it can: when the board is marked `data-entered`, and which tiles the one rule
 * in GoalTile.css that acts on that mark actually reaches — its real selector, against real tiles.
 */

import { act, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { goalsPayload } from '../test/fixtures';
import { useArrange } from '../lib/useArrange';
import type { GoalSummary } from '../types/api';
import { GoalCanvas } from './GoalCanvas';
import { GoalTile } from './GoalTile';

/** The stagger's eight 40ms steps, then one --mo-slow (320ms when the token cannot be read). */
const ENTRANCE_WINDOW_MS = 8 * 40 + 320;

const RUN = 'Run three times a week';

function Board({ leaving }: { leaving?: ReadonlySet<string> }) {
  const [goals, setGoals] = useState<readonly GoalSummary[]>(goalsPayload().goals);
  const arrange = useArrange({ goals, applyLocal: setGoals, commit: () => Promise.resolve(true) });
  return (
    <GoalCanvas goals={goals} arrange={arrange} leaving={leaving} onSelectGoal={() => undefined} />
  );
}

function board(): HTMLElement {
  const list = document.querySelector<HTMLElement>('ul.goal-canvas');
  if (list === null) throw new Error('no board rendered');
  return list;
}

/*
 * GoalTile.css as text, read from disk.
 *
 * Not through `import … from './GoalTile.css?raw'`: Vitest hands a stylesheet over as an empty string
 * unless it has been told to process CSS, which this project's config does not do. Node runs these
 * tests, so `node:fs` is there — named through strings the app's own types (`vite/client` only) do
 * not have to resolve.
 */
const NODE_FS = ['node', 'fs'].join(':');
const NODE_URL = ['node', 'url'].join(':');

async function readTileCss(): Promise<string> {
  const fs = (await import(/* @vite-ignore */ NODE_FS)) as {
    readFileSync: (path: string, encoding: 'utf8') => string;
  };
  const url = (await import(/* @vite-ignore */ NODE_URL)) as {
    fileURLToPath: (href: string) => string;
  };
  // A sibling of this file, by its own `file:` URL. Not `new URL('./GoalTile.css', import.meta.url)`:
  // Vite rewrites that exact pattern into a dev-server asset URL, which `fs` cannot read.
  const sibling = import.meta.url.replace(/[^/]+$/, 'GoalTile.css');
  return fs.readFileSync(url.fileURLToPath(sibling), 'utf8');
}

/** The selector of the rule in GoalTile.css that turns the entrance off. */
function entranceOffIn(css: string): string {
  const uncommented = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const rule = /([^{}]+)\{\s*animation:\s*none;\s*\}/.exec(uncommented);
  const selector = rule?.[1]?.trim();
  if (selector === undefined) throw new Error('GoalTile.css has no rule turning the entrance off');
  return selector;
}

function tileOf(title: string): Element {
  const tile = screen.getByRole('button', { name: title }).closest('.goal-tile');
  if (tile === null) throw new Error(`${title} has no tile`);
  return tile;
}

describe('GoalCanvas — the entrance plays once', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('marks the board entered once the last staggered tile has had time to settle', () => {
    render(<Board />);

    act(() => {
      vi.advanceTimersByTime(ENTRANCE_WINDOW_MS - 1);
    });
    expect(board()).not.toHaveAttribute('data-entered');

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(board()).toHaveAttribute('data-entered');
  });

  it('marks it at once on a keyboard pick-up, and keeps it after the drop', () => {
    render(<Board />);
    const grip = screen.getByRole('button', { name: `Rearrange ${RUN}` });

    fireEvent.keyDown(grip, { key: ' ' });
    // Before the window: a pick-up is all it takes, so the first reorder cannot replay anything.
    expect(board()).toHaveAttribute('data-entered');

    const moving = screen.getByRole('button', { name: `Moving ${RUN}` });
    fireEvent.keyDown(moving, { key: 'ArrowRight' });
    fireEvent.keyDown(moving, { key: 'ArrowLeft' });
    fireEvent.keyDown(moving, { key: ' ' });
    // Taking the mark off again would restart every tile's entrance at once.
    expect(board()).toHaveAttribute('data-entered');
  });

  it('marks it at once on a pointer pick-up', () => {
    render(<Board />);
    const open = screen.getByRole('button', { name: RUN });
    const press = { pointerId: 7, pointerType: 'mouse', isPrimary: true, button: 0, buttons: 1 };

    fireEvent.pointerDown(open, { ...press, clientX: 10, clientY: 10 });
    expect(board()).not.toHaveAttribute('data-entered');

    fireEvent.pointerMove(document.body, { ...press, clientX: 40, clientY: 10 });
    expect(board()).toHaveAttribute('data-entered');

    fireEvent.pointerUp(document.body, { ...press, buttons: 0, clientX: 40, clientY: 10 });
    expect(board()).toHaveAttribute('data-entered');
  });
});

describe('GoalTile.css — the rule that turns the entrance off', () => {
  let entranceOff = '';

  beforeAll(async () => {
    entranceOff = entranceOffIn(await readTileCss());
  });

  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('reaches every tile on an entered board', () => {
    render(<Board />);
    act(() => {
      vi.advanceTimersByTime(ENTRANCE_WINDOW_MS);
    });

    const tiles = Array.from(board().querySelectorAll('.goal-tile'));
    expect(tiles).toHaveLength(goalsPayload().goals.length);
    expect(tiles.every((tile) => tile.matches(entranceOff))).toBe(true);
  });

  it('leaves a board that has not entered yet to play its entrance', () => {
    render(<Board />);
    expect(tileOf(RUN).matches(entranceOff)).toBe(false);
  });

  it('leaves a tile on its way out to play its own animation', () => {
    render(<Board leaving={new Set(['goal-run'])} />);
    act(() => {
      vi.advanceTimersByTime(ENTRANCE_WINDOW_MS);
    });

    expect(tileOf(RUN)).toHaveClass('goal-tile--leaving');
    expect(tileOf(RUN).matches(entranceOff)).toBe(false);
    expect(tileOf('Morning pages').matches(entranceOff)).toBe(true);
  });

  it('leaves a tile outside a board — the goal detail panel — its entrance', () => {
    const goal = goalsPayload().goals[0];
    if (goal === undefined) throw new Error('the fixture board is empty');
    render(<GoalTile goal={goal} onSelect={() => undefined} />);

    const tile = document.querySelector('.goal-tile');
    expect(tile).not.toBeNull();
    expect(tile?.matches(entranceOff)).toBe(false);
  });
});
