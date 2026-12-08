import type { GpuParticleProgram } from '#GpuParticleProgram';
import type { GpuTrailSettings } from '#renderModes/ParticleRenderMode';

import source from './shaders/particle-population.wgsl';

/** Exact runtime specialization shared by shader qualification. @internal */
export const composeParticlePopulationSource = (program: GpuParticleProgram, trail: GpuTrailSettings | null = null): string =>
  source
    .replaceAll('{{trailPoints}}', String(trail?.points ?? 0))
    .replaceAll('{{trailStride}}', String((trail?.points ?? 0) + 1))
    .replaceAll('{{trailWidth}}', `${String(trail?.width ?? 0)}f`)
    .replaceAll('{{trailInterval}}', `${String(trail?.interval ?? 1)}f`)
    .replaceAll('{{stages}}', String(program.stageCount))
    .replaceAll('{{rules}}', String(Math.max(1, program.eventCount)))
    .replaceAll('{{defaults}}', String(Math.max(1, program.stageCount * program.attributeNames.length)))
    .replaceAll('{{attributes}}', String(program.attributeNames.length))
    .replaceAll('{{attributeStride}}', String(Math.max(1, program.attributeNames.length)));
