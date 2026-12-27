// @vitest-environment node
import { expect, it, vi } from 'vitest';

import { createProject } from '../../site/src/lib/project-files';
import { createProjectStore } from '../../site/src/lib/project-store';
import { configureUrls } from '../../site/src/lib/url-builder';

it('lists only summaries through a cursor while preserving unreadable records and waiting for the transaction', async () => {
  const project = createProject({
    name: 'Gallery summary',
    engine: { versionId: 'current', packageVersion: '0.20.0', sourceSha: 'sha' },
    entryPath: 'main.ts',
    files: {
      'main.ts': { kind: 'text', content: 'const source = true;' },
      'public/image.bin': { kind: 'asset', blob: new Blob([new Uint8Array([4, 8, 15])]) },
    },
  });
  Object.assign(project.engine, { extra: project.files });
  const records = [project, { id: 'damaged', schemaVersion: 99 }];
  let ready!: () => void;
  const exhausted = new Promise<void>(resolve => {
    ready = resolve;
  });
  const transaction = {} as IDBTransaction;
  const request = {} as IDBRequest;

  const finishRequest = (value: unknown): void => {
    Object.defineProperty(request, 'result', { configurable: true, value });
    request.onsuccess?.(new Event('success'));
  };

  const getAll = vi.fn(() => {
    queueMicrotask(() => {
      finishRequest(structuredClone(records));
      ready();
    });

    return request;
  });
  const openCursor = vi.fn(() => {
    let position = 0;

    const advance = (): void => {
      const value = records[position++];
      finishRequest(value ? { value: structuredClone(value), continue: () => queueMicrotask(advance) } : null);

      if (!value) {
        ready();
      }
    };

    queueMicrotask(advance);

    return request;
  });
  Object.assign(transaction, {
    objectStore: () => ({ getAll, openCursor }),
    abort: () => queueMicrotask(() => transaction.onabort?.(new Event('abort'))),
  });

  const complete = (): void => {
    transaction.oncomplete?.(new Event('complete'));
  };

  const database = {
    objectStoreNames: { contains: (name: string) => ['projects', 'migrations'].includes(name) },
    transaction: () => transaction,
    close: () => undefined,
  };
  const store = createProjectStore({
    indexedDB: {
      open: () => {
        const opening = { result: database } as unknown as IDBOpenDBRequest;
        queueMicrotask(() => opening.onsuccess?.(new Event('success')));

        return opening;
      },
    } as unknown as IDBFactory,
    broadcast: false,
  });

  try {
    let settled = false;
    const listing = store.list().then(value => {
      settled = true;

      return value;
    });
    await exhausted;
    expect(settled).toBe(false);
    complete();
    const listed = await listing;
    expect(listed.projects).toEqual([
      {
        id: project.id,
        name: project.name,
        updatedAt: project.updatedAt,
        engine: { versionId: 'current', packageVersion: '0.20.0', sourceSha: 'sha' },
      },
    ]);
    expect(getAll).not.toHaveBeenCalled();
    expect(openCursor).toHaveBeenCalledOnce();
    expect(listed.issues).toEqual([expect.objectContaining({ id: 'damaged', code: 'schema' })]);
    expect(records).toHaveLength(2);
  } finally {
    store.dispose();
  }
});

it('reports unavailable durable storage without mutating or discarding the working project', async () => {
  const store = createProjectStore({
    indexedDB: () => {
      throw new DOMException('Denied', 'SecurityError');
    },
    broadcast: false,
  });
  const project = createProject({
    name: 'Keep me',
    engine: { versionId: 'current', packageVersion: '0.20.0', sourceSha: 'sha' },
    entryPath: 'main.ts',
    files: { 'main.ts': { kind: 'text', content: 'const saved = true;' } },
  });
  await expect(store.save(project, 0)).rejects.toMatchObject({ code: 'unavailable' });
  expect(project.files['main.ts']).toEqual({ kind: 'text', content: 'const saved = true;' });
  expect(project.revision).toBe(0);
  store.dispose();
});

it.each([
  ['QuotaExceededError', 'quota'],
  ['VersionError', 'schema'],
])('preserves the reason for a %s storage failure', async (name, code) => {
  const store = createProjectStore({
    indexedDB: () => {
      throw new DOMException('Storage failed', name);
    },
    broadcast: false,
  });
  await expect(store.list()).rejects.toMatchObject({ code });
  store.dispose();
});

it('loads assets into memory, fetches lost site resources again and keeps what stays unreadable', async () => {
  const project = createProject({
    name: 'Assets',
    engine: { versionId: 'current', packageVersion: '0.20.0', sourceSha: 'sha' },
    entryPath: 'main.ts',
    files: {
      'main.ts': { kind: 'text', content: 'const source = true;' },
      'public/image.png': { kind: 'asset', blob: new Blob([new Uint8Array([4, 8, 15])], { type: 'image/png' }) },
      'public/lost.png': { kind: 'asset', blob: new Blob([new Uint8Array([16])], { type: 'image/png' }) },
      'public/vendor/fonts/lost.woff2': { kind: 'asset', blob: new Blob([new Uint8Array([23])], { type: 'font/woff2' }) },
    },
  });
  const font = project.files['public/vendor/fonts/lost.woff2'];
  const [image, lost] = [project.files['public/image.png'], project.files['public/lost.png']];

  if (image?.kind !== 'asset' || lost?.kind !== 'asset' || font?.kind !== 'asset') {
    throw new Error('The test project needs assets.');
  }

  lost.blob.arrayBuffer = font.blob.arrayBuffer = () =>
    Promise.reject(new DOMException('The object can not be found here.', 'NotFoundError'));
  const fetched = vi.fn((_url: string) => Promise.resolve(new Response(new Uint8Array([42]))));
  vi.stubGlobal('fetch', fetched);
  configureUrls({ baseUrl: 'https://site.test/ExoJS/' });
  const transaction = {} as IDBTransaction;

  const get = (): IDBRequest => {
    const request = { result: project } as unknown as IDBRequest;
    queueMicrotask(() => {
      request.onsuccess?.(new Event('success'));
      transaction.oncomplete?.(new Event('complete'));
    });

    return request;
  };

  Object.assign(transaction, { objectStore: () => ({ get }) });
  const database = { objectStoreNames: { contains: () => true }, transaction: () => transaction, close: () => undefined };
  const store = createProjectStore({
    indexedDB: {
      open: () => {
        const opening = { result: database } as unknown as IDBOpenDBRequest;
        queueMicrotask(() => opening.onsuccess?.(new Event('success')));

        return opening;
      },
    } as unknown as IDBFactory,
    broadcast: false,
  });

  try {
    const loaded = (await store.load(project.id))!;
    const copy = loaded.files['public/image.png'];

    if (copy?.kind !== 'asset') {
      throw new Error('The asset is missing.');
    }

    expect(copy.blob).not.toBe(image.blob);
    expect(copy.blob.type).toBe('image/png');
    expect([...new Uint8Array(await copy.blob.arrayBuffer())]).toEqual([4, 8, 15]);
    expect(loaded.files['public/lost.png']).toBe(lost);
    const restored = loaded.files['public/vendor/fonts/lost.woff2'];
    expect(restored?.kind === 'asset' && [...new Uint8Array(await restored.blob.arrayBuffer())]).toEqual([42]);
    expect(fetched).toHaveBeenCalledOnce();
    expect(fetched.mock.calls[0]![0]).toMatch(/vendor\/fonts\/lost\.woff2$/);
    expect(loaded.files['main.ts']).toEqual(project.files['main.ts']);
  } finally {
    vi.unstubAllGlobals();
    store.dispose();
  }
});
