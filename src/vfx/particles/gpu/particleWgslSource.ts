import type { ParticleUniformField } from '#vfx/particles/modules/ParticleShaderContribution';
import { resolveShaderIncludes } from '#rendering/shader/shaderIncludes';
import { fillShaderSource } from '#rendering/shader/fillShaderSource';

import type { WgslContribution } from '#vfx/particles/modules/WgslContribution';

import particleSimulateWgsl from '#vfx/particles/gpu/shaders/particle-simulate.wgsl';

export const particleWorkgroupSize = 64;

const renderModuleStruct = (key: string, fields: readonly ParticleUniformField[]): string => {
  const lines = fields.map(f => `    ${f.name}: ${f.type},`).join('\n');

  return `struct ${key}Uniforms {\n${lines}\n}`;
};

/** Captures the terminal state after integration and all update modules. */
const deathReportSource = (reportsDeaths: boolean): string => {
  if (!reportsDeaths) {
    return '';
  }

  return `
      let at = atomicAdd(&deaths.count, 1u);

      deaths.records[at].x = positions[idx].x;
      deaths.records[at].y = positions[idx].y;
      deaths.records[at].velocityX = velocities[idx].x;
      deaths.records[at].velocityY = velocities[idx].y;
      deaths.records[at].rotation = rotInfo[idx].x;
      deaths.records[at].scaleX = scales[idx].x;
      deaths.records[at].scaleY = scales[idx].y;
      deaths.records[at].elapsed = timing[idx].x;
      deaths.records[at].color = color[idx];
      deaths.records[at].slot = idx;`;
};

export const composeParticleWgslSource = (
  contributions: readonly WgslContribution[],
  frameCount: number,
  reportsDeaths: boolean,
): string => {
  const sections: string[] = [];

  sections.push(`
struct SimUniforms {
  dt: f32,
  liveCount: u32,
  capacity: u32,
  _pad1: u32,
}

struct FrameUniforms {
  frames: array<vec4<f32>, ${frameCount}>,
}

@group(0) @binding(0) var<uniform> sim: SimUniforms;
@group(0) @binding(1) var<uniform> frameUv: FrameUniforms;
      `);

  const moduleStructFields: string[] = [];
  // Emitted once per key, like the preludes below: a struct or a uniform-block
  // member declared twice is invalid WGSL, and `setProgram` is the only place
  // that can explain a repeat to the caller.
  const seenStructKeys = new Set<string>();

  for (const contribution of contributions) {
    const c = contribution;
    const fields = c.uniforms ?? [];

    if (fields.length === 0 || seenStructKeys.has(c.key)) {
      continue;
    }

    seenStructKeys.add(c.key);
    sections.push(renderModuleStruct(c.key, fields));
    moduleStructFields.push(`@align(16) u_${c.key}: ${c.key}Uniforms,`);
  }

  if (moduleStructFields.length > 0) {
    sections.push(`
struct ModuleUniforms {
${moduleStructFields.map(s => `    ${s}`).join('\n')}
}

@group(0) @binding(2) var<uniform> modules: ModuleUniforms;
          `);
  }

  let textureBindingIndex = moduleStructFields.length > 0 ? 3 : 2;

  const seenTextureNames = new Set<string>();

  for (const contribution of contributions) {
    for (const t of contribution.textures ?? []) {
      const name = `${contribution.key}_${t.name}`;

      if (seenTextureNames.has(name)) {
        continue;
      }

      seenTextureNames.add(name);
      sections.push(`
@group(0) @binding(${textureBindingIndex++}) var u_${name}: texture_${t.height === undefined ? '1d' : '2d'}<f32>;
@group(0) @binding(${textureBindingIndex++}) var u_${name}_sampler: sampler;
              `);
    }
  }

  sections.push(`
@group(1) @binding(0) var<storage, read_write> positions: array<vec2<f32>>;
@group(1) @binding(1) var<storage, read_write> velocities: array<vec2<f32>>;
@group(1) @binding(2) var<storage, read_write> scales: array<vec2<f32>>;
@group(1) @binding(3) var<storage, read_write> rotInfo: array<vec4<f32>>;
@group(1) @binding(4) var<storage, read_write> timing: array<vec2<f32>>;
@group(1) @binding(5) var<storage, read_write> color: array<u32>;
@group(1) @binding(6) var<storage, read_write> instanceOutput: array<u32>;
      `);

  if (reportsDeaths) {
    sections.push(`
struct DeathRecord {
  x: f32,
  y: f32,
  velocityX: f32,
  velocityY: f32,
  rotation: f32,
  scaleX: f32,
  scaleY: f32,
  elapsed: f32,
  color: u32,
  slot: u32,
}

struct DeathBuffer {
  count: atomic<u32>,
  records: array<DeathRecord>,
}

@group(1) @binding(7) var<storage, read_write> deaths: DeathBuffer;
          `);
  }

  // Module preludes (helper functions/constants). Concatenated in
  // registration order; modules sharing the same key are emitted only
  // once (the contribution body strings are still inlined per-instance,
  // but the prelude function definitions can't be duplicated).
  const seenPreludeKeys = new Set<string>();

  for (const contribution of contributions) {
    const prelude = contribution.prelude;

    if (prelude === undefined || prelude.trim() === '') {
      continue;
    }

    if (seenPreludeKeys.has(contribution.key)) {
      continue;
    }

    seenPreludeKeys.add(contribution.key);
    sections.push(prelude);
  }

  const moduleBodies = contributions.map(contribution => contribution.body).join('\n');

  sections.push(`
${fillShaderSource(particleSimulateWgsl, { workgroupSize: particleWorkgroupSize, moduleBodies, frameCount, deathReport: deathReportSource(reportsDeaths) })}        `);

  return resolveShaderIncludes('wgsl', sections.join('\n\n'));
};
