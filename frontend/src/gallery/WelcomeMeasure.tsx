/*
 * `?measure=welcome`: numbers about the front door's hero, written into `<pre id="welcome-measure">`
 * for `--dump-dom`. Gallery only.
 *
 * The geometry — is the live water's canvas backed at the device's resolution, where the glass sits
 * against the copy, where the button lands against the fold — and a timeline of the pour: every
 * 50ms, where the live water's front edge is, read off the canvas's own pixels down its middle
 * column, so the pour can be checked as numbers against the time it was given.
 *
 * `?clock=stepped` (`SteppedClock`): the water's shared loop is held and stepped by a 60 Hz timer
 * instead of by `requestAnimationFrame`. Headless Chrome's `--virtual-time-budget` runs timers on
 * virtual time but delivers almost no animation frames (5 in 4 virtual seconds, measured), so without
 * this a screenshot "at 1600ms" shows a glass that has barely started. Stepped by a virtual-time timer,
 * a shot at T is the real model at T. It uses the bench's own hold (`holdForBench`) and is for
 * screenshots only — nothing outside the gallery mounts it.
 *
 * `?frame=375x667` (`WelcomeFrame`): the front door alone (`?bare=welcome`, `WelcomeAlone`) in an
 * iframe of exactly that size, which is its viewport. Not a convenience either. Headless Chrome lays
 * a page out at a viewport 16x95px smaller than `--window-size`, then resizes it to the full window
 * for `--screenshot` without a frame in between: CSS follows, a `ResizeObserver` does not, so a shot
 * of the page itself shows a glass measured for a viewport it is not in. An iframe's viewport is its
 * own size and does not move, and it can be a 375px phone, which a headless window cannot. The
 * measurement inside is mirrored into this page's own `<pre>`, because `--dump-dom` reads one frame.
 */

import { useEffect, useRef, useState } from 'react';
import { frameForBench, holdForBench } from '../lib/water/driver';
import { WelcomeScreen } from '../screens/WelcomeScreen';

interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

const r1 = (n: number): string => (Math.round(n * 10) / 10).toString();
const r2 = (n: number): string => n.toFixed(2);

function box(el: Element): Box {
  const r = el.getBoundingClientRect();
  return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
}

const span = (b: Box): string =>
  `x ${r1(b.left)}–${r1(b.right)} y ${r1(b.top)}–${r1(b.bottom)} (${r1(b.right - b.left)}x${r1(b.bottom - b.top)})`;

/**
 * Down the canvas's middle column: the first device row with any ink, the first row as opaque as the
 * front edge's stroke (EDGE_ALPHA 0.9), and the alpha at 15%, 50% and 90% of the way from that edge to
 * the floor. Null where there is no 2D context to read.
 */
interface Column {
  ink: number;
  edge: number;
  alphas: number[];
}

function column(canvas: HTMLCanvasElement): Column | null {
  const ctx = canvas.getContext('2d');
  if (ctx === null || canvas.height === 0) return null;
  const x = Math.floor(canvas.width / 2);
  const data = ctx.getImageData(x, 0, 1, canvas.height).data;
  const alpha = (y: number): number => (data[y * 4 + 3] ?? 0) / 255;
  let ink = canvas.height;
  let edge = canvas.height;
  for (let y = 0; y < canvas.height; y += 1) {
    if (ink === canvas.height && alpha(y) > 0.1) ink = y;
    if (alpha(y) >= 0.75) {
      edge = y;
      break;
    }
  }
  const depth = canvas.height - edge;
  const alphas = [0.15, 0.5, 0.9].map((share) =>
    alpha(Math.min(canvas.height - 1, edge + Math.round(depth * share))),
  );
  return { ink, edge, alphas };
}

interface Sample {
  t: number;
  level: string;
}

