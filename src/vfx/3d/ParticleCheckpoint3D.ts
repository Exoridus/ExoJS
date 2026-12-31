/** Owned snapshot of one spatial population. Device copies never cross devices or population owners. */
export class ParticleCheckpoint3D {
  private _destroyed = false;

  /** @internal Created by ParticleSystem3D.captureCheckpoint. */
  public constructor(
    private _owner: object | null,
    public readonly byteLength: number,
    private _restore: (() => void) | null,
    private _release: (() => void) | null,
  ) {}

  public get destroyed(): boolean {
    return this._destroyed;
  }

  /** @internal Ownership is checked before any simulation resource is changed. */
  public restore(owner: object): void {
    if (this._destroyed || owner !== this._owner) {
      throw new Error('Spatial particle checkpoint is destroyed or belongs to another population.');
    }

    this._restore?.();
  }

  public destroy(): void {
    if (this._destroyed) {
      return;
    }

    this._destroyed = true;
    const release = this._release;
    this._restore = this._release = null;
    this._owner = null;
    release?.();
  }
}
