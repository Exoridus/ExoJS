const PBR_PI = 3.141592653589793;

fn pbrParameter(index: i32) -> vec4<f32> {
  return textureLoad(tex8, vec2<i32>(index, 0), 0);
}


var<private> pbrDielectricF0: vec3<f32>;
var<private> pbrDiffuseF0: vec3<f32>;
var<private> pbrDielectricWeight: f32;
var<private> pbrCoat: vec2<f32>;
var<private> pbrCoatNormal: vec3<f32>;
var<private> pbrCoatEncoded: vec3<f32>;
var<private> pbrCoatDx: vec2<f32>;
var<private> pbrCoatDy: vec2<f32>;
var<private> pbrCoatFresnel: f32;
var<private> pbrGrazing: f32;
// #exo-pbr-volume
fn pbrMapUv(index: i32, slot: i32, in: VertexOutput) -> vec2<f32> {
  let transform = pbrParameter(6 + index * 3);
  let rotation = pbrParameter(7 + index * 3);
  let coordinate = select(in.uv, in.uv1, rotation.z >= 0.5) * transform.zw;
  var uv = transform.xy + vec2<f32>(rotation.x * coordinate.x - rotation.y * coordinate.y,
    rotation.y * coordinate.x + rotation.x * coordinate.y);
  if ((ctrl.flipYMask & (1u << u32(slot))) != 0u) { uv.y = 1.0 - uv.y; }
  return uv;
}

fn pbrUv(slot: i32, in: VertexOutput) -> vec2<f32> {
  return pbrMapUv(slot, slot, in);
}

struct PbrSurface {
  base: vec4<f32>,
  packed: vec4<f32>,
  normalSample: vec3<f32>,
  occlusion: f32,
  emission: vec3<f32>,
  normalDx: vec2<f32>,
  normalDy: vec2<f32>,
  positionDx: vec3<f32>,
  positionDy: vec3<f32>,
};

fn pbrBase(in: VertexOutput) -> vec4<f32> {
  let uv = pbrUv(0, in);
  var sample = textureSampleGrad(tex0, sampler0, uv, dpdx(uv), dpdy(uv));
  if ((ctrl.opaqueMask & 1u) != 0u) { sample.a = 1.0; }
  return sample * pbrParameter(0) * in.color;
}

fn pbrReadSurface(in: VertexOutput) -> PbrSurface {
  let uv1 = pbrUv(1, in);
  let uv2 = pbrUv(2, in);
  let uv3 = pbrUv(3, in);
  let uv4 = pbrUv(4, in);
  var surface: PbrSurface;
  surface.base = pbrBase(in);
  surface.packed = textureSampleGrad(tex1, sampler1, uv1, dpdx(uv1), dpdy(uv1));
  surface.normalDx = dpdx(uv2);
  surface.normalDy = dpdy(uv2);
  surface.normalSample = textureSampleGrad(tex2, sampler2, uv2, surface.normalDx, surface.normalDy).rgb;
  surface.occlusion = textureSampleGrad(tex3, sampler3, uv3, dpdx(uv3), dpdy(uv3)).r;
  surface.emission = textureSampleGrad(tex4, sampler4, uv4, dpdx(uv4), dpdy(uv4)).rgb;
  surface.positionDx = dpdx(in.worldPos);
  surface.positionDy = dpdy(in.worldPos);
  var specular = pbrParameter(21);
  let layers = pbrParameter(22);
  pbrCoat = layers.yz;
  // #exo-pbr-layer-reads
  pbrDielectricWeight = specular.a;
  pbrDielectricF0 = min(vec3<f32>(1.0), specular.rgb * layers.x) * pbrDielectricWeight;
  pbrCoat.y = clamp(pbrCoat.y, 0.045, 1.0);
  return surface;
}

