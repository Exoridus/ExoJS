import { ShaderFilter, type Texture } from '@codexo/exojs/rendering';

/** Screen-space projection onto a captured scene. No depth or occlusion buffer is required.
 * The horizontal reflection plane is fixed at 70% of the capture height.
 * Use opaque landscape inputs. Both captures are sampled in linear space.
 */
export interface GateSettings {
  /** Radius in fractions of the viewport height. */
  radius: number;
  energy: number;
  scanlines: number;
  tint: readonly [number, number, number];
}

export const gateFragment = `#version 300 es
precision highp float;
uniform sampler2D uTexture;
uniform sampler2D uHorizon;
uniform float uOrientation;
uniform vec4 uField;
uniform vec4 uTint;
uniform vec4 uTiming;
in vec2 vUv;
out vec4 fragColor;
vec3 horizon(vec2 uv) { return texture(uHorizon, uv).rgb; }
// Screen-space adaptation of Daniel Ilett's Basic Hologram (CC0).
// The dome normal is analytic. It needs no scene depth or mesh attributes.
float hologram(float radius, float y, float time) {
    float cosine = sqrt(max(0.0, 1.0 - radius * radius));
    float scan = 0.5 + 0.5 * sin(y * 116.0 + time * 4.0);
    return pow(1.0 - cosine, 2.5) + 0.09 * (1.0 - smoothstep(0.45, 0.70, scan));
}

float line(float d, float width) {
    return 1.0 - smoothstep(0.0, width, abs(d));
}

vec3 gateway(vec2 uv, vec3 base, vec4 field, vec4 tint, vec4 timing) {
    float time = field.x;
    float radius = field.y;
    float power = field.z;
    vec2 aspect = vec2(field.w, 1.0);
    vec2 p = (uv - vec2(0.5, 0.70 - radius)) * aspect / radius;
    float water = max(0.0, p.y - 1.0);
    float wave = sin(uv.y * 463.0 + time * 1.6) * 0.024 + sin(uv.y * 1077.0 - time) * 0.052;
    float ripple = sin(uv.x * 64.0 + uv.y * 511.0 + time);
    vec2 q = vec2(p.x + water * (wave + ripple * 0.04), p.y - 1.57 * water + water * wave);
    float r = length(q);
    float a = atan(q.y, q.x + 0.00001);
    float d = r - 1.0;
    float rim = abs(d);
    float flow = 0.5 + 0.5 * sin(a * 7.0 - time * 2.0 + 1.2 * sin(13.0 * a + time));
    float arc = sin(23.0 * a + time) * sin(8.0 * a - time * 2.0);
    float thread = line(d + 0.019 * arc + 0.026 * flow, 0.011);
    float trail = line(d - 0.052, 0.007) * smoothstep(-0.2, 0.6, sin(a * 5.0 + time));
    float marks = line(d - 0.094, 0.019) * smoothstep(0.87, 0.94, cos(a * 108.0 - time));
    float flare = exp(-abs(q.y) * 70.0 - rim * 1.6);
    float light = exp(-rim * 8.0) * (0.28 + 0.26 * flow) + exp(-rim * 42.0) * 1.6;
    float spark = 3.0 * line(d, 0.018) + thread * 1.5 + trail + marks * 0.5 + flare;
    float pulse = exp(-abs(r - 1.0 - timing.x * 1.25) * 38.0) * max(0.0,1.0 - timing.x);
    float inner = 1.0 - smoothstep(0.987, 1.0, r);
    float veil = hologram(r,q.y,time) * inner * tint.w;
    vec2 sampleUv = vec2(0.5) + q * (0.40 + 0.06 * r) + vec2(0.024 * sin(time * 0.27),0.0);
    vec3 destination = horizon(clamp(sampleUv,vec2(0.001),vec2(0.999)));
    float reflection = mix(1.0, 0.11 + 0.08 * ripple + wave, smoothstep(0.0,0.07,water)) * exp(-water * 1.35);
    vec3 image = mix(base * vec3(0.42,0.58,0.83), destination * vec3(1.0,0.75,0.51), inner * reflection * min(1.0,power));
    vec3 energy = tint.rgb * (spark + light + veil + pulse) + vec3(0.65,0.87,1.0) * (line(d,0.009) + flare * 0.17);
    return image + energy * power * reflection;
}

void main() {
    vec2 uv = vec2(vUv.x, 0.5 + (vUv.y - 0.5) * uOrientation);
    fragColor = vec4(gateway(uv,texture(uTexture,vUv).rgb,uField,uTint,uTiming),1.0);
}`;

