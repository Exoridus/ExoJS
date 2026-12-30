// Project-local surface shading. It keeps the native PBR vertex stage, texture slots and parameters and swaps single functions of the fragment stage.
import { DataTexture, TextureFormat } from '@codexo/exojs/rendering';
import { SpatialShader, type SpatialShaderAttribute } from '@codexo/exojs/spatial';
import { PbrMaterial3D, type PbrMaterialOptions } from '@codexo/exojs/spatial/pbr';

const attributes: SpatialShaderAttribute[] = [
  { location: 5, components: 4, defaultValue: [1, 0, 0, 0] },
  { location: 6, components: 2, defaultValue: [0, 0] },
];
export const CAPSULES = 24;

/** Engine builds strip white space from shaders, so code is matched token by token. */
const find = (source: string, code: string): RegExpExecArray => {
  const tokens = code.match(/\w+|[^\w\s]/g) ?? [],
    word = /\w/;
  const pattern = tokens
    .map((t, i) => (i ? (word.test(t[0]) && word.test(tokens[i - 1][0]) ? '\\s+' : '\\s*') : '') + t.replace(/[^\w]/g, '\\$&'))
    .join('');
  const hit = new RegExp(pattern).exec(source);

  if (!hit) {
    throw new Error(`The native PBR shader no longer contains: ${code.slice(0, 80)}`);
  }

  return hit;
};

const swap = (source: string, from: string, to: string): string => {
  const hit = find(source, from);

  return source.slice(0, hit.index) + to + source.slice(hit.index + hit[0].length);
};

/** Replaces one whole top level function. */
const redefine = (source: string, head: string, to: string): string => {
  const a = find(source, head).index;
  let i = source.indexOf('{', a),
    depth = 0;

  do {
    depth += source[i] === '{' ? 1 : source[i] === '}' ? -1 : 0;
    i++;
  } while (depth);

  return source.slice(0, a) + to + source.slice(i);
};

