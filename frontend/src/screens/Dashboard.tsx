/*
 * The dashboard: the board of glasses, and everything a person can do to it.
 *
 * It owns the reads, the board state and which panel is open; it owns no presentation and no
 * arithmetic. Every progress figure on screen came out of `goal_dashboard` — either from the
 * initial GET or from the recomputed goal a write returned — and nothing here recalculates one.
 *
 * "Today" is today in the PROFILE'S time zone, not the browser's. The backend resolves a
 * completion against the profile, so a UI working from the browser would disagree with it for
 * anybody whose two zones differ, and would do so worst in the evening, which is when people tick
 * things off.
 */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AreaKey } from '../components/AreaKey';
import { EmptyState } from '../components/EmptyState';
import { GoalAction } from '../components/GoalAction';
import { GoalCanvas } from '../components/GoalCanvas';
import { GoalComposer } from '../components/GoalComposer';
import { GoalDetail } from '../components/GoalDetail';
import { LogValueForm } from '../components/LogValueForm';
import { TodayStrip } from '../components/TodayStrip';
import {
  createGoal,
  createRecurrence,
  deleteOccurrence,
  deleteRecurrence,
  fetchAreas,
  fetchCalendar,
  fetchGoalTemplates,
  fetchGoals,
  fetchRecurrences,
  replaceRecurrence,
  type ApiResult,
} from '../lib/api';
import { areasInUse } from '../lib/areas';
import {
  arrivalNote,
  dashboardHeadline,
  expiryNote,
  failureCopy,
  occurrenceSummary,
  type StatusCopy,
} from '../lib/copy';
import { addDays, isoDateIn, toIsoDate } from '../lib/dates';
import { stillToCome } from '../lib/entries';
import { useSearchParams } from 'react-router-dom';
import { useAppSession } from '../lib/sessionContext';
import { useApiResource } from '../lib/useApiResource';
import { useArrange } from '../lib/useArrange';
import { useGoalBoard } from '../lib/useGoalBoard';
import type { RecurrencesResponse } from '../types/api';
import { StatusNote } from './StatusNote';
import type { CalendarEntry, CreateGoalRequest, GoalSummary, RecurrenceInput } from '../types/api';
import './Dashboard.css';

export interface DashboardProps {
  /** The app's clock: an instant. Which day that is depends on the profile's zone. */
  now: Date;
  /** Opens "My full glasses" — the shelf of finished goals. */
  onOpenArchive: () => void;
}

const SECTION_LABEL = 'Your goals';

/** How far either side of today the detail panel's history reaches. One request covers both. */
const HISTORY_DAYS = 30;

type Overlay =
  | { kind: 'none' }
  | { kind: 'compose' }
  | { kind: 'detail'; goalId: string }
  | { kind: 'log'; goalId: string };

const NO_ENTRIES: readonly CalendarEntry[] = [];

/**
 * A goal that has just been made, on its way to the board.
 *
 * An object rather than an id, so that making the same goal twice is two arrivals: the board greets
 * each one once (see `greeted`), by identity.
 */
interface Arrival {
  goalId: string;
  /** What the board's status line says about it. */
  note: string;
}

/**
 * How long a new glass's cell carries `data-arrived`, ms: long enough for design to greet it with
 * something, short enough that it is gone before anybody could mistake it for a state.
 */
const ARRIVAL_MARK_MS = 2000;

/*
 * Where the new glass is, in the canvas the board renders. These are GoalCanvas's cell and GoalTile's
 * open target, by their own class names: the board has no other handle on them, and the open target
 * is what a person would press next — focus goes there.
 */
const CELL_SELECTOR = '.goal-canvas__cell';
const OPEN_SELECTOR = '.goal-tile__open';

/** Widened because the DOM types say `matchMedia` is always there, and in jsdom it is not. */
function lessMotion(): boolean {
  const ask = (globalThis as { matchMedia?: (query: string) => MediaQueryList }).matchMedia;
  return ask?.('(prefers-reduced-motion: reduce)').matches === true;
}

/** Scrolls an element in only if it is not already in view; jsdom has no `scrollIntoView`. */
function bringIntoView(element: HTMLElement): void {
  if (!('scrollIntoView' in element)) return;
  element.scrollIntoView({
    block: 'nearest',
    inline: 'nearest',
    behavior: lessMotion() ? 'auto' : 'smooth',
  });
}

