import type { ParticlePopulationState } from './ParticleGpuPopulation';

/**
 * A device-resident copy of a device particle population's complete state, made by
 * `ParticleSystem.captureGpuState`. It owns GPU buffers until {@link destroy}.
 */
export class GpuParticleCheckpoint {
  /** Bytes of device memory the copy holds. */
  public readonly byteLength: number;
  /** @internal */
  public readonly _emissionCarry: number;

  private _state: ParticlePopulationState | null;

  /** @internal */
  public constructor(state: ParticlePopulationState, emissionCarry: number) {
    this._state = state;
    this._emissionCarry = emissionCarry;
    this.byteLength = state.buffers.reduce((sum, buffer) => sum + buffer.size, 0);
  }

  public get destroyed(): boolean {
    return this._state === null;
  }

  /** @internal */
  public get _populationState(): ParticlePopulationState {
    if (this._state === null) {
      throw new Error('GpuParticleCheckpoint has been destroyed.');
    }

    return this._state;
  }

  /** Releases the device copy. Restores already recorded keep their data. */
  public destroy(): void {
    this._state?.publish();

    for (const buffer of this._state?.buffers ?? []) {
      buffer.destroy();
    }

    this._state = null;
  }
}
