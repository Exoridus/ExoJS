import { createSpatialShaderSources, SpatialShader } from '@codexo/exojs/spatial';
import { PbrMaterial3D } from '@codexo/exojs/spatial/pbr';

/**
 * Surfaces of the plaza. They keep the engine's PBR vertex stage, bindings and passes and
 * replace the shading: light that never moves comes from two baked maps, the sun, its shadow
 * and the lamps are evaluated live. The lit ground has exactly the colour of the page, so the
 * canvas ends in the page without an edge, and far away it runs into the sky.
 *
 * Base colour map = open sky, emissive map = lamps. The factors carry the time of day:
 * letter: base alpha = depth, emissive = lamp level, glow, how late it is. ground: base = shade, emissive = horizon, metallic = glow.
 * sky: base = zenith, emissive = horizon, metallic = glow, roughness = stars.
 */
export type Surface = 'ground' | 'letter' | 'block' | 'sky';

const SKY_SCALE = '1.25';
const LAMP_SCALE = '6.0';
const LAMP_FULL = '14.0';

const wgslShared = /* wgsl */ `
fn sdHash(p: vec3<f32>) -> f32 {
  var q = fract(p * 0.1031);
  q += dot(q, q.zyx + 31.32);
  return fract((q.x + q.y) * q.z);
}
fn sdNoise(p: vec3<f32>) -> f32 {
  let i = floor(p); let f = fract(p); let u = f * f * (3.0 - 2.0 * f);
  let a = mix(mix(sdHash(i), sdHash(i + vec3<f32>(1.0, 0.0, 0.0)), u.x), mix(sdHash(i + vec3<f32>(0.0, 1.0, 0.0)), sdHash(i + vec3<f32>(1.0, 1.0, 0.0)), u.x), u.y);
  let b = mix(mix(sdHash(i + vec3<f32>(0.0, 0.0, 1.0)), sdHash(i + vec3<f32>(1.0, 0.0, 1.0)), u.x), mix(sdHash(i + vec3<f32>(0.0, 1.0, 1.0)), sdHash(i + vec3<f32>(1.0, 1.0, 1.0)), u.x), u.y);
  return mix(a, b, u.z);
}
// Shadow edges widen with the distance to what casts them.
fn sdShadow(in: VertexOutput, normal: vec3<f32>) -> f32 {
  if (scene.cameraPos.w < 0.5) { return 1.0; }
  let projected = in.shadowCoord.xyz / max(in.shadowCoord.w, 1e-5);
  let uv = vec2<f32>(projected.x * 0.5 + 0.5, 0.5 - projected.y * 0.5);
  let depth = projected.z;
  if (uv.x <= 0.01 || uv.x >= 0.99 || uv.y <= 0.01 || uv.y >= 0.99 || depth < 0.0 || depth > 1.0) { return 1.0; }
  let size = vec2<f32>(textureDimensions(shadowMap));
  let nl = max(dot(normal, normalize(scene.sunDir.xyz)), 0.0);
  let bias = scene.cameraRight.w * mix(2.6, 0.7, nl);
  let turn = 6.2831853 * fract(52.9829189 * fract(dot(in.clipPos.xy, vec2<f32>(0.06711056, 0.00583715))));
  var blocker = 0.0; var count = 0.0;
  for (var i = 0; i < 8; i++) {
    let r = sqrt((f32(i) + 0.5) / 8.0) * 0.011; let a = f32(i) * 2.39996 + turn;
    let d = textureLoad(shadowMap, vec2<i32>(clamp((uv + vec2<f32>(cos(a), sin(a)) * r) * size, vec2<f32>(0.0), size - 1.0)), 0);
    if (d < depth - bias) { blocker += d; count += 1.0; }
  }
  if (count < 0.5) { return 1.0; }
  let radius = clamp((depth - blocker / count) * 0.055, 0.9 / size.x, 0.0075);
  var lit = 0.0;
  for (var i = 0; i < 28; i++) {
    let r = sqrt((f32(i) + 0.5) / 28.0) * radius; let a = f32(i) * 2.39996 + turn;
    let d = textureLoad(shadowMap, vec2<i32>(clamp((uv + vec2<f32>(cos(a), sin(a)) * r) * size, vec2<f32>(0.0), size - 1.0)), 0);
    lit += select(1.0, 0.0, d < depth - bias);
  }
  return lit / 28.0;
}
// Rolls off bright light without shifting its hue, so lamps stay amber instead of clipping to lemon.
fn sdExpose(c: vec3<f32>) -> vec3<f32> {
  let peak = max(c.r, max(c.g, c.b));
  if (peak <= 0.8) { return c; }
  let held = 0.8 + 0.2 * (1.0 - exp((0.8 - peak) / 0.5));
  return mix(c * held / peak, vec3<f32>(1.0, 0.74, 0.26) * held, clamp((peak - 1.6) * 0.07, 0.0, 0.62));
}
fn sdSky(dir: vec3<f32>, zenith: vec3<f32>, horizon: vec3<f32>, glow: f32) -> vec3<f32> {
  let up = max(dir.y, 0.0);
  let flat = normalize(vec2<f32>(dir.x, dir.z) + vec2<f32>(1e-5, 0.0));
  let side = select(vec2<f32>(0.4311, -0.9023), vec2<f32>(-0.4311, -0.9023), scene.sunDir.x < -0.3 && scene.sunDir.y < 0.45 && scene.sunDir.z < 0.0);
  let toward = max(dot(flat, side), 0.0);
  let band = exp(-up * mix(5.2, 3.4, pow(toward, 3.0) * glow));
  var c = mix(zenith, horizon, band);
  c += vec3<f32>(1.0, 0.36, 0.10) * glow * 0.75 * pow(toward, 7.0) * exp(-up * 8.0);
  c += vec3<f32>(1.0, 0.62, 0.30) * glow * 0.55 * pow(toward, 40.0) * exp(-up * 15.0);
  return c;
}
fn sdLamps(x: f32) -> f32 {
  var sum = 0.0; var weight = 1e-4;
  for (var i = 0; i < 5; i++) {
    let d = (x - scene.pointLightPos[i].x) / 2.6; let w = exp(-d * d);
    sum += w * scene.pointLightCol[i].w; weight += w;
  }
  return sum / weight / ${LAMP_FULL};
}
`;

