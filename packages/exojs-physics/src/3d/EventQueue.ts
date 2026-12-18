/** Events and listeners are snapshotted so edits during dispatch cannot extend the current batch. */
export class EventQueue<T> {
  public readonly pending: T[] = [];
  private readonly _listeners = new Set<(event: T) => void>();

  public get observed(): boolean {
    return this._listeners.size > 0;
  }

  public subscribe(listener: (event: T) => void): () => void {
    this._listeners.add(listener);

    return () => {
      this._listeners.delete(listener);
    };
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
      for (const listener of listeners) {
        if (this._listeners.has(listener)) {
          listener(event);
        }
      }
    }
  }
}
