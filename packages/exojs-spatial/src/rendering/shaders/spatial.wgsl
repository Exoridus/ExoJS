struct SpatialSceneUniforms {
  viewProj: mat4x4<f32>,
  lightViewProj: mat4x4<f32>,
  cameraPos: vec4<f32>,      // xyz = eye, w = shadowEnabled
  cameraRight: vec4<f32>,    // xyz = right, w = shadowBias
  cameraUp: vec4<f32>,       // xyz = up, w = isWebGpu (1.0)
  sunDir: vec4<f32>,         // xyz = dir toward sun, w = sunIntensity
  sunColor: vec4<f32>,       // rgb = sun color, w = ambientIntensity
  skyAmbient: vec4<f32>,     // rgb = sky, w = fogStart
  groundAmbient: vec4<f32>,  // rgb = ground, w = fogEnd
  fogColor: vec4<f32>,       // rgb = fog color, w = fogDensity
  screenParams: vec4<f32>,   // xy = invScreenSize, z = min(pointLights, 8), w = useTextureArray
  pointLightPos: array<vec4<f32>, 8>,
  pointLightCol: array<vec4<f32>, 8>,
};

struct DrawControl {
  localRecords: u32, // 1 = compose records with population
  shadowPass: u32,
  renderMode: u32,  // 0 = opaque/cutout, 1 = sorted transparent, 2 = WBOIT MRT, 3 = shadow depth
  textureArray: u32,
  premultiplyMask: u32,
  straightMask: u32,
  opaqueMask: u32,
  flipYMask: u32,
  population: array<vec4<f32>, 3>, // xyz = linear column, w = translation component
};

struct SpatialInstance {
  r0: vec4<f32>,     // col0.xyz, pos.x
  r1: vec4<f32>,     // col1.xyz, pos.y
  r2: vec4<f32>,     // col2.xyz, pos.z
  color: vec4<f32>,  // linear RGBA
  uvRect: vec4<f32>, // u0, v0, uScale, vScale
  materialMeta: vec4<f32>,   // texSlot, flags, emissive, specular
};

@group(0) @binding(0) var<uniform> scene: SpatialSceneUniforms;
@group(0) @binding(1) var<uniform> ctrl: DrawControl;
@group(0) @binding(2) var<storage, read> instances: array<SpatialInstance>;
@group(0) @binding(3) var<storage, read> orderIndices: array<u32>;

@group(1) @binding(0) var texSampler: sampler;
@group(1) @binding(1) var texArray: texture_2d_array<f32>;
@group(1) @binding(2) var shadowMap: texture_depth_2d;
@group(1) @binding(3) var opaqueDepth: texture_depth_2d;
@group(1) @binding(4) var spatialLights: texture_2d<u32>;

@group(2) @binding(0) var tex0: texture_2d<f32>;
@group(2) @binding(12) var sampler0: sampler;
@group(2) @binding(1) var tex1: texture_2d<f32>;
@group(2) @binding(13) var sampler1: sampler;
@group(2) @binding(2) var tex2: texture_2d<f32>;
@group(2) @binding(14) var sampler2: sampler;
@group(2) @binding(3) var tex3: texture_2d<f32>;
@group(2) @binding(15) var sampler3: sampler;
@group(2) @binding(4) var tex4: texture_2d<f32>;
@group(2) @binding(16) var sampler4: sampler;
@group(2) @binding(5) var tex5: texture_2d<f32>;
@group(2) @binding(17) var sampler5: sampler;
@group(2) @binding(6) var tex6: texture_2d<f32>;
@group(2) @binding(18) var sampler6: sampler;
@group(2) @binding(7) var tex7: texture_2d<f32>;
@group(2) @binding(19) var sampler7: sampler;
@group(2) @binding(8) var tex8: texture_2d<f32>;
@group(2) @binding(20) var sampler8: sampler;
@group(2) @binding(9) var tex9: texture_2d<f32>;
@group(2) @binding(21) var sampler9: sampler;
@group(2) @binding(10) var tex10: texture_2d<f32>;
@group(2) @binding(22) var sampler10: sampler;
@group(2) @binding(11) var tex11: texture_2d<f32>;
@group(2) @binding(23) var sampler11: sampler;

struct VertexInput {
  @location(0) position: vec3<f32>,
  @location(1) normal: vec3<f32>,
  @location(2) uv: vec2<f32>,
  @location(3) color: vec4<f32>,
  @builtin(instance_index) instanceIndex: u32,
  @builtin(vertex_index) vertexIndex: u32,
};

