import { useEffect, useState, type ReactNode } from 'react';
import { tokenMs, type Arrange } from '../lib/useArrange';
import type { GoalSize, GoalSummary } from '../types/api';
import { GoalTile } from './GoalTile';
import './GoalCanvas.css';

export interface GoalCanvasProps {
  /** Rendered in the order given. The canvas is unsorted on purpose — size is the only ranking. */
  goals: readonly GoalSummary[];
  /** Per-goal copy the API cannot supply, keyed by goal id. */
  notes?: Readonly<Record<string, string>>;
  /** Omit to render the canvas as a plain, non-interactive board. */
  onSelectGoal?: (goal: GoalSummary) => void;
  /** The tile's own control: a tick for a habit, "log a value" for a measured goal. */
  actionFor?: (goal: GoalSummary) => ReactNode;
  /** Goals on their way out. The tile settles away; the caller unmounts it after 320ms. */
  leaving?: ReadonlySet<string>;
  /** Present, the board can be rearranged — by keyboard, mouse or finger. */
  arrange?: Arrange;
}

/**
 * Hooks for the cell at each size. The shelf grid places every size in one column — size is how big
 * the glass is, and that is GoalTile's business — so nothing in GoalCanvas.css reads these today.
 */
const CELL_CLASS: Record<GoalSize, string> = {
  small: 'goal-canvas__cell--sm',
  medium: 'goal-canvas__cell--md',
  large: 'goal-canvas__cell--lg',
};

const ARRANGE_HINT_ID = 'goal-canvas-arrange-hint';

/*
 * THE ENTRANCE PLAYS ONCE PER BOARD.
 *
 * Every tile settles in (`pt-settle`, GoalTile.css), one after another. A browser restarts a CSS
 * animation whenever its element is put back into the document, and a reorder — keyboard or pointer,
 * or a refused batch putting the board back — makes React move tiles' nodes. So a carried glass, or a
 * neighbour stepping aside, went invisible the moment it crossed a slot and faded back in.
 *
 * The board is therefore marked `data-entered` once its entrance has had its chance, and GoalTile.css
 * turns the entrance off inside a board so marked. Two things mark it, whichever comes first:
 *
 *   - THE WINDOW: the last staggered tile's start (the stagger is capped at 8 steps of 40ms, mirrored
 *     here from GoalTile.css) plus one `--mo-slow`, counted from when the board first has tiles. A
 *     timer rather than `animationend`, because a timer also fires for a reader with reduced motion,
 *     in a background tab and in jsdom, where an animation may never report ending.
 *   - ANY PICK-UP, by keyboard or pointer: committed in the same render as the first reorder can be,
 *     so no tile is ever moved on a board that would replay it.
 *
 * Nothing else moves a tile's node: a tick, an undo or a measurement replaces a goal in place, a goal
 * leaving for "My full glasses" is removed without moving its neighbours, and a new goal is appended.
 * A tile on its way out keeps its own animation (the rule excludes `--leaving`), and a tile anywhere
 * but a board — the goal detail panel — keeps its entrance.
 */
const ENTRANCE_STAGGER_STEPS = 8;
const ENTRANCE_STAGGER_MS = 40;
const ENTRANCE_FALLBACK_MS = 320;
/*
 * THE CARRIER. On a board that can be rearranged, each cell holds its tile inside one more element,
 * `.goal-canvas__carrier[data-carrier]`, and that element's transform is the drag: `useArrange`
 * writes `translate(x, y)` onto it while a pointer carries the glass, and slides it — and its
 * neighbours' — into place with the Web Animations API. The cell itself never moves; its box is the
 * slot. `data-drag` on the carrier is `following` or `landing` while that is happening.
 *
 * It has no `style` prop and must not be given one: React would write over the transform. Decoration
 * belongs on the tile inside it, because the water reads the carrier's transform as the glass moving.
 * A board that cannot be rearranged (the shelf of full glasses) has no carrier at all.
 */

/**
 * The board of glasses: deliberately unsorted, with the owner's own sense of importance as the
 * only thing that changes a tile's size.
 */
export function GoalCanvas({
  goals,
  notes,
  onSelectGoal,
  actionFor,
  leaving,
  arrange,
}: GoalCanvasProps) {
  const [entered, setEntered] = useState(false);
  const occupied = goals.length > 0;

  useEffect(() => {
    if (!occupied) return;
    const lastTileSettled =
      ENTRANCE_STAGGER_STEPS * ENTRANCE_STAGGER_MS +
      tokenMs(document.documentElement, '--mo-slow', ENTRANCE_FALLBACK_MS);
    const timer = setTimeout(() => {
      setEntered(true);
    }, lastTileSettled);
    return () => {
      clearTimeout(timer);
    };
  }, [occupied]);

  // A pick-up latches it, in this same render, before anything has had the chance to move — and it
  // stays latched after the drop: taking it off again would restart every tile's entrance at once.
  if (!entered && arrange !== undefined && arrange.heldId !== null) setEntered(true);

  return (
    <>
      {arrange !== undefined && (
        <p className="goal-canvas__hint" id={ARRANGE_HINT_ID}>
          Hold a glass, then drag it anywhere. Or pick one up with Space: arrows move it, + and −
          resize it, Space sets it down, Escape puts it back.
        </p>
      )}

      <ul
        className="goal-canvas"
        role="list"
        ref={arrange?.registerBoard}
        data-entered={entered ? '' : undefined}
      >
        {goals.map((goal, index) => {
          const held = arrange?.heldId === goal.id;
          const classes = ['goal-canvas__cell', CELL_CLASS[goal.size]];
          if (held) classes.push('goal-canvas__cell--held');

          const tile = (
            <GoalTile
              goal={goal}
              index={index}
              note={notes?.[goal.id]}
              onSelect={onSelectGoal}
              action={
                actionFor === undefined && arrange === undefined ? undefined : (
                  <>
                    {actionFor?.(goal)}
                    {arrange !== undefined && (
                      <button
                        className="goal-tile__action goal-tile__grip"
                        type="button"
                        aria-describedby={ARRANGE_HINT_ID}
                        {...arrange.handleProps(goal, index)}
                      >
                        <span aria-hidden="true">⠿</span>
                      </button>
                    )}
                  </>
                )
              }
              leaving={leaving?.has(goal.id)}
            />
          );

          return (
            <li
              key={goal.id}
              className={classes.join(' ')}
              ref={arrange?.registerCell(goal.id)}
              aria-label={held ? `${goal.title}, being moved` : undefined}
            >
              {arrange === undefined ? (
                tile
              ) : (
                <div
                  className="goal-canvas__carrier"
                  data-carrier=""
                  {...arrange.carrierProps?.(goal)}
                >
                  {tile}
                </div>
              )}
            </li>
          );
        })}
      </ul>

      {arrange !== undefined && (
        <p className="goal-canvas__live" role="status" aria-live="polite">
          {arrange.message}
        </p>
      )}
    </>
  );
}
