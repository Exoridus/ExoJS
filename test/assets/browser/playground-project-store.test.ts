import { createProject } from '../../../site/src/lib/project-files';
import { createProjectStore, type ProjectStore } from '../../../site/src/lib/project-store';

const stores: ProjectStore[] = [];
const names: string[] = [];

const createStore = (name?: string): ProjectStore => {
  const databaseName = name ?? `exojs-playground-test-${crypto.randomUUID()}`;

  if (!names.includes(databaseName)) {
    names.push(databaseName);
  }

  const store = createProjectStore({ databaseName });
  stores.push(store);

  return store;
};

const project = () =>
  createProject({
    name: 'Durable scene',
    engine: { versionId: 'current', packageVersion: '0.20.0', sourceSha: 'exact-next' },
    entryPath: 'src/main.ts',
    files: {
      'src/main.ts': { kind: 'text', content: 'export const scene = 7;' },
      'public/assets/pixel.bin': { kind: 'asset', blob: new Blob([new Uint8Array([4, 8, 15, 16])], { type: 'application/octet-stream' }) },
    },
  });

afterEach(async () => {
  for (const store of stores.splice(0)) {
    store.dispose();
  }

  for (const name of names.splice(0)) {
    await new Promise<void>((resolve, reject) => {
      const request = indexedDB.deleteDatabase(name);
      request.onsuccess = () => resolve();
      request.onerror = () => reject(request.error ?? new Error('Database deletion failed.'));
    });
  }
});

it('commits source and Blob assets before acknowledging save, and restores them after reopening', async () => {
  const store = createStore();
  const working = project();
  const saved = await store.save(working, 0);
  expect(saved.revision).toBe(1);
  expect(working.revision).toBe(0);
  store.dispose();
  const reopened = createStore(names[0]);
  const loaded = await reopened.load(working.id);
  expect(loaded?.files['src/main.ts']).toEqual({ kind: 'text', content: 'export const scene = 7;' });
  const asset = loaded!.files['public/assets/pixel.bin'];
  expect(asset.kind).toBe('asset');

  if (asset.kind === 'asset') {
    expect([...new Uint8Array(await asset.blob.arrayBuffer())]).toEqual([4, 8, 15, 16]);
  }

  expect((await reopened.list()).projects.map(item => item.id)).toEqual([working.id]);
});

it('rejects stale writes and deletes across independent tab connections without losing either working copy', async () => {
  const first = createStore();
  const second = createStore(names[0]);
  const saved = await first.save(project(), 0);
  const older = await second.load(saved.id);
  const newer = await first.save({ ...saved, name: 'Newer tab' }, 1);
  await expect(second.save({ ...older!, name: 'Older tab' }, 1)).rejects.toMatchObject({ code: 'conflict' });
  await expect(second.remove(saved.id, 1)).rejects.toMatchObject({ code: 'conflict' });
  expect((await second.load(saved.id))?.name).toBe('Newer tab');
  expect(older?.name).toBe('Durable scene');
  await second.remove(saved.id, newer.revision);
  await expect(first.load(saved.id)).resolves.toBeNull();
});

it('lists gallery summaries with a cursor while full source and Blob records remain available through load', async () => {
  const store = createStore();
  const saved = await store.save(project(), 0);
  const bulkRead = vi.spyOn(IDBObjectStore.prototype, 'getAll').mockImplementation(() => {
    throw new Error('The gallery must not deserialize all project records together.');
  });
  const cursorRead = vi.spyOn(IDBObjectStore.prototype, 'openCursor');

  try {
    const listed = await store.list();
    expect(listed.projects).toEqual([{ id: saved.id, name: saved.name, updatedAt: saved.updatedAt, engine: saved.engine }]);
    expect(listed.issues).toEqual([]);
    expect(bulkRead).not.toHaveBeenCalled();
    expect(cursorRead).toHaveBeenCalledOnce();
    const loaded = await store.load(saved.id);
    expect(loaded?.files['src/main.ts']).toEqual(saved.files['src/main.ts']);
    const asset = loaded?.files['public/assets/pixel.bin'];
    expect(asset?.kind).toBe('asset');

    if (asset?.kind === 'asset') {
      expect([...new Uint8Array(await asset.blob.arrayBuffer())]).toEqual([4, 8, 15, 16]);
    }
  } finally {
    bulkRead.mockRestore();
    cursorRead.mockRestore();
  }
});

