import type { RenderBackend } from '#rendering/RenderBackend';
import { ShaderFilter } from '#rendering/filters/ShaderFilter';

import glslChunk from '#vfx/shaders/chunks/fluid-maccormack.frag';
import wgslChunk from '#vfx/shaders/chunks/fluid-maccormack.wgsl';
import fragment from '#vfx/shaders/fluid.frag';
import wgsl from '#vfx/shaders/fluid.wgsl';

import { scalarTransports } from './fluidImplementations';
import type { FluidField } from './FluidField';
import { GpuField } from './GpuField';

// Exact statements of the native solver the correction attaches to; a mismatch fails loudly
// instead of silently running uncorrected transport.
const glslEdits: ReadonlyArray<readonly [string, string]> = [
  ['void main() {', `${glslChunk}\nvoid main() {`],
  [
    'value = operation == 7 ? centered(uScalars,previous) : centered(uDye,previous);',
    'value = transport(operation == 7 ? centered(uScalars,previous) : centered(uDye,previous), c);',
  ],
];
const wgslEdits: ReadonlyArray<readonly [string, string]> = [
  ['@fragment', `${wgslChunk}\n@fragment`],
  ['centered(uScalars,previous)*exp(', 'transport(centered(uScalars,previous),c)*exp('],
  ['centered(uDye,previous)*exp(', 'transport(centered(uDye,previous),c)*exp('],
];

// Production builds drop spaces beside punctuation, so an anchor space matches any spacing.
const rewrite = (source: string, edits: ReadonlyArray<readonly [string, string]>): string =>
  edits.reduce((text, [anchor, replacement]) => {
    const pattern = new RegExp(anchor.replaceAll(/[$()*+.?[\\\]^{|}]/g, '\\$&').replaceAll(' ', '\\s*'), 'g');

    if (text.match(pattern)?.length !== 1) {
      throw new Error('The fluid solver source no longer matches the MacCormack transport rewrite.');
    }

    return text.replaceAll(pattern, () => replacement);
  }, source);

/** Solver sources with the correction attached; throws when an anchor is missing or ambiguous. @internal */
export const macCormackSources = (glslSolver: string, wgslSolver: string): { glsl: string; wgsl: string } => ({
  glsl: rewrite(glslSolver, glslEdits),
  wgsl: rewrite(wgslSolver, wgslEdits),
});

const createFilter = (field: FluidField, scratch: GpuField): ShaderFilter => {
  const sources = macCormackSources(fragment, wgsl);

  return new ShaderFilter({
    glsl: { fragment: sources.glsl },
    wgsl: sources.wgsl,
    autoUpgrade: false,
    uniforms: { ...field._uniforms, uScratch: scratch.texture },
  });
};

/**
 * MacCormack scalar transport for a {@link FluidField}: predicts with the default backtrace,
 * traces that prediction forward along the same velocity and adds half the round-trip
 * difference, clamped to the extrema of the backtraced fluid donors so no new extremum appears.
 * Density, temperature and dye keep visibly sharper plumes at two extra fullscreen passes and one
 * additional field pair per step. Assign one instance to one field, which then owns it; importing
 * this class is the only way the correction reaches a bundle.
 */
export class MacCormackAdvection {
  private _scratch: GpuField | null = null;
  private _filter: ShaderFilter | null = null;
  private _destroyed = false;

  public constructor() {
    scalarTransports.add(this);
  }

  public get memoryBytes(): number {
    return this._scratch === null ? 0 : this._scratch.width * this._scratch.height * 16;
  }

  /** @internal */
  public transportScalars(field: FluidField, backend: RenderBackend): void {
    if (this._destroyed) {
      throw new Error('MacCormackAdvection has been destroyed.');
    }

    const scratch = (this._scratch ??= new GpuField({
      width: field.width,
      height: field.height,
      bounds: field.bounds,
      channels: ['forward-transport', 'forward-transport', 'forward-transport', 'one'],
    }));

    if (scratch.width !== field.width || scratch.height !== field.height) {
      scratch.resize(field.width, field.height);
    }

    scratch.setBounds(field.bounds);
    scratch.prepare(backend);
    const filter = (this._filter ??= createFilter(field, scratch));

    const rates = [...field._rates];
    const sources = field._control[1] ?? 0;

    for (const [operation, output] of [
      [7, field.scalars],
      [8, field.dye],
    ] as const) {
      // The prediction is pure transport: no decay and no source injection.
      field._rates.fill(0);
      field._control[1] = 0;
      field._run(backend, operation, scratch, filter);
      field._rates.set(rates);
      field._control[1] = sources;
      filter.setUniform('uScratch', scratch.texture);
      field._step[1] = 2;
      field._run(backend, operation, output, filter);
      field._step[1] = 0;
    }
  }

  public destroy(): void {
    if (!this._destroyed) {
      this._destroyed = true;
      this._filter?.destroy();
      this._scratch?.destroy();
      this._filter = null;
      this._scratch = null;
    }
  }
}