// The image based light replaces the hemisphere ambient, so its uniforms carry the look instead:
// groundAmbient = penumbra per unit of depth, inspection mode, unused; skyAmbient = scatter, fuzz, normal boost.
const wgsl =
  (kind: SurfaceKind) =>
  (source: string): string => {
    let s = source;
    s = swap(
      s,
      'const PBR_PI = 3.141592653589793;',
      `const PBR_PI = 3.141592653589793;
var<private> gSkin: f32 = 0.0;
var<private> gFuzz: f32 = 0.0;
var<private> gBaked: f32 = 1.0;
var<private> gFilm: f32 = 0.0;
var<private> gPixel: vec2<f32>;
var<private> gGeometry: vec3<f32>;
fn noiseIgn(p: vec2<f32>) -> f32 { return fract(52.9829189 * fract(dot(p, vec2<f32>(0.06711056, 0.00583715)))); }
// Thin layers of chitin shift their reflection with the viewing angle.
fn filmBase(nv: f32) -> vec3<f32> { return vec3<f32>(0.04 - 0.012 * gSkin) + gFilm * 0.17 * (vec3<f32>(0.5) + 0.5 * cos(6.2831853 * (vec3<f32>(0.62, 0.95, 1.25) + 0.95 * nv))); }
fn encodeOut(c: vec3<f32>) -> vec3<f32> { let v = max(c, vec3<f32>(0.0)); return v / (1.0 + max(v.r, max(v.g, v.b))); }`,
    );

    if (kind === 'chitin') {
      // A satin body under a thin clear cuticle. Both reflect the interference colour of the cuticle: blue seen straight on, violet to rose towards the rim.
      s = redefine(
        s,
        'fn filmBase(',
        `var<private> gCoat: f32 = 0.0;
fn filmColour(nv: f32) -> vec3<f32> {
  let path = (0.83 + 0.15 * gFilm) * sqrt(1.0 - (1.0 - nv * nv) / 2.43);
  return vec3<f32>(0.5) + 0.5 * cos(6.2831853 * path / vec3<f32>(0.65, 0.53, 0.45));
}
fn filmBase(nv: f32) -> vec3<f32> { return vec3<f32>(0.04) + gCoat * 0.11 * filmColour(nv); }
fn coatNormal(normal: vec3<f32>) -> vec3<f32> { return normalize(mix(normal, gGeometry, 0.35)); }
// Normals that turn within one pixel widen the highlight, otherwise it sparkles in motion.
fn coatGloss(roughness: f32, n: vec3<f32>) -> f32 {
  let dx = dpdx(n); let dy = dpdy(n);
  return pow(pow(clamp(roughness * 0.55, 0.12, 0.4), 4.0) + min(0.5 * (dot(dx, dx) + dot(dy, dy)), 0.18), 0.25);
}
fn coatDirect(body: vec3<f32>, roughness: f32, normal: vec3<f32>, view: vec3<f32>, light: vec3<f32>) -> vec3<f32> {
  let n = coatNormal(normal); let nl = max(dot(n, light), 0.0); let nv = max(dot(n, view), 1e-4);
  let halfway = normalizeSpatial(view + light, n); let nh = max(dot(n, halfway), 0.0); let vh = clamp(dot(view, halfway), 0.0, 1.0);
  let a = pow(coatGloss(roughness, n), 4.0); let d = nh * nh * (a - 1.0) + 1.0;
  let lobe = a / max(PBR_PI * d * d, 1e-12) * 0.5 / max(nl * sqrt(nv * nv * (1.0 - a) + a) + nv * sqrt(nl * nl * (1.0 - a) + a), 1e-12) * nl;
  let f0 = vec3<f32>(0.045) + 0.07 * filmColour(nv);
  let through = (1.0 - gCoat * (0.06 + 0.94 * pow(1.0 - nv, 5.0))) * (1.0 - gCoat * (0.06 + 0.94 * pow(1.0 - nl, 5.0)));
  return body * through + gCoat * lobe * (f0 + (vec3<f32>(1.0) - f0) * pow(1.0 - vh, 5.0));
}
fn coatIndirect(body: vec3<f32>, roughness: f32, normal: vec3<f32>, view: vec3<f32>, occlusion: f32) -> vec3<f32> {
  let n = coatNormal(normal); let nv = max(dot(n, view), 0.0); let r = coatGloss(roughness, n);
  let at = pbrEnvironmentUv(reflect(-view, n)); let lod = r * max(pbrParameter(4).y - 1.0, 0.0); let first = i32(floor(lod));
  let radiance = mix(pbrSpecularLevel(at, first), pbrSpecularLevel(at, min(first + 1, i32(pbrParameter(4).y + 0.5) - 1)), fract(lod));
  let c = pbrBilinear(tex7, vec2<f32>(nv, r), vec2<i32>(textureDimensions(tex7, 0)), 0, false).rg;
  let weight = gCoat * clamp((vec3<f32>(0.045) + 0.07 * filmColour(nv)) * c.x + c.y, vec3<f32>(0.0), vec3<f32>(1.0));
  let reflected = clamp(pow(nv + occlusion, exp2(-16.0 * r - 1.0)) - 1.0 + occlusion, 0.0, 1.0);
  return body * (vec3<f32>(1.0) - weight) + radiance * weight * reflected * pbrParameter(3).y;
}`,
      );
      s = swap(
        s,
        'surface.occlusion = textureSampleGrad(tex3, sampler3, uv3, dpdx(uv3), dpdy(uv3)).r;',
        `let mask = textureSampleGrad(tex3, sampler3, uv3, dpdx(uv3), dpdy(uv3));
  surface.occlusion = mask.r; gCoat = mask.g * mask.r; gFilm = mask.b;`,
      );
    }

    if (kind === 'figure') {
      s = swap(
        s,
        'surface.occlusion = textureSampleGrad(tex3, sampler3, uv3, dpdx(uv3), dpdy(uv3)).r;',
        `let mask = textureSampleGrad(tex3, sampler3, uv3, dpdx(uv3), dpdy(uv3));
  surface.occlusion = mask.r;
  gSkin = mask.g * scene.skyAmbient.x;
  gFuzz = mask.b * scene.skyAmbient.y;`,
      );
    }

    if (kind === 'shell') {
      s = swap(
        s,
        'surface.occlusion = textureSampleGrad(tex3, sampler3, uv3, dpdx(uv3), dpdy(uv3)).r;',
        'surface.occlusion = textureSampleGrad(tex3, sampler3, uv3, dpdx(uv3), dpdy(uv3)).r; gFilm = surface.occlusion;',
      );
    }

    if (kind === 'world') {
      s = swap(
        s,
        'surface.occlusion = textureSampleGrad(tex3, sampler3, uv3, dpdx(uv3), dpdy(uv3)).r;',
        `let mask = textureSampleGrad(tex3, sampler3, uv3, dpdx(uv3), dpdy(uv3));
  surface.occlusion = mask.r; gBaked = mask.g;`,
      );
      // Samplers of the engine are not anisotropic, so ground seen at a flat angle takes several taps along the long axis.
      s = swap(
        s,
        'const PBR_PI = 3.141592653589793;',
        `const PBR_PI = 3.141592653589793;
fn taps(t: texture_2d<f32>, q: sampler, uv: vec2<f32>, dx: vec2<f32>, dy: vec2<f32>) -> vec4<f32> {
  let wide = dot(dx, dx) > dot(dy, dy);
  let long = select(dy, dx, wide); let short = select(dx, dy, wide);
  let n = clamp(ceil(length(long) / max(length(short), 1e-6)), 1.0, 6.0);
  var sum = vec4<f32>(0.0);
  for (var i = 0.0; i < n; i += 1.0) { sum += textureSampleGrad(t, q, uv + long * ((i + 0.5) / n - 0.5), short, long / n); }
  return sum / n;
}
// Broad patches of wear hide the repeat of a tile.
fn worn(uv: vec2<f32>) -> f32 { let p = uv * 0.9; return 0.93 + 0.10 * sin(p.x * 1.3 + 1.7 * sin(p.y * 0.7)) * cos(p.y * 1.1 + 1.3 * sin(p.x * 0.6)) + 0.05 * sin(p.x * 3.1 + 2.0 * sin(p.y * 2.3)); }`,
      );
      s = swap(
        s,
        'textureSampleGrad(tex0, sampler0, uv, dpdx(uv), dpdy(uv))',
        'taps(tex0, sampler0, uv, dpdx(uv), dpdy(uv)) * vec4<f32>(vec3<f32>(worn(uv)), 1.0)',
      );
      s = swap(
        s,
        'textureSampleGrad(tex2, sampler2, uv2, surface.normalDx, surface.normalDy)',
        'taps(tex2, sampler2, uv2, surface.normalDx, surface.normalDy)',
      );
    }

    if (kind === 'eye') {
      // The iris lies behind the cornea, so its texture shifts against the view.
      s = swap(
        s,
        'let uv = pbrUv(0, in);',
        `var uv = pbrUv(0, in);
  let eyeNormal = normalizeSpatial(in.normal, vec3<f32>(0.0, 0.0, 1.0));
  let eyeTangent = normalizeSpatial(in.tangent.xyz, vec3<f32>(1.0, 0.0, 0.0));
  let eyeSide = cross(eyeNormal, eyeTangent) * sign(in.tangent.w);
  let eyeView = normalizeSpatial(scene.cameraPos.xyz - in.worldPos, eyeNormal);
  let radius = length(uv - vec2<f32>(0.5));
  let depth = 0.030 * (1.0 - smoothstep(0.085, 0.128, radius));
  uv -= vec2<f32>(dot(eyeView, eyeTangent), dot(eyeView, eyeSide)) / max(dot(eyeView, eyeNormal), 0.35) * depth * vec2<f32>(1.0, select(1.0, -1.0, (ctrl.flipYMask & 1u) != 0u));`,
      );
    }

    s = redefine(
      s,
      'fn pbrDirect(',
      `fn pbrDirect(base: vec3<f32>, metallic: f32, roughness: f32, normal: vec3<f32>, view: vec3<f32>, light: vec3<f32>) -> PbrDirectLight {
  let raw = dot(normal, light);
  let nl = max(raw, 0.0);
  let nv = max(dot(normal, view), 1e-4);
  let halfway = normalizeSpatial(view + light, normal);
  let nh = max(dot(normal, halfway), 0.0);
  let vh = clamp(dot(view, halfway), 0.0, 1.0);
  let alphaSquared = pow(max(roughness, 0.045), 4.0);
  let denominator = nh * nh * (alphaSquared - 1.0) + 1.0;
  let distribution = alphaSquared / max(PBR_PI * denominator * denominator, 1e-12);
  let masking = nl * sqrt(nv * nv * (1.0 - alphaSquared) + alphaSquared) + nv * sqrt(nl * nl * (1.0 - alphaSquared) + alphaSquared);
  let visibility = 0.5 / max(masking, 1e-12);
  let f0 = mix(filmBase(max(dot(normal, view), 0.0)), base, metallic);
  let fresnel = f0 + (vec3<f32>(1.0) - f0) * pow(1.0 - vh, 5.0);
  let viewTransmission = (vec3<f32>(1.0) - f0) * (1.0 - pow(1.0 - nv, 5.0));
  let lightTransmission = (vec3<f32>(1.0) - f0) * (1.0 - pow(1.0 - nl, 5.0));
  // Skin: light that enters leaves nearby, red furthest. The wider lobe uses the smooth surface.
  let spread = vec3<f32>(0.24, 0.11, 0.07) * gSkin;
  let broad = mix(vec3<f32>(raw), vec3<f32>(dot(gGeometry, light)), vec3<f32>(0.65, 0.35, 0.2) * gSkin);
  let lit = max((broad + spread) / ((1.0 + spread) * (1.0 + spread)), vec3<f32>(0.0));
  let straight = viewTransmission * lightTransmission * nl;
  let diffuse = mix(straight, viewTransmission * lit, gSkin) * (1.0 - metallic) * base / PBR_PI;
  // Cloth fibres scatter towards grazing views.
  let sheen = gFuzz * 0.30 * pow(1.0 - nv, 3.0) * sqrt(base) * clamp((raw + 0.4) / 1.96, 0.0, 1.0) / PBR_PI;
  let body = diffuse + sheen + fresnel * (distribution * visibility) * nl;
  return PbrDirectLight(${kind === 'chitin' ? 'coatDirect(body, roughness, normal, view, light)' : 'body'}, diffuse);
}`,
    );
    s = redefine(
      s,
      'fn pbrIndirect(',
      `fn pbrIndirect(base: vec3<f32>, metallic: f32, roughness: f32, normal: vec3<f32>, view: vec3<f32>, occlusion: f32) -> vec3<f32> {
  let f0 = mix(filmBase(max(dot(normal, view), 0.0)), base, metallic);
  let environment = pbrParameter(3);
  if (environment.x < 0.5) { return vec3<f32>(0.0); }
  let size = vec2<i32>(textureDimensions(tex5, 0));
  var irradiance = pbrBilinear(tex5, pbrEnvironmentUv(normal), size, 0, true).rgb;
  if (gSkin > 0.01) {
    let smoothed = pbrBilinear(tex5, pbrEnvironmentUv(gGeometry), size, 0, true).rgb;
    irradiance = mix(irradiance, smoothed, vec3<f32>(0.7, 0.4, 0.25) * gSkin);
  }
  let nv = max(dot(normal, view), 0.0);
  let reflectedUv = pbrEnvironmentUv(reflect(-view, normal));
  let lod = roughness * max(pbrParameter(4).y - 1.0, 0.0);
  let first = i32(floor(lod));
  let last = min(first + 1, i32(pbrParameter(4).y + 0.5) - 1);
  let radiance = REFLECTION * mix(pbrSpecularLevel(reflectedUv, first), pbrSpecularLevel(reflectedUv, last), fract(lod));
  let coefficients = pbrBilinear(tex7, vec2<f32>(nv, roughness), vec2<i32>(textureDimensions(tex7, 0)), 0, false).rg;
  let specularWeight = clamp(f0 * coefficients.x + coefficients.y, vec3<f32>(0.0), vec3<f32>(1.0));
  // Occluded light still bounces inside a fold, and more so in bright or red surfaces.
  let bounced = max(vec3<f32>(occlusion), ((occlusion * (2.0404 * base - 0.3324) + (-4.7951 * base + 0.6417)) * occlusion + (2.7552 * base + 0.6903)) * occlusion);
  let tinted = mix(bounced, pow(bounced, vec3<f32>(0.86, 1.0, 1.05)), gSkin);
  let reflected = clamp(pow(nv + occlusion, exp2(-16.0 * roughness - 1.0)) - 1.0 + occlusion, 0.0, 1.0);
  let sheen = gFuzz * 0.45 * pow(1.0 - nv, 3.0) * sqrt(base);
  let diffuse = (base * (1.0 - metallic) * (vec3<f32>(1.0) - specularWeight) + sheen) * irradiance / PBR_PI;
  let body = (diffuse * tinted + radiance * specularWeight * reflected) * environment.y;
  return ${kind === 'chitin' ? 'coatIndirect(body, roughness, normal, view, occlusion)' : 'body'};
}`,
    );
    s = redefine(
      s,
      'fn pbrShadow(',
      `fn pbrShadow(in: VertexOutput, normal: vec3<f32>) -> f32 {
  if (scene.cameraPos.w < 0.5) { return 1.0; }
  let projected = in.shadowCoord.xyz / max(in.shadowCoord.w, 1e-5);
  let uv = vec2<f32>(projected.x * 0.5 + 0.5, 0.5 - projected.y * 0.5);
  let depth = projected.z;
  // Outside the moving shadow map the baked visibility of the static scene takes over.
  let border = smoothstep(0.42, 0.485, max(abs(uv.x - 0.5), abs(uv.y - 0.5)));
  if (border >= 1.0 || depth < 0.0 || depth > 1.0) { return gBaked; }
  let nl = max(dot(normal, normalize(scene.sunDir.xyz)), 0.0);
  let bias = max(scene.cameraRight.w * (1.0 - nl), scene.cameraRight.w * 0.35);
  let size = vec2<f32>(textureDimensions(shadowMap));
  let turn = noiseIgn(gPixel) * 6.2831853;
  var blocker = 0.0; var count = 0.0;
  for (var i = 0; i < 8; i++) {
    let r = sqrt((f32(i) + 0.5) / 8.0) * 9.0; let a = f32(i) * 2.3999632 + turn;
    let d = textureLoad(shadowMap, clamp(vec2<i32>(uv * size + vec2<f32>(cos(a), sin(a)) * r), vec2<i32>(0), vec2<i32>(size) - 1), 0);
    if (d < depth - bias) { blocker += d; count += 1.0; }
  }
  if (count < 0.5) { return mix(1.0, gBaked, border); }
  let radius = clamp((depth - blocker / count) * scene.groundAmbient.x * size.x, 1.3, 9.0);
  var lit = 0.0;
  for (var i = 0; i < 16; i++) {
    let r = sqrt((f32(i) + 0.5) / 16.0) * radius; let a = f32(i) * 2.3999632 + turn;
    let p = uv * size + vec2<f32>(cos(a), sin(a)) * r;
    lit += select(0.0, 1.0, depth - bias * (1.0 + 0.25 * r) <= textureLoad(shadowMap, clamp(vec2<i32>(p), vec2<i32>(0), vec2<i32>(size) - 1), 0));
  }
  return mix(lit / 16.0, gBaked, border);
}`,
    );
    s = swap(
      s,
      'if ((i32(pbrParameter(5).x + 0.5) & 4) != 0) {',
      'gGeometry = normal; gPixel = in.clipPos.xy;\n    if ((i32(pbrParameter(5).x + 0.5) & 4) != 0) {',
    );
    s = swap(
      s,
      'finalRgb = sun.color * scene.sunColor.rgb * (scene.sunDir.w * shadow);',
      'finalRgb = sun.color * scene.sunColor.rgb * scene.sunDir.w * mix(vec3<f32>(shadow), pow(vec3<f32>(shadow), vec3<f32>(0.86, 0.98, 1.04)), gSkin);',
    );

    if (kind === 'world') {
      // Figures close by take ambient light from the ground and walls. Each capsule is one row of tex9.
      s = swap(
        s,
        'fn pbrShade(',
        `fn figureOcclusion(p: vec3<f32>, n: vec3<f32>) -> f32 {
  var open = 1.0;
  let count = i32(textureLoad(tex9, vec2<i32>(2, 0), 0).x);
  for (var i = 0; i < count; i++) {
    let a = textureLoad(tex9, vec2<i32>(0, i), 0); let b = textureLoad(tex9, vec2<i32>(1, i), 0);
    let ab = b.xyz - a.xyz; let t = clamp(dot(p - a.xyz, ab) / max(dot(ab, ab), 1e-6), 0.0, 1.0);
    let d = a.xyz + ab * t - p; let l = max(length(d), 1e-4);
    let q = clamp(a.w / l, 0.0, 1.0);
    open *= 1.0 - b.w * clamp(dot(n, d / l) * 0.75 + 0.25, 0.0, 1.0) * q * q;
  }
  return open;
}

fn pbrShade(`,
      );
      s = swap(
        s,
        'let occlusion = mix(1.0, surface.occlusion, parameters.z);',
        'let occlusion = mix(1.0, surface.occlusion, parameters.z) * figureOcclusion(in.worldPos, gGeometry);',
      );
    } else {
      // The ground hides the lower half of the sky from low parts of a figure.
      s = swap(
        s,
        'let occlusion = mix(1.0, surface.occlusion, parameters.z);',
        'let occlusion = mix(1.0, surface.occlusion, parameters.z) * (1.0 - 0.45 * clamp(-gGeometry.y, 0.0, 1.0));',
      );
    }

    s = swap(
      s,
      'finalRgb += pbrIndirect(surface.base.rgb, metallic, roughness, normal, view) * occlusion;',
      `finalRgb += pbrIndirect(surface.base.rgb, metallic, roughness, normal, view, occlusion);
    let inspect = i32(scene.groundAmbient.y + 0.5);
    if (inspect != 0) {
      if (inspect == 1) { finalRgb = surface.base.rgb; }
      if (inspect == 2) { finalRgb = pow(normal * 0.5 + 0.5, vec3<f32>(2.2)); }
      if (inspect == 3) { finalRgb = vec3<f32>(roughness * roughness); }
      if (inspect == 4) { finalRgb = vec3<f32>(surface.occlusion * surface.occlusion); }
      if (inspect == 5) { finalRgb = vec3<f32>(${kind === 'chitin' ? 'gCoat, 0.08, gFilm' : 'gSkin, 0.08 + metallic, gFuzz'}); }
      if (inspect == 6) {
        let facet = normalize(cross(surface.positionDx, surface.positionDy));
        finalRgb = vec3<f32>(0.12 + 0.6 * pow(abs(dot(facet, view)), 2.0)) * vec3<f32>(0.9, 0.95, 1.0);
      }
      if (inspect == 7) { finalRgb = pbrDirect(vec3<f32>(0.5), 0.0, 0.7, normal, view, light).color * scene.sunColor.rgb * scene.sunDir.w * shadow + pbrIndirect(vec3<f32>(0.5), 0.0, 0.7, normal, view, occlusion); }
      return PbrShading(finalRgb, normal, diffuseResponse, diffuseRadiance);
    }`,
    );
    s = swap(
      s,
      'return vec4<f32>(color * alpha, alpha);',
      kind === 'sky' ? 'return vec4<f32>(surface.base.rgb, 1.0);' : 'return vec4<f32>(encodeOut(color) * alpha, alpha);',
    );

    // A studio softbox mirrored in the cornea would wash out the iris.
    return s.replace('REFLECTION', kind === 'eye' ? '0.35' : '1.0');
  };