fn pbrNormal(in: VertexOutput, surface: PbrSurface, frontFacing: bool, scale: f32, authored: f32, slot: i32) -> vec3<f32> {
  var normal = normalizeSpatial(in.normal, vec3<f32>(0.0, 1.0, 0.0));
  let mapped = vec3<f32>((surface.normalSample.xy * 2.0 - 1.0) * scale, surface.normalSample.z * 2.0 - 1.0);
  var tangent: vec3<f32>;
  var bitangent: vec3<f32>;
  if (abs(in.tangent.w) > 0.5 && authored > 0.5 && (ctrl.flipYMask & (1u << u32(slot))) == 0u) {
    tangent = normalizeSpatial(in.tangent.xyz - normal * dot(normal, in.tangent.xyz), vec3<f32>(1.0, 0.0, 0.0));
    bitangent = cross(normal, tangent) * sign(in.tangent.w);
  } else {
    let determinant = surface.normalDx.x * surface.normalDy.y - surface.normalDx.y * surface.normalDy.x;
    if (abs(determinant) < 1e-12) { return select(-normal, normal, frontFacing); }
    let rawTangent = (surface.positionDx * surface.normalDy.y - surface.positionDy * surface.normalDx.y) / determinant;
    let rawBitangent = (surface.positionDy * surface.normalDx.x - surface.positionDx * surface.normalDy.x) / determinant;
    tangent = normalizeSpatial(rawTangent - normal * dot(normal, rawTangent), vec3<f32>(1.0, 0.0, 0.0));
    bitangent = cross(normal, tangent) * select(1.0, -1.0, dot(cross(normal, tangent), rawBitangent) < 0.0);
  }
  normal = normalizeSpatial(tangent * mapped.x + bitangent * mapped.y + normal * mapped.z, normal);
  return select(-normal, normal, frontFacing);
}

struct PbrDirectLight {
  color: vec3<f32>,
  diffuse: vec3<f32>,
};

fn pbrBrdfLookup(normalView: f32, roughness: f32) -> vec3<f32> {
  return pbrBilinear(tex7, vec2<f32>(clamp(normalView, 0.0, 1.0), roughness), vec2<i32>(i32(pbrParameter(23).x)), i32(pbrParameter(23).y), false).rgb;
}

// Reciprocal multiple-scattering lobe (Kulla and Conty); mirrors pbrMath.ts.
fn pbrMultipleScattering(nv: f32, nl: f32, roughness: f32, f0: vec3<f32>) -> vec3<f32> {
  let view = pbrBrdfLookup(nv, roughness);
  let light = pbrBrdfLookup(nl, roughness).rg;
  let missing = max(view.b, 1e-4);
  let averageFresnel = f0 + (vec3<f32>(pbrGrazing) - f0) / 21.0;
  let fresnel = averageFresnel * averageFresnel * (1.0 - missing) / (vec3<f32>(1.0) - averageFresnel * missing);
  return fresnel * (max(1.0 - view.r - view.g, 0.0) * max(1.0 - light.x - light.y, 0.0) / (PBR_PI * missing));
}

fn pbrGgx(roughness: f32, nh: f32, nl: f32, nv: f32) -> f32 {
  let alphaSquared = pow(max(roughness, 0.045), 4.0);
  let denominator = nh * nh * (alphaSquared - 1.0) + 1.0;
  let distribution = alphaSquared / max(PBR_PI * denominator * denominator, 1e-12);
  let masking = nl * sqrt(nv * nv * (1.0 - alphaSquared) + alphaSquared)
    + nv * sqrt(nl * nl * (1.0 - alphaSquared) + alphaSquared);
  let visibility = 0.5 / max(masking, 1e-12);
  return distribution * visibility;
}

