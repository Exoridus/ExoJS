import { type ReactNode, useEffect, useRef, useState } from 'react';

import type { CatalogEntry } from '../lib/examples-catalog';
import { getMissingCapabilities } from '../lib/runtime-support';
import type { Example } from '../lib/types';
import { configureUrlsFromLocation } from '../lib/url-builder';
import { EditorPreview } from './EditorPreview';
import styles from './GuideExamplePreview.module.scss';
import { useClientValue } from './react-utils';

interface GuideExamplePreviewProps {
  playgroundHref: string;
  baseUrl: string;
  chapter: string;
  example: CatalogEntry;
  children: ReactNode;
}
type Stage = 'paused' | 'loading' | 'running' | 'error';

export const GuideExamplePreview = ({ baseUrl, chapter, example, children, playgroundHref }: GuideExamplePreviewProps): JSX.Element => {
  const ready = useClientValue(() => true, false);
  const [stage, setStage] = useState<Stage>('paused');
  const [source, setSource] = useState('');
  const [code, setCode] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [download, setDownload] = useState('');
  const runRef = useRef<HTMLButtonElement>(null);
  const stopRef = useRef<HTMLButtonElement>(null);
  const tabsRef = useRef<HTMLDivElement>(null);
  const active = stage === 'running' || stage === 'loading';
  const ref = `${chapter}/${example.slug}`;
  const meta: Example = { ...example, backend: example.backend === 'webgpu' ? 'webgpu' : 'core', section: chapter };
  const missing = stage === 'error' ? getMissingCapabilities(example.capabilities ?? []) : null;
  const hardware = example.capabilities?.filter(cap => ['gamepad', 'audio', 'touch', 'webgpu'].includes(cap));
  useEffect(() => {
    configureUrlsFromLocation(baseUrl);
  }, [baseUrl]);
  useEffect(() => {
    if (stage !== 'loading') {
      return;
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => setStage('error'), 30000);
    void fetch(`${baseUrl}examples/${example.path}`, { signal: controller.signal })
      .then(async response => {
        if (!response.ok) {
          throw new Error(response.statusText);
        }

        const text = await response.text();

        if (!controller.signal.aborted) {
          setSource(text);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setStage('error');
        }
      });

    return () => {
      clearTimeout(timeout);
      controller.abort();
    };
  }, [baseUrl, example.path, stage]);
  // Switching tabs must leave focus in the tablist, including during retry.
  const previousStageRef = useRef(stage);
  useEffect(() => {
    const previous = previousStageRef.current;
    previousStageRef.current = stage;

    if (previous === stage) {
      return;
    }

    if (stage === 'loading') {
      stopRef.current?.focus({ preventScroll: true });
    } else if (stage === 'paused' && code) {
      tabsRef.current?.querySelector<HTMLButtonElement>('[aria-selected="true"]')?.focus({ preventScroll: true });
    } else if (!code && (stage === 'paused' || (stage === 'error' && document.activeElement === document.body))) {
      runRef.current?.focus({ preventScroll: true });
    }
  }, [stage, code]);

  const downloadSource = async () => {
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
    <div className={styles.root}>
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
              setCode(next);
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
              onClick={() => setCode(Boolean(index))}
            >
              {name}
            </button>
          ))}
        </div>
        {active && (
          <button
            ref={stopRef}
            type="button"
            className={styles.stop}
            data-running={stage === 'running'}
            onClick={() => {
              setStage('paused');
              setSource('');
            }}
          >
            Stop
          </button>
        )}
        <a href={playgroundHref}>Open in Playground ↗</a>
      </div>
      <div role="tabpanel" hidden={code} id={`${ref}Scene`} aria-labelledby={`${ref}SceneTab`}>
        <div className={styles.stage}>
          {active && source && (
            <EditorPreview
              exampleMeta={meta}
              selectedVersionId="current"
              sourceCode={source}
              onExecutionStatus={status => {
                const next = status === 'updated' ? 'running' : 'error';
                setStage(previous => (previous === 'loading' || previous === 'running' ? next : previous));
              }}
            />
          )}
          {stage !== 'running' && (
            <div className={styles.poster}>
              <img src={`${baseUrl}guide-posters/${ref}.webp`} loading="lazy" alt="" width="960" height="540" />
              {stage !== 'error' && <span role="status">{stage === 'loading' ? 'Loading scene...' : 'Paused'}</span>}
            </div>
          )}
        </div>
        {!active && (
          <div className={styles.launch}>
            <button
              ref={runRef}
              type="button"
              disabled={!ready}
              onClick={() => {
                setSource('');
                setStage('loading');
              }}
            >
              {stage === 'error' ? 'Retry' : '▶ Run scene'}
            </button>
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
        )}
      </div>
      <div role="tabpanel" hidden={!code} id={`${ref}Code`} aria-labelledby={`${ref}CodeTab`} data-pagefind-ignore>
        <div className="guide-code" data-expanded={expanded}>
          <div className="code-tools">
            <span>{example.slug}.ts</span>
            <button type="button" onClick={() => void downloadSource()} disabled={download === 'Preparing project...'}>
              Download project
            </button>
            <button type="button" data-copy data-full>
              Copy source
            </button>
          </div>
          {download && <div role="status">{download}</div>}
          <div className="code-context">Copy the entry file or download the project with its dependencies and assets.</div>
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
