struct Camera { viewProjection: mat4x4<f32>, right: vec4<f32>, up: vec4<f32>, eye: vec4<f32>, flags: vec4<f32> };
@group(0) @binding(0) var<uniform> camera: Camera;
@group(0) @binding(1) var image: texture_2d<f32>;
@group(0) @binding(2) var imageSampler: sampler;
struct Input {
  @location(0) position: vec3<f32>, @location(1) normal: vec3<f32>, @location(2) uv: vec2<f32>,
  @location(3) i0: vec4<f32>, @location(4) i1: vec4<f32>, @location(5) i2: vec4<f32>, @location(6) i3: vec4<f32>,
  @location(7) color: vec4<f32>, @location(8) params: vec4<f32>
};
struct Output {
  @builtin(position) position: vec4<f32>, @location(0) uv: vec2<f32>, @location(1) color: vec4<f32>,
  @location(2) normal: vec3<f32>, @location(3) @interpolate(flat) params: vec4<f32>
};
@vertex fn vertex(input: Input) -> Output {
  var output: Output;
  var p: vec3<f32>;
  var n: vec3<f32>;
  if (input.params.x > 0.5) {
    var right = camera.right.xyz;
    var up = camera.up.xyz;
    if (input.params.x > 1.5) {
      up = vec3<f32>(0.0, 1.0, 0.0);
      let toward = camera.eye.xyz - input.i3.xyz;
      right = normalize(vec3<f32>(toward.z, 0.0, -toward.x) + vec3<f32>(1e-8, 0.0, 0.0));
    }
    p = input.i3.xyz + right * input.position.x * length(input.i0.xyz) + up * input.position.y * length(input.i1.xyz);
    n = cross(right, up);
  } else {
    p = (mat4x4<f32>(input.i0, input.i1, input.i2, input.i3) * vec4<f32>(input.position, 1.0)).xyz;
    n = cross(input.i1.xyz, input.i2.xyz) * input.normal.x + cross(input.i2.xyz, input.i0.xyz) * input.normal.y + cross(input.i0.xyz, input.i1.xyz) * input.normal.z;
  }
  output.position = camera.viewProjection * vec4<f32>(p, 1.0);
  output.uv = input.uv; output.color = input.color; output.normal = normalize(n); output.params = input.params;
  return output;
}
@fragment fn fragment(input: Output) -> @location(0) vec4<f32> {
  let texel = textureSample(image, imageSampler, input.uv);
  let alpha = texel.a * input.color.a;
  if (alpha < input.params.y) { discard; }
  let illumination = mix(1.0, 0.28 + 0.72 * max(dot(normalize(input.normal), normalize(vec3<f32>(0.4, 0.8, 0.3))), 0.0), input.params.z);
  return vec4<f32>(texel.rgb * input.color.rgb * illumination * alpha, alpha);
}