it('does not acknowledge or broadcast a write whose request succeeds but transaction aborts', async () => {
  const store = createStore();
  const working = project();
  const changes: unknown[] = [];
  store.subscribe(change => changes.push(change));
  const put = IDBObjectStore.prototype.put;
  const intercepted = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (
    this: IDBObjectStore,
    value: unknown,
    key?: IDBValidKey,
  ) {
    const request = key === undefined ? put.call(this, value) : put.call(this, value, key);
    request.addEventListener('success', () => this.transaction.abort());

    return request;
  });

  try {
    await expect(store.save(working, 0)).rejects.toMatchObject({ code: 'unavailable' });
  } finally {
    intercepted.mockRestore();
  }

  await expect(store.load(working.id)).resolves.toBeNull();
  expect(changes).toEqual([]);
  expect(working.revision).toBe(0);
});

it('notifies another tab after a committed save so it can refresh without overwriting dirty buffers', async () => {
  const first = createStore();
  const second = createStore(names[0]);
  const working = project();
  const changed = new Promise<unknown>(resolve =>
    second.subscribe(change => {
      if (change.external && change.id === working.id) {
        resolve(change);
      }
    }),
  );
  await first.save(working, 0);
  await expect(changed).resolves.toMatchObject({ type: 'saved', id: working.id, revision: 1, external: true });
  expect(working.revision).toBe(0);
});

it('migrates each distinct session draft once and preserves later recovered edits', async () => {
  const store = createStore();
  const key = JSON.stringify(['current', '0.20.0', 'old-next', 'shapes/first.ts']);
  const draft = { entry: 'first edit', helpers: { 'shared/runtime.ts': { source: 'edited helper', original: 'original helper' } } };
  const first = await store.migrateDrafts([[key, draft]]);
  expect(first.created).toHaveLength(1);
  const recovered = await store.load(first.created[0]);
  expect(recovered?.engine.sourceSha).toBe('old-next');
  expect(recovered?.files['shared/runtime.ts']).toEqual({ kind: 'text', content: 'edited helper' });
  await store.save({ ...recovered!, name: 'Kept newer work' }, 1);
  expect((await store.migrateDrafts([[key, draft]])).created).toEqual([]);
  expect((await store.load(recovered!.id))?.name).toBe('Kept newer work');
  expect((await store.migrateDrafts([[key, { ...draft, entry: 'later session edit' }]])).created).toHaveLength(1);
  expect((await store.list()).projects).toHaveLength(2);
});

it('reports unreadable records without deleting them or hiding healthy projects', async () => {
  const store = createStore();
  const saved = await store.save(project(), 0);
  const database = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(names[0]);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Database opening failed.'));
  });
  await new Promise<void>((resolve, reject) => {
    const transaction = database.transaction('projects', 'readwrite');
    transaction.objectStore('projects').put({ id: 'damaged', schemaVersion: 99, name: 'Future format' });
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error ?? new Error('Database transaction aborted.'));
  });
  database.close();
  const listed = await store.list();
  expect(listed.projects.map(item => item.id)).toEqual([saved.id]);
  expect(listed.issues).toEqual([expect.objectContaining({ id: 'damaged', code: 'schema' })]);
  await expect(store.load('damaged')).rejects.toMatchObject({ code: 'schema' });
  expect((await store.list()).issues).toHaveLength(1);
});

it('closes its connection on version change and refuses a newer schema without recreating it', async () => {
  const store = createStore();
  await store.save(project(), 0);
  const upgraded = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(names[0], 2);
    request.onupgradeneeded = () => request.result.createObjectStore('future');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Database upgrade failed.'));
  });
  upgraded.close();
  await expect(store.list()).rejects.toMatchObject({ code: 'schema' });
});
