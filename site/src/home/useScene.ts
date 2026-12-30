import { type RefObject, useCallback, useEffect, useRef, useState } from 'react';

import type { GardenState } from './runtime/garden';
import type { LetterId } from './runtime/level';
import type { Mode, Plaza } from './runtime/plaza';
import { SceneSession, type SceneStatus } from './SceneSession';

const REDUCED = '(prefers-reduced-motion: reduce)';

export interface SceneHandle {
  /** The scene while there is one, on the screen or not. */
  scene(): Plaza | null;
  readonly status: SceneStatus;
  readonly backend: string;
  readonly mode: Mode;
  readonly garden: GardenState | null;
  readonly lit: readonly LetterId[];
  /** The visitor pushes against something without getting anywhere. */
  readonly stuck: boolean;
  /** Colour of the ground, for the page around the scene. */
  readonly page: string;
  /** Changes when the scene needs a fresh canvas. Use it as the key of the canvas. */
  readonly attempt: number;
  start(): Promise<Plaza | null>;
  /** Shows the still picture instead, until the next start. */
  rest(): void;
  /** Throws the scene away and starts it on a new canvas. */
  restart(): void;
}

const hasGraphics = (): boolean => {
  if ('gpu' in navigator) {
    return true;
  }

  try {
    const context = document.createElement('canvas').getContext('webgl2');
    context?.getExtension('WEBGL_lose_context')?.loseContext();

    return context !== null;
  } catch {
    return false;
  }
};

/** The device saves data, or has so little memory that the scene should wait to be asked for. */
const constrained = (): boolean => {
  const { connection, deviceMemory } = navigator as Navigator & { connection?: { saveData?: boolean }; deviceMemory?: number };

  return Boolean(connection?.saveData) || (deviceMemory ?? 8) <= 2;
};

/** What the first frame needs. Asked for together with the engine instead of after it. */
const FIRST = [
  'plaza/plaza.glb',
  'plaza/letters-day.webp',
  'plaza/letters-night.webp',
  'plaza/ground-day.webp',
  'plaza/ground-night.webp',
  'figure/ixa.glb',
  'figure/ixa.clips.json',
] as const;

const preload = (assets: string): void => {
  for (const file of FIRST) {
    const href = assets + file;

    if (!document.head.querySelector(`link[href="${href}"]`)) {
      const link = document.createElement('link');
      Object.assign(link, { rel: 'preload', as: 'fetch', crossOrigin: 'anonymous', href });
      document.head.append(link);
    }
  }
};

/** Runs once the page has painted its text, its fonts and the still picture. */
const whenIdle = (run: () => void): (() => void) => {
  // Safari has no idle callback.
  if (typeof window.requestIdleCallback !== 'function') {
    const timer = setTimeout(run, 200);

    return () => clearTimeout(timer);
  }

  const handle = window.requestIdleCallback(run, { timeout: 1500 });

  return () => window.cancelIdleCallback(handle);
};

/** Owns the scene of the homepage. `?backend=webgl2` runs it without WebGPU, to compare the two. */
export const useScene = (canvasRef: RefObject<HTMLCanvasElement | null>, baseUrl: string, hour: number): SceneHandle => {
  const plazaRef = useRef<Plaza | null>(null);
  const sessionRef = useRef<SceneSession<Plaza> | null>(null);
  const hourRef = useRef(hour);
  const [status, setStatus] = useState<SceneStatus>('waiting');
  const [backend, setBackend] = useState('');
  const [mode, setMode] = useState<Mode>('page');
  const [garden, setGarden] = useState<GardenState | null>(null);
  const [lit, setLit] = useState<readonly LetterId[]>([]);
  const [stuck, setStuck] = useState(false);
  const [page, setPage] = useState('');
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    hourRef.current = hour;
  }, [hour]);

  useEffect(() => {
    const element = canvasRef.current;

    if (!element) {
      return;
    }

    const calm = matchMedia(REDUCED).matches;
    const assets = `${baseUrl}home/`;
    const current = new SceneSession<Plaza>({
      supported: hasGraphics,
      create: async events => {
        preload(assets);
        const { Plaza } = await import('./runtime/plaza');
        const plaza = await Plaza.create({
          canvas: element,
          assets,
          garden: `${baseUrl}vendor/exojs-assets/media/images/`,
          backend: new URLSearchParams(location.search).get('backend') === 'webgl2' ? 'webgl2' : 'auto',
          hour: hourRef.current,
          calm,
          ...events,
          onMode: setMode,
          onGarden: setGarden,
          onLit: setLit,
          onStuck: setStuck,
          onPage: setPage,
        });

        // A slow start can end after the visitor already began a new one.
        if (sessionRef.current === current) {
          plazaRef.current = plaza;
          setBackend(plaza.backend);
        }

        return plaza;
      },
      onStatus: next => {
        if (next === 'lost' || next === 'failed') {
          plazaRef.current?.stage.stop();
        }

        setStatus(next);
      },
    });
    sessionRef.current = current;

    const seen = new IntersectionObserver(([entry]) => {
      if (entry) {
        current.visible = entry.isIntersecting;
      }
    });
    const sized = new ResizeObserver(() => plazaRef.current?.refit());
    seen.observe(element);
    sized.observe(element);
    const start = (): void => void current.start();
    let cancel: (() => void) | undefined;

    if (attempt) {
      start();
    } else if (!calm && !constrained()) {
      cancel = whenIdle(start);
    }

    return () => {
      cancel?.();
      seen.disconnect();
      sized.disconnect();
      sessionRef.current = null;
      plazaRef.current = null;
      void current.destroy();
    };
  }, [attempt, baseUrl, canvasRef]);

  const scene = useCallback(() => plazaRef.current, []);
  const start = useCallback(() => sessionRef.current?.start() ?? Promise.resolve(null), []);
  const rest = useCallback(() => sessionRef.current?.rest(), []);
  const restart = useCallback(() => {
    setStatus('waiting');
    setMode('page');
    setGarden(null);
    setLit([]);
    setStuck(false);
    setAttempt(count => count + 1);
  }, []);

  return { scene, status, backend, mode, garden, lit, stuck, page, attempt, start, rest, restart };
};
