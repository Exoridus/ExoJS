import { Shader, UniformArray, UniformStruct, UniformType } from '@codexo/exojs/rendering';

export default new Shader({
  uniformBlockSchema: {
    camera: { basis: UniformType.Mat3 },
    field: {
      drift: UniformType.Vec2,
      intensity: { type: UniformType.Float, default: 0.5 },
      points: new UniformArray(new UniformStruct({ pos: UniformType.Vec2, weight: UniformType.Float }), 2),
    },
  },
  wgsl: `@fragment fn fragmentMain() -> @location(0) vec4f {
    let v = camera.basis * vec3f(field.points[0].pos + field.drift, 1.0);
    return vec4f(v.xy,field.points[0].weight,1.0);
  }`,
});