const glsl =
  (kind: SurfaceKind) =>
  (source: string): string => {
    let s = source;
    s = swap(
      s,
      'const float PBR_PI = 3.141592653589793;',
      `const float PBR_PI = 3.141592653589793;
float gSkin = 0.0; float gFuzz = 0.0; float gBaked = 1.0; float gFilm = 0.0; vec3 gGeometry = vec3(0.0, 1.0, 0.0);
float noiseIgn(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }
vec3 filmBase(float nv) { return vec3(0.04 - 0.012 * gSkin) + gFilm * 0.17 * (0.5 + 0.5 * cos(6.2831853 * (vec3(0.62, 0.95, 1.25) + 0.95 * nv))); }
vec3 encodeOut(vec3 c) { vec3 v = max(c, vec3(0.0)); return v / (1.0 + max(v.r, max(v.g, v.b))); }`,
    );

    if (kind === 'chitin') {
      s = redefine(
        s,
        'vec3 filmBase(',
        `float gCoat = 0.0;
vec3 coatDirect(vec3 body, float roughness, vec3 normal, vec3 view, vec3 light);
vec3 coatIndirect(vec3 body, float roughness, vec3 normal, vec3 view, float occlusion);
vec3 filmColour(float nv) {
  float path = (0.83 + 0.15 * gFilm) * sqrt(1.0 - (1.0 - nv * nv) / 2.43);
  return vec3(0.5) + 0.5 * cos(6.2831853 * path / vec3(0.65, 0.53, 0.45));
}
vec3 filmBase(float nv) { return vec3(0.04) + gCoat * 0.11 * filmColour(nv); }
vec3 coatNormal(vec3 normal) { return normalize(mix(normal, gGeometry, 0.35)); }
float coatGloss(float roughness, vec3 n) {
  vec3 dx = dFdx(n); vec3 dy = dFdy(n);
  return pow(pow(clamp(roughness * 0.55, 0.12, 0.4), 4.0) + min(0.5 * (dot(dx, dx) + dot(dy, dy)), 0.18), 0.25);
}`,
      );
      s = swap(
        s,
        'void main() {',
        `vec3 coatDirect(vec3 body, float roughness, vec3 normal, vec3 view, vec3 light) {
  vec3 n = coatNormal(normal); float nl = max(dot(n, light), 0.0); float nv = max(dot(n, view), 1e-4);
  vec3 halfway = pbrNormalize(view + light, n); float nh = max(dot(n, halfway), 0.0); float vh = clamp(dot(view, halfway), 0.0, 1.0);
  float a = pow(coatGloss(roughness, n), 4.0); float d = nh * nh * (a - 1.0) + 1.0;
  float lobe = a / max(PBR_PI * d * d, 1e-12) * 0.5 / max(nl * sqrt(nv * nv * (1.0 - a) + a) + nv * sqrt(nl * nl * (1.0 - a) + a), 1e-12) * nl;
  vec3 f0 = vec3(0.045) + 0.07 * filmColour(nv);
  float through = (1.0 - gCoat * (0.06 + 0.94 * pow(1.0 - nv, 5.0))) * (1.0 - gCoat * (0.06 + 0.94 * pow(1.0 - nl, 5.0)));
  return body * through + gCoat * lobe * (f0 + (vec3(1.0) - f0) * pow(1.0 - vh, 5.0));
}
vec3 coatIndirect(vec3 body, float roughness, vec3 normal, vec3 view, float occlusion) {
  vec3 n = coatNormal(normal); float nv = max(dot(n, view), 0.0); float r = coatGloss(roughness, n);
  vec2 at = pbrEnvironmentUv(reflect(-view, n)); float lod = r * max(pbrParameter(4).y - 1.0, 0.0); int first = int(floor(lod));
  vec3 radiance = mix(pbrSpecularLevel(at, first), pbrSpecularLevel(at, min(first + 1, int(pbrParameter(4).y + 0.5) - 1)), fract(lod));
  vec2 c = pbrBilinear(u_textures[7], vec2(nv, r), textureSize(u_textures[7], 0), 0, false).rg;
  vec3 weight = gCoat * clamp((vec3(0.045) + 0.07 * filmColour(nv)) * c.x + c.y, vec3(0.0), vec3(1.0));
  float reflected = clamp(pow(nv + occlusion, exp2(-16.0 * r - 1.0)) - 1.0 + occlusion, 0.0, 1.0);
  return body * (vec3(1.0) - weight) + radiance * weight * reflected * pbrParameter(3).y;
}
void main() {`,
      );
    }

    if (kind === 'eye') {
      s = swap(
        s,
        'vec2 uv0 = pbrUv(0);',
        `vec2 uv0 = pbrUv(0);
  vec3 eyeNormal = normalize(v_normal);
  vec3 eyeTangent = normalize(v_tangent.xyz);
  vec3 eyeSide = cross(eyeNormal, eyeTangent) * sign(v_tangent.w);
  vec3 eyeView = normalize(u_cameraPos.xyz - v_worldPos);
  float eyeDepth = 0.030 * (1.0 - smoothstep(0.085, 0.128, length(uv0 - vec2(0.5))));
  uv0 -= vec2(dot(eyeView, eyeTangent), dot(eyeView, eyeSide)) / max(dot(eyeView, eyeNormal), 0.35) * eyeDepth * vec2(1.0, (u_flipYMask & 1) != 0 ? -1.0 : 1.0);`,
      );
    }

    s = redefine(
      s,
      'vec3 pbrDirect(',
      `vec3 pbrDirect(vec3 base, float metallic, float roughness, vec3 normal, vec3 view, vec3 light, out vec3 diffuseRadiance) {
  float raw = dot(normal, light);
  float nl = max(raw, 0.0);
  float nv = max(dot(normal, view), 1e-4);
  vec3 halfway = pbrNormalize(view + light, normal);
  float nh = max(dot(normal, halfway), 0.0);
  float vh = clamp(dot(view, halfway), 0.0, 1.0);
  float alphaSquared = pow(max(roughness, 0.045), 4.0);
  float denominator = nh * nh * (alphaSquared - 1.0) + 1.0;
  float distribution = alphaSquared / max(PBR_PI * denominator * denominator, 1e-12);
  float masking = nl * sqrt(nv * nv * (1.0 - alphaSquared) + alphaSquared) + nv * sqrt(nl * nl * (1.0 - alphaSquared) + alphaSquared);
  float visibility = 0.5 / max(masking, 1e-12);
  vec3 f0 = mix(filmBase(max(dot(normal, view), 0.0)), base, metallic);
  vec3 fresnel = f0 + (vec3(1.0) - f0) * pow(1.0 - vh, 5.0);
  vec3 viewTransmission = (vec3(1.0) - f0) * (1.0 - pow(1.0 - nv, 5.0));
  vec3 lightTransmission = (vec3(1.0) - f0) * (1.0 - pow(1.0 - nl, 5.0));
  vec3 spread = vec3(0.24, 0.11, 0.07) * gSkin;
  vec3 broad = mix(vec3(raw), vec3(dot(gGeometry, light)), vec3(0.65, 0.35, 0.2) * gSkin);
  vec3 lit = max((broad + spread) / ((1.0 + spread) * (1.0 + spread)), vec3(0.0));
  vec3 straight = viewTransmission * lightTransmission * nl;
  vec3 diffuse = mix(straight, viewTransmission * lit, gSkin) * (1.0 - metallic) * base / PBR_PI;
  vec3 sheen = gFuzz * 0.30 * pow(1.0 - nv, 3.0) * sqrt(base) * clamp((raw + 0.4) / 1.96, 0.0, 1.0) / PBR_PI;
  diffuseRadiance = diffuse;
  vec3 body = diffuse + sheen + fresnel * (distribution * visibility) * nl;
  return ${kind === 'chitin' ? 'coatDirect(body, roughness, normal, view, light)' : 'body'};
}`,
    );
    s = redefine(
      s,
      'vec3 pbrIndirect(',
      `vec3 pbrIndirect(vec3 base, float metallic, float roughness, vec3 normal, vec3 view, float occlusion) {
  vec3 f0 = mix(filmBase(max(dot(normal, view), 0.0)), base, metallic);
  vec4 environment = pbrParameter(3);
  if (environment.x < 0.5) { return vec3(0.0); }
  ivec2 size = textureSize(u_textures[5], 0);
  vec3 irradiance = pbrBilinear(u_textures[5], pbrEnvironmentUv(normal), size, 0, true).rgb;
  if (gSkin > 0.01) irradiance = mix(irradiance, pbrBilinear(u_textures[5], pbrEnvironmentUv(gGeometry), size, 0, true).rgb, vec3(0.7, 0.4, 0.25) * gSkin);
  float nv = max(dot(normal, view), 0.0);
  vec2 reflectedUv = pbrEnvironmentUv(reflect(-view, normal));
  float lod = roughness * max(pbrParameter(4).y - 1.0, 0.0);
  int first = int(floor(lod));
  int last = min(first + 1, int(pbrParameter(4).y + 0.5) - 1);
  vec3 radiance = REFLECTION * mix(pbrSpecularLevel(reflectedUv, first), pbrSpecularLevel(reflectedUv, last), fract(lod));
  vec2 coefficients = pbrBilinear(u_textures[7], vec2(nv, roughness), textureSize(u_textures[7], 0), 0, false).rg;
  vec3 specularWeight = clamp(f0 * coefficients.x + coefficients.y, vec3(0.0), vec3(1.0));
  vec3 bounced = max(vec3(occlusion), ((occlusion * (2.0404 * base - 0.3324) + (-4.7951 * base + 0.6417)) * occlusion + (2.7552 * base + 0.6903)) * occlusion);
  vec3 tinted = mix(bounced, pow(bounced, vec3(0.86, 1.0, 1.05)), gSkin);
  float reflected = clamp(pow(nv + occlusion, exp2(-16.0 * roughness - 1.0)) - 1.0 + occlusion, 0.0, 1.0);
  vec3 sheen = gFuzz * 0.45 * pow(1.0 - nv, 3.0) * sqrt(base);
  vec3 diffuse = (base * (1.0 - metallic) * (vec3(1.0) - specularWeight) + sheen) * irradiance / PBR_PI;
  vec3 body = (diffuse * tinted + radiance * specularWeight * reflected) * environment.y;
  return ${kind === 'chitin' ? 'coatIndirect(body, roughness, normal, view, occlusion)' : 'body'};
}`,
    );
    s = redefine(
      s,
      'float pbrShadow(',
      `float pbrShadow(vec3 normal) {
  if (u_cameraPos.w < 0.5) { return 1.0; }
  vec3 projected = v_shadowCoord.xyz / max(v_shadowCoord.w, 1e-5);
  vec2 uv = projected.xy * 0.5 + 0.5;
  float depth = projected.z * 0.5 + 0.5;
  float border = smoothstep(0.42, 0.485, max(abs(uv.x - 0.5), abs(uv.y - 0.5)));
  if (border >= 1.0 || depth < 0.0 || depth > 1.0) { return gBaked; }
  float nl = max(dot(normal, normalize(u_sunDir.xyz)), 0.0);
  float bias = max(u_cameraRight.w * (1.0 - nl), u_cameraRight.w * 0.35);
  vec2 texel = 1.0 / vec2(textureSize(u_shadowMap, 0));
  float turn = noiseIgn(gl_FragCoord.xy) * 6.2831853;
  float blocker = 0.0; float count = 0.0;
  for (int i = 0; i < 8; i++) {
    float r = sqrt((float(i) + 0.5) / 8.0) * 9.0; float a = float(i) * 2.3999632 + turn;
    float d = textureLod(u_shadowMap, uv + vec2(cos(a), sin(a)) * r * texel, 0.0).r;
    if (d < depth - bias) { blocker += d; count += 1.0; }
  }
  if (count < 0.5) { return mix(1.0, gBaked, border); }
  float radius = clamp((depth - blocker / count) * u_groundAmbient.x / texel.x, 1.3, 9.0);
  float lit = 0.0;
  for (int i = 0; i < 16; i++) {
    float r = sqrt((float(i) + 0.5) / 16.0) * radius; float a = float(i) * 2.3999632 + turn;
    lit += depth - bias * (1.0 + 0.25 * r) <= textureLod(u_shadowMap, uv + vec2(cos(a), sin(a)) * r * texel, 0.0).r ? 1.0 : 0.0;
  }
  return mix(lit / 16.0, gBaked, border);
}`,
    );
    s = swap(
      s,
      'if ((int(pbrParameter(5).x + 0.5) & 4) != 0) {',
      'gGeometry = normal;\n    if ((int(pbrParameter(5).x + 0.5) & 4) != 0) {',
    );
    s = swap(
      s,
      'vec4 packed = textureGrad(u_textures[1], uv1, dx1, dy1);',
      `vec4 packed = textureGrad(u_textures[1], uv1, dx1, dy1);
    vec4 maskSample = textureGrad(u_textures[3], uv3, dx3, dy3);${kind === 'figure' ? '\n    gSkin = maskSample.g * u_skyAmbient.x; gFuzz = maskSample.b * u_skyAmbient.y;' : kind === 'world' ? '\n    gBaked = maskSample.g;' : kind === 'shell' ? '\n    gFilm = maskSample.r;' : kind === 'chitin' ? '\n    gCoat = maskSample.g * maskSample.r; gFilm = maskSample.b;' : ''}`,
    );
    s = swap(
      s,
      'finalRgb = directColor * u_sunColor.rgb * (u_sunDir.w * shadow);',
      'finalRgb = directColor * u_sunColor.rgb * u_sunDir.w * mix(vec3(shadow), pow(vec3(shadow), vec3(0.86, 0.98, 1.04)), gSkin);',
    );

    if (kind === 'world') {
      s = swap(s, 'textureGrad(u_textures[0], uv0, dx0, dy0)', 'taps(u_textures[0], uv0, dx0, dy0) * vec4(vec3(worn(uv0)), 1.0)');
      s = swap(s, 'textureGrad(u_textures[2], uv2, dx2, dy2)', 'taps(u_textures[2], uv2, dx2, dy2)');
      s = swap(
        s,
        'void main() {',
        `vec4 taps(sampler2D t, vec2 uv, vec2 dx, vec2 dy) {
  bool wide = dot(dx, dx) > dot(dy, dy);
  vec2 along = wide ? dx : dy; vec2 across = wide ? dy : dx;
  float n = clamp(ceil(length(along) / max(length(across), 1e-6)), 1.0, 6.0);
  vec4 sum = vec4(0.0);
  for (float i = 0.0; i < n; i += 1.0) sum += textureGrad(t, uv + along * ((i + 0.5) / n - 0.5), across, along / n);
  return sum / n;
}
float worn(vec2 uv) { vec2 p = uv * 0.9; return 0.93 + 0.10 * sin(p.x * 1.3 + 1.7 * sin(p.y * 0.7)) * cos(p.y * 1.1 + 1.3 * sin(p.x * 0.6)) + 0.05 * sin(p.x * 3.1 + 2.0 * sin(p.y * 2.3)); }
void main() {`,
      );
      s = swap(
        s,
        'void main() {',
        `float figureOcclusion(vec3 p, vec3 n) {
  float open = 1.0;
  int count = int(texelFetch(u_textures[9], ivec2(2, 0), 0).x);
  for (int i = 0; i < count; i++) {
    vec4 a = texelFetch(u_textures[9], ivec2(0, i), 0); vec4 b = texelFetch(u_textures[9], ivec2(1, i), 0);
    vec3 ab = b.xyz - a.xyz; float t = clamp(dot(p - a.xyz, ab) / max(dot(ab, ab), 1e-6), 0.0, 1.0);
    vec3 d = a.xyz + ab * t - p; float l = max(length(d), 1e-4);
    float q = clamp(a.w / l, 0.0, 1.0);
    open *= 1.0 - b.w * clamp(dot(n, d / l) * 0.75 + 0.25, 0.0, 1.0) * q * q;
  }
  return open;
}

void main() {`,
      );
    }

    s = swap(
      s,
      'float occlusion = mix(1.0, textureGrad(u_textures[3], uv3, dx3, dy3).r, surface.z);',
      kind === 'world'
        ? 'float occlusion = mix(1.0, maskSample.r, surface.z) * figureOcclusion(v_worldPos, gGeometry);'
        : 'float occlusion = mix(1.0, maskSample.r, surface.z) * (1.0 - 0.45 * clamp(-gGeometry.y, 0.0, 1.0));',
    );
    s = swap(
      s,
      'finalRgb += pbrIndirect(base.rgb, metallic, roughness, normal, view) * occlusion;',
      'finalRgb += pbrIndirect(base.rgb, metallic, roughness, normal, view, occlusion);',
    );
    s = swap(
      s,
      'finalRgb += emission;',
      `finalRgb += emission;
    int inspect = int(u_groundAmbient.y + 0.5);
    if (inspect == 1) finalRgb = base.rgb;
    if (inspect == 2) finalRgb = pow(normal * 0.5 + 0.5, vec3(2.2));
    if (inspect == 3) finalRgb = vec3(roughness * roughness);
    if (inspect == 4) finalRgb = vec3(maskSample.r * maskSample.r);
    if (inspect == 5) finalRgb = vec3(${kind === 'chitin' ? 'gCoat, 0.08, gFilm' : 'gSkin, 0.08 + metallic, gFuzz'});
    if (inspect == 6) finalRgb = vec3(0.12 + 0.6 * pow(abs(dot(normalize(cross(positionDx, positionDy)), view)), 2.0)) * vec3(0.9, 0.95, 1.0);
    if (inspect == 7) { vec3 unused; finalRgb = pbrDirect(vec3(0.5), 0.0, 0.7, normal, view, light, unused) * u_sunColor.rgb * u_sunDir.w * shadow + pbrIndirect(vec3(0.5), 0.0, 0.7, normal, view, occlusion); }`,
    );
    s = swap(
      s,
      'outColor = vec4(finalRgb * alpha, alpha);',
      kind === 'sky' ? 'outColor = vec4(base.rgb, 1.0);' : 'outColor = vec4(encodeOut(finalRgb) * alpha, alpha);',
    );

    return s.replace('REFLECTION', kind === 'eye' ? '0.35' : '1.0');
  };