function geometry(): string[] {
  const lines: string[] = [];
  const dpr = window.devicePixelRatio;
  lines.push(
    `viewport ${String(window.innerWidth)}x${String(window.innerHeight)} dpr ${String(dpr)} now ${r1(performance.now())}ms`,
  );

  const welcome = document.querySelector('.welcome');
  const hero = document.querySelector('.welcome__glass');
  const inside = document.querySelector('.welcome__vessel');
  const glass = document.querySelector('.welcome__glass .goal-glass');
  const slot = document.querySelector('.welcome__glass .goal-glass__liquid');
  const sheet = document.querySelector('.welcome__sheet');
  const start = document.querySelector('.welcome__start');
  if (welcome === null || hero === null || inside === null || sheet === null || start === null) {
    lines.push('NO WELCOME');
    return lines;
  }
  const w = box(welcome);
  lines.push(`welcome ${span(w)}`);
  lines.push(`hero layout box ${span(box(hero))}`);
  lines.push(`vessel box (CSS) ${span(box(inside))}`);
  if (glass === null || slot === null) {
    lines.push('NO GLASS');
    return lines;
  }
  const g = box(glass);
  const s = box(slot);
  lines.push(`glass box ${span(g)}`);
  lines.push(`slot ${span(s)}`);
  // What is drawn: the rim's ellipse 3.5px above the slot, the foot down to 7px above the box's
  // bottom, the walls' strokes 0.6px outside the slot's sides.
  const drawn: Box = {
    left: s.left - 0.6,
    right: s.right + 0.6,
    top: s.top - 3.5,
    bottom: g.bottom - 7,
  };
  lines.push(`glass as drawn (rim to foot) ${span(drawn)}`);
  const ellipses = Array.from(glass.querySelectorAll('.goal-glass__back ellipse')).map(box);
  ellipses.forEach((e, i) => {
    lines.push(`  table ellipse ${String(i)} ${span(e)}`);
  });
  const shadows = ellipses.reduce<Box>(
    (all, e) => ({
      left: Math.min(all.left, e.left),
      right: Math.max(all.right, e.right),
      top: Math.min(all.top, e.top),
      bottom: Math.max(all.bottom, e.bottom),
    }),
    drawn,
  );

  const c = box(sheet);
  lines.push(`copy ${span(c)}`);
  const rowGap = c.left - drawn.right;
  const colGap = c.top - drawn.bottom;
  lines.push(
    `copy vs glass: copy.left - glass.right ${r1(rowGap)}px (with table light ${r1(c.left - shadows.right)}px) | copy.top - foot ${r1(colGap)}px (with table light ${r1(c.top - shadows.bottom)}px) | overlap ${String(drawn.left < c.right && c.left < drawn.right && drawn.top < c.bottom && c.top < drawn.bottom)}`,
  );
  lines.push(
    `rim x - copy x ${r1(s.left - c.left)}px | glass centre y ${r1((drawn.top + drawn.bottom) / 2 - w.top)} copy centre y ${r1((c.top + c.bottom) / 2 - w.top)}`,
  );
  const b = box(start);
  lines.push(
    `button bottom ${r1(b.bottom - w.top)}px from the page top, against a ${String(window.innerHeight)}px window; page content ${r1(c.bottom - w.top)}px`,
  );

  const live = glass.querySelector('.goal-tile__water--live') !== null;
  const still = glass.querySelector('.goal-glass__still');
  const stillShown = still !== null && getComputedStyle(still).display !== 'none';
  const canvas = glass.querySelector<HTMLCanvasElement>('canvas');
  lines.push(
    `live ${String(live)} | still liquid ${still === null ? 'absent' : stillShown ? 'shown' : 'hidden'} | canvas ${canvas === null ? 'none' : 'present'}`,
  );
  const height = s.bottom - s.top;
  if (still !== null && stillShown) {
    const edge = still.querySelector('.goal-glass__edge');
    if (edge !== null) {
      const e = box(edge);
      lines.push(
        `still edge y ${r1(e.top - s.top)}–${r1(e.bottom - s.top)} of ${r1(height)} → level ${r1(((s.bottom - e.bottom) / height) * 100)}%`,
      );
    }
  }
  if (canvas !== null) {
    const cb = box(canvas);
    const cssW = cb.right - cb.left;
    const cssH = cb.bottom - cb.top;
    lines.push(
      `canvas CSS ${r2(cssW)}x${r2(cssH)} at x ${r2(cb.left)} y ${r2(cb.top)} | backing ${String(canvas.width)}x${String(canvas.height)} | CSS x dpr ${r2(cssW * dpr)}x${r2(cssH * dpr)} | sharp ${String(Math.abs(canvas.width - cssW * dpr) < 0.01 && Math.abs(canvas.height - cssH * dpr) < 0.01)} | device-pixel offset ${r2((cb.left * dpr) % 1)},${r2((cb.top * dpr) % 1)}`,
    );
    const col = column(canvas);
    if (col !== null) {
      const edgeCss = col.edge / dpr;
      lines.push(
        `canvas middle column: first ink y ${r1(col.ink / dpr)} | front edge y ${r1(edgeCss)} → level ${r1((1 - edgeCss / cssH) * 100)}% | alpha at 15/50/90% of depth ${col.alphas.map(r2).join(' / ')}`,
      );
    }
  }
  const styles = getComputedStyle(slot.querySelector('.goal-tile__water') ?? slot);
  lines.push(`water colour (host color) ${styles.color}`);
  return lines;
}

