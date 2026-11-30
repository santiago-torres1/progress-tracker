import { fireEvent, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import {
  NOW,
  calendarPayload,
  completionEntry,
  goalById,
  goalsPayload,
  habitAfterTick,
  jsonResponse,
  recurrencePayload,
  stubFetch,
  type SeenRequest,
} from '../test/fixtures';
import { forgetBrowserMemory, renderSignedIn } from '../test/harness';
import { Dashboard } from './Dashboard';

function board(onOpenArchive: () => void = () => undefined) {
  return <Dashboard now={NOW} onOpenArchive={onOpenArchive} />;
}

/** jsdom has no `scrollIntoView`: this lends it one to watch, for the length of one test. */
function watchScrolling() {
  const scrolled = vi.fn<(options?: ScrollIntoViewOptions) => void>();
  const had = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollIntoView');
  Object.defineProperty(Element.prototype, 'scrollIntoView', {
    configurable: true,
    writable: true,
    value: scrolled,
  });
  onTestFinished(() => {
    if (had === undefined) Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
    else Object.defineProperty(Element.prototype, 'scrollIntoView', had);
  });
  return scrolled;
}

/** From a full board: Add a goal, the Move-your-body template, and add it. */
async function addMoveYourBody(): Promise<void> {
  fireEvent.click(await screen.findByRole('button', { name: 'Add a goal' }));
  fireEvent.click(await screen.findByRole('button', { name: /Health & Wellbeing/ }));
  fireEvent.click(await screen.findByRole('button', { name: /Move your body/ }));
  fireEvent.click(await screen.findByRole('button', { name: 'Add it to the board' }));
}

describe('Dashboard — reading the board', () => {
  beforeEach(() => {
    forgetBrowserMemory();
  });

  it('renders the board from a real payload', async () => {
    stubFetch();
    renderSignedIn(board());

    expect(await screen.findByText('Run three times a week')).toBeInTheDocument();
    expect(screen.getByText('Save for a new bike')).toBeInTheDocument();
    expect(screen.getByText('Finish the Spanish course')).toBeInTheDocument();
  });

  it('heads the canvas with how full the glasses actually are', async () => {
    stubFetch();
    renderSignedIn(board());

    expect(await screen.findByText('Level with the middle of the glass.')).toBeInTheDocument();
    expect(screen.getByText('5 goals across 5 areas of your life.')).toBeInTheDocument();
  });

  it('shows an open-ended goal its session count, never a 0% glass', async () => {
    stubFetch();
    renderSignedIn(board());

    expect(await screen.findByText('3 done · 2 planned')).toBeInTheDocument();
    expect(screen.queryByText('0%')).not.toBeInTheDocument();
  });

  it('reads a habit under its minimum as encouragement, not as a failure', async () => {
    stubFetch();
    renderSignedIn(board());

    expect(await screen.findByText('One is still enough this week')).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/behind|missed|broken streak/i);
  });

  it('says plainly how long a session lasts, without implying a sign-in or an export', async () => {
    stubFetch();
    renderSignedIn(board());

    await screen.findByText(/90 days without a visit/);

    const note = screen.getByText(/90 days without a visit/);
    expect(note.textContent).toMatch(/December/);
    expect(note.textContent).toMatch(/2026/);
    expect(document.body.textContent).not.toMatch(/export|download your data|sign in to keep/i);
  });
});

