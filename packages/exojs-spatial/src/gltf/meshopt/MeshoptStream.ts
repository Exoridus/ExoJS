import { checkAbort } from '../gltfChecks';

/** Only the payload is readable through the cursor. Tail tables and padding are separate. */
export class MeshoptStream {
  public readonly data: DataView;
  private _offset = 1;

  public constructor(
    source: Uint8Array,
    private readonly _end: number,
    minimum: number,
  ) {
    if (_end < 1 + minimum) {
      throw new Error('Truncated meshopt stream.');
    }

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
    if (offset > this._end) {
      throw new Error('Truncated meshopt payload.');
    }

    this._offset = offset;
  }

  public byte(): number {
    return this.data.getUint8(this.take(1));
  }

  public varint(): number {
    const first = this.byte();

    if (first < 128) {
      return first;
    }

    let value = first & 127;

    for (let shift = 7; shift <= 28; shift += 7) {
      const byte = this.byte();
      value |= (byte & 127) << shift;

      if (byte < 128) {
        return value;
      }
    }

    throw new Error('Unterminated meshopt varint.');
  }

  public finish(): void {
    if (this._offset !== this._end) {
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
