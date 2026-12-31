import {
  PhasedSceneTransition,
  type PhasedSceneTransitionOptions,
  type SceneTransitionPhaseContext,
  type SceneTransitionPhaseRequirements,
} from '#core/scene/PhasedSceneTransition';
import { RenderTexture } from '#rendering/texture/RenderTexture';
import { ScaleModes } from '#rendering/types';
import { ShaderFilter } from '#rendering/filters/ShaderFilter';
import { Sprite } from '#rendering/sprite/Sprite';

import { isVfxBackendAvailable } from '#vfx/backendAvailability';
import fragment from '#vfx/shaders/vfx-transition.frag';
import wgsl from '#vfx/shaders/vfx-transition.wgsl';

/** Asset-free screen-space transition profiles. */
export type ProceduralTransitionStyle = 'burn' | 'pixels' | 'star' | 'portal';

/** Settings shared by native procedural transition definitions. */
export interface ProceduralSceneTransitionOptions extends PhasedSceneTransitionOptions {
  /** Deterministic pattern seed, an unsigned 32-bit integer. Default `1`. */
  readonly seed?: number;
  /** Pattern cell width in logical pixels, independent of DPR. Default `12`. */
  readonly cellSize?: number;
  /** Linear RGB of the safe loading hold, default black. */
  readonly coverColor?: readonly [number, number, number];
  /** Linear RGB of the procedural edge, default warm orange. */
  readonly edgeColor?: readonly [number, number, number];
}

const styles: Record<ProceduralTransitionStyle, number> = { burn: 0, pixels: 1, star: 2, portal: 3 };

interface PhaseResources {
  readonly filter: ShaderFilter;
  readonly sprite: Sprite;
  readonly control: Float32Array;
  readonly viewport: Float32Array;
  readonly empty: RenderTexture;
  target: RenderTexture | null;
}

/**
 * Native procedural capture transition with a safe opaque loading hold.
 *
 * The inherited phased lifecycle requests commit after exit and waits for the
 * Director's actual committed state before revealing the incoming capture.
 * Each phase owns its filter and output; captures remain Director-owned.
 * Duration describes each phase, so the visual phases total twice that value.
 * Resize follows the live logical viewport and the actual capture dimensions.
 */
export class ProceduralSceneTransition extends PhasedSceneTransition<PhaseResources> {
  public readonly style: ProceduralTransitionStyle;
  public readonly seed: number;
  public readonly cellSize: number;
  private readonly _coverColor: readonly [number, number, number];
  private readonly _edgeColor: readonly [number, number, number];

  public constructor(style: ProceduralTransitionStyle, options: ProceduralSceneTransitionOptions = {}) {
    if (!Object.hasOwn(styles, style)) {
      throw new RangeError('Unknown procedural transition style.');
    }

    const seed = options.seed ?? 1;
    const cellSize = options.cellSize ?? 12;

    if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) {
      throw new RangeError('Transition seed must be an unsigned 32-bit integer.');
    }

    if (!Number.isFinite(cellSize) || cellSize < 1 || cellSize > 1024) {
      throw new RangeError('Transition cellSize must be finite and in [1, 1024].');
    }

    if (options.duration !== undefined && (!Number.isFinite(options.duration) || options.duration < 0)) {
      throw new RangeError('Transition duration must be finite and nonnegative.');
    }

    const cover = validateColor(options.coverColor ?? [0, 0, 0]);
    const edge = validateColor(options.edgeColor ?? [1, 0.24, 0.025]);
    super(options);
    this.style = style;
    this.seed = seed;
    this.cellSize = cellSize;
    this._coverColor = cover;
    this._edgeColor = edge;
  }

  protected override getPhaseRequirements(phase: 'enter' | 'exit'): SceneTransitionPhaseRequirements {
    return phase === 'exit' ? { outgoingFrame: 'snapshot', currentFrame: 'none' } : { outgoingFrame: 'none', currentFrame: 'texture' };
  }

  protected override createPhaseState(): PhaseResources {
    const control = new Float32Array([styles[this.style], 0, this.cellSize, this.seed & 0xffff]);
    const viewport = new Float32Array([1, 1, this.seed >>> 16, 0]);

    return {
      control,
      viewport,
      empty: new RenderTexture(1, 1),
      target: null,
      sprite: new Sprite(null),
      filter: new ShaderFilter({
        glsl: { fragment },
        wgsl,
        autoUpgrade: false,
        uniforms: {
          uControl: control,
          uViewport: viewport,
          uCover: new Float32Array([...this._coverColor, 1]),
          uEdge: new Float32Array([...this._edgeColor, 1]),
        },
      }),
    };
  }

  protected override enter(context: SceneTransitionPhaseContext, state: PhaseResources): void {
    this._draw(context, state);
  }

  protected override exit(context: SceneTransitionPhaseContext, state: PhaseResources): void {
    this._draw(context, state);
  }

  protected override destroyPhaseState(state: PhaseResources): void {
    state.sprite.texture = null;
    state.sprite.destroy();
    state.filter.destroy();
    state.target?.destroy();
    state.empty.destroy();
  }

  private _draw(context: SceneTransitionPhaseContext, state: PhaseResources): void {
    const rendering = context.rendering;

    if (!isVfxBackendAvailable(rendering.backend)) {
      return;
    }

    // A current texture before commit still depicts the outgoing scene.
    const incoming = context.frame.committed ? context.frame.current : null;
    const capture = context.phase === 'exit' ? context.frame.outgoing : incoming;
    const source = capture ?? state.empty;
    const view = rendering.screenView.getBounds();
    const width = Math.max(1, view.right - view.left);
    const height = Math.max(1, view.bottom - view.top);

    if (state.target?.format !== source.format) {
      state.sprite.texture = null;
      state.target?.destroy();
      state.target = new RenderTexture(source.width, source.height, { format: source.format, scaleMode: ScaleModes.Linear });
      state.sprite.texture = state.target;
    } else if (state.target.width !== source.width || state.target.height !== source.height) {
      state.target.setSize(source.width, source.height);
      state.sprite.resetTextureFrame();
    }

    state.control[1] = capture === null ? 0 : Math.max(0, Math.min(1, context.presence));
    state.viewport[0] = width;
    state.viewport[1] = height;
    state.filter.apply(rendering.backend, source, state.target);
    state.sprite.setPosition(0, 0);
    state.sprite.width = width;
    state.sprite.height = height;
    rendering.render(state.sprite, { view: rendering.screenView });
  }
}

const validateColor = (value: readonly number[]): readonly [number, number, number] => {
  const red = value[0] ?? Number.NaN;
  const green = value[1] ?? Number.NaN;
  const blue = value[2] ?? Number.NaN;

  if (value.length !== 3 || ![red, green, blue].every(channel => Number.isFinite(channel) && channel >= 0 && channel <= 64)) {
    throw new RangeError('Transition colors need three finite linear channels in [0, 64].');
  }

  return [red, green, blue];
};
