import { type Delivery, Inbox, type NetworkConnection, type NetworkLimits, type NetworkPacket } from './connection';

/** Structural subset shared by browser WebSocket and accepted ws sockets. */
export interface NetworkSocket {
  readonly readyState: number;
  readonly bufferedAmount: number;
  send(text: string): void;
  close(code?: number, reason?: string): void;
  addEventListener(type: 'message', listener: (event: { data: unknown }) => void): void;
  addEventListener(type: 'close' | 'error', listener: () => void): void;
  removeEventListener(type: 'message', listener: (event: { data: unknown }) => void): void;
  removeEventListener(type: 'close' | 'error', listener: () => void): void;
}

/** Takes ownership of a connecting or accepted WebSocket. Text frames only. */
export class WebSocketConnection implements NetworkConnection {
  public readonly supportsLatestDelivery = false;
  private readonly _inbox: Inbox;
  private _reason: string | undefined;
  private readonly _abort = (): void => this.close('aborted');
  private readonly _error = (): void => this.close('socket error');
  private readonly _closed = (): void => {
    this.close('disconnected');
    this._socket.removeEventListener('error', this._error);
    this._socket.removeEventListener('close', this._closed);
  };
  private readonly _message = ({ data }: { data: unknown }): void => {
    if (typeof data !== 'string' || this._inbox.size(data) > this._inbox.maxBytes) {
      this.close('invalid frame');
    } else if (this.queued >= this._inbox.capacity) {
      this.close('overflow');
    } else {
      this._inbox.packets.push({ text: data, delivery: 'ordered' });
    }
  };

  public constructor(
    private readonly _socket: NetworkSocket,
    private readonly _limits: NetworkLimits = {},
  ) {
    this._inbox = new Inbox(_limits);

    if (_socket.readyState >= 2) {
      this._reason = 'disconnected';

      return;
    }

    _socket.addEventListener('message', this._message);
    _socket.addEventListener('error', this._error);
    _socket.addEventListener('close', this._closed);

    if (_limits.signal?.aborted === true) {
      this._abort();
    } else {
      _limits.signal?.addEventListener('abort', this._abort, { once: true });
    }
  }

  public get queued(): number {
    return this._inbox.packets.length;
  }

  public get bufferedBytes(): number {
    return this._socket.bufferedAmount;
  }

  public get state(): NetworkConnection['state'] {
    if (this._reason !== undefined || this._socket.readyState >= 2) {
      return 'closed';
    }

    return this._socket.readyState === 1 ? 'open' : 'connecting';
  }

  public get reason(): string | undefined {
    return this._reason;
  }

  public send(text: string, delivery: Delivery = 'ordered'): boolean {
    if (this.state !== 'open' || delivery !== 'ordered') {
      return false;
    }

    const size = this._inbox.size(text);

    if (size > this._inbox.maxBytes || size + this.bufferedBytes > this._inbox.highWater) {
      return false;
    }

    try {
      this._socket.send(text);

      return true;
    } catch {
      this._error();

      return false;
    }
  }

  public receive(): NetworkPacket | undefined {
    return this._inbox.packets.shift();
  }

  public close(reason = 'closed'): void {
    if (this._reason !== undefined) {
      return;
    }

    this._reason = reason;
    this._limits.signal?.removeEventListener('abort', this._abort);
    this._inbox.packets.length = 0;
    this._socket.removeEventListener('message', this._message);

    // Keep the error handler through close, including aborted ws handshakes.
    if (this._socket.readyState < 2) {
      this._socket.close(4000);
    }
  }
}
