struct SurfaceOutput {
  @location(0) normalDepth: vec4<f32>,
  @location(1) diffuse: vec4<f32>,
  @location(2) radiance: vec4<f32>,
  @location(3) shaded: vec4<f32>,
};

fn captureSpatialPointLight(lightIndex: u32, worldPos: vec3<f32>, normal: vec3<f32>) -> vec3<f32> {
  let point = spatialLightPosition(lightIndex);
  let color = spatialLightColor(lightIndex);
  let delta = point.xyz - worldPos;
  let distanceToLight = length(delta);
  let attenuation = clamp(1.0 - distanceToLight / max(point.w, 0.001), 0.0, 1.0);
  let cosine = max(dot(normal, delta / max(distanceToLight, 1e-4)), 0.18);
  return color.rgb * color.w * attenuation * attenuation * cosine;
}

@fragment
fn surfaceFragmentMain(in: VertexOutput, @builtin(front_facing) frontFacing: bool) -> SurfaceOutput {
  let slot = i32(in.materialMeta.x + 0.5);
  let flags = i32(in.materialMeta.y + 0.5);
  let tex = forceOpaqueSampleAlpha(sampleMaterialTexture(slot, in.uv, dpdx(in.uv), dpdy(in.uv)), ctrl.textureArray == 0u && (ctrl.opaqueMask & (1u << u32(slot))) != 0u);
  let alpha = tex.a * in.color.a;
  if ((flags & 8) != 0 && alpha < 0.45) { discard; }
  let associated = associateSampledColor(tex, ctrl.textureArray == 0u && (ctrl.premultiplyMask & (1u << u32(slot))) != 0u);
  let straight = ctrl.textureArray == 0u && (ctrl.straightMask & (1u << u32(slot))) != 0u;
  let albedo = select(associated.rgb / max(associated.a, 1e-8), associated.rgb, straight) * in.color.rgb;
  var normal = normalizeSpatial(in.normal, vec3<f32>(0.0, 1.0, 0.0));
  if (!frontFacing) { normal = -normal; }
  var radiance = albedo * in.materialMeta.z;
  let unlit = (flags & 4) != 0;
  if (!unlit) {
    let shadow = select(1.0, computeShadow(in.shadowCoord, normal), (flags & 16) != 0);
    var incoming = scene.sunColor.rgb * max(dot(normal, normalize(scene.sunDir.xyz)), 0.0) * scene.sunDir.w * shadow;
    let lightCluster = spatialLightCluster(in.worldPos, scene.viewProj * vec4<f32>(in.worldPos, 1.0));
    if (lightCluster.x == spatialLightListMode) {
      for (var lightIndex = 0u; lightIndex < lightCluster.y; lightIndex++) {
        incoming += captureSpatialPointLight(lightIndex, in.worldPos, normal);
      }
    } else {
      for (var entry = 0u; entry < lightCluster.y; entry++) {
        incoming += captureSpatialPointLight(spatialLightIndex(lightCluster, entry), in.worldPos, normal);
      }
    }
    radiance += albedo * incoming;
  }
  let linearDepth = dot(scene.cameraPos.xyz - in.worldPos, cross(scene.cameraRight.xyz, scene.cameraUp.xyz));
  var out: SurfaceOutput;
  out.normalDepth = vec4<f32>(normal, linearDepth);
  out.diffuse = vec4<f32>(select(albedo, vec3<f32>(0.0), unlit), 1.0);
  out.radiance = vec4<f32>(radiance, 1.0);
  out.shaded = vec4<f32>(shadeFragment(in, frontFacing, tex), 1.0);
  return out;
}
