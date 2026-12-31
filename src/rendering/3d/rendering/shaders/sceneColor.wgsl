@group(0) @binding(0) var sceneColor: texture_2d<f32>;
@group(0) @binding(1) var sceneDepth: texture_depth_2d;

struct Vertex {
  @builtin(position) position: vec4<f32>,
  @location(0) @interpolate(flat) origin: vec2<i32>,
};

@vertex fn vertexMain(@builtin(vertex_index) id: u32, @builtin(instance_index) offset: u32) -> Vertex {
  let xy = vec2<f32>(f32((id << 1u) & 2u), f32(id & 2u));
  return Vertex(vec4<f32>(xy * 2.0 - vec2<f32>(1.0),0.0,1.0), vec2<i32>(i32(offset & 65535u),i32(offset >> 16u)));
}

@fragment fn fragmentMain(in: Vertex) -> @location(0) vec4<f32> {
  let pixel = vec2<i32>(in.position.xy) + in.origin;
  let z = textureLoad(sceneDepth, min(pixel, vec2<i32>(textureDimensions(sceneDepth))-vec2<i32>(1)), 0);
  let encoded = 0.5 + log2(max(z, 1.0 / 16777216.0) / max(1.0 - z, 1.0 / 16777216.0)) / 48.0;
  return vec4<f32>(textureLoad(sceneColor,pixel,0).rgb,encoded);
}
