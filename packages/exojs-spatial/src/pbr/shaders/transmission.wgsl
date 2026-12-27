var<private> pbrVolume: vec4<f32>;

var<private> pbrFogCorrection: vec3<f32>;

// Keep foreground colors out of the bilinear footprint. Rough taps use a single texel.
fn pbrLoad(p: vec2<i32>, size: vec2<i32>, limit: f32) -> vec4<f32> {
  let s = textureLoad(texArray,clamp(p,vec2<i32>(0),size-vec2<i32>(1)),0,0);
  let w = step(limit,s.a);
  return vec4<f32>(s.rgb*w,w);
}

fn pbrTap(uv: vec2<f32>, limit: f32) -> vec4<f32> {
  let size = vec2<i32>(textureDimensions(texArray,0));
  let p = uv * vec2<f32>(size) - vec2<f32>(0.5);
  let i = vec2<i32>(floor(p));
  let f = fract(p);
  let a = mix(pbrLoad(i,size,limit),pbrLoad(i+vec2<i32>(1,0),size,limit),f.x);
  let b = mix(pbrLoad(i+vec2<i32>(0,1),size,limit),pbrLoad(i+vec2<i32>(1),size,limit),f.x);
  let c = mix(a,b,f.y);
  return vec4<f32>(c.rgb/max(c.a,1e-6),c.a);
}

fn pbrTransmit(in: VertexOutput, base: vec3<f32>, metallic: f32, roughness: f32, n: vec3<f32>, perspective: vec3<f32>) -> vec3<f32> {
  if (pbrVolume.x <= 0.0 || metallic >= 1.0) { return vec3<f32>(0.0); }
  let v = select(perspective,normalize(cross(scene.cameraRight.xyz,scene.cameraUp.xyz)),scene.viewProj[0].w == 0.0 && scene.viewProj[1].w == 0.0 && scene.viewProj[2].w == 0.0);
  let ior = pbrVolume.z;
  let ray = refract(-v, n, 1.0 / ior);
  let path = pbrVolume.y / max(length(mat3x3<f32>(in.inverse0,in.inverse1,in.inverse2) * ray), 1e-8);
  let start = scene.viewProj * vec4<f32>(in.worldPos, 1.0);
  let end = scene.viewProj * vec4<f32>(in.worldPos + ray * path, 1.0);
  let origin = start.xy / start.w * vec2<f32>(0.5,-0.5) + vec2<f32>(0.5);
  var uv = end.xy / max(end.w, 1e-5) * vec2<f32>(0.5,-0.5) + vec2<f32>(0.5);
  let edge = min(uv, vec2<f32>(1.0) - uv);
  let limit = 0.5 + log2(max(in.clipPos.z, 1.0 / 16777216.0) / max(1.0 - in.clipPos.z, 1.0 / 16777216.0)) / 48.0 - 0.0005;
  uv = mix(origin, uv, smoothstep(0.0, 0.025, min(edge.x,edge.y)) * step(1e-5,end.w));
  var center = pbrTap(uv, limit);
  // The hardware depth test already accepted this pixel. Avoid rejecting it again after quantization.
  if (center.a < 0.5) { uv = origin; center = pbrTap(origin, 0.0); }
  var radiance = center.rgb;
  let size = vec2<f32>(textureDimensions(texArray, 0));
  let radius = roughness * roughness * clamp(2.0 * (ior - 1.0), 0.0, 1.0) * min(size.x,size.y) * 0.09;
  if (radius > 0.5) {
    var axis = vec2<f32>(1.0,0.0);
    var weight = 1.0;
    for (var i=1; i<=24; i++) {
      let t = f32(i) / 25.0;
      let tap = pbrLoad(vec2<i32>(uv * size + axis * (radius * sqrt(t))), vec2<i32>(size), limit);
      let w = tap.a * (1.0 - t);
      radiance += tap.rgb * w;
      weight += w;
      axis = mat2x2<f32>(-0.737369,0.67549,-0.67549,-0.737369) * axis;
    }
    radiance /= weight;
  }
  if (path > 0.0 && pbrVolume.w > 0.0) {
    radiance *= pow(pbrParameter(PBR_ATTENUATION).rgb,vec3<f32>(path / pbrVolume.w));
  }
  let nv = clamp(dot(n, v), 0.0, 1.0);
  let f = mix(pbrDielectricF0,vec3<f32>(pbrDielectricWeight),pow(1.0-nv,5.0));
  let throughput = base * (vec3<f32>(1.0)-f) * ((1.0-metallic) * (1.0-pbrCoatFresnel) * pbrVolume.x);
  // The scene already includes fog. Apply only the local share to this interface.
  pbrFogCorrection = throughput * (radiance - scene.fogColor.rgb);
  return radiance * throughput;
}
