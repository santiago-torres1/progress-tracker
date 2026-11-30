/*
 * The front door.
 *
 * Everybody who has never been here sees this, and nobody who has ever been here sees it again —
 * `AuthStore.hasSession()` is what tells the two apart, and it is read before anything signs in.
 *
 * THAT ORDER IS THE POINT, not a detail of rendering. Until now the first request a visitor made
 * minted them a real `auth.users` row, whether they stayed or not: a link opened and closed, a
 * preview fetch, a bot. Accounts cost storage, they count against the project's anonymous sign-in
 * ceiling, and every one of them has to be swept after ninety days. Now the account is created by
 * somebody pressing a button, which is also the first moment there is any reason to believe a
 * person is on the other end.
 *
 * The words are the positioning the owner picked, and they are deliberately flat: this product's
 * readers left apps that told them how to feel, so the page states mechanics and lets them decide.
 * Nothing here asks anyone to see a glass as half full.
 */

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { GoalGlass, type GlassDimensions } from '../components/GoalGlass';
import { GoalWater } from '../components/GoalWater';
import { MarkIcon } from '../components/icons';
import './WelcomeScreen.css';

export interface WelcomeScreenProps {
  /** Mint a session and go in. The only thing on this page that does anything. */
  onBegin: () => void;
}

/**
 * Where the hero's water settles, 0–100: the mark's own waterline. `docs/brand/mark.svg` has its rim
 * at y=7, its floor at y=59 and its surface at about y=31 — 28 of 52 units, 54%. The mark in the
 * lockup above the headline and the glass beside it are filled to the same line.
 */
const HERO_LEVEL = 54;

/**
 * How long the glass stands empty before it is poured, ms: long enough to be seen empty, so the pour
 * reads as something happening rather than a glass arriving full; short enough that nobody waits.
 */
const POUR_BEAT_MS = 400;

/** Widened because the DOM types say `matchMedia` is always there, and in jsdom it is not. */
function asksForLessMotion(): boolean {
  const ask = (globalThis as { matchMedia?: (q: string) => MediaQueryList }).matchMedia;
  return ask?.('(prefers-reduced-motion: reduce)').matches === true;
}

export function WelcomeScreen({ onBegin }: WelcomeScreenProps) {
  /*
   * THE HERO'S SIZE IS CSS'S, READ HERE. `.welcome__vessel` is sized by the stylesheet — its height
   * clamped against the viewport, its width the board's tumbler proportion — and this reads that
   * box and hands it to `GoalGlass` in whole pixels, so the glass is DRAWN at hero size rather than
   * a small one scaled up (a scaled canvas is a blurred one). Read before the first paint, so there
   * is no frame without a glass; re-read whenever the box changes, which is only ever the window.
   * Nothing is measured where there is no layout (jsdom): the hero is decoration, and absent there.
   */
  const vesselRef = useRef<HTMLSpanElement | null>(null);
  const [vessel, setVessel] = useState<GlassDimensions | null>(null);

  useLayoutEffect(() => {
    const host = vesselRef.current;
    if (host === null) return;
    const read = (): void => {
      const width = host.clientWidth;
      const height = host.clientHeight;
      setVessel((previous) => {
        if (width === 0 || height === 0) return null;
        return previous?.width === width && previous.height === height
          ? previous
          : { width, height };
      });
    };
    read();
    const Observer = (globalThis as { ResizeObserver?: typeof ResizeObserver }).ResizeObserver;
    if (Observer === undefined) return;
    const observer = new Observer(read);
    observer.observe(host);
    return () => {
      observer.disconnect();
    };
  }, []);

  /*
   * THE POUR. `GoalWater` takes the first level it is given as a fact and every later one as an
   * event, so the glass mounts empty and is filled after a beat — and the visitor watches it fill.
   * The beat starts when there is a glass to pour into, not when the page mounts. Anyone who asked
   * for less motion gets the glass already at its level: the still liquid, with nothing to jump.
   */
  const [poured, setPoured] = useState(asksForLessMotion);
  const shown = vessel !== null;

  useEffect(() => {
    if (!shown || poured) return;
    const timer = window.setTimeout(() => {
      setPoured(true);
    }, POUR_BEAT_MS);
    return () => {
      window.clearTimeout(timer);
    };
  }, [shown, poured]);

  const level = poured ? HERO_LEVEL : 0;

  return (
    <main className="welcome">
      {/*
       * The hero, and the only thing on this page that is decorated: the board's own glass at the
       * size of a hero, with the board's own live water in it, poured once on arrival. It is the
       * product's actual glass rather than a picture of one, so the front door and the first thing
       * behind it are the same object.
       *
       * The water is the mark's teal (`--logo-water`, rebound to `--goal` in the stylesheet), not a
       * life area's: there are no goals on this page, so there is no area for a colour to name.
       */}
      <div className="welcome__glass" aria-hidden="true">
        <span className="welcome__vessel" ref={vesselRef} />
        {vessel !== null && (
          <GoalGlass
            size={vessel}
            level={level}
            minimumLevel={null}
            previousLevel={null}
            kept={false}
          >
            <GoalWater level={level / 100} />
          </GoalGlass>
        )}
      </div>

      <div className="welcome__sheet">
        <p className="welcome__brand">
          <MarkIcon className="welcome__mark" />
          <span className="welcome__name">Half Full</span>
        </p>

        <h1 className="welcome__headline">A tracker with no way to tell you that you failed.</h1>

        <div className="welcome__points">
          <p>
            Every goal is a glass. Doing something puts water in it, and nothing takes water out.
          </p>
          <p>
            Habits carry a target and a minimum. Four runs a week is the target; one run keeps it
            going, and above the minimum there is nothing to fall short of.
          </p>
          <p>Come back after a month away and the glass is exactly where you left it.</p>
        </div>

        <button type="button" className="welcome__start" onClick={onBegin}>
          Start a board
        </button>

        <p className="welcome__note">
          Nothing to sign up for — no name, no email, no password. The board is kept in this browser
          and on our server, and 90 days without a visit deletes it.
        </p>
      </div>
    </main>
  );
}
