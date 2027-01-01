import { lazy, Suspense, useEffect, useRef, useState } from 'react';

import { Glyph } from '../components/Glyph';
import { css } from '../components/react-utils';
import { appInfo } from '../lib/app-info';
import { siteBuild } from '../lib/site-build-info';
import type { Example } from '../lib/types';
import { configureUrlsFromLocation } from '../lib/url-builder';
import styles from './HomeUses.module.scss';

const EditorPreview = lazy(async () => ({ default: (await import('../components/EditorPreview')).EditorPreview }));

export interface HomeUse {
  readonly name: string;
  readonly text: string;
  readonly examples: readonly Example[];
}

interface HomeUsesProps {
  baseUrl: string;
  uses: readonly HomeUse[];
}

const withoutExtension = (path: string): string => path.replace(/\.js$/, '');

/** The kinds of work the engine is made for, each shown by examples that run right here. */
export const HomeUses = ({ baseUrl, uses }: HomeUsesProps): JSX.Element => {
  const [use, setUse] = useState(0);
  const launchRef = useRef<HTMLButtonElement>(null);
  const [source, setSource] = useState<string | null>(null);
  const [state, setState] = useState<'still' | 'loading' | 'running' | 'failed'>('still');
  /** The example that was asked to run last. An answer for any other one comes too late. */
  const wantedRef = useRef('');
  const example = uses[use]?.examples[0];

  useEffect(() => {
    configureUrlsFromLocation(baseUrl);
  }, [baseUrl]);

  const show = (nextUse: number): void => {
    setUse(nextUse);

    setSource(null);
    setState('still');
    wantedRef.current = '';
  };

  useEffect(() => {
    const hide = () => {
      if (document.hidden) {
        wantedRef.current = '';
        setSource(null);
        setState('still');
      }
    };

    document.addEventListener('visibilitychange', hide);

    return () => document.removeEventListener('visibilitychange', hide);
  }, []);

  const run = async (path: string): Promise<void> => {
    setState('loading');
    wantedRef.current = path;

    try {
      const response = await fetch(`${baseUrl}examples/${path}`);

      if (!response.ok) {
        throw new Error(`${path} answered ${response.status}.`);
      }

      const text = await response.text();

      if (wantedRef.current === path) {
        setSource(text);
        setState('running');
      }
    } catch (error) {
      console.error('The example could not be loaded.', error);

      if (wantedRef.current === path) {
        setState('failed');
      }
    }
  };

  const image = (path: string): string => `${baseUrl}home/examples/${withoutExtension(path).split('/').at(-1) ?? ''}.webp`;

  return (
    <section id="capabilities" className={css(styles, 'uses')}>
      <div className={css(styles, 'text')}>
        <h2>What you can build</h2>
        <div role="group" aria-label="Playable examples">
          {uses.map((item, i) => (
            <button key={item.name} type="button" aria-pressed={i === use} onClick={() => show(i)}>
              <strong>{item.name}</strong>
              <span>{item.text}</span>
            </button>
          ))}
        </div>
      </div>
      {example && (
        <div className={css(styles, 'stage')}>
          <div className={css(styles, 'screen')}>
            {state === 'running' ? (
              <Suspense fallback={<img src={image(example.path)} alt="" width="960" height="540" />}>
                <EditorPreview key={example.path} sourceCode={source} exampleMeta={example} selectedVersionId="current" />
              </Suspense>
            ) : (
              <>
                <img src={image(example.path)} alt="" width="960" height="540" loading="lazy" />
                <button
                  ref={launchRef}
                  type="button"
                  disabled={state === 'loading'}
                  onClick={() => void run(example.path)}
                  aria-busy={state === 'loading' || undefined}
                >
                  <Glyph name="play" size={16} />
                  {{ failed: 'Try again', loading: 'Starting...', still: 'Run example', running: 'Run example' }[state]}
                </button>
              </>
            )}
          </div>
          <div className={css(styles, 'foot')}>
            <div>
              <strong>{example.title}</strong>
              <p>{state === 'failed' ? 'The example could not be loaded.' : example.description}</p>
              <a href={`${baseUrl}playground/?version=current&example=${withoutExtension(example.path)}`}>Open in Playground</a>{' '}
              <a href={`${appInfo.repositoryUrl}/blob/${siteBuild.sourceSha}/examples/${withoutExtension(example.path)}.ts`}>Source</a>
            </div>
            {state === 'running' && (
              <button
                type="button"
                onClick={() => {
                  show(use);
                  requestAnimationFrame(() => launchRef.current?.focus({ preventScroll: true }));
                }}
              >
                Stop
              </button>
            )}
          </div>
        </div>
      )}
    </section>
  );
};
