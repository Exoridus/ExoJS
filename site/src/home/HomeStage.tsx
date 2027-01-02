import { type CSSProperties, type RefObject, useCallback, useEffect, useRef, useState } from 'react';

import { Glyph } from '../components/Glyph';
import { css } from '../components/react-utils';
import { Wordmark } from '../components/Wordmark';
import { siteBuild } from '../lib/site-build-info';
import { CopyCommand } from './CopyCommand';
import styles from './HomeStage.module.scss';
import { LiveCode } from './LiveCode';
import { PlayLayer } from './PlayLayer';
import { Range } from './Range';
import { daylight, DUSK } from './runtime/daylight';
import type { Plaza } from './runtime/plaza';
import { TimeOfDay } from './TimeOfDay';
import { useHour } from './useHour';
import { type SceneHandle, useScene } from './useScene';

const CHAPTERS = 6;
/** Between these hours the ground is too close to the faint text colour of either theme. */
const LOW_SUN = 17.5;
const NIGHT = 19.75;
/** The sun moves on while you read. The evening ends before the page turns dark. */
const EVENING = 18.1;
const HOURS_PER_CHAPTER = 1.75;
const CODE_CHAPTER = 4;
const CHAPTER_NAMES = [
  ['E', 'Physics'],
  ['x', 'Depth'],
  ['o', 'A 2D world'],
  ['J', 'Live code'],
  ['S', 'Where it runs'],
] as const;
const PLAZA_KEYS = [
  ['W A S D', 'move'],
  ['Space', 'jump'],
  ['Shift', 'sprint'],
  ['Drag', 'look'],
] as const;
const GARDEN_KEYS = [
  ['A D', 'move'],
  ['Space', 'jump'],
] as const;

const reducedMotion = (): boolean => matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Scroll position in chapters: 0 is the top of the page, 1.5 the middle of the second one. Chapters can differ in height. */
const useChapter = (track: RefObject<HTMLElement | null>, onChange: (value: number) => void): void => {
  const reportRef = useRef(onChange);

  useEffect(() => {
    reportRef.current = onChange;
  });

  useEffect(() => {
    let frame = 0;

    const measure = (): void => {
      frame = 0;
      const boxes = Array.from(track.current?.children ?? [], child => child.getBoundingClientRect());
      const index = Math.max(0, boxes.filter(({ top }) => top <= 0).length - 1);
      const box = boxes[index];

      if (box) {
        reportRef.current(Math.max(0, index - box.top / Math.max(1, box.height)));
      }
    };

    const schedule = (): void => {
      frame ||= requestAnimationFrame(measure);
    };

    measure();
    window.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule);

    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
    };
  }, [track]);
};

const STATES = {
  waiting: ['Still picture.', 'Run the scene'],
  loading: ['Loading the scene.', 'Stop'],
  live: ['', 'Stop'],
  lost: ['The graphics connection was lost.', 'Start again'],
  failed: ['Still picture. The scene could not start.', 'Start again'],
} as const;

const Status = ({ status, backend, start, rest, restart }: SceneHandle): JSX.Element => {
  if (status === 'unsupported') {
    return <p className={css(styles, 'status')}>Still picture. This browser offers no WebGPU or WebGL2.</p>;
  }

  const [text, action] = STATES[status];

  const act = (): void => {
    if (status === 'waiting') {
      void start();
    } else if (status === 'live' || status === 'loading') {
      rest();
    } else {
      restart();
    }
  };

  // The same button in every state keeps the focus.
  return (
    <p className={css(styles, 'status')} data-live={status === 'live' || undefined}>
      {status === 'live' ? `Running live on ${backend === 'webgpu' ? 'WebGPU' : 'WebGL2'}` : text}{' '}
      <button type="button" onClick={act}>
        {action}
      </button>
    </p>
  );
};

/** Import paths the site of Next can show before a release has them. The site of a release never needs the note. */
const UNRELEASED: ReadonlySet<string> = new Set(siteBuild.channel === 'next' ? ['physics/3d'] : []);

/** The import paths a chapter talks about. */
const Modules = ({ names }: { names: readonly string[] }): JSX.Element => (
  <p className={css(styles, 'modules')}>
    {names.map(name => (
      <span key={name}>
        <code>@codexo/exojs{name && `/${name}`}</code>
        {UNRELEASED.has(name) && ' in Next'}
      </span>
    ))}
  </p>
);