fn pbrDirect(base: vec3<f32>, metallic: f32, roughness: f32, normal: vec3<f32>, view: vec3<f32>, light: vec3<f32>) -> PbrDirectLight {
  let nl = max(dot(normal, light), 0.0);
  let nv = max(dot(normal, view), 1e-4);
  let halfway = normalizeSpatial(view + light, normal);
  let nh = max(dot(normal, halfway), 0.0);
  let vh = clamp(dot(view, halfway), 0.0, 1.0);
  let f0 = mix(pbrDielectricF0, base, metallic);
  let fresnel = f0 + (vec3<f32>(pbrGrazing) - f0) * pow(1.0 - vh, 5.0);
  let viewTransmission = vec3<f32>(1.0) - mix(pbrDiffuseF0, vec3<f32>(pbrGrazing), pow(1.0 - nv, 5.0));
  let lightTransmission = vec3<f32>(1.0) - mix(pbrDiffuseF0, vec3<f32>(pbrGrazing), pow(1.0 - nl, 5.0));
  let diffuse = PBR_DIFFUSE viewTransmission * lightTransmission * (1.0 - metallic) * base / PBR_PI;
  var result = (diffuse + fresnel * pbrGgx(roughness, nh, nl, nv) + pbrMultipleScattering(nv, nl, roughness, f0)) * nl;
  if (pbrCoatFresnel > 0.0) {
    let topLight = max(dot(pbrCoatNormal, light), 0.0);
    let topView = max(dot(pbrCoatNormal, view), 1e-4);
    let topHalf = clamp(dot(pbrCoatNormal, halfway), 0.0, 1.0);
    result = mix(result, vec3<f32>(pbrGgx(pbrCoat.y, topHalf, topLight, topView) * topLight), pbrCoatFresnel);
  }
  return PbrDirectLight(result, diffuse * nl * (1.0 - pbrCoatFresnel));
}

fn pbrBilinear(source: texture_2d<f32>, uv: vec2<f32>, size: vec2<i32>, row: i32, longitudeWrap: bool) -> vec4<f32> {
  let coordinate = uv * vec2<f32>(size) - 0.5;
  let first = vec2<i32>(floor(coordinate));
  let fraction = fract(coordinate);
  let x0 = select(clamp(first.x, 0, size.x - 1), ((first.x % size.x) + size.x) % size.x, longitudeWrap);
  let x1 = select(clamp(first.x + 1, 0, size.x - 1), (x0 + 1) % size.x, longitudeWrap);
  let y0 = clamp(first.y, 0, size.y - 1) + row;
  let y1 = clamp(first.y + 1, 0, size.y - 1) + row;
  let top = mix(textureLoad(source, vec2<i32>(x0, y0), 0), textureLoad(source, vec2<i32>(x1, y0), 0), fraction.x);
  let bottom = mix(textureLoad(source, vec2<i32>(x0, y1), 0), textureLoad(source, vec2<i32>(x1, y1), 0), fraction.x);
  return mix(top, bottom, fraction.y);
}

fn pbrEnvironmentUv(direction: vec3<f32>) -> vec2<f32> {
  let environment = pbrParameter(3);
  let rotated = vec3<f32>(environment.z * direction.x - environment.w * direction.z, direction.y,
    environment.w * direction.x + environment.z * direction.z);
  // Longitude is undefined at either pole. Use the center meridian there.
  var longitude = 0.0;
  if (rotated.x != 0.0 || rotated.z != 0.0) {
    longitude = atan2(rotated.z, rotated.x);
  }
  return vec2<f32>(longitude / (2.0 * PBR_PI) + 0.5, acos(clamp(rotated.y, -1.0, 1.0)) / PBR_PI);
}

fn pbrSpecularLevel(uv: vec2<f32>, level: i32) -> vec3<f32> {
  let size = i32(pbrParameter(4).x + 0.5);
  let height = max(size >> u32(level), 1);
  return pbrBilinear(tex6, uv, vec2<i32>(height * 2, height), 2 * (size - height), true).rgb;
}

fn pbrReflection(normal: vec3<f32>, view: vec3<f32>, roughness: f32) -> vec3<f32> {
  let reflectedUv = pbrEnvironmentUv(reflect(-view, normal));
  let lod = roughness * max(pbrParameter(4).y - 1.0, 0.0);
  let first = i32(floor(lod));
  let last = min(first + 1, i32(pbrParameter(4).y + 0.5) - 1);
  let radiance = mix(pbrSpecularLevel(reflectedUv, first), pbrSpecularLevel(reflectedUv, last), fract(lod));
  return radiance;
}