const build = (kind: SurfaceKind): SpatialShader => {
  const donor = new PbrMaterial3D(),
    { vertexSource: vertex, fragmentSource, gpuSource } = donor.shader!;
  const cut = find(gpuSource, 'const PBR_PI').index;
  const gpu = `diagnostic(off, derivative_uniformity);\n${gpuSource.slice(0, cut)}${wgsl(kind)(gpuSource.slice(cut))}`;
  const shader = new SpatialShader({
    vertex,
    fragment: glsl(kind)(fragmentSource),
    gpu,
    castShadow: true,
    weighted: true,
    attributes,
    label: `meridian-${kind}`,
  });
  donor.destroy();

  return shader;
};

/** figure: skin and cloth masks in the occlusion map, shell: iridescent chitin, chitin: the same under a glossy clear cuticle, world: ambient contact of figures and baked sun. */
export type SurfaceKind = 'figure' | 'shell' | 'chitin' | 'eye' | 'prop' | 'world' | 'sky';

/** The surface shaders of one scene, built when first asked for. */
export class SurfaceShaders {
  private readonly built = new Map<SurfaceKind, SpatialShader>();

  get(kind: SurfaceKind): SpatialShader {
    let shader = this.built.get(kind);

    if (!shader) {
      this.built.set(kind, (shader = build(kind)));
    }

    return shader;
  }