export function Dashboard({ now, onOpenArchive }: DashboardProps) {
  const { call, profile } = useAppSession();
  const todayIso = isoDateIn(now, profile.timeZone);

  const board = useGoalBoard(call);
  /*
   * `/?goal=<id>` opens that goal, which is how an entry on the calendar gets you here.
   *
   * Read once, as this screen's opening state, rather than applied from an effect afterwards: an
   * effect that sets state during mount is a second render nobody needed, and React says so.
   * Arriving from the calendar mounts this screen fresh, so once is exactly right.
   */
  const [params, setParams] = useSearchParams();
  const requested = params.get('goal');
  const [overlay, setOverlay] = useState<Overlay>(() =>
    requested === null ? { kind: 'none' } : { kind: 'detail', goalId: requested },
  );
  const [composerNotice, setComposerNotice] = useState<StatusCopy | null>(null);
  const [recurrenceMessage, setRecurrenceMessage] = useState<string | null>(null);
  const [composing, setComposing] = useState(false);
  const [arrival, setArrival] = useState<Arrival | null>(null);

  const sectionRef = useRef<HTMLElement>(null);
  const addRef = useRef<HTMLButtonElement>(null);
  /** The last arrival the board has greeted, so it is greeted once however often the board renders. */
  const greeted = useRef<Arrival | null>(null);
  /** The cell currently marked `data-arrived`, and the timer that unmarks it. */
  const arrivalMark = useRef<{ cell: HTMLElement; timer: ReturnType<typeof setTimeout> } | null>(
    null,
  );

  const from = toIsoDate(addDays(now, -HISTORY_DAYS));
  const to = toIsoDate(addDays(now, HISTORY_DAYS));

  const loadGoals = useCallback(
    (signal: AbortSignal) => call((o) => fetchGoals(o), signal),
    [call],
  );
  const loadAreas = useCallback(
    (signal: AbortSignal) => call((o) => fetchAreas(o), signal),
    [call],
  );
  const loadWindow = useCallback(
    (signal: AbortSignal) => call((o) => fetchCalendar(from, to, o), signal),
    [call, from, to],
  );
  const loadTemplates = useCallback(
    (signal: AbortSignal) => call((o) => fetchGoalTemplates(o), signal),
    [call],
  );

  const goals = useApiResource(loadGoals);
  const areas = useApiResource(loadAreas);
  const timeline = useApiResource(loadWindow);
  const templates = useApiResource(loadTemplates);

  const goalsState = goals.state;
  const { reset } = board;

  // The read fills the board once; from then on the board is changed by the writes' own responses.
  useEffect(() => {
    if (goalsState.kind === 'ok') reset(goalsState.data.goals);
  }, [goalsState, reset]);

  const entries = timeline.state.kind === 'ok' ? timeline.state.data.entries : NO_ENTRIES;

  const arrange = useArrange({
    goals: board.goals,
    applyLocal: board.applyLocalLayout,
    commit: board.commitLayout,
  });

  const openGoal = board.goals.find(
    (goal) => overlay.kind !== 'none' && 'goalId' in overlay && goal.id === overlay.goalId,
  );

  const goalEntries = useMemo(
    () => (openGoal === undefined ? [] : entries.filter((entry) => entry.goal?.id === openGoal.id)),
    [entries, openGoal],
  );

  const openGoalId = openGoal?.id ?? null;

  // The goal's own rules, rather than whichever occurrence happened to fall inside the window the
  // board fetched: a rule whose occurrences all sit outside it would otherwise look like no rule at
  // all, and the editor would quietly offer to create a second one. Asks for nothing while no goal
  // is open.
  const loadRecurrences = useCallback(
    (signal: AbortSignal): Promise<ApiResult<RecurrencesResponse>> =>
      openGoalId === null
        ? Promise.resolve({ kind: 'ok', data: { recurrences: [] } })
        : call((o) => fetchRecurrences(openGoalId, o), signal),
    [call, openGoalId],
  );
  const recurrences = useApiResource(loadRecurrences);

  /*
   * The rule this editor has just written, straight from the response that wrote it.
   *
   * It outranks the read for one release-shaped reason: the read is not refetched the instant a
   * write lands, so for a moment after saving, `recurrences` still says this goal has no rule —
   * and a second save therefore CREATED a second rule instead of replacing the first. Do that
   * twice and the goal has three rules generating three sets of calendar entries, of which the
   * interface can only ever address one. The others are permanent.
   *
   * The write knows the id. Taking it from there is the same principle as a tile refilling from
   * its own write's response rather than refetching the board.
   */
  const [savedRecurrence, setSavedRecurrence] = useState<{ goalId: string; id: string } | null>(
    null,
  );

  // While that read is in flight, the old scan is still the best guess available; once it lands it
  // is authoritative, including when it says there is no rule.
  const scannedRecurrenceId =
    goalEntries.find((entry) => entry.recurrenceId !== null)?.recurrenceId ?? null;
  const readRecurrenceId =
    recurrences.state.kind === 'ok'
      ? (recurrences.state.data.recurrences[0]?.id ?? null)
      : scannedRecurrenceId;
  // Scoped to the goal it was written for. An id remembered from the last goal, applied to the
  // next one somebody opens, would send a PUT for one goal's rule from inside another's editor.
  const existingRecurrenceId =
    savedRecurrence !== null && savedRecurrence.goalId === openGoalId
      ? savedRecurrence.id
      : readRecurrenceId;

  /*
   * The parameter is now spent: it opened the panel at first render (see `overlay` above), and
   * leaving it in the URL would reopen that panel on every reload, back button and shared link.
   * Only the address bar is touched here — no React state — which is what an effect is for.
   */
  useEffect(() => {
    if (requested === null) return;
    setParams(
      (current) => {
        const next = new URLSearchParams(current);
        next.delete('goal');
        return next;
      },
      { replace: true },
    );
  }, [requested, setParams]);

  /*
   * A new goal lands on the board, with the others — not in its own edit panel, which read as being
   * handed more work at the moment of having made something.
   *
   * The composer has just been swapped for the board, and the control that had focus went with it,
   * so this brings the new glass into view (scrolled only if it is off screen), puts focus on its open
   * target, and marks its cell `data-arrived` for a moment for design to greet. A layout effect, so
   * focus moves before the board is painted and never rests on <body> in between.
   */
  useLayoutEffect(() => {
    if (arrival === null || greeted.current === arrival || overlay.kind !== 'none') return;
    const section = sectionRef.current;
    if (section === null) return;
    greeted.current = arrival;

    const index = board.goals.findIndex((goal) => goal.id === arrival.goalId);
    const cell =
      index < 0 ? undefined : section.querySelectorAll<HTMLElement>(CELL_SELECTOR)[index];
    if (cell !== undefined) {
      bringIntoView(cell);

      const previous = arrivalMark.current;
      if (previous !== null) {
        clearTimeout(previous.timer);
        previous.cell.removeAttribute('data-arrived');
      }
      cell.setAttribute('data-arrived', '');
      const timer = setTimeout(() => {
        cell.removeAttribute('data-arrived');
        arrivalMark.current = null;
      }, ARRIVAL_MARK_MS);
      arrivalMark.current = { cell, timer };
    }

    // Its own glass if it can be found; failing that the button that made it, never nowhere.
    const target = cell?.querySelector<HTMLElement>(OPEN_SELECTOR) ?? addRef.current;
    target?.focus({ preventScroll: true });
  }, [arrival, overlay.kind, board.goals]);

  useEffect(
    () => () => {
      const mark = arrivalMark.current;
      if (mark !== null) clearTimeout(mark.timer);
      arrivalMark.current = null;
    },
    [],
  );

  // A plain function, not a memoized one: nothing depends on its identity, and wrapping it would
  // only be a promise about stability that the React Compiler would have to verify.
  function close(): void {
    setOverlay({ kind: 'none' });
    setComposerNotice(null);
    setRecurrenceMessage(null);
    setSavedRecurrence(null);
    setArrival(null);
    board.dismissNotice();
  }

  async function handleCreate(body: CreateGoalRequest): Promise<void> {
    setComposing(true);
    setComposerNotice(null);
    const result = await call((options) => createGoal(body, options));
    setComposing(false);

    if (result.kind !== 'ok') {
      // A cap is a full board, not a failure; `failureCopy` already says it that way.
      setComposerNotice(failureCopy(result));
      return;
    }
    const goal = result.data.goal;
    board.add(goal);
    // Back to the board, where the new glass stands with the others (see the effect above).
    close();
    setArrival({ goalId: goal.id, note: arrivalNote(goal.title) });
  }

  async function handleRecurrence(goal: GoalSummary, input: RecurrenceInput): Promise<void> {
    const result = await call((options) =>
      existingRecurrenceId === null
        ? createRecurrence(goal.id, input, options)
        : replaceRecurrence(goal.id, existingRecurrenceId, input, options),
    );

    if (result.kind !== 'ok') {
      setRecurrenceMessage(failureCopy(result).title);
      return;
    }

    /*
     * Saved: say so, and get out of the way.
     *
     * The editor used to stay open with one line of text in it, which does not read as "that
     * worked" — so people pressed the button again. Closing IS the confirmation; the summary of
     * what changed follows the person back to the board rather than staying behind on a panel
     * they have finished with.
     */
    setSavedRecurrence({ goalId: goal.id, id: result.data.recurrence.id });
    recurrences.reload();
    timeline.reload();
    setOverlay({ kind: 'none' });
    setComposerNotice(null);
    board.dismissNotice();
    setArrival(null);
    setRecurrenceMessage(occurrenceSummary(result.data.occurrences));
  }

  /**
   * One day off the calendar.
   *
   * The response carries the recomputed goal, so the tile refills from it rather than refetching
   * the board — a scheduled goal that loses a day it was due changes how full it is. A 404 means
   * the day was already gone, which is the outcome asked for, so it is success.
   */
  async function handleRemoveEntry(goal: GoalSummary, entry: CalendarEntry): Promise<void> {
    const result = await call((options) => deleteOccurrence(goal.id, entry.id, options));

    if (result.kind === 'ok') {
      board.replace(result.data.goal);
    } else if (result.kind !== 'missing') {
      setRecurrenceMessage(failureCopy(result).title);
      return;
    }
    timeline.reload();
  }

  async function handleRemoveRecurrence(goal: GoalSummary): Promise<void> {
    if (existingRecurrenceId === null) return;

    const result = await call((options) =>
      deleteRecurrence(goal.id, existingRecurrenceId, options),
    );
    if (result.kind !== 'ok' && result.kind !== 'missing') {
      setRecurrenceMessage(failureCopy(result).title);
      return;
    }
    setSavedRecurrence(null);
    recurrences.reload();
    setRecurrenceMessage('These days stop repeating from today. Everything already done stays.');
    timeline.reload();
  }

  if (goalsState.kind === 'loading') {
    return (
      <section className="dashboard" aria-label={SECTION_LABEL}>
        <StatusNote state="loading" title="Reading where everything stands…" />
      </section>
    );
  }

  if (goalsState.kind !== 'ok') {
    const copy = failureCopy(goalsState);
    return (
      <section className="dashboard" aria-label={SECTION_LABEL}>
        <StatusNote state="failure" title={copy.title} body={copy.body} onRetry={goals.reload} />
      </section>
    );
  }

  if (overlay.kind === 'compose') {
    if (templates.state.kind === 'loading') {
      return (
        <section className="dashboard" aria-label={SECTION_LABEL}>
          <StatusNote state="loading" title="Looking out some starting points…" />
        </section>
      );
    }
    if (templates.state.kind !== 'ok') {
      const copy = failureCopy(templates.state);
      return (
        <section className="dashboard" aria-label={SECTION_LABEL}>
          <StatusNote
            state="failure"
            title={copy.title}
            body={copy.body}
            onRetry={templates.reload}
          />
        </section>
      );
    }
    return (
      <section className="dashboard" aria-label={SECTION_LABEL}>
        <GoalComposer
          catalogue={templates.state.data}
          busy={composing}
          notice={composerNotice}
          onCreate={(body) => {
            void handleCreate(body);
          }}
          onCancel={close}
        />
      </section>
    );
  }

  if (overlay.kind === 'detail' && openGoal !== undefined) {
    const goal = openGoal;
    return (
      <section className="dashboard" aria-label={SECTION_LABEL}>
        <GoalDetail
          goal={goal}
          areas={areas.state.kind === 'ok' ? areas.state.data.areas : []}
          entries={goalEntries}
          todayIso={todayIso}
          busy={board.pending.has(goal.id)}
          notice={board.notice?.goalId === goal.id ? board.notice.copy : null}
          recurrenceMessage={recurrenceMessage}
          existingRecurrenceId={existingRecurrenceId}
          onEdit={(patch) => board.edit(goal, patch)}
          onComplete={() => {
            void board.setStatus(goal, 'completed').then((done) => {
              if (done) close();
            });
          }}
          onArchive={() => {
            void board.setStatus(goal, 'archived').then((done) => {
              if (done) close();
            });
          }}
          onDelete={() => {
            void board.remove(goal).then((done) => {
              if (done) close();
            });
          }}
          onRemoveEntry={(entry) => {
            void handleRemoveEntry(goal, entry);
          }}
          onSaveRecurrence={(input) => {
            void handleRecurrence(goal, input);
          }}
          onRemoveRecurrence={() => {
            void handleRemoveRecurrence(goal);
          }}
          onClose={close}
        />
      </section>
    );
  }

  if (overlay.kind === 'log' && openGoal?.kind === 'measured') {
    const goal = openGoal;
    return (
      <section className="dashboard" aria-label={SECTION_LABEL}>
        <LogValueForm
          goal={goal}
          todayIso={todayIso}
          busy={board.pending.has(goal.id)}
          onSubmit={(value, occurredOn) => {
            void board.logValue(goal, value, occurredOn).then(close);
          }}
          onCancel={close}
        />
      </section>
    );
  }

  const expiry = expiryNote(profile.expiresAt);

  // No goals is not an error and not an empty canvas: it is room, and EmptyState says so.
  if (board.goals.length === 0) {
    return (
      <section className="dashboard" aria-label={SECTION_LABEL}>
        <EmptyState
          onAction={() => {
            setOverlay({ kind: 'compose' });
          }}
        />
        {expiry !== null && <p className="dashboard__expiry">{expiry}</p>}
      </section>
    );
  }

  const headline = dashboardHeadline(board.goals);
  const key = areas.state.kind === 'ok' ? areasInUse(areas.state.data.areas, board.goals) : [];
  const todayEntries = stillToCome(entries, todayIso, now);

  // What the last thing that brought the person back to the board did: a new goal, or saved days.
  const said = arrival?.note ?? recurrenceMessage;

  return (
    <section className="dashboard" aria-label={SECTION_LABEL} ref={sectionRef}>
      <header className="dashboard__head">
        <h2 className="dashboard__headline">{headline.title}</h2>
        <p className="dashboard__detail">{headline.detail}</p>

        <div className="dashboard__controls">
          <button
            className="dashboard__add"
            type="button"
            ref={addRef}
            onClick={() => {
              setOverlay({ kind: 'compose' });
            }}
          >
            Add a goal
          </button>
          <button className="dashboard__shelf" type="button" onClick={onOpenArchive}>
            My full glasses
          </button>
        </div>
      </header>

      {board.notice !== null && (
        <StatusNote
          state="failure"
          variant="line"
          title={board.notice.copy.title}
          body={board.notice.copy.body}
          onRetry={board.dismissNotice}
        />
      )}

      {/*
        What the last save did, said on the board the person was returned to — the days a repeat
        rule set, or the goal that was just made.

        Not a `StatusNote`: that component knows "loading" and "failure", and this is neither —
        borrowing the failure line for a confirmation would put the one piece of styling this
        product does not have around a piece of good news.
      */}
      {overlay.kind === 'none' && said !== null && (
        <p className="dashboard__said" role="status">
          {said}
        </p>
      )}

      <GoalCanvas
        goals={board.goals}
        leaving={board.leaving}
        arrange={arrange}
        onSelectGoal={(goal) => {
          setOverlay({ kind: 'detail', goalId: goal.id });
        }}
        actionFor={(goal) => (
          <GoalAction
            goal={goal}
            busy={board.pending.has(goal.id)}
            undoable={board.undoable.has(goal.id)}
            onComplete={(target) => {
              void board.complete(target, todayIso);
            }}
            onUndo={(target) => {
              void board.undo(target);
            }}
            onLogValue={(target) => {
              setOverlay({ kind: 'log', goalId: target.id });
            }}
          />
        )}
      />

      {todayEntries.length > 0 && <TodayStrip entries={todayEntries} />}

      {timeline.state.kind !== 'ok' && timeline.state.kind !== 'loading' && (
        <StatusNote
          state="failure"
          variant="line"
          title="Today’s plan is not arriving just now."
          body={failureCopy(timeline.state).body}
          onRetry={timeline.reload}
        />
      )}

      {key.length > 0 && <AreaKey areas={key} />}

      {expiry !== null && <p className="dashboard__expiry">{expiry}</p>}
    </section>
  );
}
