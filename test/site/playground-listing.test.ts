// @vitest-environment jsdom
import { createRequire } from 'node:module';
import { resolve } from 'node:path';

import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const siteRequire = createRequire(resolve('site/package.json'));
const { act, createElement } = siteRequire('react');
const { createRoot } = siteRequire('react-dom/client');

const listSavedWork = vi.fn(async () => ({ projects: [], issues: [] }));
vi.doMock('../../site/src/lib/project-library', () => ({ listSavedWork }));
vi.doMock('../../site/src/components/ExampleBrowser', () => ({ ExampleBrowser: () => null }));
vi.doMock('../../site/src/components/PlaygroundGallery', () => ({
  PlaygroundGallery: ({ savedWorkReady }: { savedWorkReady: boolean }) =>
    createElement('section', { 'data-saved-work-ready': savedWorkReady }),
}));
const { Playground } = await import('../../site/src/components/Playground');

let root: ReturnType<typeof createRoot>;
let host: HTMLDivElement;

const mount = async (address: string): Promise<void> => {
  window.history.replaceState(null, '', address);
  await act(async () => root.render(createElement(Playground, { baseUrl: '/' })));
  await act(async () => new Promise(done => setTimeout(done, 20)));
};

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 404 }));
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  listSavedWork.mockClear();
  vi.unstubAllGlobals();
});

it('reads the saved work for the gallery', async () => {
  await mount('/playground/');
  expect(listSavedWork).toHaveBeenCalled();
});

it.each(['/playground/#/current/spatial/tide-runner', '/playground/?project=abc'])(
  'leaves the saved work alone while %s is opening',
  async address => {
    await mount(address);
    expect(listSavedWork).not.toHaveBeenCalled();
  },
);

it('does not mark a gallery return ready until the newest saved-work listing completes', async () => {
  const pending: Array<() => void> = [];
  const delayed = (): Promise<{ projects: []; issues: [] }> =>
    new Promise(resolve => pending.push(() => resolve({ projects: [], issues: [] })));
  const ready = (): string | null | undefined => host.querySelector('section')?.getAttribute('data-saved-work-ready');

  const navigate = async (address: string): Promise<void> => {
    await act(async () => {
      window.history.replaceState(null, '', address);
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
  };

  await mount('/playground/');
  expect(ready()).toBe('true');
  await navigate('/playground/#/current/spatial/tide-runner');
  listSavedWork.mockImplementationOnce(delayed).mockImplementationOnce(delayed);
  await navigate('/playground/');
  expect(ready()).toBe('false');
  await navigate('/playground/');
  expect(pending).toHaveLength(2);
  await act(async () => pending[0]!());
  expect(ready()).toBe('false');
  await act(async () => pending[1]!());
  expect(ready()).toBe('true');
});