fn pbrMultipleWeight(f0: vec3<f32>, specularWeight: vec3<f32>, missing: f32) -> vec3<f32> {
  let averageFresnel = f0 + (vec3<f32>(pbrGrazing) - f0) / 21.0;
  return specularWeight * averageFresnel * missing / (vec3<f32>(1.0) - missing * averageFresnel);
}

fn pbrIndirect(base: vec3<f32>, metallic: f32, roughness: f32, normal: vec3<f32>, view: vec3<f32>) -> vec3<f32> {
  let f0 = mix(pbrDielectricF0, base, metallic);
  let environment = pbrParameter(3);
  if (environment.x < 0.5) {
    let ambient = mix(scene.groundAmbient.rgb, scene.skyAmbient.rgb, clamp(normal.y * 0.5 + 0.5, 0.0, 1.0)) * scene.sunColor.w;
    return PBR_DIFFUSE base * (1.0 - metallic) * (vec3<f32>(1.0) - pbrDiffuseF0) * ambient * (1.0 - pbrCoatFresnel);
  }
  let normalUv = pbrEnvironmentUv(normal);
  let irradiance = pbrBilinear(tex5, normalUv, vec2<i32>(vec2<f32>(2.0, 1.0) * pbrParameter(4).z), i32(pbrParameter(4).w), true).rgb;
  let radiance = pbrReflection(normal, view, roughness);
  let coefficients = pbrBilinear(tex7, vec2<f32>(max(dot(normal, view), 0.0), roughness), vec2<i32>(i32(pbrParameter(23).x)), i32(pbrParameter(23).y), false).rg;
  let specularWeight = clamp(f0 * coefficients.x + pbrGrazing * coefficients.y, vec3<f32>(0.0), vec3<f32>(1.0));
  // Multiple scattering (Fdez-Aguera): the energy missing from the single-scattering split sum, lit by irradiance.
  let missing = clamp(1.0 - coefficients.x - coefficients.y, 0.0, 1.0);
  let multipleWeight = pbrMultipleWeight(f0, specularWeight, missing);
  let diffuseWeight = clamp(pbrDiffuseF0 * coefficients.x + pbrGrazing * coefficients.y, vec3<f32>(0.0), vec3<f32>(1.0));
  let reflectedWeight = diffuseWeight + pbrMultipleWeight(pbrDiffuseF0, diffuseWeight, missing);
  let diffuse = PBR_DIFFUSE base * (1.0 - metallic) * max(vec3<f32>(1.0) - reflectedWeight, vec3<f32>(0.0)) * irradiance / PBR_PI;
  var reflected = diffuse + radiance * specularWeight + multipleWeight * irradiance / PBR_PI;
  if (pbrCoatFresnel > 0.0) {
    let lut = pbrBrdfLookup(max(dot(pbrCoatNormal, view), 0.0), pbrCoat.y);
    reflected = mix(reflected, pbrReflection(pbrCoatNormal, view, pbrCoat.y) * (lut.x + lut.y), pbrCoatFresnel);
  }
  return reflected * environment.y;
}

fn pbrShadow(in: VertexOutput, normal: vec3<f32>) -> f32 {
  if (scene.cameraPos.w < 0.5) { return 1.0; }
  let projected = in.shadowCoord.xyz / max(in.shadowCoord.w, 1e-5);
  let uv = vec2<f32>(projected.x * 0.5 + 0.5, 0.5 - projected.y * 0.5);
  let depth = projected.z;
  if (uv.x <= 0.01 || uv.x >= 0.99 || uv.y <= 0.01 || uv.y >= 0.99 || depth < 0.0 || depth > 1.0) { return 1.0; }
  let nl = max(dot(normal, normalize(scene.sunDir.xyz)), 0.0);
  let bias = max(scene.cameraRight.w * (1.0 - nl), scene.cameraRight.w * 0.35);
  let size = vec2<i32>(textureDimensions(shadowMap));
  let center = vec2<i32>(uv * vec2<f32>(size));
  var lit = 0.0;
  for (var y = -1; y <= 1; y++) {
    for (var x = -1; x <= 1; x++) {
      let coordinate = clamp(center + vec2<i32>(x, y), vec2<i32>(0), size - vec2<i32>(1));
      lit += select(0.0, 1.0, depth - bias <= textureLoad(shadowMap, coordinate, 0));
    }
  }
  return lit / 9.0;
}