/** The level as drawn: the live canvas's front edge, or the still liquid's if that is what shows. */
function levelNow(): string {
  const canvas = document.querySelector<HTMLCanvasElement>('.welcome__glass canvas');
  const col = canvas === null ? null : column(canvas);
  if (canvas !== null && col !== null) {
    return String(Math.round((1 - col.edge / canvas.height) * 1000) / 10);
  }
  const slot = document.querySelector('.welcome__glass .goal-glass__liquid');
  const still = document.querySelector('.welcome__glass .goal-glass__still');
  if (slot === null) return '-';
  if (still === null || getComputedStyle(still).display === 'none') return 'still:0';
  const edge = still.querySelector('.goal-glass__edge');
  if (edge === null) return 'still:0';
  const s = box(slot);
  const e = box(edge);
  return `still:${r1(((s.bottom - e.bottom) / (s.bottom - s.top)) * 100)}`;
}

/** Holds the water's loop and steps it at 60 Hz from a timer, for virtual-time screenshots. */
export function SteppedClock() {
  useEffect(() => {
    holdForBench(true);
    const timer = window.setInterval(() => {
      frameForBench(performance.now());
    }, 1000 / 60);
    return () => {
      window.clearInterval(timer);
      holdForBench(false);
    };
  }, []);
  return null;
}

export function WelcomeMeasure() {
  const [report, setReport] = useState('measuring…');

  useEffect(() => {
    const samples: Sample[] = [];
    let shownAt: number | null = null;
    let liveAt: number | null = null;
    let frames = 0;
    let firstFrame = 0;
    let lastFrame = 0;
    let raf = 0;
    const count = (t: number): void => {
      if (frames === 0) firstFrame = t;
      lastFrame = t;
      frames += 1;
      raf = requestAnimationFrame(count);
    };
    raf = requestAnimationFrame(count);

    const tick = (): void => {
      const t = performance.now();
      if (shownAt === null && document.querySelector('.welcome__glass .goal-glass') !== null) {
        shownAt = t;
      }
      const live = document.querySelector('.welcome__glass .goal-tile__water--live');
      if (liveAt === null && live !== null) liveAt = t;
      samples.push({ t, level: levelNow() });
      const timeline = samples
        .map(({ t: at, level }) => `${String(Math.round(at))}:${level}`)
        .join(' ');
      const fps =
        frames > 1 ? ((frames - 1) / ((lastFrame - firstFrame) / 1000)).toFixed(1) : 'n/a';
      setReport(
        [
          ...geometry(),
          `glass first seen ${shownAt === null ? 'never' : `${r1(shownAt)}ms`} | live ${liveAt === null ? 'never' : `${r1(liveAt)}ms`} | rAF ${String(frames)} frames, ${fps}/s`,
          `timeline (ms:level%) ${timeline}`,
        ].join('\n'),
      );
    };
    // Once now — the glass is already mounted, so this is its first state — then every 50ms.
    tick();
    const timer = window.setInterval(tick, 50);
    return () => {
      window.clearInterval(timer);
      cancelAnimationFrame(raf);
    };
  }, []);

  return <Report text={report} />;
}

/** Out of the layout and unpainted, so it can sit on a page that is being screenshotted. */
function Report({ text }: { text: string }) {
  return (
    <pre id="welcome-measure" style={{ position: 'fixed', inset: 0, visibility: 'hidden' }}>
      {text}
    </pre>
  );
}

/** `?bare=welcome`: the front door and nothing else, which is what a visitor's window holds. */
export function WelcomeAlone() {
  const params = new URLSearchParams(window.location.search);
  return (
    <div className="gal-bare">
      <WelcomeScreen onBegin={() => undefined} />
      {params.get('clock') === 'stepped' && <SteppedClock />}
      {params.get('measure') === 'welcome' && <WelcomeMeasure />}
    </div>
  );
}

/** `?frame=WxH`: `WelcomeAlone` in an iframe that size, with its measurement mirrored out. */
export function WelcomeFrame({ size }: { size: string }) {
  const match = /^(\d+)x(\d+)$/.exec(size);
  const width = Number(match?.[1] ?? 375);
  const height = Number(match?.[2] ?? 667);
  const params = new URLSearchParams(window.location.search);
  params.delete('frame');
  params.delete('only');
  params.set('bare', 'welcome');
  const src = `${window.location.pathname}?${params.toString()}`;

  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const [report, setReport] = useState('');
  useEffect(() => {
    const timer = window.setInterval(() => {
      const inner = frameRef.current?.contentDocument?.getElementById('welcome-measure');
      setReport(inner?.textContent ?? '');
    }, 50);
    return () => {
      window.clearInterval(timer);
    };
  }, []);

  return (
    <div className="gal-bare">
      <iframe
        ref={frameRef}
        src={src}
        width={width}
        height={height}
        title={`The front door at ${String(width)}x${String(height)}`}
        style={{ display: 'block', border: 0 }}
      />
      {report !== '' && <Report text={report} />}
    </div>
  );
}
