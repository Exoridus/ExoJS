import { createHash, randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import { type FileHandle, mkdir, open, rename, unlink } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { setTimeout } from 'node:timers/promises';

/** Supplies a nonce that has never been used with the same actual encryption key. */
export interface AssetPackNonceSequence {
  next(): Promise<Uint8Array<ArrayBuffer>>;
}

const NONCE_LIMIT = 1n << 96n;
const RESERVATION_SIZE = 256n;
const LOCK_TIMEOUT_MS = 5000;
const NOFOLLOW = constants.O_NOFOLLOW;

const isCode = (error: unknown, code: string): boolean =>
  typeof error === 'object' && error !== null && 'code' in error && error.code === code;

const syncDirectory = async (directory: string): Promise<void> => {
  const handle = await open(directory, constants.O_RDONLY);

  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
};

const readBoundedFile = async (path: string): Promise<string> => {
  const handle = await open(path, constants.O_RDONLY | NOFOLLOW);

  try {
    const stat = await handle.stat();

    if (!stat.isFile() || stat.size > 512) {
      throw new Error('The nonce ledger is not a bounded ordinary file. Rotate the key if its state cannot be recovered.');
    }

    return await handle.readFile('utf8');
  } finally {
    await handle.close();
  }
};

/**
 * Durable AES-GCM nonce reservations for a trusted shared local filesystem.
 *
 * Every writer using a key must use this same ledger directory. Initialize it
 * once for a newly generated key; never recreate, restore or clone old ledger
 * state while retaining that key. Lost state requires key rotation. Filesystem
 * rollback and hostile modification are outside the allocator's trust boundary.
 * This implementation requires Linux and a local filesystem with durable
 * directory fsync and atomic replacement. Other hosts supply their own durable
 * AssetPackNonceSequence; ordinary unencrypted builds need no nonce allocator.
 */
export class FileNonceSequence implements AssetPackNonceSequence {
  private readonly _directory: string;
  private readonly _fingerprint: string;
  private readonly _state: string;
  private readonly _marker: string;
  private readonly _lock: string;
  private _next = 0n;
  private _limit = 0n;
  private _queue: Promise<void> = Promise.resolve();

  public constructor(directory: string, key: Uint8Array) {
    if (key.byteLength !== 32) {
      throw new Error('ExoPack AES-256-GCM requires a 32-byte key.');
    }

    if (process.platform !== 'linux') {
      throw new Error(
        'FileNonceSequence requires Linux filesystem durability. Supply a platform-native durable AssetPackNonceSequence on this host.',
      );
    }

    this._directory = resolve(directory);
    this._fingerprint = createHash('sha256').update(key).digest('hex');
    this._state = join(this._directory, `${this._fingerprint}.nonce`);
    this._marker = join(this._directory, `${this._fingerprint}.initialized`);
    this._lock = join(this._directory, `${this._fingerprint}.lock`);
  }

  /** Create fresh state exclusively. Existing or damaged state is never reset. */
  public async initialize(): Promise<void> {
    await mkdir(this._directory, { recursive: true, mode: 0o700 });

    const marker = await open(this._marker, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | NOFOLLOW, 0o600);

    try {
      await marker.writeFile(this._markerText());
      await marker.sync();
    } finally {
      await marker.close();
    }

    // Persist the irreversible initialization marker before creating state.
    // An interruption here burns this initialization instead of permitting reset.
    await syncDirectory(this._directory);

    const state = await open(this._state, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | NOFOLLOW, 0o600);

    try {
      await state.writeFile(this._stateText(0n));
      await state.sync();
    } finally {
      await state.close();
    }

    await syncDirectory(this._directory);
  }

  public next(): Promise<Uint8Array<ArrayBuffer>> {
    const allocation = this._queue.then(async () => {
      if (this._next === this._limit) {
        await this._reserve();
      }

      let counter = this._next++;

      const nonce = new Uint8Array(12);

      for (let index = nonce.length - 1; index >= 0; index--) {
        nonce[index] = Number(counter & 255n);
        counter >>= 8n;
      }

      return nonce;
    });

    this._queue = allocation.then(
      () => undefined,
      () => undefined,
    );

    return allocation;
  }

  private _markerText(): string {
    return `ExoPack nonce ledger v1\n${this._fingerprint}\n`;
  }

  private _stateText(next: bigint): string {
    return `${JSON.stringify({ version: 1, keyFingerprint: this._fingerprint, next: next.toString() })}\n`;
  }

  private async _acquireLock(): Promise<FileHandle> {
    const deadline = Date.now() + LOCK_TIMEOUT_MS;

    for (;;) {
      try {
        return await open(this._lock, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | NOFOLLOW, 0o600);
      } catch (error) {
        if (!isCode(error, 'EEXIST')) {
          throw error;
        }

        if (Date.now() >= deadline) {
          throw new Error('The nonce ledger is locked. Do not remove a lock until its writer is known to have stopped.', { cause: error });
        }

        await setTimeout(10);
      }
    }
  }

  private async _reserve(): Promise<void> {
    const lock = await this._acquireLock();

    try {
      await lock.writeFile(`${process.pid}\n`);

      if ((await readBoundedFile(this._marker)) !== this._markerText()) {
        throw new Error('The nonce ledger initialization marker is invalid.');
      }

      const text = await readBoundedFile(this._state);

      let parsed: unknown;

      try {
        parsed = JSON.parse(text);
      } catch (error) {
        throw new Error('The nonce ledger is corrupt. Rotate the key if its state cannot be recovered.', { cause: error });
      }

      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
        throw new Error('The nonce ledger state is invalid.');
      }

      const state = parsed as Record<string, unknown>;

      if (
        state.version !== 1 ||
        state.keyFingerprint !== this._fingerprint ||
        typeof state.next !== 'string' ||
        !/^(?:0|[1-9]\d{0,28})$/.test(state.next)
      ) {
        throw new Error('The nonce ledger state does not match this key and format.');
      }

      const first = BigInt(state.next);

      if (first >= NONCE_LIMIT) {
        throw new Error('The nonce ledger is exhausted. Rotate the encryption key.');
      }

      const end = first + RESERVATION_SIZE > NONCE_LIMIT ? NONCE_LIMIT : first + RESERVATION_SIZE;

      await this._commit(end);
      this._next = first;
      this._limit = end;
    } finally {
      await lock.close();
      await unlink(this._lock);
    }
  }

  private async _commit(next: bigint): Promise<void> {
    const temporary = `${this._state}.${process.pid}.${randomBytes(8).toString('hex')}.tmp`;
    const file = await open(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | NOFOLLOW, 0o600);

    let replaced = false;

    try {
      try {
        await file.writeFile(this._stateText(next));
        await file.sync();
      } finally {
        await file.close();
      }

      await rename(temporary, this._state);
      replaced = true;
      await syncDirectory(this._directory);
    } finally {
      if (!replaced) {
        await unlink(temporary).catch(() => undefined);
      }
    }
  }
}
