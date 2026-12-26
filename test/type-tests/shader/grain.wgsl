struct Vertex { @builtin(position) p: vec4f, @location(0) uv: vec2f }
@vertex fn vertexMain(@location(0) p: vec2f, @location(1) uv: vec2f) -> Vertex {
  return Vertex(vec4f(p,0,1),uv);
}
@group(0) @binding(1) var image: texture_2d<f32>;
@group(0) @binding(2) var samp: sampler;
@fragment fn fragmentMain(input: Vertex) -> @location(0) vec4f {
  let c = textureSample(image,samp,input.uv);
  let mask = f32((u32(input.p.x) ^ uniforms.seed) & 1u);
  return vec4f(c.rgb * (1.0 - mask * uniforms.amount), c.a);
}
