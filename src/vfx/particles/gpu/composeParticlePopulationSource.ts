import { resolveShaderIncludes } from '#rendering/shader/shaderIncludes';

import type { GpuParticleProgram } from '#vfx/particles/GpuParticleProgram';
import type { GpuTrailSettings } from '#vfx/particles/renderModes/ParticleRenderMode';

import template from '#vfx/particles/gpu/shaders/particle-population.wgsl';
import hardwareStrategy from '#vfx/particles/gpu/shaders/particle-strategy-hardware.wgsl';
import softwareStrategy from '#vfx/particles/gpu/shaders/particle-strategy-software.wgsl';

const source = resolveShaderIncludes('wgsl', template);

/**
 * Hardware adapters use separate member arrays and workgroup-aggregated list claims; software
 * adapters use interleaved records and per-particle claims. Both produce identical populations. @internal
 */
export type ParticleExecutionStrategy = 'hardware' | 'software';

/** Exact runtime specialization shared by shader qualification. @internal */
export const composeParticlePopulationSource = (
  program: GpuParticleProgram,
  trail: GpuTrailSettings | null = null,
  strategy: ParticleExecutionStrategy = 'hardware',
  extension = '',
): string =>
  source
    .replace('{{extension}}', () => extension)
    .replace('{{strategy}}', strategy === 'hardware' ? hardwareStrategy : softwareStrategy)
    .replaceAll('{{trailPoints}}', String(trail?.points ?? 0))
    .replaceAll('{{trailStride}}', String((trail?.points ?? 0) + 1))
    .replaceAll('{{trailWidth}}', `${String(trail?.width ?? 0)}f`)
    .replaceAll('{{trailInterval}}', `${String(trail?.interval ?? 1)}f`)
    .replaceAll('{{trailDetach}}', String(trail?.detach ?? false))
    .replaceAll('{{stages}}', String(program.stageCount))
    .replaceAll('{{rules}}', String(Math.max(1, program.eventCount)))
    .replaceAll('{{defaults}}', String(Math.max(1, program.stageCount * program.attributeNames.length)))
    .replaceAll('{{attributes}}', String(program.attributeNames.length))
    .replaceAll('{{attributeStride}}', String(Math.max(1, program.attributeNames.length)))
    .replaceAll('{{exportMotion}}', String(program.exportMotion));