// #exo-spatial-vertex-declarations

struct VertexOutput {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) worldPos: vec3<f32>,
  @location(1) normal: vec3<f32>,
  @location(2) uv: vec2<f32>,
  @location(3) color: vec4<f32>,
  @location(4) materialMeta: vec4<f32>,
  @location(5) shadowCoord: vec4<f32>,
};

struct WboitOutput {
  @location(0) accum: vec4<f32>,
  @location(1) reveal: vec4<f32>,
};

fn normalizeSpatial(value: vec3<f32>, fallback: vec3<f32>) -> vec3<f32> {
  let maximum = max(max(abs(value.x), abs(value.y)), abs(value.z));
  if (maximum == 0.0) { return fallback; }
  let scaled = value / maximum;
  return scaled * inverseSqrt(dot(scaled, scaled));
}

fn spatialMaximum(value: vec3<f32>) -> f32 {
  return max(max(abs(value.x), abs(value.y)), abs(value.z));
}

fn spatialColumn(value: vec3<f32>) -> vec3<f32> {
  let maximum = spatialMaximum(value);
  if (maximum == 0.0) { return vec3<f32>(0.0); }
  return value / maximum;
}

fn spatialAxisOffset(position: f32, axis: vec3<f32>) -> f32 {
  let maximum = spatialMaximum(axis);
  if (maximum == 0.0) { return 0.0; }
  return (position * maximum) * length(axis / maximum);
}

fn spatialNormal(matrix: mat3x3<f32>, normal: vec3<f32>) -> vec3<f32> {
  let scales = vec3<f32>(spatialMaximum(matrix[0]), spatialMaximum(matrix[1]), spatialMaximum(matrix[2]));
  let scaled = mat3x3<f32>(spatialColumn(matrix[0]), spatialColumn(matrix[1]), spatialColumn(matrix[2]));
  let c0 = cross(scaled[1], scaled[2]);
  let c1 = cross(scaled[2], scaled[0]);
  let c2 = cross(scaled[0], scaled[1]);
  let orientation = select(1.0, -1.0, dot(scaled[0], c0) < 0.0);
  var weights = normalizeSpatial(normal, vec3<f32>(0.0));
  if (all(scales > vec3<f32>(0.0))) {
    // Scale only participating inverse-transpose columns. Unused tiny axes
    // must not erase a valid normal through a common underflowing cofactor.
    var reference = max(max(scales.x, scales.y), scales.z);
    if (weights.x != 0.0) { reference = min(reference, scales.x); }
    if (weights.y != 0.0) { reference = min(reference, scales.y); }
    if (weights.z != 0.0) { reference = min(reference, scales.z); }
    weights = weights * (vec3<f32>(reference) / max(scales, vec3<f32>(reference)));
  }
  return normalizeSpatial((c0 * weights.x + c1 * weights.y + c2 * weights.z) * orientation, vec3<f32>(0.0, 1.0, 0.0));
}

