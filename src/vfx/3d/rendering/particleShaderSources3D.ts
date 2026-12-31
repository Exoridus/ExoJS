import fragment from './particle3D.frag';
import vertex from './particle3D.vert';
import gpu from './particle3D.wgsl';

/** Complete native shader specializations, shared with qualification. */
export const createParticleShaderSources3D = (weighted: boolean, mesh: boolean): { vertex: string; fragment: string; gpu: string } => ({
  vertex,
  fragment: weighted ? fragment.replace('#version 300 es', '#version 300 es\n#define PARTICLE_WEIGHTED') : fragment,
  gpu: gpu
    .replace('__DEPTH_BINDING__', weighted ? '@group(1) @binding(2) var sceneDepth: texture_depth_2d;' : '')
    .replace(
      '__DEPTH_FADE__',
      weighted
        ? `let background = textureLoad(sceneDepth, vec2i(in.clip.xy), 0);
      if (in.clip.z > background + 1e-5) { discard; }
      if (draw.effects.x > 0.0) { alpha *= clamp((viewDistance3D(background) - in.distance) / draw.effects.x, 0.0, 1.0); }`
        : '',
    )
    .replace('__MESH_INPUT__', mesh ? ', @location(0) meshPosition: vec3f, @location(1) meshNormal: vec3f, @location(2) meshUv: vec2f' : '')
    .replace(
      '__MESH_VERTEX__',
      mesh
        ? `var local = meshPosition * vec3f(size, size.x);
      local = vec3f(c * local.x - s * local.y, s * local.x + c * local.y, local.z);
      worldPosition = (draw.world * vec4f(position + local, 1.0)).xyz;
      var adjusted = meshNormal / max(vec3f(size, size.x), vec3f(1e-6));
      adjusted = vec3f(c * adjusted.x - s * adjusted.y, s * adjusted.x + c * adjusted.y, adjusted.z);
      let a=draw.world[0].xyz; let b=draw.world[1].xyz; let d=draw.world[2].xyz;
      let determinant=dot(a,cross(b,d));
      normal=safeNormalize3D((cross(b,d)*adjusted.x+cross(d,a)*adjusted.y+cross(a,b)*adjusted.z)*select(-1.0,1.0,determinant>=0.0),vec3f(0.0,1.0,0.0));
      uv=meshUv; corner=vec2f(0.0);`
        : '',
    ),
});
