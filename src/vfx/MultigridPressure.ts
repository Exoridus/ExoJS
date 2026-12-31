import type { RenderBackend } from '#rendering/RenderBackend';
import { ShaderFilter } from '#rendering/filters/ShaderFilter';

import fragment from '#vfx/shaders/vfx-fluid-multigrid.frag';
import wgsl from '#vfx/shaders/vfx-fluid-multigrid.wgsl';

import { pressureSolvers } from './fluidImplementations';
import type { FluidField } from './FluidField';
import { validateFluidNumber } from './fluidValidation';
import { GpuField } from './GpuField';

/** Options of a {@link MultigridPressure} solver. */
export interface MultigridPressureOptions {
  /** V-cycles per projection, 1 through 8. Defaults to 2. */
  readonly cycles?: number;
}

const restrictFine = 1;
const restrict = 2;
const smooth = 3;
const prolong = 4;
const prolongFine = 5;
const sweeps = 2;
const coarsestSweeps = 4;

/**
 * Geometric multigrid pressure solve for a {@link FluidField}, assigned through
 * {@link FluidFieldOptions.pressureSolver}. Each V-cycle smooths with two damped Jacobi sweeps
 * per level before and after the coarse correction, restricts residuals by halving the grid
 * until neither axis exceeds two cells, and prolongs corrections bilinearly. Obstacles coarsen
 * conservatively: a coarse cell is solid only when all of its children are.
 *
 * It replaces the field's `pressureIterations` Jacobi loop. Long, smooth pressure modes that
 * Jacobi barely reduces converge in a few cycles. Each cycle after the first subtracts the
 * previous correction from velocity and solves only the remaining divergence, so
 * {@link FluidField.pressure} holds the last cycle's correction potential. A cycle submits
 * `6 * coarseLevels + 4` passes (28 at 32 square, 40 at 128 square), most of them on small
 * grids, plus three fullscreen passes per refinement; the levels hold about a third of the
 * field's cells in one RGBA16F pair per level. Assign one instance to one field,
 * which then owns it; importing this class is the only way the solver reaches a bundle.
 */
export class MultigridPressure {
  public readonly cycles: number;
  private readonly _levels: GpuField[] = [];
  private _filter: ShaderFilter | null = null;
  private _destroyed = false;
  private _field: FluidField | null = null;

  public constructor(options: MultigridPressureOptions = {}) {
    const cycles = validateFluidNumber(options.cycles ?? 2, 'multigrid cycles', 1, 8);

    if (!Number.isInteger(cycles)) {
      throw new RangeError('FluidField multigrid cycles must be an integer.');
    }

    this.cycles = cycles;
    pressureSolvers.add(this);
  }

  public get memoryBytes(): number {
    return this._levels.reduce((sum, level) => sum + level.memoryBytes, 0);
  }

  public get renderTextures(): number {
    return this._levels.length * 2;
  }

  /** @internal */
  public solvePressure(field: FluidField, backend: RenderBackend): void {
    if (this._destroyed) {
      throw new Error('MultigridPressure has been destroyed.');
    }

    // Levels are sized for one field; sharing an instance would resize them every projection.
    if (this._field !== null && this._field !== field) {
      throw new Error('MultigridPressure serves one FluidField; create one per field.');
    }

    this._field = field;
    const levels = this._prepare(field, backend);
    const filter = (this._filter ??= new ShaderFilter({
      glsl: { fragment },
      wgsl,
      autoUpgrade: false,
      uniforms: { ...field._uniforms, uLevel: field.pressure.texture, uCoarse: field.pressure.texture },
    }));

    const run = (operation: number, output: GpuField, level: GpuField, coarse = level): void => {
      filter.setUniform('uLevel', level.texture);
      filter.setUniform('uCoarse', coarse.texture);
      field._run(backend, operation, output, filter);
    };

    // A null level is the field's own pressure, relaxed by the plain Jacobi pass.
    const relax = (level: GpuField | null, count: number): void => {
      for (let sweep = 0; sweep < count; sweep++) {
        if (level) {
          run(smooth, level, level);
        } else {
          field._run(backend, 5, field.pressure);
        }
      }
    };

    const cycle = (finer: GpuField | null, depth: number): void => {
      const level = levels[depth];

      if (!level) {
        relax(finer, coarsestSweeps);

        return;
      }

      relax(finer, sweeps);
      run(finer ? restrict : restrictFine, level, finer ?? level);
      cycle(level, depth + 1);
      run(finer ? prolong : prolongFine, finer ?? field.pressure, finer ?? level, level);
      relax(finer, sweeps);
    };

    const relaxation = field._step[3] ?? 0;

    // 4/5 minimizes the damped-Jacobi smoothing factor of the five-point stencil; the plain
    // Jacobi loop keeps its own 2/3.
    field._step[3] = 0.8;

    try {
      for (let iteration = 0; iteration < this.cycles; iteration++) {
        if (iteration > 0) {
          // Refine on velocity: the next cycle solves only the remaining divergence, so its small
          // potential is not lost to half-float rounding of the accumulated one.
          field._run(backend, 6, field.velocity);
          field._run(backend, 4, field.diagnosticsField);
          field._run(backend, 9, field.pressure);
        }

        cycle(null, 0);
      }
    } finally {
      field._step[3] = relaxation;
    }
  }

  public destroy(): void {
    if (!this._destroyed) {
      this._destroyed = true;
      this._filter?.destroy();
      this._filter = null;

      for (const level of this._levels.splice(0)) {
        level.destroy();
      }
    }
  }

  /** Coarse levels from half the field size down to at most two cells per axis. */
  private _prepare(field: FluidField, backend: RenderBackend): GpuField[] {
    let width = field.width;
    let height = field.height;
    let count = 0;

    while (width > 2 || height > 2) {
      width = Math.ceil(width / 2);
      height = Math.ceil(height / 2);
      const level = (this._levels[count] ??= new GpuField({
        width,
        height,
        bounds: field.bounds,
        channels: ['pressure-correction', 'residual', 'solid', 'one'],
      }));

      level.resize(width, height);
      level.prepare(backend);
      count++;
    }

    for (const level of this._levels.splice(count)) {
      level.destroy();
    }

    return this._levels;
  }
}