fn spatialVertexMain(in: VertexInput) -> VertexOutput {
  var spatialPosition = in.position;
  var vertexNormal = in.normal;
  // #exo-spatial-vertex-deformation
  let slot = orderIndices[in.instanceIndex];
  var inst = instances[slot];
  if (ctrl.localRecords != 0u) {
    let population = mat3x3<f32>(ctrl.population[0].xyz, ctrl.population[1].xyz, ctrl.population[2].xyz);
    let origin = population * vec3<f32>(inst.r0.w, inst.r1.w, inst.r2.w) + vec3<f32>(ctrl.population[0].w, ctrl.population[1].w, ctrl.population[2].w);
    inst.r0 = vec4<f32>(population * inst.r0.xyz, origin.x);
    inst.r1 = vec4<f32>(population * inst.r1.xyz, origin.y);
    inst.r2 = vec4<f32>(population * inst.r2.xyz, origin.z);
  }
  let flags = i32(inst.materialMeta.y + 0.5);
  let instOrigin = vec3<f32>(inst.r0.w, inst.r1.w, inst.r2.w);
  let orientation = select(1.0, -1.0, dot(spatialColumn(inst.r0.xyz), cross(spatialColumn(inst.r1.xyz), spatialColumn(inst.r2.xyz))) < 0.0);
  let roll = f32(flags >> 6) * (6.283185307179586 / 65536.0);
  let scaledPosition = vec2<f32>(spatialAxisOffset(spatialPosition.x, inst.r0.xyz) * orientation, spatialAxisOffset(spatialPosition.y, inst.r1.xyz));
  let billboardPosition = vec2<f32>(cos(roll) * scaledPosition.x - sin(roll) * scaledPosition.y,
    sin(roll) * scaledPosition.x + cos(roll) * scaledPosition.y);

  var worldPos: vec3<f32>;
  var worldNormal: vec3<f32>;

  if ((flags & 1) != 0) {
    // Cylindrical Y-axis billboard
    let camRightXZ = vec3<f32>(scene.cameraRight.x, 0.0, scene.cameraRight.z);
    let rLen = length(camRightXZ);
    let rightDir = select(vec3<f32>(1.0, 0.0, 0.0), camRightXZ / max(rLen, 1e-5), rLen > 1e-4);
    worldPos = instOrigin + rightDir * billboardPosition.x + vec3<f32>(0.0, billboardPosition.y, 0.0);
    let toCam = vec3<f32>(scene.cameraPos.x - instOrigin.x, 0.0, scene.cameraPos.z - instOrigin.z);
    let cLen = length(toCam);
    worldNormal = select(vec3<f32>(0.0, 0.0, 1.0), toCam / max(cLen, 1e-5), cLen > 1e-4);
  } else if ((flags & 2) != 0) {
    // Spherical camera-facing billboard
    worldPos = instOrigin + scene.cameraRight.xyz * billboardPosition.x + scene.cameraUp.xyz * billboardPosition.y;
    let toCam = scene.cameraPos.xyz - instOrigin;
    let cLen = length(toCam);
    worldNormal = select(vec3<f32>(0.0, 1.0, 0.0), toCam / max(cLen, 1e-5), cLen > 1e-4);
  } else {
    let m3 = mat3x3<f32>(inst.r0.xyz, inst.r1.xyz, inst.r2.xyz);
    worldPos = m3 * spatialPosition + instOrigin;
    worldNormal = spatialNormal(m3, vertexNormal);
  }

  var out: VertexOutput;
  out.worldPos = worldPos;
  out.normal = worldNormal;
  let flipY = ctrl.textureArray == 0u && (ctrl.flipYMask & (1u << u32(inst.materialMeta.x + 0.5))) != 0u;
  let materialUv = vec2<f32>(in.uv.x, select(in.uv.y, 1.0 - in.uv.y, flipY));
  out.uv = inst.uvRect.xy + materialUv * inst.uvRect.zw;
  out.color = in.color * inst.color;
  out.materialMeta = inst.materialMeta;
  out.shadowCoord = scene.lightViewProj * vec4<f32>(worldPos, 1.0);
  out.clipPos = select(scene.viewProj * vec4<f32>(worldPos, 1.0), out.shadowCoord, ctrl.shadowPass != 0u);
  return out;
}

// #exo-spatial-fragment-declarations
fn sampleMaterialTexture(slot: i32, uv: vec2<f32>, ddx: vec2<f32>, ddy: vec2<f32>) -> vec4<f32> {
  if (ctrl.textureArray != 0u) {
    return textureSampleGrad(texArray, texSampler, uv, slot, ddx, ddy);
  }
  switch (slot) {
    case 0: { return textureSampleGrad(tex0, sampler0, uv, ddx, ddy); }
    case 1: { return textureSampleGrad(tex1, sampler1, uv, ddx, ddy); }
    case 2: { return textureSampleGrad(tex2, sampler2, uv, ddx, ddy); }
    case 3: { return textureSampleGrad(tex3, sampler3, uv, ddx, ddy); }
    case 4: { return textureSampleGrad(tex4, sampler4, uv, ddx, ddy); }
    case 5: { return textureSampleGrad(tex5, sampler5, uv, ddx, ddy); }
    case 6: { return textureSampleGrad(tex6, sampler6, uv, ddx, ddy); }
    case 7: { return textureSampleGrad(tex7, sampler7, uv, ddx, ddy); }
    case 8: { return textureSampleGrad(tex8, sampler8, uv, ddx, ddy); }
    case 9: { return textureSampleGrad(tex9, sampler9, uv, ddx, ddy); }
    case 10: { return textureSampleGrad(tex10, sampler10, uv, ddx, ddy); }
    default: { return textureSampleGrad(tex11, sampler11, uv, ddx, ddy); }
  }
}