export const gateWgsl = `struct Settings {
    field: vec4<f32>,
    tint: vec4<f32>,
    timing: vec4<f32>,
};
@group(0) @binding(1) var uTexture: texture_2d<f32>;
@group(0) @binding(2) var uSampler: sampler;
@group(0) @binding(3) var<uniform> uOrientation: f32;
@group(1) @binding(0) var<uniform> settings: Settings;
@group(1) @binding(1) var uHorizon: texture_2d<f32>;
@group(1) @binding(2) var horizonSampler: sampler;
fn horizon(uv: vec2<f32>) -> vec3<f32> { return textureSample(uHorizon, horizonSampler, uv).rgb; }
// Screen-space adaptation of Daniel Ilett's Basic Hologram (CC0).
// The dome normal is analytic. It needs no scene depth or mesh attributes.
fn hologram(radius: f32, y: f32, time: f32) -> f32 {
    let cosine = sqrt(max(0.0, 1.0 - radius * radius));
    let scan = 0.5 + 0.5 * sin(y * 116.0 + time * 4.0);
    return pow(1.0 - cosine, 2.5) + 0.09 * (1.0 - smoothstep(0.45, 0.70, scan));
}

fn line(d: f32, width: f32) -> f32 {
    return 1.0 - smoothstep(0.0, width, abs(d));
}

fn gateway(uv: vec2<f32>, base: vec3<f32>, field: vec4<f32>, tint: vec4<f32>, timing: vec4<f32>) -> vec3<f32> {
    let time = field.x;
    let radius = field.y;
    let power = field.z;
    let aspect = vec2<f32>(field.w, 1.0);
    let p = (uv - vec2<f32>(0.5, 0.70 - radius)) * aspect / radius;
    let water = max(0.0, p.y - 1.0);
    let wave = sin(uv.y * 463.0 + time * 1.6) * 0.024 + sin(uv.y * 1077.0 - time) * 0.052;
    let ripple = sin(uv.x * 64.0 + uv.y * 511.0 + time);
    let q = vec2<f32>(p.x + water * (wave + ripple * 0.04), p.y - 1.57 * water + water * wave);
    let r = length(q);
    let a = atan2(q.y, q.x + 0.00001);
    let d = r - 1.0;
    let rim = abs(d);
    let flow = 0.5 + 0.5 * sin(a * 7.0 - time * 2.0 + 1.2 * sin(13.0 * a + time));
    let arc = sin(23.0 * a + time) * sin(8.0 * a - time * 2.0);
    let thread = line(d + 0.019 * arc + 0.026 * flow, 0.011);
    let trail = line(d - 0.052, 0.007) * smoothstep(-0.2, 0.6, sin(a * 5.0 + time));
    let marks = line(d - 0.094, 0.019) * smoothstep(0.87, 0.94, cos(a * 108.0 - time));
    let flare = exp(-abs(q.y) * 70.0 - rim * 1.6);
    let light = exp(-rim * 8.0) * (0.28 + 0.26 * flow) + exp(-rim * 42.0) * 1.6;
    let spark = 3.0 * line(d, 0.018) + thread * 1.5 + trail + marks * 0.5 + flare;
    let pulse = exp(-abs(r - 1.0 - timing.x * 1.25) * 38.0) * max(0.0,1.0 - timing.x);
    let inner = 1.0 - smoothstep(0.987, 1.0, r);
    let veil = hologram(r,q.y,time) * inner * tint.w;
    let sampleUv = vec2<f32>(0.5) + q * (0.40 + 0.06 * r) + vec2<f32>(0.024 * sin(time * 0.27),0.0);
    let destination = horizon(clamp(sampleUv,vec2<f32>(0.001),vec2<f32>(0.999)));
    let reflection = mix(1.0, 0.11 + 0.08 * ripple + wave, smoothstep(0.0,0.07,water)) * exp(-water * 1.35);
    let image = mix(base * vec3<f32>(0.42,0.58,0.83), destination * vec3<f32>(1.0,0.75,0.51), inner * reflection * min(1.0,power));
    let energy = tint.rgb * (spark + light + veil + pulse) + vec3<f32>(0.65,0.87,1.0) * (line(d,0.009) + flare * 0.17);
    return image + energy * power * reflection;
}

@fragment
fn fragmentMain(@location(0) vUv: vec2<f32>) -> @location(0) vec4<f32> {
    let uv = vec2<f32>(vUv.x, 0.5 + (vUv.y - 0.5) * uOrientation);
    return vec4<f32>(gateway(uv,textureSample(uTexture,uSampler,vUv).rgb,settings.field,settings.tint,settings.timing),1.0);
}`;

/** Reusable dual-backend filter. The destination texture belongs to its loader scope. */
export class GateFilter extends ShaderFilter {
  private readonly field = new Float32Array(4);
  private readonly tint = new Float32Array(4);
  private readonly timing = new Float32Array(4);

  constructor(destination: Texture) {
    super({
      glsl: { fragment: gateFragment },
      wgsl: gateWgsl,
      uniforms: { uField: [0, 0.25, 1, 1], uTint: [0.02, 0.65, 1, 1], uTiming: [1, 0, 0, 0], uHorizon: destination },
    });
  }

  configure(options: GateSettings, aspect: number, seconds: number, pulseAge = 1): void {
    this.field[0] = seconds;
    this.field[1] = Math.min(options.radius, aspect * 0.39);
    this.field[2] = options.energy;
    this.field[3] = aspect;
    this.tint.set(options.tint);
    this.tint[3] = options.scanlines;
    this.timing[0] = pulseAge;
    this.setUniform('uField', this.field);
    this.setUniform('uTint', this.tint);
    this.setUniform('uTiming', this.timing);
  }
}
