import { type ReactNode, useEffect, useRef, useState } from 'react';

import type { CatalogEntry } from '../lib/examples-catalog';
import { getMissingCapabilities } from '../lib/runtime-support';
import type { Example } from '../lib/types';
import { configureUrlsFromLocation } from '../lib/url-builder';
import { EditorPreview } from './EditorPreview';
import styles from './GuideExamplePreview.module.scss';
import { useClientValue } from './react-utils';
import { usePopover } from './usePopover';

interface GuideExamplePreviewProps {
  playgroundHref: string;
  entryOnly: boolean;
  sourceHref: string;
  baseUrl: string;
  chapter: string;
  example: CatalogEntry;
  children: ReactNode;
}
type Stage = 'paused' | 'loading' | 'running' | 'error';

// Only reviewed, silent scenes without controls can start without a gesture.
const illustrations = new Set([
  'guide-fixtures/falling-box.js',
  'guide-fixtures/basic-emitter.js',
  'guide-fixtures/basic-lightmap.js',
  'guide-fixtures/component-motion.js',
  'guide-fixtures/pooled-projectiles.js',
  'geometry-graphics/mesh-deformed-grid.js',
  'sprites-textures/sprite-basics.js',
  'guide-fixtures/text-styles.js',
  'guide-fixtures/bitmap-layout.js',
]);