fn computeShadow(shadowCoord: vec4<f32>, normal: vec3<f32>) -> f32 {
  if (scene.cameraPos.w < 0.5) {
    return 1.0;
  }
  let proj = shadowCoord.xyz / max(shadowCoord.w, 1e-5);
  let uv = vec2<f32>(proj.x * 0.5 + 0.5, 0.5 - proj.y * 0.5);
  let depth = proj.z;
  if (uv.x <= 0.01 || uv.x >= 0.99 || uv.y <= 0.01 || uv.y >= 0.99 || depth > 1.0 || depth < 0.0) {
    return 1.0;
  }
  let ndl = max(dot(normal, normalize(scene.sunDir.xyz)), 0.0);
  let bias = max(scene.cameraRight.w * (1.0 - ndl), scene.cameraRight.w * 0.35);
  let dims = vec2<i32>(textureDimensions(shadowMap));
  let baseCoord = vec2<i32>(uv * vec2<f32>(dims));
  var lit = 0.0;
  for (var y = -1; y <= 1; y = y + 1) {
    for (var x = -1; x <= 1; x = x + 1) {
      let c = clamp(baseCoord + vec2<i32>(x, y), vec2<i32>(0), dims - vec2<i32>(1));
      let mapDepth = textureLoad(shadowMap, c, 0);
      lit = lit + select(0.0, 1.0, depth - bias <= mapDepth);
    }
  }
  return mix(0.32, 1.0, lit / 9.0);
}

fn spatialPointLight(lightIndex: u32, worldPos: vec3<f32>, N: vec3<f32>) -> vec3<f32> {
  let lp = spatialLightPosition(lightIndex);
  let lc = spatialLightColor(lightIndex);
  let toL = lp.xyz - worldPos;
  let dist = length(toL);
  var atten = clamp(1.0 - dist / max(lp.w, 0.001), 0.0, 1.0);
  atten = atten * atten;
  let pNdl = max(dot(N, toL / max(dist, 1e-4)), 0.18);
  return lc.rgb * (lc.w * atten * pNdl);
}

fn shadeFragment(in: VertexOutput, frontFacing: bool, tex: vec4<f32>) -> vec3<f32> {
  let flags = i32(in.materialMeta.y + 0.5);
  let emissive = in.materialMeta.z;
  let specPower = in.materialMeta.w;
  let slot = u32(in.materialMeta.x + 0.5);
  let associated = associateSampledColor(tex, ctrl.textureArray == 0u && (ctrl.premultiplyMask & (1u << slot)) != 0u);
  let straight = ctrl.textureArray == 0u && (ctrl.straightMask & (1u << slot)) != 0u;
  let unassociated = select(associated.rgb / max(associated.a, 1e-8), associated.rgb, straight);
  let albedo = unassociated * in.color.rgb;
  var finalRgb: vec3<f32>;

  if ((flags & 4) != 0) {
    finalRgb = albedo * (1.0 + emissive);
  } else {
    var N = normalizeSpatial(in.normal, vec3<f32>(0.0, 1.0, 0.0));
    if (!frontFacing) {
      N = -N;
    }
    let V = normalizeSpatial(scene.cameraPos.xyz - in.worldPos, N);
    let L = normalize(scene.sunDir.xyz);
    let ndl = max(dot(N, L), 0.0);

    let hemi = clamp(N.y * 0.5 + 0.5, 0.0, 1.0);
    let ambient = mix(scene.groundAmbient.rgb, scene.skyAmbient.rgb, hemi) * scene.sunColor.w;
    let shadow = select(1.0, computeShadow(in.shadowCoord, N), (flags & 16) != 0);
    let diffuse = scene.sunColor.rgb * (ndl * scene.sunDir.w * shadow);

    let H = normalizeSpatial(L + V, N);
    let spec = pow(max(dot(N, H), 0.0), 32.0) * specPower * shadow * step(0.01, ndl);
    let specular = scene.sunColor.rgb * spec;

    let lightCluster = spatialLightCluster(in.worldPos, scene.viewProj * vec4<f32>(in.worldPos, 1.0));
    var pointContrib = vec3<f32>(0.0);
    // List mode walks the light records directly, so the per-light loop carries no mode branch.
    if (lightCluster.x == spatialLightListMode) {
      for (var lightIndex = 0u; lightIndex < lightCluster.y; lightIndex = lightIndex + 1u) {
        pointContrib = pointContrib + spatialPointLight(lightIndex, in.worldPos, N);
      }
    } else {
      for (var entry = 0u; entry < lightCluster.y; entry = entry + 1u) {
        pointContrib = pointContrib + spatialPointLight(spatialLightIndex(lightCluster, entry), in.worldPos, N);
      }
    }

    finalRgb = albedo * (ambient + diffuse + pointContrib) + specular + albedo * emissive;
  }

  if (scene.fogColor.w > 0.0001) {
    let dist = length(scene.cameraPos.xyz - in.worldPos);
    var fogFactor = clamp((dist - scene.skyAmbient.w) / max(scene.groundAmbient.w - scene.skyAmbient.w, 0.001), 0.0, 1.0);
    fogFactor = clamp(fogFactor * scene.fogColor.w, 0.0, 0.92);
    finalRgb = mix(finalRgb, scene.fogColor.rgb, fogFactor);
  }

  return finalRgb;
}