const wgslShade: Record<Surface, string> = {
  ground: /* wgsl */ `
  let uv = vec2<f32>(in.worldPos.x / 48.0 + 0.5, (in.worldPos.z - 4.0) / 32.0 + 0.5);
  let edge = min(min(uv.x, 1.0 - uv.x), min(uv.y, 1.0 - uv.y)) * 12.0;
  let inside = clamp(edge, 0.0, 1.0);
  let sky = mix(vec3<f32>(1.0), textureSampleLevel(tex0, sampler0, uv, 0.0).rgb * ${SKY_SCALE}, inside);
  let lamps = textureSampleLevel(tex4, sampler4, uv, 0.0).rgb * ${LAMP_SCALE} * inside * inside;
  let lit = mix(1.0, sdShadow(in, vec3<f32>(0.0, 1.0, 0.0)), clamp(scene.sunDir.w * 3.0, 0.0, 1.0));
  let page = scene.fogColor.rgb;
  finalRgb = page * mix(pbrParameter(0).rgb, vec3<f32>(1.0), lit) * sky + lamps * vec3<f32>(0.66, 0.5, 0.5) * sdLamps(in.worldPos.x);
  let away = in.worldPos - scene.cameraPos.xyz;
  let reach = length(away.xz) / 34.0;
  let far = 1.0 - exp(-reach * reach);
  let horizon = sdSky(normalize(vec3<f32>(away.x, 0.0, away.z)), pbrParameter(1).rgb, pbrParameter(1).rgb, pbrParameter(1).w);
  // Seen at a flat angle the ground picks up the sky behind it.
  let grazing = pow(1.0 - clamp(-normalize(away).y, 0.0, 1.0), 9.0) * 0.32 * pbrParameter(1).w;
  finalRgb = mix(finalRgb, horizon, clamp(far + grazing * (1.0 - far), 0.0, 1.0));
  finalRgb *= 1.0 + (fract(52.9829189 * fract(dot(in.clipPos.xy, vec2<f32>(0.06711056, 0.00583715)))) - 0.5) * 0.014;
`,
  sky: /* wgsl */ `
  let dir = normalize(in.worldPos - scene.cameraPos.xyz);
  finalRgb = sdSky(dir, pbrParameter(0).rgb, pbrParameter(1).rgb, pbrParameter(1).w);
  let night = pbrParameter(2).x;
  if (night > 0.01) {
    let cell = floor(dir * 150.0);
    let seed = sdHash(cell);
    let spot = length(fract(dir * 150.0) - 0.5 - (vec3<f32>(sdHash(cell + 7.0), sdHash(cell + 13.0), sdHash(cell + 29.0)) - 0.5) * 0.6);
    let star = step(0.9945, seed) * smoothstep(0.17, 0.03, spot) * smoothstep(0.03, 0.4, dir.y);
    finalRgb += vec3<f32>(0.86, 0.85, 1.0) * star * night * (0.25 + 0.75 * fract(seed * 917.0));
  }
  // The moon is a crescent: one disc minus another.
  let moon = normalize(vec3<f32>(0.40, 0.335, -0.90));
  let lune = smoothstep(0.0232, 0.0218, length(dir - moon)) * smoothstep(0.0208, 0.0222, length(dir - normalize(moon + vec3<f32>(-0.0105, 0.006, 0.0))));
  finalRgb = mix(finalRgb, vec3<f32>(1.0, 0.86, 0.62), lune * smoothstep(0.2, 0.7, night));
  // The sun itself, while it is up.
  if (scene.sunDir.w > 0.02 && night < 0.01) {
    let near = length(dir - normalize(scene.sunDir.xyz));
    finalRgb = mix(finalRgb, vec3<f32>(1.0, 0.86, 0.55), smoothstep(0.041, 0.038, near) * clamp(scene.sunDir.w, 0.0, 1.0));
    finalRgb += vec3<f32>(1.0, 0.62, 0.3) * exp(-near * 9.0) * 0.35 * pbrParameter(1).w;
  }
  finalRgb += (fract(52.9829189 * fract(dot(in.clipPos.xy, vec2<f32>(0.06711056, 0.00583715)))) - 0.5) * 0.004;
`,
  letter: /* wgsl */ `
  let light = normalize(scene.sunDir.xyz);
  let nl = max(dot(normal, light), 0.0);
  let sky = textureSampleLevel(tex0, sampler0, in.uv, 0.0).rgb * ${SKY_SCALE};
  let lamps = textureSampleLevel(tex4, sampler4, in.uv, 0.0).rgb * ${LAMP_SCALE} * pbrParameter(1).r;
  let grain = 0.9 + 0.11 * sdNoise(in.worldPos * 1.3) + 0.07 * sdNoise(in.worldPos * vec3<f32>(5.0, 9.0, 5.0)) + 0.07 * (sdNoise(in.worldPos * vec3<f32>(23.0, 61.0, 23.0)) - 0.5);
  let base = pbrParameter(0).rgb * grain;
  let sun = nl * sdShadow(in, normal) * scene.sunDir.w / PBR_PI;
  // Sunlit ground throws light back up.
  let bounce = scene.fogColor.rgb * scene.sunDir.w / PBR_PI * light.y * (0.5 - 0.5 * normal.y) * exp(-in.worldPos.y * 0.28) * 0.4;
  let glow = pbrParameter(1).g;
  // After sunset the light still comes from where the sun went down, and grazes every edge.
  let last = max(dot(normal, normalize(vec3<f32>(0.4311, 0.18, -0.9023))), 0.0) * glow * vec3<f32>(1.0, 0.42, 0.2) * 1.3;
  let view = normalize(scene.cameraPos.xyz - in.worldPos);
  let rim = pow(1.0 - max(dot(normal, view), 0.0), 4.0) * (0.25 + 0.75 * sky.g);
  // Without the sun, amber under a blue sky would turn olive. The glaze keeps the shade warm,
  // and the ground in front of a lit letter throws lamp light back at its foot.
  let late = pbrParameter(1).b;
  let shade = mix(vec3<f32>(1.0), vec3<f32>(1.7, 0.74, 1.2), late);
  let foot = vec3<f32>(1.0, 0.5, 0.2) * pbrParameter(1).r * exp(-in.worldPos.y * 0.55) * max(normal.z, 0.0) * 0.5;
  finalRgb = base * (sky * (scene.skyAmbient.rgb * shade + last) + sun * scene.sunColor.rgb + bounce + lamps + foot);
  // The pigment has a thin glaze. It catches the sun and the sky at the bevels.
  let gloss = pow(max(dot(normal, normalize(view + light)), 0.0), 48.0) * sun * 0.5;
  finalRgb += gloss * scene.sunColor.rgb + rim * scene.groundAmbient.rgb * 0.45;
  // A letter without depth is the printed logo: pigment and nothing else.
  finalRgb = mix(pbrParameter(0).rgb, sdExpose(finalRgb), pbrParameter(0).a);
`,
  block: /* wgsl */ `
  let light = normalize(scene.sunDir.xyz);
  let nl = max(dot(normal, light), 0.0);
  let base = pbrParameter(0).rgb * in.color.rgb;
  let sun = nl * sdShadow(in, normal) * scene.sunDir.w / PBR_PI;
  finalRgb = base * (scene.skyAmbient.rgb * (0.92 + 0.2 * normal.y) + sun * scene.sunColor.rgb + scene.pointLightCol[0].rgb * sdLamps(in.worldPos.x) * 0.25);
`,
};