struct PbrShading {
  color: vec3<f32>,
  normal: vec3<f32>,
  diffuseResponse: vec4<f32>,
  diffuseRadiance: vec3<f32>,
};

fn pbrPointLight(lightIndex: u32, worldPos: vec3<f32>, base: vec3<f32>, metallic: f32, roughness: f32, normal: vec3<f32>, view: vec3<f32>) -> PbrDirectLight {
  let point = spatialLightPosition(lightIndex);
  let color = spatialLightColor(lightIndex);
  let delta = point.xyz - worldPos;
  let distance = length(delta);
  let attenuation = pow(clamp(1.0 - distance / max(point.w, 0.001), 0.0, 1.0), 2.0);
  let direct = pbrDirect(base, metallic, roughness, normal, view, delta / max(distance, 1e-5));
  return PbrDirectLight(direct.color * color.rgb * (color.w * attenuation), direct.diffuse * color.rgb * (color.w * attenuation));
}

fn pbrShade(in: VertexOutput, surface: PbrSurface, frontFacing: bool, capture: bool) -> PbrShading {
  let parameters = pbrParameter(2);
  let flags = i32(in.materialMeta.y + 0.5);
  var finalRgb = surface.base.rgb;
  var normal = normalizeSpatial(in.normal, vec3<f32>(0.0, 1.0, 0.0)) * select(-1.0, 1.0, frontFacing);
  var diffuseResponse = vec4<f32>(0.0);
  var diffuseRadiance = vec3<f32>(0.0);
  if ((flags & 4) == 0) {
    let metallic = clamp(surface.packed.b * pbrParameter(1).w, 0.0, 1.0);
    let roughness = clamp(surface.packed.g * parameters.x, 0.045, 1.0);
    pbrCoatNormal = normal;
    // #exo-pbr-coat-normal
    pbrDiffuseF0 = mix(vec3<f32>(max(max(pbrDielectricF0.r, pbrDielectricF0.g), pbrDielectricF0.b)), surface.base.rgb, metallic);
    pbrGrazing = mix(pbrDielectricWeight, 1.0, metallic);
    if ((i32(pbrParameter(5).x + 0.5) & 4) != 0) {
      normal = pbrNormal(in, surface, frontFacing, parameters.y, pbrParameter(5).y, 2);
    }
    let view = normalizeSpatial(scene.cameraPos.xyz - in.worldPos, normal);
    pbrCoatFresnel = pbrCoat.x * (0.04 + 0.96 * pow(1.0 - clamp(dot(pbrCoatNormal, view), 0.0, 1.0), 5.0));
    let light = normalize(scene.sunDir.xyz);
    var shadow = 1.0;
    if ((flags & 16) != 0) { shadow = pbrShadow(in, normal); }
    let sun = pbrDirect(surface.base.rgb, metallic, roughness, normal, view, light);
    finalRgb = sun.color * scene.sunColor.rgb * (scene.sunDir.w * shadow);
    if (capture) { diffuseRadiance = sun.diffuse * scene.sunColor.rgb * (scene.sunDir.w * shadow); }
    let lightCluster = spatialLightCluster(in.worldPos, scene.viewProj * vec4<f32>(in.worldPos, 1.0));
    // List mode walks the light records directly, so the per-light loop carries no mode branch.
    if (lightCluster.x == spatialLightListMode) {
      for (var lightIndex = 0u; lightIndex < lightCluster.y; lightIndex++) {
        let lit = pbrPointLight(lightIndex, in.worldPos, surface.base.rgb, metallic, roughness, normal, view);
        finalRgb += lit.color;
        if (capture) { diffuseRadiance += lit.diffuse; }
      }
    } else {
      for (var entry = 0u; entry < lightCluster.y; entry++) {
        let lit = pbrPointLight(spatialLightIndex(lightCluster, entry), in.worldPos, surface.base.rgb, metallic, roughness, normal, view);
        finalRgb += lit.color;
        if (capture) { diffuseRadiance += lit.diffuse; }
      }
    }
    let occlusion = mix(1.0, surface.occlusion, parameters.z);
    finalRgb += pbrIndirect(surface.base.rgb, metallic, roughness, normal, view) * occlusion;
    let emission = surface.emission * pbrParameter(1).rgb * pbrParameter(22).w * (1.0 - pbrCoatFresnel);
    // #exo-pbr-transmit
    finalRgb += emission;
    if (capture) {
      diffuseResponse = vec4<f32>(
        surface.base.rgb * (1.0 - pbrCoatFresnel) * (1.0 - metallic) * (vec3<f32>(1.0) - pbrDiffuseF0),
        select(0.0, occlusion, pbrParameter(3).x < 0.5),
      );
      diffuseRadiance += emission;
    }
  }
  if (scene.fogColor.w > 0.0001) {
    let fog = clamp((length(scene.cameraPos.xyz - in.worldPos) - scene.skyAmbient.w) / max(scene.groundAmbient.w - scene.skyAmbient.w, 0.001), 0.0, 1.0);
    finalRgb = mix(finalRgb, scene.fogColor.rgb PBR_FOG, clamp(fog * scene.fogColor.w, 0.0, 0.92));
  }
  return PbrShading(finalRgb, normal, diffuseResponse, diffuseRadiance);
}