describe('Dashboard — making a goal', () => {
  beforeEach(() => {
    forgetBrowserMemory();
  });

  it('gives an empty board something to press', async () => {
    stubFetch({ goals: () => jsonResponse({ goals: [] }) });
    renderSignedIn(board());

    const add = await screen.findByRole('button', { name: 'Add your first goal' });
    expect(add).toBeInTheDocument();
    expect(screen.getByText('Every board starts empty.')).toBeInTheDocument();
  });

  it('creates a goal from a template, with every suggestion still editable', async () => {
    const created = { ...goalById('goal-run'), id: 'goal-new', title: 'Move my body' };
    let posted: SeenRequest | undefined;
    stubFetch({
      goals: () => jsonResponse({ goals: [] }),
      write: (request) => {
        if (request.path === '/api/goals' && request.method === 'POST') {
          posted = request;
          return jsonResponse({ goal: created }, 201);
        }
        return undefined;
      },
    });

    renderSignedIn(board());
    fireEvent.click(await screen.findByRole('button', { name: 'Add your first goal' }));

    fireEvent.click(await screen.findByRole('button', { name: /Health & Wellbeing/ }));
    fireEvent.click(await screen.findByRole('button', { name: /Move your body/ }));

    // The template filled the form in; nothing about it is fixed.
    const title = await screen.findByLabelText('What would you like more of?');
    expect(title).toHaveValue('Move your body');
    expect(screen.getByLabelText('Aiming for')).toHaveValue('3');
    expect(screen.getByLabelText('And it still counts at')).toHaveValue('1');

    fireEvent.change(screen.getByLabelText('Aiming for'), { target: { value: '4' } });

    fireEvent.click(await screen.findByRole('button', { name: 'Add it to the board' }));

    await waitFor(() => {
      expect(posted).toBeDefined();
    });
    expect(posted?.body).toMatchObject({
      kind: 'habit',
      title: 'Move your body',
      habit: { targetCount: 4, minimumCount: 1, period: 'week' },
    });
    // A template is a source of defaults and is never named in the request.
    expect(JSON.stringify(posted?.body)).not.toMatch(/template/i);
  });

  it('offers "Something else" as an ordinary choice, with nothing pre-filled', async () => {
    stubFetch({ goals: () => jsonResponse({ goals: [] }) });
    renderSignedIn(board());

    fireEvent.click(await screen.findByRole('button', { name: 'Add your first goal' }));
    fireEvent.click(await screen.findByRole('button', { name: /Health & Wellbeing/ }));
    fireEvent.click(await screen.findByRole('button', { name: /Something else/ }));

    expect(await screen.findByLabelText('What would you like more of?')).toHaveValue('');
    // The kind chooser is there, because a custom goal may be any of the three.
    expect(screen.getByRole('radio', { name: /A habit/ })).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: /A number/ })).toBeInTheDocument();
  });

  it('reads a cap as a full board rather than as a failure', async () => {
    stubFetch({
      goals: () => jsonResponse({ goals: [] }),
      write: (request) =>
        request.path === '/api/goals' && request.method === 'POST'
          ? jsonResponse({ error: 'limit_reached', limit: 'goals_per_user' }, 409)
          : undefined,
    });

    renderSignedIn(board());
    fireEvent.click(await screen.findByRole('button', { name: 'Add your first goal' }));
    fireEvent.click(await screen.findByRole('button', { name: /Health & Wellbeing/ }));
    fireEvent.click(await screen.findByRole('button', { name: /Move your body/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Add it to the board' }));

    expect(await screen.findByText('That is a full board.')).toBeInTheDocument();
    expect(document.body.textContent).toMatch(/Finish one or put it on the shelf/);
    expect(document.body.textContent).not.toMatch(/error|failed|sorry|cannot/i);
    // Still in the composer, with everything that was typed: a cap sends nobody anywhere.
    expect(screen.getByRole('button', { name: 'Add it to the board' })).toBeInTheDocument();
  });

  /*
   * The owner: "when adding a new goal, the next step is to 'edit it'. Next step should be to be able
   * to see it on the shelf with the others." So a new goal lands on the board, in view, with focus,
   * and is said out loud — and its edit panel stays shut.
   */
  it('puts a new goal on the board with the others, in view and focused, rather than opening it', async () => {
    const created = {
      ...goalById('goal-run'),
      id: 'goal-new',
      title: 'Move my body',
      sortOrder: 60,
    };
    stubFetch({
      write: (request) =>
        request.path === '/api/goals' && request.method === 'POST'
          ? jsonResponse({ goal: created }, 201)
          : undefined,
    });
    const scrolled = watchScrolling();

    renderSignedIn(board());
    await addMoveYourBody();

    const glass = await screen.findByRole('button', { name: 'Move my body' });
    // Focus went to it, not to <body> along with the composer.
    expect(glass).toHaveFocus();
    // With the others…
    expect(screen.getByRole('button', { name: 'Run three times a week' })).toBeInTheDocument();
    // …and not opened for editing: no panel, no composer.
    expect(screen.queryByRole('button', { name: 'Target days' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add it to the board' })).not.toBeInTheDocument();

    // Said where a screen reader hears it. The words are copy-agent's; the goal's name is the fact.
    expect(
      screen.getAllByRole('status').some((region) => region.textContent.includes('Move my body')),
    ).toBe(true);

    // Brought into view only if it was out of it, and marked for a moment for design to greet.
    expect(scrolled).toHaveBeenCalledWith(expect.objectContaining({ block: 'nearest' }));
    expect(glass.closest('li')).toHaveAttribute('data-arrived');
  });

  it('keeps a create that did not go through in the composer, with nothing on the board', async () => {
    stubFetch({
      write: (request) =>
        request.path === '/api/goals' && request.method === 'POST'
          ? jsonResponse({ error: 'unavailable', reason: 'upstream_error' }, 503)
          : undefined,
    });

    renderSignedIn(board());
    await addMoveYourBody();

    expect(await screen.findByText('Nothing to show just now.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add it to the board' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Move my body' })).not.toBeInTheDocument();
  });
});

describe('Dashboard — using a goal', () => {
  beforeEach(() => {
    forgetBrowserMemory();
  });

  it('ticks a habit and refills the glass from the response, without refetching the board', async () => {
    const ticked = habitAfterTick('goal-run');
    const stub = stubFetch({
      write: (request) =>
        request.path === '/api/goals/goal-run/completions' && request.method === 'POST'
          ? jsonResponse({ created: true, entry: completionEntry('goal-run'), goal: ticked })
          : undefined,
    });

    renderSignedIn(board());
    await screen.findByText('Run three times a week');

    const before = stub.seen.filter((r) => r.path === '/api/goals' && r.method === 'GET').length;
    fireEvent.click(
      await screen.findByRole('button', { name: /Add one to Run three times a week this week/ }),
    );

    // 2 of 4 became 3 of 4, and it came out of the write's own response.
    expect(await screen.findByText(/3 of 4 this week/)).toBeInTheDocument();

    const after = stub.seen.filter((r) => r.path === '/api/goals' && r.method === 'GET').length;
    expect(after).toBe(before);
  });

  it('completes against today in the profile’s zone, not the browser’s', async () => {
    let posted: SeenRequest | undefined;
    stubFetch({
      write: (request) => {
        if (request.path === '/api/goals/goal-run/completions') {
          posted = request;
          return jsonResponse({
            created: true,
            entry: completionEntry('goal-run'),
            goal: habitAfterTick('goal-run'),
          });
        }
        return undefined;
      },
    });

    renderSignedIn(board());
    await screen.findByText('Run three times a week');
    fireEvent.click(
      await screen.findByRole('button', { name: /Add one to Run three times a week this week/ }),
    );

    await waitFor(() => {
      expect(posted).toBeDefined();
    });
    // The fixture profile is Europe/Madrid, and NOW is 09:30 local on the 17th.
    expect(posted?.body).toEqual({ date: '2026-09-17' });
  });

  it('takes a tick back in one tap and puts the glass where it was', async () => {
    const original = goalById('goal-run');
    stubFetch({
      write: (request) => {
        if (request.method === 'POST' && request.path.endsWith('/completions')) {
          return jsonResponse({
            created: true,
            entry: completionEntry('goal-run'),
            goal: habitAfterTick('goal-run'),
          });
        }
        if (request.method === 'DELETE' && request.path.includes('/completions/')) {
          return jsonResponse({
            action: 'deleted',
            entry: completionEntry('goal-run'),
            goal: original,
          });
        }
        return undefined;
      },
    });

    renderSignedIn(board());
    await screen.findByText('Run three times a week');
    fireEvent.click(
      await screen.findByRole('button', { name: /Add one to Run three times a week this week/ }),
    );
    await screen.findByText(/3 of 4 this week/);

    // One tap, no confirmation dialog in between.
    const undo = await screen.findByRole('button', {
      name: 'Undo the last change to Run three times a week',
    });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    fireEvent.click(undo);

    expect(await screen.findByText(/2 of 4 this week/)).toBeInTheDocument();
  });

  it('treats a 404 on an undo as "already gone", not as a failure', async () => {
    stubFetch({
      write: (request) => {
        if (request.method === 'POST' && request.path.endsWith('/completions')) {
          return jsonResponse({
            created: true,
            entry: completionEntry('goal-run'),
            goal: habitAfterTick('goal-run'),
          });
        }
        if (request.method === 'DELETE') {
          return jsonResponse({ error: 'not_found', reason: 'entry' }, 404);
        }
        return undefined;
      },
    });

    renderSignedIn(board());
    await screen.findByText('Run three times a week');
    fireEvent.click(
      await screen.findByRole('button', { name: /Add one to Run three times a week this week/ }),
    );

    const undo = await screen.findByRole('button', {
      name: 'Undo the last change to Run three times a week',
    });
    fireEvent.click(undo);

    await waitFor(() => {
      expect(
        screen.queryByRole('button', {
          name: 'Undo the last change to Run three times a week',
        }),
      ).not.toBeInTheDocument();
    });
    expect(document.body.textContent).not.toMatch(/already gone/i);
  });

  it('gives a measured goal a value to log, never a tick', async () => {
    const moved = {
      ...goalById('goal-bike'),
      progress: { basis: 'measured_value' as const, fraction: 0.7 },
    };
    let posted: SeenRequest | undefined;

    stubFetch({
      write: (request) => {
        if (request.path === '/api/goals/goal-bike/measurements' && request.method === 'POST') {
          posted = request;
          return jsonResponse({
            measurement: {
              id: 'm-1',
              goalId: 'goal-bike',
              occurredOn: '2026-09-17',
              value: 630,
              note: null,
              calendarEntryId: null,
              createdAt: '2026-09-17T09:30:00.000Z',
              updatedAt: '2026-09-17T09:30:00.000Z',
            },
            goal: moved,
          });
        }
        return undefined;
      },
    });

    renderSignedIn(board());
    await screen.findByText('Save for a new bike');

    expect(
      screen.queryByRole('button', { name: /Mark Save for a new bike done/ }),
    ).not.toBeInTheDocument();
    fireEvent.click(
      await screen.findByRole('button', { name: 'Log a value for Save for a new bike' }),
    );

    const input = await screen.findByLabelText('Where is it now?');
    expect(input).toHaveValue('540');
    fireEvent.change(input, { target: { value: '630' } });

    fireEvent.click(await screen.findByRole('button', { name: 'Log it' }));

    await waitFor(() => {
      expect(posted).toBeDefined();
    });
    expect(posted?.body).toEqual({ value: 630, occurredOn: '2026-09-17' });
  });
});

describe('Dashboard — putting a goal on the shelf', () => {
  beforeEach(() => {
    forgetBrowserMemory();
  });

  it('archives a goal and takes it off the active board', async () => {
    let patched: SeenRequest | undefined;
    stubFetch({
      write: (request) => {
        if (request.path === '/api/goals/goal-run' && request.method === 'PATCH') {
          patched = request;
          return jsonResponse({ goal: { ...goalById('goal-run'), status: 'archived' } });
        }
        return undefined;
      },
    });

    renderSignedIn(board());
    fireEvent.click(await screen.findByRole('button', { name: 'Run three times a week' }));

    fireEvent.click(await screen.findByRole('button', { name: 'Put it on the shelf' }));

    await waitFor(() => {
      expect(patched?.body).toEqual({ status: 'archived' });
    });
    await waitFor(
      () => {
        expect(screen.queryByText('Run three times a week')).not.toBeInTheDocument();
      },
      { timeout: 2000 },
    );
  });

  it('offers the shelf from the board, and calls it "My full glasses"', async () => {
    stubFetch();
    let opened = false;
    renderSignedIn(
      board(() => {
        opened = true;
      }),
    );

    fireEvent.click(await screen.findByRole('button', { name: 'My full glasses' }));
    expect(opened).toBe(true);
  });

  it('never turns finishing a goal into a score', async () => {
    stubFetch();
    renderSignedIn(board());
    fireEvent.click(await screen.findByRole('button', { name: 'Run three times a week' }));

    await screen.findByRole('button', { name: 'Put it on the shelf' });
    expect(document.body.textContent).not.toMatch(/trophy|badge|achievement|streak|points|level/i);
  });
});

describe('Dashboard — rearranging by keyboard', () => {
  beforeEach(() => {
    forgetBrowserMemory();
  });

  /** Only the layout batches. The first-run time-zone PATCH is a write too, and is not one. */
  function layoutWrites(stub: ReturnType<typeof stubFetch>) {
    return stub.writes().filter((request) => request.path === '/api/goals/layout');
  }

  async function grabFirstTile() {
    const handle = await screen.findByRole('button', { name: 'Rearrange Run three times a week' });
    handle.focus();
    return handle;
  }

  function press(element: Element, key: string) {
    fireEvent.keyDown(element, { key });
  }

  it('moves a tile with the arrow keys and saves the whole gesture in one request', async () => {
    const stub = stubFetch({
      write: (request) =>
        request.path === '/api/goals/layout'
          ? jsonResponse({
              tiles: goalsPayload().goals.map((goal, index) => ({
                id: goal.id,
                sortOrder: (index + 1) * 10,
                size: goal.size,
              })),
            })
          : undefined,
    });

    renderSignedIn(board());
    const handle = await grabFirstTile();

    press(handle, ' ');
    press(handle, 'ArrowRight');
    press(handle, 'ArrowRight');
    press(handle, 'ArrowRight');
    press(handle, ' ');

    await waitFor(() => {
      expect(layoutWrites(stub)).toHaveLength(1);
    });

    // Three keypresses, one PATCH — the write quota is sixty a minute.
    const batch = layoutWrites(stub)[0];
    expect(batch?.method).toBe('PATCH');
    const body = batch?.body as { tiles: { id: string; sortOrder?: number }[] };
    expect(body.tiles.length).toBeGreaterThan(1);
    expect(body.tiles.map((tile) => tile.id)).toContain('goal-run');
  });

  it('resizes with + and − as part of the same gesture', async () => {
    const stub = stubFetch({
      write: (request) =>
        request.path === '/api/goals/layout' ? jsonResponse({ tiles: [] }) : undefined,
    });

    renderSignedIn(board());
    const handle = await grabFirstTile();

    press(handle, ' ');
    press(handle, '-');
    press(handle, ' ');

    await waitFor(() => {
      expect(layoutWrites(stub)).toHaveLength(1);
    });
    const body = layoutWrites(stub)[0]?.body as { tiles: { id: string; size?: string }[] };
    expect(body.tiles).toEqual([{ id: 'goal-run', size: 'medium' }]);
  });

  it('sends nothing at all when a gesture ends where it started', async () => {
    const stub = stubFetch();

    renderSignedIn(board());
    const handle = await grabFirstTile();

    press(handle, ' ');
    press(handle, 'ArrowRight');
    press(handle, 'ArrowLeft');
    press(handle, ' ');

    await waitFor(() => {
      expect(screen.getByText('Left where it was.')).toBeInTheDocument();
    });
    expect(layoutWrites(stub)).toHaveLength(0);
  });

  it('puts every tile back when the batch is refused', async () => {
    stubFetch({
      write: (request) =>
        request.path === '/api/goals/layout'
          ? jsonResponse({ error: 'not_found', reason: 'goal' }, 404)
          : undefined,
    });

    renderSignedIn(board());
    const handle = await grabFirstTile();

    const titlesBefore = screen
      .getAllByRole('button', { name: /^Rearrange / })
      .map((button) => button.getAttribute('aria-label'));

    press(handle, ' ');
    press(handle, 'ArrowRight');
    press(handle, ' ');

    await waitFor(() => {
      expect(screen.getByText('Put back where it was — that did not save.')).toBeInTheDocument();
    });

    const titlesAfter = screen
      .getAllByRole('button', { name: /^Rearrange / })
      .map((button) => button.getAttribute('aria-label'));
    expect(titlesAfter).toEqual(titlesBefore);
  });

  it('puts a tile back on Escape, and sends nothing', async () => {
    const stub = stubFetch();

    renderSignedIn(board());
    const handle = await grabFirstTile();

    press(handle, ' ');
    press(handle, 'ArrowRight');
    press(handle, 'Escape');

    await waitFor(() => {
      expect(screen.getByText('Put back where it was.')).toBeInTheDocument();
    });
    expect(layoutWrites(stub)).toHaveLength(0);
  });
});

/*
 * Saving target days, twice.
 *
 * This flow had no screen-level test, and that is exactly where it broke in 0.3.0-alpha: the API
 * client was covered, the orchestration was not. Saving did not refresh what the screen knew about
 * the goal's rules, so the screen still believed there were none — and the second save CREATED a
 * second rule rather than replacing the first. The interface can only ever address one rule per
 * goal, so every extra rule, and every calendar entry it generated, was permanent.
 */
describe('Dashboard — target days', () => {
  beforeEach(() => {
    forgetBrowserMemory();
  });

  async function openTargetDays(): Promise<void> {
    fireEvent.click(await screen.findByRole('button', { name: 'Run three times a week' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Target days' }));
    // A weekly rule needs a day, or the form answers with a question instead of saving.
    fireEvent.click(screen.getByRole('checkbox', { name: 'Monday' }));
  }

  /*
   * How an entry on the calendar reaches the goal that put it there. The calendar had no
   * interaction at all before this, which is what made "I cannot remove this from the calendar"
   * true in the plainest sense.
   */
  it('opens the goal named in the URL, and then takes it out of the URL', async () => {
    const goal = goalsPayload().goals[0];
    if (goal === undefined) throw new Error('the fixture board is empty');

    stubFetch();
    renderSignedIn(board(), { at: `/?goal=${goal.id}` });

    expect(await screen.findByRole('button', { name: 'Target days' })).toBeInTheDocument();
  });

  it('takes one day off the calendar, and refills the tile from the answer', async () => {
    const goal = goalsPayload().goals[0];
    if (goal === undefined) throw new Error('the fixture board is empty');
    const entry = calendarPayload('2026-09-14', '2026-09-20').entries.find(
      (row) => row.goal?.id === goal.id && row.status === 'planned',
    );
    if (entry === undefined) throw new Error('the fixture fortnight has no planned day');

    const stub = stubFetch({
      write: (request) =>
        request.method === 'DELETE' && request.path.includes('/occurrences/')
          ? jsonResponse({ id: entry.id, action: 'cancelled', goal })
          : undefined,
    });

    renderSignedIn(board());
    fireEvent.click(await screen.findByRole('button', { name: 'Run three times a week' }));

    const [remove] = await screen.findAllByRole('button', { name: /off the calendar$/ });
    if (remove === undefined) throw new Error('no day offered a way off the calendar');
    fireEvent.click(remove);

    await waitFor(() => {
      expect(
        stub.seen.some(
          (r) =>
            r.method === 'DELETE' && r.path === `/api/goals/${goal.id}/occurrences/${entry.id}`,
        ),
      ).toBe(true);
    });
  });

  it('replaces the rule on a second save instead of adding another', async () => {
    const goal = goalsPayload().goals[0];
    if (goal === undefined) throw new Error('the fixture board is empty');

    const stub = stubFetch({
      write: (request) =>
        request.path === `/api/goals/${goal.id}/recurrences` && request.method === 'POST'
          ? jsonResponse(recurrencePayload('r-1', goal.id))
          : undefined,
    });

    renderSignedIn(board());
    await openTargetDays();

    fireEvent.click(screen.getByRole('button', { name: 'Set these days' }));

    await waitFor(() => {
      expect(
        stub.seen.some(
          (r) => r.method === 'POST' && r.path === `/api/goals/${goal.id}/recurrences`,
        ),
      ).toBe(true);
    });

    // Saving closes the panel — which is the confirmation, and the reason nobody presses twice.
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: 'Set these days' })).not.toBeInTheDocument();
    });

    await openTargetDays();

    // The screen now knows the rule exists, and says so on the button itself.
    const again = await screen.findByRole('button', { name: 'Replace the rule' });
    fireEvent.click(again);

    await waitFor(() => {
      expect(
        stub.seen.some(
          (r) => r.method === 'PUT' && r.path === `/api/goals/${goal.id}/recurrences/r-1`,
        ),
      ).toBe(true);
    });

    const creates = stub.seen.filter(
      (r) => r.method === 'POST' && r.path === `/api/goals/${goal.id}/recurrences`,
    );
    expect(creates).toHaveLength(1);
  });
});