const glslShared = /* glsl */ `
float sdHash(vec3 p) { vec3 q = fract(p * 0.1031); q += dot(q, q.zyx + 31.32); return fract((q.x + q.y) * q.z); }
float sdNoise(vec3 p) {
  vec3 i = floor(p); vec3 f = fract(p); vec3 u = f * f * (3.0 - 2.0 * f);
  float a = mix(mix(sdHash(i), sdHash(i + vec3(1.0, 0.0, 0.0)), u.x), mix(sdHash(i + vec3(0.0, 1.0, 0.0)), sdHash(i + vec3(1.0, 1.0, 0.0)), u.x), u.y);
  float b = mix(mix(sdHash(i + vec3(0.0, 0.0, 1.0)), sdHash(i + vec3(1.0, 0.0, 1.0)), u.x), mix(sdHash(i + vec3(0.0, 1.0, 1.0)), sdHash(i + vec3(1.0, 1.0, 1.0)), u.x), u.y);
  return mix(a, b, u.z);
}
float sdShadow(vec3 normal) {
  if (u_cameraPos.w < 0.5) { return 1.0; }
  vec3 projected = v_shadowCoord.xyz / max(v_shadowCoord.w, 1e-5);
  vec2 uv = projected.xy * 0.5 + 0.5;
  float depth = projected.z * 0.5 + 0.5;
  if (uv.x <= 0.01 || uv.x >= 0.99 || uv.y <= 0.01 || uv.y >= 0.99 || depth < 0.0 || depth > 1.0) { return 1.0; }
  float texel = 1.0 / float(textureSize(u_shadowMap, 0).x);
  float nl = max(dot(normal, normalize(u_sunDir.xyz)), 0.0);
  float bias = u_cameraRight.w * mix(2.6, 0.7, nl);
  float turn = 6.2831853 * fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  float blocker = 0.0; float count = 0.0;
  for (int i = 0; i < 8; i++) {
    float r = sqrt((float(i) + 0.5) / 8.0) * 0.011; float a = float(i) * 2.39996 + turn;
    float d = textureLod(u_shadowMap, uv + vec2(cos(a), sin(a)) * r, 0.0).r;
    if (d < depth - bias) { blocker += d; count += 1.0; }
  }
  if (count < 0.5) { return 1.0; }
  float radius = clamp((depth - blocker / count) * 0.055, 0.9 * texel, 0.0075);
  float lit = 0.0;
  for (int i = 0; i < 28; i++) {
    float r = sqrt((float(i) + 0.5) / 28.0) * radius; float a = float(i) * 2.39996 + turn;
    lit += textureLod(u_shadowMap, uv + vec2(cos(a), sin(a)) * r, 0.0).r < depth - bias ? 0.0 : 1.0;
  }
  return lit / 28.0;
}
vec3 sdExpose(vec3 c) {
  float peak = max(c.r, max(c.g, c.b));
  if (peak <= 0.8) { return c; }
  float held = 0.8 + 0.2 * (1.0 - exp((0.8 - peak) / 0.5));
  return mix(c * held / peak, vec3(1.0, 0.74, 0.26) * held, clamp((peak - 1.6) * 0.07, 0.0, 0.62));
}
vec3 sdSky(vec3 dir, vec3 zenith, vec3 horizon, float glow) {
  float up = max(dir.y, 0.0);
  vec2 flatDir = normalize(vec2(dir.x, dir.z) + vec2(1e-5, 0.0));
  vec2 side = (u_sunDir.x < -0.3 && u_sunDir.y < 0.45 && u_sunDir.z < 0.0) ? vec2(-0.4311, -0.9023) : vec2(0.4311, -0.9023);
  float toward = max(dot(flatDir, side), 0.0);
  float band = exp(-up * mix(5.2, 3.4, pow(toward, 3.0) * glow));
  vec3 c = mix(zenith, horizon, band);
  c += vec3(1.0, 0.36, 0.10) * glow * 0.75 * pow(toward, 7.0) * exp(-up * 8.0);
  c += vec3(1.0, 0.62, 0.30) * glow * 0.55 * pow(toward, 40.0) * exp(-up * 15.0);
  return c;
}
float sdLamps(float x) {
  float sum = 0.0; float weight = 1e-4;
  for (int i = 0; i < 5; i++) {
    float d = (x - u_pointLightPos[i].x) / 2.6; float w = exp(-d * d);
    sum += w * u_pointLightCol[i].w; weight += w;
  }
  return sum / weight / ${LAMP_FULL};
}
`;

