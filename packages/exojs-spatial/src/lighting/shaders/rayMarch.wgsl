@group(0) @binding(1) var uTexture: texture_2d<f32>;
@group(0) @binding(2) var uSampler: sampler;
@group(1) @binding(1) var uRadiance: texture_2d<f32>;
@group(1) @binding(2) var uRadianceSampler: sampler;
@group(1) @binding(3) var uDiffuse: texture_2d<f32>;
@group(1) @binding(4) var uDiffuseSampler: sampler;

fn reconstructPosition(uv: vec2<f32>, depth: f32) -> vec3<f32> {
  let local = (uv - uniforms.viewport.xy) / uniforms.viewport.zw;
  let ndc = vec2<f32>(local.x * 2.0 - 1.0, 1.0 - local.y * 2.0);
  let nearH = uniforms.inverseViewProjection * vec4<f32>(ndc, uniforms.eye.w, 1.0);
  let farH = uniforms.inverseViewProjection * vec4<f32>(ndc, 0.5, 1.0);
  let a = nearH.xyz / nearH.w;
  let b = farH.xyz / farH.w;
  let line = b - a;
  return a + line * ((depth - dot(a - uniforms.eye.xyz, uniforms.forward.xyz)) / dot(line, uniforms.forward.xyz));
}
fn projectPosition(position: vec3<f32>) -> vec2<f32> {
  let clip = uniforms.viewProjection * vec4<f32>(position, 1.0);
  let ndc = clip.xy / clip.w;
  return vec2<f32>(ndc.x * 0.5 + 0.5, 0.5 - ndc.y * 0.5) * uniforms.viewport.zw + uniforms.viewport.xy;
}
fn inViewport(uv: vec2<f32>) -> bool {
  return all(uv >= uniforms.viewport.xy) && all(uv < uniforms.viewport.xy + uniforms.viewport.zw);
}
fn clipEdge(start: f32, end: f32, fraction: f32) -> f32 {
  if (end < 0.0) { return min(fraction, max(start, 0.0) / max(start - end, 1e-8)); }
  return fraction;
}
fn clipRay(start: vec4<f32>, end: vec4<f32>) -> f32 {
  var fraction = 1.0;
  fraction = clipEdge(start.w + start.x, end.w + end.x, fraction);
  fraction = clipEdge(start.w - start.x, end.w - end.x, fraction);
  fraction = clipEdge(start.w + start.y, end.w + end.y, fraction);
  fraction = clipEdge(start.w - start.y, end.w - end.y, fraction);
  fraction = clipEdge(start.z, end.z, fraction);
  return clipEdge(start.w - start.z, end.w - end.z, fraction) * 0.99999;
}
fn interpolateRay(start: vec3<f32>, end: vec3<f32>, reciprocalW: vec2<f32>, fraction: f32) -> vec3<f32> {
  return mix(start * reciprocalW.x, end * reciprocalW.y, fraction) / mix(reciprocalW.x, reciprocalW.y, fraction);
}