/** Shadows of the page fall away from the sun of the scene. */
const sunShadow = (hour: number): CSSProperties => {
  const [x, y, z] = daylight(hour).direction;
  const length = Math.min(1, 0.45 / Math.max(0.2, y));

  return {
    '--sun-x': `${(-x * length * 10).toFixed(1)}px`,
    '--sun-y': `${(Math.max(0.25, -z * 0.5 + 0.55) * 7).toFixed(1)}px`,
  } as CSSProperties;
};

/** The still picture of a chapter. The style sheet picks the one for the theme and the shape of the window. */
const posters = (baseUrl: string, chapter: number): CSSProperties =>
  Object.fromEntries(
    ['wide-day', 'wide-night', 'tall-day', 'tall-night'].map(kind => [
      `--${kind}`,
      `url("${baseUrl}home/posters/${kind}-${chapter}.webp")`,
    ]),
  );

interface HomeStageProps {
  baseUrl: string;
  nativeHostUrl: string;
}

/** The first part of the homepage: one scene that stays, and chapters that pass in front of it. */
export const HomeStage = ({ baseUrl, nativeHostUrl }: HomeStageProps): JSX.Element => {
  const [hour, setHour] = useHour();
  const dark = hour >= DUSK;
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const physicsRef = useRef<HTMLDivElement>(null);
  const codeRef = useRef<HTMLDivElement>(null);
  const trackRef = useRef<HTMLDivElement>(null);
  /** The button that started playing. The focus goes back to it. Safari does not focus it by itself. */
  const openerRef = useRef<HTMLElement | null>(null);
  const playedRef = useRef(false);
  const progressRef = useRef(0);
  const [chapter, setChapter] = useState(0);
  const [past, setPast] = useState(false);
  /** The still picture. No other one is loaded while the scene runs. */
  const [still, setStill] = useState(0);
  const [depth, setDepth] = useState(1);
  /** Somebody asked to walk in before the scene was there. Only then is loading worth a word on the button. */
  const [entering, setEntering] = useState(false);
  const handle = useScene(canvasRef, baseUrl, hour);
  const { scene, status, mode, start, page, attempt } = handle;
  /** An hour written into the live code. It counts around that chapter. */
  const [typed, setTyped] = useState<number | null>(null);
  const [stepping, setStepping] = useState<'no' | 'loading' | 'failed'>('no');
  const live = status === 'live';
  const playing = mode !== 'page';

  if (!live && still !== chapter) {
    setStill(chapter);
  }

  // On a phone the field can still be in view, and in use, when the next chapter has begun.
  if (typed !== null && Math.abs(chapter - CODE_CHAPTER) > 1) {
    setTyped(null);
  }

  // The header can turn the page to the other half of the day in the meantime.
  const written = typed !== null && typed >= DUSK === dark ? typed : null;

  const clockFor = useCallback(
    (value: number) => {
      if (written !== null) {
        return written;
      }

      return dark ? hour : Math.max(hour, Math.min(EVENING, hour + value * HOURS_PER_CHAPTER));
    },
    [dark, hour, written],
  );

  const apply = useCallback(
    (value: number) => {
      const plaza = scene();

      if (!plaza) {
        return;
      }

      plaza.progress = value;

      if (plaza.mode === 'page') {
        plaza.hour = clockFor(value);
      }

      if (value > 1.6) {
        plaza.stage.prepareWorld().catch(() => {
          // The world is asked for again when somebody steps through.
        });
      }
    },
    [clockFor, scene],
  );

  useChapter(trackRef, value => {
    progressRef.current = value;
    setChapter(Math.min(CHAPTERS - 1, Math.round(value)));
    setPast(value > CHAPTERS - 0.1);
    apply(value);
  });

  useEffect(() => {
    if (live && mode === 'page') {
      apply(progressRef.current);
    }
  }, [apply, live, mode]);

  useEffect(() => {
    if (!live || reducedMotion()) {
      return;
    }

    const move = (event: PointerEvent): void => {
      const plaza = scene();

      if (plaza && event.pointerType === 'mouse') {
        plaza.stage.pointer = [(event.clientX / innerWidth) * 2 - 1, (event.clientY / innerHeight) * 2 - 1];
      }
    };

    window.addEventListener('pointermove', move, { passive: true });

    return () => window.removeEventListener('pointermove', move);
  }, [live, scene]);

  // The header and the page around the scene are not part of this island.
  useEffect(() => {
    const { style } = document.documentElement;

    if (!live || !page) {
      return;
    }

    style.setProperty('--scene-page', page);

    return () => void style.removeProperty('--scene-page');
  }, [live, page]);

  useEffect(() => {
    const reading = chapter > 0 ? 'reading' : 'top';
    const place = past ? 'past' : reading;
    document.documentElement.dataset.scene = playing ? 'playing' : place;

    for (const part of document.querySelectorAll<HTMLElement>('.skip-link, [data-app-header], [data-home-after]')) {
      part.inert = playing;
    }
  }, [chapter, past, playing]);

  // Only the chapter about depth may take it away.
  const solid = playing || chapter !== 2;

  useEffect(() => {
    const plaza = scene();

    if (live && plaza) {
      plaza.depth = solid ? 1 : depth;
    }
  }, [depth, live, scene, solid]);

  // The page is inert while playing, so focus can only return after it is back.
  useEffect(() => {
    if (!playing && playedRef.current) {
      openerRef.current?.focus({ preventScroll: true });
    }

    playedRef.current = playing;
  }, [playing]);

  // Buttons that cannot do anything right now stay focusable, so nobody loses their place on the page.
  const playable = status === 'live' || status === 'loading' || status === 'waiting';

  const play = async (button: HTMLElement): Promise<void> => {
    if (!playable) {
      return;
    }

    openerRef.current = button;
    setEntering(true);
    const plaza = await start();
    setEntering(false);
    plaza?.stage.enterPlaza();
  };

  const stepThrough = async (button: HTMLElement): Promise<void> => {
    if (!playable) {
      return;
    }

    openerRef.current = button;
    setStepping('loading');
    const plaza = await start();

    try {
      await plaza?.stage.enterWorld();
      setStepping('no');
    } catch (error) {
      console.error('The world behind the o could not be loaded.', error);
      setStepping('failed');
    }
  };

  const stage = useCallback(() => scene()?.stage ?? null, [scene]);
  const leave = (): void => scene()?.stage.leavePlaza();
  const reset = (): void => scene()?.stage.reset();

  const run = (line: (plaza: Plaza) => void): void => {
    const plaza = scene();

    if (plaza) {
      line(plaza);
    }
  };

  const lit = handle.lit.length;
  const stars = handle.garden;

  return (
    <div
      className={css(styles, 'home')}
      data-status={status}
      data-playing={playing || undefined}
      data-low-sun={(hour > LOW_SUN && hour < NIGHT) || undefined}
      style={sunShadow(hour)}
    >
      <div className={css(styles, 'stage')}>
        <canvas key={`canvas ${attempt}`} ref={canvasRef} aria-label="The word ExoJS as a row of buildings on a wide square" role="img" />
        <div key={`still ${still}`} className={css(styles, 'poster')} style={posters(baseUrl, still)} />
        {mode === 'plaza' && (
          <PlayLayer
            stage={stage}
            leaveLabel="Back to the page"
            goal={
              <>
                <Wordmark lit={handle.lit} />
                <p>{lit === 5 ? 'All lit. Jump through the o.' : 'Walk up to each letter to light it.'}</p>
              </>
            }
            keys={PLAZA_KEYS}
            stuck={handle.stuck}
            onReset={reset}
            onLeave={leave}
          />
        )}
        {(mode === 'garden' || mode === 'passing') && (
          <PlayLayer
            stage={stage}
            quiet={mode === 'passing'}
            leaveLabel="Back through the o"
            goal={
              stars && (
                <p>
                  {stars.collected < stars.total
                    ? `${stars.collected} of ${stars.total} stars`
                    : 'Every star found. The door on the right is open.'}
                </p>
              )
            }
            keys={GARDEN_KEYS}
            onReset={reset}
            onLeave={leave}
          />
        )}
      </div>

      <div className={css(styles, 'chapters')} ref={trackRef} inert={playing}>
        <section className={css(styles, 'hero')}>
          <div className={css(styles, 'hero-copy')}>
            <h1>The TypeScript engine for 2D and 3D games</h1>
            <p>
              Build with sprites, mix them with 3D geometry in a 2.5D world, or load animated models.{' '}
              {playable ? 'This logo is a live scene you can walk into.' : 'This logo is a frame from a live scene.'}
            </p>
            <div className={css(styles, 'row')}>
              <button
                type="button"
                className={css(styles, 'block')}
                aria-disabled={!playable || undefined}
                aria-busy={entering || undefined}
                onClick={({ currentTarget }) => void play(currentTarget)}
              >
                <Glyph name="play" size={16} />
                <span>{entering ? 'Opening the scene' : 'Walk into the scene'}</span>
              </button>
              <a className={css(styles, 'link')} href={`${baseUrl}guide/getting-started/setup/`}>
                Get started
              </a>
            </div>
          </div>
          <div className={css(styles, 'hero-foot')}>
            <TimeOfDay hour={hour} onChange={setHour} />
            <Status {...handle} />
          </div>
        </section>

        <section className={css(styles, 'chapter')} data-side="left">
          <div ref={physicsRef} className={css(styles, 'copy')}>
            <h2>The logo is a level.</h2>
            <p>
              The curves that draw the wordmark also build the walls you bump into. Physics, collision and character movement come with the
              engine.
            </p>
            <button
              type="button"
              className={css(styles, 'link')}
              disabled={!live}
              onClick={() => scene()?.dropBlocks(10, physicsRef.current?.getBoundingClientRect())}
            >
              <Glyph name="down" />
              <span>Drop ten blocks</span>
            </button>
            <Modules names={['physics/3d']} />
          </div>
        </section>

        <section className={css(styles, 'chapter')}>
          <div className={css(styles, 'copy')}>
            <h2>Depth when you want it.</h2>
            <p>
              Take it away and the letters are a flat logo again. Sprites, tilemaps and meshes share one scene, one loader and one frame.
            </p>
            <Range label="Depth of the letters" min={0} max={1} step={0.05} value={depth} ends={['Flat', 'Solid']} onChange={setDepth} />
            <Modules names={['', 'spatial']} />
          </div>
        </section>

        <section className={css(styles, 'chapter')}>
          <div className={css(styles, 'copy')}>
            <h2>A 2D world behind the o.</h2>
            <p>It is made of sprites and runs in the same canvas as the letters around it. Step through and it is yours to play.</p>
            <div className={css(styles, 'row')}>
              <button
                type="button"
                className={css(styles, 'block')}
                aria-disabled={!playable || undefined}
                aria-busy={stepping === 'loading' || undefined}
                onClick={({ currentTarget }) => void stepThrough(currentTarget)}
              >
                <Glyph name="play" size={16} />
                <span>Step through</span>
              </button>
              <a className={css(styles, 'link')} href={`${baseUrl}playground/`}>
                All examples
              </a>
            </div>
            <p className={css(styles, 'notice')} role="status">
              {stepping === 'failed' && 'The 2D world could not be loaded. Check the connection and step through again.'}
            </p>
          </div>
        </section>

        <section className={css(styles, 'chapter')} data-dense>
          <div ref={codeRef} className={css(styles, 'copy')}>
            <h2>Change it from the code.</h2>
            <p>Drag or type the hour. Colour and lens changes are live too. Pick a count, then drop the blocks.</p>
            <LiveCode
              key={attempt}
              live={live}
              hour={written ?? Math.round(clockFor(CODE_CHAPTER) * 4) / 4}
              onHour={value => {
                setTyped(value);
                setHour(value);
              }}
              onRun={run}
              onDrop={count => scene()?.dropBlocks(count, codeRef.current?.getBoundingClientRect())}
            />
            <a className={css(styles, 'link')} href={`${baseUrl}playground/`}>
              Open the Playground
            </a>
          </div>
        </section>

        <section className={css(styles, 'chapter')}>
          <div className={css(styles, 'copy')}>
            <h2>Where it runs</h2>
            <dl className={css(styles, 'facts')}>
              <div>
                <dt>Web</dt>
                <dd>WebGPU, and WebGL2 where that is missing. The build is a folder of static files for any host.</dd>
              </div>
              <div>
                <dt>Windows</dt>
                <dd>
                  A <a href={nativeHostUrl}>native desktop host</a> is in the code of Next. It is not part of a release yet.
                </dd>
              </div>
            </dl>
            <CopyCommand command="npm create exo-app@latest" />
          </div>
        </section>
      </div>

      <nav className={css(styles, 'progress')} aria-label="Chapters" inert={playing || !chapter}>
        {CHAPTER_NAMES.map(([letter, name], i) => (
          <button
            key={letter}
            type="button"
            aria-label={name}
            title={name}
            aria-current={chapter === i + 1 || undefined}
            onClick={() => trackRef.current?.children[i + 1]?.scrollIntoView({ behavior: reducedMotion() ? 'auto' : 'smooth' })}
          >
            {letter}
          </button>
        ))}
      </nav>
    </div>
  );
};