const glslShade: Record<Surface, string> = {
  ground: /* glsl */ `
  vec2 uv = vec2(v_worldPos.x / 48.0 + 0.5, (v_worldPos.z - 4.0) / 32.0 + 0.5);
  float inside = clamp(min(min(uv.x, 1.0 - uv.x), min(uv.y, 1.0 - uv.y)) * 12.0, 0.0, 1.0);
  vec3 sky = mix(vec3(1.0), textureLod(u_textures[0], uv, 0.0).rgb * ${SKY_SCALE}, inside);
  vec3 lamps = textureLod(u_textures[4], uv, 0.0).rgb * ${LAMP_SCALE} * inside * inside;
  float lit = mix(1.0, sdShadow(vec3(0.0, 1.0, 0.0)), clamp(u_sunDir.w * 3.0, 0.0, 1.0));
  finalRgb = u_fogColor.rgb * mix(pbrParameter(0).rgb, vec3(1.0), lit) * sky + lamps * vec3(0.66, 0.5, 0.5) * sdLamps(v_worldPos.x);
  vec3 away = v_worldPos - u_cameraPos.xyz;
  float reach = length(away.xz) / 34.0;
  float far = 1.0 - exp(-reach * reach);
  vec3 horizon = sdSky(normalize(vec3(away.x, 0.0, away.z)), pbrParameter(1).rgb, pbrParameter(1).rgb, pbrParameter(1).w);
  float grazing = pow(1.0 - clamp(-normalize(away).y, 0.0, 1.0), 9.0) * 0.32 * pbrParameter(1).w;
  finalRgb = mix(finalRgb, horizon, clamp(far + grazing * (1.0 - far), 0.0, 1.0));
  finalRgb *= 1.0 + (fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) - 0.5) * 0.014;
`,
  sky: /* glsl */ `
  vec3 dir = normalize(v_worldPos - u_cameraPos.xyz);
  finalRgb = sdSky(dir, pbrParameter(0).rgb, pbrParameter(1).rgb, pbrParameter(1).w);
  float night = pbrParameter(2).x;
  if (night > 0.01) {
    vec3 cell = floor(dir * 150.0);
    float seed = sdHash(cell);
    float spot = length(fract(dir * 150.0) - 0.5 - (vec3(sdHash(cell + 7.0), sdHash(cell + 13.0), sdHash(cell + 29.0)) - 0.5) * 0.6);
    float star = step(0.9945, seed) * smoothstep(0.17, 0.03, spot) * smoothstep(0.03, 0.4, dir.y);
    finalRgb += vec3(0.86, 0.85, 1.0) * star * night * (0.25 + 0.75 * fract(seed * 917.0));
  }
  vec3 moon = normalize(vec3(0.40, 0.335, -0.90));
  float lune = smoothstep(0.0232, 0.0218, length(dir - moon)) * smoothstep(0.0208, 0.0222, length(dir - normalize(moon + vec3(-0.0105, 0.006, 0.0))));
  finalRgb = mix(finalRgb, vec3(1.0, 0.86, 0.62), lune * smoothstep(0.2, 0.7, night));
  if (u_sunDir.w > 0.02 && night < 0.01) {
    float near = length(dir - normalize(u_sunDir.xyz));
    finalRgb = mix(finalRgb, vec3(1.0, 0.86, 0.55), smoothstep(0.041, 0.038, near) * clamp(u_sunDir.w, 0.0, 1.0));
    finalRgb += vec3(1.0, 0.62, 0.3) * exp(-near * 9.0) * 0.35 * pbrParameter(1).w;
  }
  finalRgb += (fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) - 0.5) * 0.004;
`,
  letter: /* glsl */ `
  vec3 light = normalize(u_sunDir.xyz);
  float nl = max(dot(normal, light), 0.0);
  vec3 sky = textureLod(u_textures[0], v_uv, 0.0).rgb * ${SKY_SCALE};
  vec3 lamps = textureLod(u_textures[4], v_uv, 0.0).rgb * ${LAMP_SCALE} * pbrParameter(1).r;
  float grain = 0.9 + 0.11 * sdNoise(v_worldPos * 1.3) + 0.07 * sdNoise(v_worldPos * vec3(5.0, 9.0, 5.0)) + 0.07 * (sdNoise(v_worldPos * vec3(23.0, 61.0, 23.0)) - 0.5);
  vec3 base = pbrParameter(0).rgb * grain;
  float sun = nl * sdShadow(normal) * u_sunDir.w / PBR_PI;
  vec3 bounce = u_fogColor.rgb * u_sunDir.w / PBR_PI * light.y * (0.5 - 0.5 * normal.y) * exp(-v_worldPos.y * 0.28) * 0.4;
  float glow = pbrParameter(1).g;
  vec3 last = max(dot(normal, normalize(vec3(0.4311, 0.18, -0.9023))), 0.0) * glow * vec3(1.0, 0.42, 0.2) * 1.3;
  vec3 view = normalize(u_cameraPos.xyz - v_worldPos);
  float rim = pow(1.0 - max(dot(normal, view), 0.0), 4.0) * (0.25 + 0.75 * sky.g);
  float late = pbrParameter(1).b;
  vec3 shade = mix(vec3(1.0), vec3(1.7, 0.74, 1.2), late);
  vec3 foot = vec3(1.0, 0.5, 0.2) * pbrParameter(1).r * exp(-v_worldPos.y * 0.55) * max(normal.z, 0.0) * 0.5;
  finalRgb = base * (sky * (u_skyAmbient.rgb * shade + last) + sun * u_sunColor.rgb + bounce + lamps + foot);
  float gloss = pow(max(dot(normal, normalize(view + light)), 0.0), 48.0) * sun * 0.5;
  finalRgb += gloss * u_sunColor.rgb + rim * u_groundAmbient.rgb * 0.45;
  finalRgb = mix(pbrParameter(0).rgb, sdExpose(finalRgb), pbrParameter(0).a);
`,
  block: /* glsl */ `
  vec3 light = normalize(u_sunDir.xyz);
  float nl = max(dot(normal, light), 0.0);
  vec3 base = pbrParameter(0).rgb * v_color.rgb;
  float sun = nl * sdShadow(normal) * u_sunDir.w / PBR_PI;
  finalRgb = base * (u_skyAmbient.rgb * (0.92 + 0.2 * normal.y) + sun * u_sunColor.rgb + u_pointLightCol[0].rgb * sdLamps(v_worldPos.x) * 0.25);
`,
};