@fragment fn fragmentMain(in: VsOut) -> @location(0) vec4<f32> {
  let dimensions = vec2<f32>(textureDimensions(uTexture));
  let receiverUv = (floor(in.vUv * dimensions) + 0.5) / dimensions;
  let surface = textureSampleLevel(uTexture, uSampler, receiverUv, 0.0);
  if (!inViewport(in.vUv) || surface.a <= 0.0 || dot(textureSampleLevel(uDiffuse, uDiffuseSampler, receiverUv, 0.0).rgb, vec3<f32>(1.0)) == 0.0) {
    return vec4<f32>(0.0, 0.0, 0.0, 1.0);
  }
  let normal = normalize(surface.xyz);
  let position = reconstructPosition(receiverUv, surface.a);
  let axis = select(vec3<f32>(1.0, 0.0, 0.0), vec3<f32>(0.0, 1.0, 0.0), abs(normal.y) < 0.95);
  let tangent = normalize(cross(axis, normal));
  let bitangent = cross(normal, tangent);
  let rays = i32(uniforms.sampling.z);
  let maxSteps = i32(uniforms.sampling.w);
  let radius = uniforms.sampling.x;
  let thickness = uniforms.sampling.y;
  let bias = max(0.002, thickness * 0.05);
  let origin = position + normal * bias;
  let originClip = uniforms.viewProjection * vec4<f32>(origin, 1.0);
  let originUv = projectPosition(origin);
  var radiance = vec3<f32>(0.0);
  var blocked = 0.0;
  for (var ray = 0; ray < 64; ray++) {
    if (ray >= rays) { break; }
    let r2 = (f32(ray) + 0.5) / f32(rays);
    let angle = f32(ray) * 2.399963229728653;
    let direction = tangent * (sqrt(r2) * cos(angle)) + bitangent * (sqrt(r2) * sin(angle)) + normal * sqrt(1.0 - r2);
    var end = origin + direction * radius;
    var endClip = uniforms.viewProjection * vec4<f32>(end, 1.0);
    let clipped = clipRay(originClip, endClip);
    if (clipped <= 0.0) { continue; }
    end = origin + direction * (radius * clipped);
    endClip = uniforms.viewProjection * vec4<f32>(end, 1.0);
    let endUv = projectPosition(end);
    let reciprocalW = vec2<f32>(1.0) / vec2<f32>(originClip.w, endClip.w);
    let pixelSpan = abs((endUv - originUv) * dimensions);
    let steps = max(1, min(maxSteps, i32(ceil(max(pixelSpan.x, pixelSpan.y)))));
    var previousDistance = 0.0;
    for (var stepIndex = 0; stepIndex < 128; stepIndex++) {
      if (stepIndex >= steps) { break; }
      let fraction = (f32(stepIndex) + 1.0) / f32(steps);
      let samplePosition = interpolateRay(origin, end, reciprocalW, fraction);
      let distanceOnRay = dot(samplePosition - origin, direction);
      let nextFraction = min((f32(stepIndex) + 2.0) / f32(steps), 1.0);
      let nextDistance = dot(interpolateRay(origin, end, reciprocalW, nextFraction) - origin, direction);
      let projected = mix(originUv, endUv, fraction);
      let uv = (floor(projected * dimensions) + 0.5) / dimensions;
      if (!inViewport(uv)) { break; }
      let hit = textureSampleLevel(uTexture, uSampler, uv, 0.0);
      if (hit.a > 0.0) {
        let hitNormal = normalize(hit.xyz);
        let denominator = dot(direction, hitNormal);
        if (abs(denominator) > 1e-5) {
          let planeDistance = dot(reconstructPosition(uv, hit.a) - origin, hitNormal) / denominator;
          if (planeDistance > bias && planeDistance >= previousDistance && planeDistance <= nextDistance && planeDistance <= radius) {
            let candidate = origin + direction * planeDistance;
            let candidateUv = (floor(projectPosition(candidate) * dimensions) + 0.5) / dimensions;
            if (inViewport(candidateUv)) {
              let verified = textureSampleLevel(uTexture, uSampler, candidateUv, 0.0);
              if (verified.a > 0.0) {
                let verifiedNormal = normalize(verified.xyz);
                let residual = abs(dot(candidate - reconstructPosition(candidateUv, verified.a), verifiedNormal));
                if (dot(hitNormal, verifiedNormal) > 0.95 && residual <= thickness) {
                  blocked += 1.0;
                  if (dot(verifiedNormal, -direction) > 0.0) {
                    radiance += textureSampleLevel(uRadiance, uRadianceSampler, candidateUv, 0.0).rgb;
                  }
                  break;
                }
              }
            }
          }
        }
      }
      previousDistance = distanceOnRay;
    }
  }
  return vec4<f32>(radiance / f32(rays), 1.0 - blocked / f32(rays));
}
