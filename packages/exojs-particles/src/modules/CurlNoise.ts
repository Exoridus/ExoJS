import type { ParticleBatch } from '#ParticleStorage';

import type { GlslContribution } from './GlslContribution';
import { UpdateModule } from './UpdateModule';
import type { WgslContribution } from './WgslContribution';

/**
 * Accelerates particles along the curl of an animated scalar noise potential. Unlike
 * {@link Turbulence}, the field is divergence-free: it swirls and stretches a cloud of particles
 * without bunching or spreading it, which keeps smoke, magic wisps and dust visually coherent.
 *
 * The potential is 2D value noise with C1 Hermite smoothing, and its gradient is evaluated
 * analytically, so the field is divergence-free everywhere rather than only approximately.
 * The strength is the peak acceleration in simulation units per second squared, the frequency the
 * number of noise cells per simulation unit, and the time scale the rate at which the potential
 * drifts. CPU, WebGL2 and WebGPU evaluate the same integer lattice hash.
 */
export class CurlNoise extends UpdateModule {
  public strength: number;
  public frequency: number;
  public timeScale: number;
  private _time = 0;

  public constructor(strength: number, frequency = 0.01, timeScale = 1) {
    super();
    this.strength = strength;
    this.frequency = frequency;
    this.timeScale = timeScale;
  }

  public override apply(particles: ParticleBatch, dt: number): void {
    this._time += dt * this.timeScale;
    const t = Math.fround(this._time);
    const f = Math.fround(this.frequency);
    const s = (this.strength * dt) / peakGradient;
    const gradient = scratch;

    const { x: posX, y: posY } = particles.position;
    const { x: velX, y: velY } = particles.velocity;
    const liveCount = particles.count;

    for (let i = 0; i < liveCount; i++) {
      const x = Math.fround(Math.fround((posX[i] ?? 0) * f) + t);
      const y = Math.fround((posY[i] ?? 0) * f);

      noiseGradient(x, y, gradient);
      velX[i] = (velX[i] ?? 0) + gradient.y * s;
      velY[i] = (velY[i] ?? 0) - gradient.x * s;
    }
  }

  public override glsl(): GlslContribution {
    return {
      ...this.wgsl(),
      prelude: `
float exojs_curl_hash21(float x, float y) {
    uint n = uint(int(x)) * 0x1f123bb5u ^ uint(int(y)) * 0x5f356495u;
    n = (n ^ (n >> 16u)) * 0x7feb352du;
    n = (n ^ (n >> 15u)) * 0x846ca68bu;
    n = n ^ (n >> 16u);
    return float(n >> 8u) / 16777216.0;
}
vec2 exojs_curl_gradient(float x, float y) {
    float xi = floor(x);
    float yi = floor(y);
    float xf = x - xi;
    float yf = y - yi;
    float u = xf * xf * (3.0 - 2.0 * xf);
    float v = yf * yf * (3.0 - 2.0 * yf);
    float a = exojs_curl_hash21(xi, yi);
    float b = exojs_curl_hash21(xi + 1.0, yi);
    float c = exojs_curl_hash21(xi, yi + 1.0);
    float d = exojs_curl_hash21(xi + 1.0, yi + 1.0);
    return vec2(((b - a) + ((d - c) - (b - a)) * v) * 6.0 * xf * (1.0 - xf), ((c + (d - c) * u) - (a + (b - a) * u)) * 6.0 * yf * (1.0 - yf));
}`,
      body: `
vec2 curlGradient = exojs_curl_gradient(position.x * u_CurlNoise.frequency + u_CurlNoise.time, position.y * u_CurlNoise.frequency);
velocity += vec2(curlGradient.y, -curlGradient.x) * (u_CurlNoise.strength * dt / 1.5);
`,
    };
  }

  public override wgsl(): WgslContribution {
    return {
      key: 'CurlNoise',
      uniforms: [
        { name: 'strength', type: 'f32' },
        { name: 'frequency', type: 'f32' },
        { name: 'time', type: 'f32' },
        { name: '_pad0', type: 'f32' },
      ],
      prelude: `
fn exojs_curl_hash21(x: f32, y: f32) -> f32 {
    var n = (bitcast<u32>(i32(x)) * 0x1f123bb5u) ^ (bitcast<u32>(i32(y)) * 0x5f356495u);
    n = (n ^ (n >> 16u)) * 0x7feb352du;
    n = (n ^ (n >> 15u)) * 0x846ca68bu;
    n = n ^ (n >> 16u);
    return f32(n >> 8u) / 16777216.0;
}

fn exojs_curl_gradient(x: f32, y: f32) -> vec2<f32> {
    let xi = floor(x);
    let yi = floor(y);
    let xf = x - xi;
    let yf = y - yi;
    let u = xf * xf * (3.0 - 2.0 * xf);
    let v = yf * yf * (3.0 - 2.0 * yf);
    let a = exojs_curl_hash21(xi, yi);
    let b = exojs_curl_hash21(xi + 1.0, yi);
    let c = exojs_curl_hash21(xi, yi + 1.0);
    let d = exojs_curl_hash21(xi + 1.0, yi + 1.0);
    return vec2<f32>(((b - a) + ((d - c) - (b - a)) * v) * 6.0 * xf * (1.0 - xf), ((c + (d - c) * u) - (a + (b - a) * u)) * 6.0 * yf * (1.0 - yf));
}
            `,
      body: `
                let curlF = modules.u_CurlNoise.frequency;
                let curlGradient = exojs_curl_gradient(positions[idx].x * curlF + modules.u_CurlNoise.time, positions[idx].y * curlF);
                velocities[idx] = velocities[idx] + vec2<f32>(curlGradient.y, -curlGradient.x) * (modules.u_CurlNoise.strength * dt / 1.5);
            `,
    };
  }

  public override writeUniforms(view: DataView, offset: number, dt: number): void {
    // apply() does not run during GPU simulation, so advance time here instead.
    this._time += dt * this.timeScale;

    view.setFloat32(offset + 0, this.strength, true);
    view.setFloat32(offset + 4, this.frequency, true);
    view.setFloat32(offset + 8, this._time, true);
    view.setFloat32(offset + 12, 0, true);
  }
}

// The largest gradient component of Hermite-smoothed value noise: a unit lattice step times the
// peak smoothstep slope. Dividing by it makes the strength the peak acceleration.
const peakGradient = 1.5;
const scratch = { x: 0, y: 0 };

const hash21 = (x: number, y: number): number => {
  let n = Math.imul(x | 0, 0x1f123bb5) ^ Math.imul(y | 0, 0x5f356495);
  n = Math.imul(n ^ (n >>> 16), 0x7feb352d);
  n = Math.imul(n ^ (n >>> 15), 0x846ca68b);
  n ^= n >>> 16;

  return (n >>> 8) / 16777216;
};

/** Analytic gradient of the noise potential in noise-space coordinates. @internal */
export const noiseGradient = (x: number, y: number, out: { x: number; y: number }): void => {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const xf = x - xi;
  const yf = y - yi;
  const u = xf * xf * (3 - 2 * xf);
  const v = yf * yf * (3 - 2 * yf);
  const a = hash21(xi, yi);
  const b = hash21(xi + 1, yi);
  const c = hash21(xi, yi + 1);
  const d = hash21(xi + 1, yi + 1);

  out.x = (b - a + (d - c - (b - a)) * v) * 6 * xf * (1 - xf);
  out.y = (c + (d - c) * u - (a + (b - a) * u)) * 6 * yf * (1 - yf);
};