  destroy(): void {
    for (const shader of this.built.values()) {
      shader.destroy();
    }

    this.built.clear();
  }
}

interface Point {
  x: number;
  y: number;
  z: number;
}

/** Two points and a radius per limb of the figures near the camera. */
export class FigureCapsules {
  readonly texture = new DataTexture({ width: 3, height: CAPSULES, format: TextureFormat.Rgba32F });
  count = 0;

  begin(): void {
    this.count = 0;
  }

  add(a: Point, b: Point, radius: number, strength: number): void {
    if (this.count >= CAPSULES) {
      return;
    }

    this.texture.buffer.set([a.x, a.y, a.z, radius, b.x, b.y, b.z, strength], this.count++ * 12);
  }

  end(): void {
    this.texture.buffer[8] = this.count;
    this.texture.commit();
  }

  destroy(): void {
    this.texture.destroy();
  }
}

/** Turns a loaded native material into a WorldMaterial. */
export const asWorld = (material: PbrMaterial3D, capsules: FigureCapsules, shaders: SurfaceShaders): WorldMaterial => {
  Object.setPrototypeOf(material, WorldMaterial.prototype);
  const world = material as WorldMaterial;
  world.capsules = capsules;
  world.shader = shaders.get('world');

  return world;
};

type Mutable<T> = T extends ReadonlyArray<infer Entry> ? Entry[] : T;
type Bindings = { -readonly [K in keyof PbrMaterial3D['textureBindings']]: Mutable<PbrMaterial3D['textureBindings'][K]> };

/** Native PBR material whose tenth texture slot holds the figure capsules. */
export class WorldMaterial extends PbrMaterial3D {
  // Declared only: asWorld turns existing materials into this class, where field initializers never run.
  declare capsules?: FigureCapsules;
  declare private extended?: Bindings;

  constructor(options: PbrMaterialOptions, capsules: FigureCapsules, shaders: SurfaceShaders) {
    super(options);
    this.capsules = capsules;
    this.shader = shaders.get('world');
  }

  override get textureBindings(): PbrMaterial3D['textureBindings'] {
    const set = super.textureBindings;

    if (!this.capsules) {
      return set;
    }

    // The engine keeps one table and exchanges its textures in place, for instance with the environment, so the copy is filled on every read.
    const { textures, samplers } = (this.extended ??= { textures: [], ...(set.samplers ? { samplers: [] } : {}) }) as Bindings;

    for (let i = 0; i < 9; i++) {
      textures[i] = set.textures[i];

      if (samplers) {
        samplers[i] = set.samplers![i];
      }
    }

    textures[9] = this.capsules.texture;

    if (samplers) {
      samplers[9] = set.samplers![8];
    }

    return this.extended as PbrMaterial3D['textureBindings'];
  }
}
