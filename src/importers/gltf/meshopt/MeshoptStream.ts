import { checkAbort } from '#importers/gltf/gltfChecks';

/** Only the payload is readable through the cursor. Tail tables and padding are separate. */
export class MeshoptStream {
  public readonly data: DataView;
  public readonly bytes: Uint8Array;
  public readonly end: number;
  private _offset = 1;

  public constructor(source: Uint8Array, end: number, minimum: number) {
    if (end < 1 + minimum) {
      throw new Error('Truncated meshopt stream.');
    }

    this.bytes = source;
    this.end = end;
    this.data = new DataView(source.buffer, source.byteOffset, source.byteLength);
  }

  public take(size: number): number {
    const start = this._offset;
    this.seek(start + size);

    return start;
  }

  public get offset(): number {
    return this._offset;
  }

  /** Commit a cursor that advanced through a local variable. */
  public seek(offset: number): void {
    if (offset > this.end) {
      throw new Error('Truncated meshopt payload.');
    }

    this._offset = offset;
  }

  public finish(): void {
    if (this._offset !== this.end) {
      throw new Error('Trailing meshopt payload.');
    }
  }
}

export const unzig = (value: number): number => (value >>> 1) ^ -(value & 1);

// A microtask alone cannot admit cancellation from a timer or a UI event. Nested timers wait at
// least 4 ms each. An open port would keep a server process alive.
export const yieldMeshopt = async (signal: AbortSignal): Promise<void> => {
  await new Promise<void>(resolve => {
    const { port1, port2 } = new MessageChannel();

    port1.onmessage = () => {
      port1.close();
      resolve();
    };

    port2.postMessage(null);
  });
  checkAbort(signal);
};
