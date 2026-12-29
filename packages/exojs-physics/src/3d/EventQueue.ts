/** Events and listeners are snapshotted so edits during dispatch cannot extend the current batch. */
export class EventQueue<T> {
  public readonly pending: T[] = [];
  private readonly _listeners = new Map<(event: T) => void, () => void>();

  public get observed(): boolean {
    return this._listeners.size > 0;
  }

  public subscribe(listener: (event: T) => void): () => void {
    const existing = this._listeners.get(listener);

    if (existing) {
      return existing;
    }

    const unsubscribe = (): void => {
      if (this._listeners.get(listener) === unsubscribe) {
        this._listeners.delete(listener);
      }
    };

    this._listeners.set(listener, unsubscribe);

    return unsubscribe;
  }

  public clear(): void {
    this.pending.length = 0;
    this._listeners.clear();
  }

  public dispatch(): void {
    if (this.pending.length === 0) {
      return;
    }

    const events = this.pending.splice(0);
    const listeners = [...this._listeners];

    for (const event of events) {
      for (const [listener, unsubscribe] of listeners) {
        if (this._listeners.get(listener) === unsubscribe) {
          listener(event);
        }
      }
    }
  }
}