@fragment
fn fragmentMain(in: VertexOutput, @builtin(front_facing) frontFacing: bool) -> @location(0) vec4<f32> {
  let ddx = dpdx(in.uv);
  let ddy = dpdy(in.uv);
  let slot = i32(in.materialMeta.x + 0.5);
  let flags = i32(in.materialMeta.y + 0.5);
  let tex = forceOpaqueSampleAlpha(sampleMaterialTexture(slot, in.uv, ddx, ddy), ctrl.textureArray == 0u && (ctrl.opaqueMask & (1u << u32(slot))) != 0u);
  let alpha = tex.a * in.color.a;

  if ((flags & 8) != 0 && alpha < 0.45) {
    discard;
  }

  let finalRgb = shadeFragment(in, frontFacing, tex);
  let outA = select(alpha, 1.0, ctrl.renderMode == 0u);
  return vec4<f32>(finalRgb * outA, outA);
}

@fragment
fn shadowFragmentMain(in: VertexOutput) -> @location(0) vec4<f32> {
  let ddx = dpdx(in.uv);
  let ddy = dpdy(in.uv);
  let slot = i32(in.materialMeta.x + 0.5);
  let flags = i32(in.materialMeta.y + 0.5);
  let tex = forceOpaqueSampleAlpha(sampleMaterialTexture(slot, in.uv, ddx, ddy), ctrl.textureArray == 0u && (ctrl.opaqueMask & (1u << u32(slot))) != 0u);
  let alpha = tex.a * in.color.a;

  if ((flags & 8) != 0 && alpha < 0.45) {
    discard;
  }

  return vec4<f32>(1.0);
}

@fragment
fn weightedFragmentMain(in: VertexOutput, @builtin(front_facing) frontFacing: bool) -> WboitOutput {
  let ddx = dpdx(in.uv);
  let ddy = dpdy(in.uv);
  let slot = i32(in.materialMeta.x + 0.5);
  let flags = i32(in.materialMeta.y + 0.5);
  let tex = forceOpaqueSampleAlpha(sampleMaterialTexture(slot, in.uv, ddx, ddy), ctrl.textureArray == 0u && (ctrl.opaqueMask & (1u << u32(slot))) != 0u);
  let alpha = tex.a * in.color.a;

  if ((flags & 8) != 0 && alpha < 0.45) {
    discard;
  }

  let dims = vec2<i32>(textureDimensions(opaqueDepth));
  let coord = clamp(vec2<i32>(in.clipPos.xy), vec2<i32>(0), dims - vec2<i32>(1));
  let bgDepth = textureLoad(opaqueDepth, coord, 0);
  if (in.clipPos.z > bgDepth + 1e-5) {
    discard;
  }

  let finalRgb = shadeFragment(in, frontFacing, tex);
  let zView = max(length(scene.cameraPos.xyz - in.worldPos), 0.1);
  let w = clamp(alpha * max(1e-2, 3e3 * pow(max(1.0 - zView / 90.0, 0.02), 3.0)), 1e-3, 1e3);

  var out: WboitOutput;
  out.accum = vec4<f32>(finalRgb * alpha * w, alpha * w);
  out.reveal = vec4<f32>(alpha, alpha, alpha, alpha);
  return out;
}

@vertex fn vertexMain(in: VertexInput) -> VertexOutput { return spatialVertexMain(in); }
@vertex fn shadowVertexMain(in: VertexInput) -> VertexOutput { return spatialVertexMain(in); }