export const GuideExamplePreview = ({
  entryOnly,
  sourceHref,
  baseUrl,
  chapter,
  example,
  children,
  playgroundHref,
}: GuideExamplePreviewProps): JSX.Element => {
  const ready = useClientValue(() => true, false);
  const [stage, setStage] = useState<Stage>('paused');
  const [source, setSource] = useState('');
  const [code, setCode] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [download, setDownload] = useState('');
  const runRef = useRef<HTMLButtonElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const sceneRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDetailsElement>(null);
  const closeMenu = usePopover(menuRef);
  const passive = illustrations.has(example.path);
  const [visible, setVisible] = useState(false);
  const [automatic, setAutomatic] = useState(true);
  const prepared = passive && automatic && ready;
  const [requested, setRequested] = useState(false);
  const tabsRef = useRef<HTMLDivElement>(null);
  const playing = !code && (passive ? visible && (automatic || requested) : requested);
  const active = playing && stage !== 'error';
  const ref = `${chapter}/${example.slug}`;
  const meta: Example = { ...example, backend: example.backend === 'webgpu' ? 'webgpu' : 'core', section: chapter };
  const missing = stage === 'error' ? getMissingCapabilities(example.capabilities ?? []) : null;
  const hardware = example.capabilities?.filter(cap => ['gamepad', 'audio', 'touch', 'webgpu'].includes(cap));
  let label = passive || hardware?.includes('audio') ? 'Play' : 'Interact';

  if (active) {
    label = passive ? 'Stop' : 'Done';
  } else if (stage === 'error') {
    label = 'Retry';
  }

  useEffect(() => {
    configureUrlsFromLocation(baseUrl);
  }, [baseUrl]);

  const stop = (): void => {
    setRequested(false);
    setAutomatic(false);
    setStage('paused');
  };

  useEffect(() => {
    const field = sceneRef.current!;
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
    let intersects = false;

    const visibility = (): void => {
      setVisible(!document.hidden && intersects);

      if (passive && (document.hidden || !intersects)) {
        setStage(previous => (previous === 'running' ? 'paused' : previous));
      }

      if (document.hidden && !passive) {
        stop();
      }
    };

    const hide = (): void => {
      setVisible(false);
      setStage('paused');

      if (!passive) {
        stop();
      }
    };

    const preference = (): void => {
      if (passive && motion.matches) {
        stop();
      }
    };

    preference();
    const observer = new IntersectionObserver(
      ([entry]) => {
        intersects = entry.isIntersecting && entry.intersectionRatio > 0;
        visibility();
      },
      { threshold: [0, 0.001] },
    );
    observer.observe(field);
    motion.addEventListener('change', preference);
    document.addEventListener('visibilitychange', visibility);
    window.addEventListener('pagehide', hide);
    window.addEventListener('pageshow', visibility);

    return () => {
      observer.disconnect();
      motion.removeEventListener('change', preference);
      document.removeEventListener('visibilitychange', visibility);
      window.removeEventListener('pagehide', hide);
      window.removeEventListener('pageshow', visibility);
    };
  }, [passive]);

  // A click is intentional. Focus changes, keyboard resize and touch scrolling
  // are not evidence that the reader has left a scene.
  useEffect(() => {
    if (passive || !requested) {
      return;
    }

    const outside = (event: Event): void => {
      if (event.target instanceof Node && !rootRef.current?.contains(event.target)) {
        stop();
      }
    };

    const escape = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !event.isComposing && !event.defaultPrevented) {
        stop();
        runRef.current?.focus({ preventScroll: true });
      }
    };

    document.addEventListener('click', outside, true);
    document.addEventListener('keydown', escape);
    document.addEventListener('guide-activate', stop);

    return () => {
      document.removeEventListener('click', outside, true);
      document.removeEventListener('keydown', escape);
      document.removeEventListener('guide-activate', stop);
    };
  }, [passive, requested]);

  useEffect(() => {
    // Hydration starts near the viewport. Only prepare source until the stage is visible.
    const warm = prepared && !code && !window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    if ((!active && !warm) || source || stage === 'error') {
      return;
    }

    const controller = new AbortController();
    void fetch(`${baseUrl}examples/${example.path}`, { signal: controller.signal })
      .then(async response => {
        if (!response.ok) {
          throw new Error(response.statusText);
        }

        const text = await response.text();

        if (!controller.signal.aborted) {
          // Keep the Guide lifetime out of the editable and exported program.
          setSource(`${text}
{
  const release = () => {
    const owner = typeof app !== 'undefined' ? app : typeof application !== 'undefined' ? application : null;
    void owner?.destroy();
  };
  if (window.frameElement) window.addEventListener('pagehide', release, { once: true });
  else release();
}`);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setStage('error');
        }
      });

    return () => controller.abort();
  }, [active, baseUrl, code, example.path, prepared, source, stage]);

  useEffect(() => {
    if (!active || stage === 'running') {
      return;
    }

    const timeout = setTimeout(() => setStage('error'), 30000);

    return () => clearTimeout(timeout);
  }, [active, stage]);

  const selectTab = (next: boolean): void => {
    if (next && active) {
      setRequested(false);
      setStage('paused');
    }

    setCode(next);
  };

  const dismiss = (): void => {
    if (menuRef.current) {
      menuRef.current.open = false;
      menuRef.current.querySelector('summary')?.focus({ preventScroll: true });
    }
  };

  const copy = async (): Promise<void> => {
    dismiss();

    try {
      const listing = rootRef.current?.querySelector('pre code');

      if (!listing?.textContent) {
        throw new Error('Missing source');
      }

      await navigator.clipboard.writeText(listing.textContent);
      setDownload(entryOnly ? 'Entry file copied. Download the project for its dependencies.' : 'Source copied.');
    } catch {
      setDownload('Could not copy. Select the text in Code.');
    }
  };

  const downloadSource = async () => {
    dismiss();
    setDownload('Preparing project...');

    try {
      const [{ loadGuideProject }, { downloadProject }] = await Promise.all([
        import('../lib/project-source'),
        import('../lib/project-export'),
      ]);
      await downloadProject(await loadGuideProject(meta));
      setDownload('');
    } catch (error) {
      setDownload(error instanceof Error ? error.message : 'Project download failed. Try again.');
    }
  };

  return (
    <div ref={rootRef} className={styles.root} data-mode={passive ? 'passive' : 'interactive'}>
      <div className={styles.bar}>
        <strong>{example.title}</strong>
        {hardware?.map(cap => (
          <small key={cap}>{cap}</small>
        ))}
        <div
          role="tablist"
          aria-label={example.title}
          ref={tabsRef}
          onKeyDown={event => {
            if (['ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(event.key)) {
              event.preventDefault();
              const next = event.key === 'End' || (event.key !== 'Home' && !code);
              selectTab(next);
              tabsRef.current?.querySelectorAll('button')[Number(next)]?.focus();
            }
          }}
        >
          {['Scene', 'Code'].map((name, index) => (
            <button
              type="button"
              key={name}
              id={`${ref + name}Tab`}
              role="tab"
              aria-selected={code === Boolean(index)}
              aria-controls={ref + name}
              tabIndex={code === Boolean(index) ? 0 : -1}
              onClick={() => selectTab(Boolean(index))}
            >
              {name}
            </button>
          ))}
        </div>
        <button
          ref={runRef}
          type="button"
          className={styles.control}
          data-running={active && stage === 'running'}
          disabled={!ready || code}
          onClick={event => {
            if (!event.isTrusted) {
              return;
            }

            if (active) {
              stop();

              return;
            }

            if (!passive) {
              document.dispatchEvent(new Event('guide-activate'));
            }

            setStage('loading');

            if (stage === 'error') {
              setSource('');
            }

            setRequested(true);
          }}
        >
          {label}
        </button>
        <details ref={menuRef} className={styles.menu} onKeyDown={closeMenu}>
          <summary aria-label="Example options">•••</summary>
          <div>
            <a href={playgroundHref}>Edit in Playground</a>
            <button type="button" onClick={() => void copy()}>
              {entryOnly ? 'Copy entry file' : 'Copy full source'}
            </button>
            <button type="button" onClick={() => void downloadSource()} disabled={download === 'Preparing project...'}>
              Download project
            </button>
            <a href={sourceHref}>View on GitHub</a>
          </div>
        </details>
      </div>
      {download && (
        <div role="status" className={styles.launch}>
          {download}
        </div>
      )}
      <div role="tabpanel" hidden={code} id={`${ref}Scene`} aria-labelledby={`${ref}SceneTab`}>
        <div ref={sceneRef} className={styles.stage}>
          {active && source && (
            <EditorPreview
              guideMode={passive ? 'passive' : 'interactive'}
              onEscape={
                source.includes('Keyboard.Escape')
                  ? undefined
                  : () => {
                      stop();
                      runRef.current?.focus({ preventScroll: true });
                    }
              }
              exampleMeta={meta}
              selectedVersionId="current"
              sourceCode={source}
              onExecutionStatus={status => setStage(status === 'updated' ? 'running' : 'error')}
            />
          )}
          {(!active || stage !== 'running') && (
            <div className={styles.poster}>
              <img src={`${baseUrl}guide-posters/${ref}.webp`} loading="lazy" alt="" width="960" height="540" />
              {stage !== 'error' && <span role="status">{active ? 'Loading scene...' : 'Paused'}</span>}
            </div>
          )}
        </div>
        <div className={styles.launch}>
          {stage === 'error' ? (
            <span role="alert">
              {missing?.length
                ? `This scene needs ${missing.join(', ')} support.`
                : 'Could not start this scene. Check your connection or open the Playground for details.'}
            </span>
          ) : (
            example.description
          )}
        </div>
      </div>
      <div role="tabpanel" hidden={!code} id={`${ref}Code`} aria-labelledby={`${ref}CodeTab`} data-pagefind-ignore>
        <div className="guide-code" data-expanded={expanded}>
          <div className="code-tools">
            <span>{example.slug}.ts</span>
            <button type="button" onClick={() => void copy()}>
              Copy
            </button>
          </div>
          {entryOnly && <div className="code-context">This entry file needs other files. Download the project from Example options.</div>}
          <div className={styles.listing} role="region" aria-label="Example source" tabIndex={0}>
            {children}
          </div>
          <button type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
            {expanded ? 'Collapse source' : 'Show full source'}
          </button>
        </div>
      </div>
    </div>
  );
};