@fragment
fn fragmentMain(in: VertexOutput, @builtin(front_facing) frontFacing: bool) -> @location(0) vec4<f32> {
  let surface = pbrReadSurface(in);
  let flags = i32(in.materialMeta.y + 0.5);
  if ((flags & 8) != 0 && surface.base.a < pbrParameter(2).w) { discard; }
  let color = pbrShade(in, surface, frontFacing, false).color;
  let alpha = select(surface.base.a, 1.0, ctrl.renderMode == 0u);
  return vec4<f32>(color * alpha, alpha);
}

@fragment
fn shadowFragmentMain(in: VertexOutput) -> @location(0) vec4<f32> {
  let base = pbrBase(in);
  let flags = i32(in.materialMeta.y + 0.5);
  if ((flags & 8) != 0 && base.a < pbrParameter(2).w) { discard; }
  return vec4<f32>(1.0);
}

@fragment
fn weightedFragmentMain(in: VertexOutput, @builtin(front_facing) frontFacing: bool) -> WboitOutput {
  let surface = pbrReadSurface(in);
  let flags = i32(in.materialMeta.y + 0.5);
  if ((flags & 8) != 0 && surface.base.a < pbrParameter(2).w) { discard; }
  let size = vec2<i32>(textureDimensions(opaqueDepth));
  let coordinate = clamp(vec2<i32>(in.clipPos.xy), vec2<i32>(0), size - vec2<i32>(1));
  if (in.clipPos.z > textureLoad(opaqueDepth, coordinate, 0) + 1e-5) { discard; }
  let color = pbrShade(in, surface, frontFacing, false).color;
  let distance = max(length(scene.cameraPos.xyz - in.worldPos), 0.1);
  let weight = clamp(surface.base.a * max(1e-2, 3e3 * pow(max(1.0 - distance / 90.0, 0.02), 3.0)), 1e-3, 1e3);
  var out: WboitOutput;
  out.accum = vec4<f32>(color * surface.base.a * weight, surface.base.a * weight);
  out.reveal = vec4<f32>(surface.base.a);
  return out;
}

@vertex fn vertexMain(in: VertexInput) -> VertexOutput { return spatialVertexMain(in); }
@vertex fn shadowVertexMain(in: VertexInput) -> VertexOutput { return spatialVertexMain(in); }