/** Replaces one top level WGSL function. */
const redefine = (source: string, head: RegExp, body: string) => {
  const start = source.search(head);

  if (start < 0) {
    throw new Error(`The engine's PBR shader no longer contains ${head.source}.`);
  }

  let end = source.indexOf('{', start);
  let depth = 0;

  do {
    if (source[end] === '{') {
      depth++;
    }

    if (source[end] === '}') {
      depth--;
    }

    end++;
  } while (depth);

  return source.slice(0, start) + body + source.slice(end);
};

const cache = new Map<Surface | 'portal', SpatialShader>();

/**
 * A window into another picture of the same size as the screen. It samples by screen position,
 * so once the opening covers the whole view, the picture can be shown directly without a jump.
 * Emission of the material = how far the opening is open.
 */
export const portalShader = (): SpatialShader => {
  const known = cache.get('portal');

  if (known && !known.destroyed) {
    return known;
  }

  const base = createSpatialShaderSources();
  const gpu = redefine(
    base.gpu,
    /fn\s+fragmentMain\s*\(/,
    /* wgsl */ `fn fragmentMain(in: VertexOutput, @builtin(front_facing) frontFacing: bool) -> @location(0) vec4<f32> {
  let away = length(in.uv - 0.5) * 2.0;
  let open = in.materialMeta.z;
  let screen = in.clipPos.xy * scene.screenParams.xy;
  let picture = sampleMaterialTexture(i32(in.materialMeta.x + 0.5), screen, vec2<f32>(0.0), vec2<f32>(0.0)).rgb;
  if (away > open) { discard; }
  let rim = smoothstep(0.86, 1.0, away / max(open, 0.001));
  return vec4<f32>(mix(picture, vec3<f32>(1.0, 0.8, 0.48), rim * 0.55), 1.0);
}`,
  );
  const main = base.fragment.search(/void\s+main\s*\(/);
  const shader = new SpatialShader({
    vertex: base.vertex,
    fragment: `${base.fragment.slice(0, main)}
void main() {
  float away = length(v_uv - 0.5) * 2.0;
  float open = v_meta.z;
  if (away > open) { discard; }
  if (u_renderMode == 3) { outColor = vec4(1.0); outReveal = vec4(1.0); return; }
  vec3 picture = sampleMaterialTexture(int(v_meta.x + 0.5), gl_FragCoord.xy * u_screenParams.xy).rgb;
  float rim = smoothstep(0.86, 1.0, away / max(open, 0.001));
  outColor = vec4(mix(picture, vec3(1.0, 0.8, 0.48), rim * 0.55), 1.0);
  outReveal = vec4(0.0);
}`,
    gpu: `diagnostic(off, derivative_uniformity);\n${gpu}`,
    label: 'plaza-portal',
  });
  cache.set('portal', shader);

  return shader;
};

export const surfaceShader = (surface: Surface): SpatialShader => {
  const known = cache.get(surface);

  if (known && !known.destroyed) {
    return known;
  }

  const donor = new PbrMaterial3D();
  const base = donor.shader;

  if (!base) {
    throw new Error('The engine no longer exposes its PBR shader.');
  }

  const gpu = redefine(
    base.gpuSource,
    /fn\s+pbrShade\s*\(/,
    `${wgslShared}
fn pbrShade(in: VertexOutput, surface: PbrSurface, frontFacing: bool, capture: bool) -> PbrShading {
  var finalRgb = vec3<f32>(0.0);
  let normal = normalizeSpatial(in.normal, vec3<f32>(0.0, 1.0, 0.0)) * select(-1.0, 1.0, frontFacing);
  ${wgslShade[surface]}
  return PbrShading(finalRgb, normal, vec4<f32>(0.0), vec3<f32>(0.0));
}`,
  );
  const main = base.fragmentSource.search(/void\s+main\s*\(/);
  const fragment = `${base.fragmentSource.slice(0, main)}
${glslShared}
void main() {
  if (u_renderMode == 3) { outColor = vec4(1.0); outReveal = vec4(1.0); return; }
  vec3 finalRgb = vec3(0.0);
  vec3 normal = pbrNormalize(v_normal, vec3(0.0, 1.0, 0.0)) * (gl_FrontFacing ? 1.0 : -1.0);
  ${glslShade[surface]}
  outColor = vec4(finalRgb, 1.0);
  outReveal = vec4(0.0);
}`;
  const shader = new SpatialShader({
    vertex: base.vertexSource,
    fragment,
    gpu: `diagnostic(off, derivative_uniformity);\n${gpu}`,
    castShadow: true,
    attributes: base.attributes,
    label: `plaza-${surface}`,
  });
  donor.destroy();
  cache.set(surface, shader);

  return shader;
};

export const releaseSurfaceShaders = () => {
  for (const shader of cache.values()) {
    shader.destroy();
  }

  cache.clear();
};
