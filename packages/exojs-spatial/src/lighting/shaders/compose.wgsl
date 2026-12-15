struct LightingUniforms {
  inverseViewProjection: mat4x4<f32>,
  viewProjection: mat4x4<f32>,
  eye: vec4<f32>,
  forward: vec4<f32>,
  viewport: vec4<f32>,
  sampling: vec4<f32>,
  ambientSky: vec4<f32>,
  ambientGround: vec4<f32>,
  fog: vec4<f32>,
  lighting: vec4<f32>,
};
@group(0) @binding(0) var<uniform> light: LightingUniforms;
@group(0) @binding(1) var nearest: sampler;
@group(0) @binding(2) var uSurface: texture_2d<f32>;
@group(0) @binding(3) var uDiffuse: texture_2d<f32>;
@group(0) @binding(4) var uIndirect: texture_2d<f32>;
@group(0) @binding(5) var uShaded: texture_2d<f32>;

fn reconstructPosition(uv: vec2<f32>, depth: f32) -> vec3<f32> {
  let local = (uv - light.viewport.xy) / light.viewport.zw;
  let ndc = vec2<f32>(local.x * 2.0 - 1.0, 1.0 - local.y * 2.0);
  let nearH = light.inverseViewProjection * vec4<f32>(ndc, light.eye.w, 1.0);
  let farH = light.inverseViewProjection * vec4<f32>(ndc, 0.5, 1.0);
  let a = nearH.xyz / nearH.w;
  let line = farH.xyz / farH.w - a;
  return a + line * ((depth - dot(a - light.eye.xyz, light.forward.xyz)) / dot(line, light.forward.xyz));
}

@vertex fn vertexMain(@builtin(vertex_index) index: u32) -> @builtin(position) vec4<f32> {
  let x = f32((index << 1u) & 2u);
  let y = f32(index & 2u);
  return vec4<f32>(x * 2.0 - 1.0, y * 2.0 - 1.0, 0.0, 1.0);
}

@fragment fn fragmentMain(@builtin(position) pixel: vec4<f32>) -> @location(0) vec4<f32> {
  let uv = pixel.xy / vec2<f32>(textureDimensions(uSurface));
  let surface = textureSampleLevel(uSurface, nearest, uv, 0.0);
  if (surface.a <= 0.0 || any(uv < light.viewport.xy) || any(uv >= light.viewport.xy + light.viewport.zw)) { discard; }
  let normal = normalize(surface.xyz);
  let size = vec2<f32>(textureDimensions(uIndirect));
  let position = uv * size - 0.5;
  let base = floor(position);
  let fraction = fract(position);
  var gathered = vec4<f32>(0.0);
  var total = 0.0;
  for (var y = 0; y < 2; y++) {
    for (var x = 0; x < 2; x++) {
      let offset = vec2<f32>(f32(x), f32(y));
      let sampleUv = (base + offset + 0.5) / size;
      if (any(sampleUv < light.viewport.xy) || any(sampleUv >= light.viewport.xy + light.viewport.zw)) { continue; }
      let neighbour = textureSampleLevel(uSurface, nearest, sampleUv, 0.0);
      if (neighbour.a <= 0.0) { continue; }
      let bilinear = mix(vec2<f32>(1.0) - fraction, fraction, offset);
      let normalWeight = pow(max(dot(normal, normalize(neighbour.xyz)), 0.0), 32.0);
      let depthWeight = exp(-abs(neighbour.a - surface.a) / max(light.sampling.y * 0.5, surface.a * 0.002));
      let weight = bilinear.x * bilinear.y * normalWeight * depthWeight;
      gathered += textureSampleLevel(uIndirect, nearest, sampleUv, 0.0) * weight;
      total += weight;
    }
  }
  gathered = select(vec4<f32>(0.0, 0.0, 0.0, 1.0), gathered / max(total, 1e-6), total > 1e-6);
  let diffuse = textureSampleLevel(uDiffuse, nearest, uv, 0.0);
  let ambient = diffuse.rgb * diffuse.a * mix(light.ambientGround.rgb, light.ambientSky.rgb, clamp(normal.y * 0.5 + 0.5, 0.0, 1.0));
  let distanceToEye = length(reconstructPosition(uv, surface.a) - light.eye.xyz);
  let fogAmount = clamp(clamp((distanceToEye - light.fog.x) / max(light.fog.y - light.fog.x, 0.001), 0.0, 1.0) * light.fog.z, 0.0, 0.92);
  let correction = (diffuse.rgb * gathered.rgb * light.lighting.x - ambient * (1.0 - gathered.a) * light.lighting.y) * (1.0 - fogAmount);
  return vec4<f32>(max(textureSampleLevel(uShaded, nearest, uv, 0.0).rgb + correction, vec3<f32>(0.0)), 1.0);
}
