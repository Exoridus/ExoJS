// Camera-facing particles, blade trails, fire bowls and the joint overlay.
import { type PointLight3D } from '@codexo/exojs/lighting/3d';
import { DataTexture, ScaleModes, TextureFormat } from '@codexo/exojs/rendering';
import { type Camera3D, Geometry3D, InstancedMesh3D, Mesh3D, Node3D, UnlitMaterial3D } from '@codexo/exojs/rendering/3d';

import type { Character } from './character.js';
import { clamp, Q, V } from './pose.js';
import type { Quat, Vec3 } from './types.js';

export interface Particle {
  t: number;
  p: Vec3;
  v: Vec3;
  roll: number;
  spin: number;
  drag: number;
  rise: number;
  grow: number;
  cell: number;
  fadeIn: number;
  size: number;
  life: number;
  color: [number, number, number, number];
  tall?: number;
  stretch?: number;
}

export interface Fire {
  at: Vec3;
  lit: boolean;
  gain: number;
  power: number;
  seed: number;
  due?: number;
  light: PointLight3D;
}

const CELL = 64,
  random = (a: number, b: number): number => a + Math.random() * (b - a);

/** Two by two cells: soft puff, flame, spark, disc with a bright rim. The alpha channel carries the shape. */
const sheet = () => {
  const data = new Uint8Array(CELL * CELL * 16);

  const noise = (x: number, y: number): number => {
    let s = 0,
      a = 0.5;

    for (let o = 0; o < 4; o++) {
      s += a * (0.5 + 0.5 * Math.sin(x * 2.1 + Math.sin(y * 1.7 + o * 1.3) * 1.6) * Math.cos(y * 2.3 + Math.sin(x * 1.9 + o) * 1.4));
      a /= 2;
      x = x * 1.9 + 3.1;
      y = y * 1.9 + 1.7;
    }

    return s;
  };

  const shape: Array<(x: number, y: number) => number> = [
    (x, y) => clamp(1 - Math.hypot(x, y), 0, 1) ** 1.3 * (0.35 + 0.95 * noise(x * 3, y * 3)),
    (x, y) => {
      const t = (1 - y) / 2,
        w = 0.62 * Math.sqrt(clamp(1 - t, 0, 1)) * (0.45 + t * 1.6) * (t < 0.12 ? t / 0.12 : 1);

      return clamp(1 - Math.abs(x + 0.16 * Math.sin(t * 5)) / (w + 1e-3), 0, 1) ** 0.8 * (0.55 + 0.6 * noise(x * 2, y * 3));
    },
    (x, y) => clamp(1 - Math.hypot(x, y), 0, 1) ** 2,
    (x, y) => {
      const r = Math.hypot(x, y);

      return clamp(1 - Math.abs(r - 0.72) / 0.24, 0, 1) ** 1.5;
    },
  ];
  shape.forEach((f, c) => {
    for (let j = 0; j < CELL; j++) {
      for (let i = 0; i < CELL; i++) {
        const o = (((c >> 1) * CELL + j) * CELL * 2 + (c & 1) * CELL + i) * 4,
          a =
            f(((i + 0.5) / CELL) * 2 - 1, ((j + 0.5) / CELL) * 2 - 1) *
            clamp((CELL / 2 - Math.max(Math.abs(i - CELL / 2 + 0.5), Math.abs(j - CELL / 2 + 0.5))) / 3, 0, 1);
        data[o] = data[o + 1] = data[o + 2] = 255;
        data[o + 3] = clamp(a, 0, 1) * 255;
      }
    }
  });
  const t = new DataTexture({
    width: CELL * 2,
    height: CELL * 2,
    format: TextureFormat.Rgba8,
    data,
    textureOptions: { scaleMode: ScaleModes.Linear, premultiplyAlpha: false },
  });
  t.commit();

  return t;
};

const PUFF = 0,
  FLAME = 1,
  SPARK = 2,
  RING = 3;
const quad = () =>
  new Geometry3D(
    new Float32Array([
      -0.5, -0.5, 0, 0, 0, 1, 0, 1, 1, 1, 1, 1, 0.5, -0.5, 0, 0, 0, 1, 1, 1, 1, 1, 1, 1, 0.5, 0.5, 0, 0, 0, 1, 1, 0, 1, 1, 1, 1, -0.5, 0.5,
      0, 0, 0, 1, 0, 0, 1, 1, 1, 1,
    ]),
    new Uint16Array([0, 1, 2, 0, 2, 3]),
    'particle',
  );

/** Colours are range compressed like the rest of the view target, so 0.95 is far brighter than white. */
export class Particles {
  readonly capacity: number;
  list: Particle[] = [];
  readonly mesh: InstancedMesh3D;
  private readonly sheet = sheet();
  private readonly geometry = quad();
  private readonly material: UnlitMaterial3D;

  constructor(root: Node3D, capacity = 420) {
    this.capacity = capacity;
    this.material = new UnlitMaterial3D({
      texture: this.sheet,
      transparency: 'sorted',
      cullMode: 'none',
      castShadow: false,
      receiveShadow: false,
    });
    this.mesh = new InstancedMesh3D(this.geometry, this.material, { initialCapacity: capacity, frustumCulling: false, label: 'particles' });
    root.addChild(this.mesh);
  }

  add(p: Partial<Particle> & Pick<Particle, 'p' | 'size' | 'life' | 'color'>): void {
    if (this.list.length < this.capacity) {
      this.list.push({
        t: 0,
        v: [0, 0, 0],
        roll: Math.random() * 6.3,
        spin: random(-0.8, 0.8),
        drag: 1.5,
        rise: 0,
        grow: 0,
        cell: PUFF,
        fadeIn: 0.12,
        ...p,
      });
    }
  }

  puff(
    at: Vec3,
    n: number,
    { size = 0.22, speed = 0.7, alpha = 0.3, life = 0.8, color = [0.44, 0.38, 0.3] as Vec3, up = 0.35 } = {},
  ): void {
    for (let i = 0; i < n; i++) {
      const a = Math.random() * 6.3,
        s = random(0.3, 1) * speed;
      this.add({
        p: V.add(at, [Math.cos(a) * 0.06, 0.04, Math.sin(a) * 0.06]),
        v: [Math.cos(a) * s, random(0.2, 1) * up, Math.sin(a) * s],
        size: size * random(0.7, 1.3),
        grow: size * 1.6,
        life: life * random(0.7, 1.3),
        color: [...color, alpha],
        drag: 3,
      });
    }
  }

  sparks(at: Vec3, n: number, color: Vec3 = [0.95, 0.62, 0.22]): void {
    for (let i = 0; i < n; i++) {
      const a = Math.random() * 6.3;
      this.add({
        p: [...at],
        v: [Math.cos(a) * random(0.5, 2.4), random(0.4, 2.8), Math.sin(a) * random(0.5, 2.4)],
        size: random(0.012, 0.03),
        life: random(0.25, 0.6),
        color: [...color, 1],
        cell: SPARK,
        rise: -7,
        drag: 0.8,
        stretch: 0.05,
      });
    }
  }

  ring(at: Vec3, size: number, color: Vec3, alpha: number): void {
    this.add({ p: [...at], size: size * 0.4, grow: size * 3.6, life: 0.28, color: [...color, alpha], cell: RING, spin: 0, fadeIn: 0.01 });
  }

  update(dt: number, camera: Camera3D): void {
    const m = this.mesh,
      c = camera.position;
    this.list = this.list.filter(p => (p.t += dt) < p.life);
    m.clear();

    for (const p of this.list) {
      const u = p.t / p.life,
        k = Math.exp(-p.drag * dt);
      p.v = [p.v[0] * k, p.v[1] * k + p.rise * dt, p.v[2] * k];
      p.p = V.add(p.p, V.mul(p.v, dt));
      p.roll += p.spin * dt;
      const z = V.unit([c.x - p.p[0], c.y - p.p[1], c.z - p.p[2]]);
      let up: Vec3 = [0, 1, 0],
        long = 1;

      if (p.stretch) {
        const s = V.len(p.v);
        up = V.unit(p.v);
        long = 1 + (s * p.stretch) / p.size;
      }

      const x = V.unit(V.cross(up, z)),
        y = V.cross(z, x),
        s = p.size + p.grow * u,
        q = basis(x, y, z),
        r = p.stretch || p.cell === FLAME ? q : Q.mul(q, Q.axis([0, 0, 1], p.roll));
      const a = p.color[3] * Math.min(1, u / p.fadeIn) * (1 - u) ** (p.cell === FLAME ? 0.7 : 1.2);
      m.add({
        position: { x: p.p[0], y: p.p[1], z: p.p[2] },
        rotation: { x: r[0], y: r[1], z: r[2], w: r[3] },
        scale: { x: s, y: s * long * (p.tall ?? 1), z: s },
        color: [p.color[0], p.color[1], p.color[2], a],
        uvRect: [(p.cell & 1) / 2, (p.cell >> 1) / 2, 0.5, 0.5],
      });
    }
  }

  clear(): void {
    this.list = [];
    this.mesh.clear();
  }

  destroy(): void {
    this.mesh.destroy();
    this.material.destroy();
    this.geometry.destroy();
    this.sheet.destroy();
  }
}

const basis = (x: Vec3, y: Vec3, z: Vec3): Quat => {
  const t = Q.between([0, 0, 1], z),
    r = Q.rot(t, [1, 0, 0]),
    a = Math.atan2(V.dot(V.cross(r, x), z), V.dot(r, x));

  return Q.unit(Q.mul(Q.axis(z, a), t));
};

/** Flames, embers and flicker of the fire bowls. */
export const burn = (fires: Fire[], particles: Particles, dt: number, time: number): void => {
  for (const f of fires) {
    f.power = f.lit ? Math.min(1, f.power + dt * 1.6) : Math.max(0, f.power - dt * 2.5);
    const flicker = 0.84 + 0.1 * Math.sin(time * 9.1 + f.seed * 5) + 0.06 * Math.sin(time * 23.7 + f.seed * 9);
    f.light.intensity = 34 * f.power * flicker * (f.gain ?? 1);
    f.light.position.set(
      f.at[0] + Math.sin(time * 7 + f.seed) * 0.03,
      f.at[1] + 0.5 + 0.03 * flicker,
      f.at[2] + Math.cos(time * 6.1 + f.seed) * 0.03,
    );

    if (f.power < 0.05) {
      continue;
    }

    f.due = (f.due ?? 0) + dt * 46 * f.power;

    while (f.due > 1) {
      f.due--;
      const a = Math.random() * 6.3,
        r = Math.sqrt(Math.random()) * 0.19,
        hot = 1 - r / 0.22;
      particles.add({
        p: [f.at[0] + Math.cos(a) * r, f.at[1] + 0.05 + hot * 0.1, f.at[2] + Math.sin(a) * r],
        v: [-Math.cos(a) * 0.12, random(0.5, 1) + hot * 0.45, -Math.sin(a) * 0.12],
        size: random(0.2, 0.32),
        grow: -0.16,
        tall: random(1.6, 2.5),
        life: random(0.38, 0.72),
        color: [0.92, 0.22 + hot * 0.16, 0.025 + hot * 0.04, 0.8],
        cell: FLAME,
        drag: 0.6,
        fadeIn: 0.25,
      });

      if (Math.random() < 0.1) {
        particles.add({
          p: [f.at[0] + Math.cos(a) * r, f.at[1] + 0.3, f.at[2] + Math.sin(a) * r],
          v: [random(-0.3, 0.3), random(0.9, 1.8), random(-0.3, 0.3)],
          size: random(0.008, 0.018),
          life: random(0.8, 1.9),
          color: [0.95, 0.5, 0.14, 1],
          cell: SPARK,
          drag: 0.4,
          rise: 0.2,
        });
      }

      if (Math.random() < 0.16) {
        particles.add({
          p: [f.at[0], f.at[1] + 0.75, f.at[2]],
          v: [random(-0.1, 0.1), random(0.5, 0.8), random(-0.1, 0.1)],
          size: 0.25,
          grow: 0.9,
          life: 2.2,
          color: [0.12, 0.11, 0.11, 0.1],
          drag: 0.3,
        });
      }
    }
  }
};

/** Fading ribbon between two points of a moving blade. */
export class Trail {
  readonly n: number;
  rows: Array<[Vec3, Vec3]> = [];
  power = 0;
  readonly color: Vec3;
  readonly data: Float32Array<ArrayBuffer>;
  readonly geometry: Geometry3D;
  readonly mesh: Mesh3D;
  private readonly material = new UnlitMaterial3D({ transparency: 'sorted', cullMode: 'none', castShadow: false, receiveShadow: false });

  constructor(root: Node3D, color: Vec3 = [0.75, 0.82, 0.86], length = 14) {
    this.n = length;
    this.color = color;
    this.data = new Float32Array(length * 2 * 12);
    const index: number[] = [];

    for (let i = 0; i < length - 1; i++) {
      const k = i * 2;
      index.push(k, k + 1, k + 2, k + 1, k + 3, k + 2);
    }

    for (let i = 0; i < length * 2; i++) {
      this.data.set([0, 0, 0, 0, 1, 0, 0.5, 0.5, 1, 1, 1, 0], i * 12);
    }

    this.geometry = new Geometry3D(this.data, new Uint16Array(index), 'trail');
    this.mesh = new Mesh3D(this.geometry, this.material);
    this.mesh.visible = false;
    root.addChild(this.mesh);
  }

  destroy(): void {
    this.mesh.destroy();
    this.material.destroy();
    this.geometry.destroy();
  }

  update(dt: number, base: Vec3, tip: Vec3, on: boolean): void {
    this.power = on ? 1 : Math.max(0, this.power - dt * 6);
    this.mesh.visible = this.power > 0;

    if (!this.mesh.visible) {
      this.rows.length = 0;

      return;
    }

    this.rows.unshift([base, tip]);
    this.rows.length = Math.min(this.rows.length, this.n);

    for (let i = 0; i < this.n; i++) {
      const r = this.rows[Math.min(i, this.rows.length - 1)],
        a = this.power * 0.34 * (1 - i / (this.n - 1)) ** 1.5;
      (
        [
          [r[0], 0],
          [r[1], a],
        ] as const
      ).forEach(([p, alpha], k) => {
        const o = (i * 2 + k) * 12;
        this.data[o] = p[0];
        this.data[o + 1] = p[1];
        this.data[o + 2] = p[2];
        this.data.set([this.color[0], this.color[1], this.color[2], alpha], o + 8);
      });
    }

    this.geometry.update(this.data);
  }
}

/** Joints and bones drawn over a figure. The overlay is scaled towards the camera, which keeps its image and wins every depth test. */
export class Skeleton {
  readonly node = new Node3D('skeleton');
  readonly mesh: InstancedMesh3D;
  private readonly material = new UnlitMaterial3D({ cullMode: 'none', castShadow: false, receiveShadow: false });
  private readonly geometry: Geometry3D;

  constructor(root: Node3D) {
    const p = [
        [0, 0, 0],
        [0.5, 0.18, 0],
        [0, 0.18, 0.5],
        [-0.5, 0.18, 0],
        [0, 0.18, -0.5],
        [0, 1, 0],
      ],
      faces = [
        [0, 2, 1],
        [0, 3, 2],
        [0, 4, 3],
        [0, 1, 4],
        [5, 1, 2],
        [5, 2, 3],
        [5, 3, 4],
        [5, 4, 1],
      ],
      data: number[] = [],
      index: number[] = [];
    faces.forEach((f, i) => {
      const s = 0.62 + (0.38 * ((i * 37) % 8)) / 8;

      for (const k of f) {
        index.push(data.length / 12);
        data.push(...p[k], 0, 1, 0, 0, 0, s, s, s, 1);
      }
    });
    this.geometry = new Geometry3D(new Float32Array(data), new Uint16Array(index), 'bone');
    this.mesh = new InstancedMesh3D(this.geometry, this.material, { initialCapacity: 128, frustumCulling: false });
    this.node.addChild(this.mesh);
    root.addChild(this.node);
    this.node.visible = false;
  }

  destroy(): void {
    this.node.destroy();
    this.material.destroy();
    this.geometry.destroy();
  }

  update(figure: Character, camera: Camera3D): void {
    const c = camera.position,
      k = 0.12;
    this.node.position.set(c.x * (1 - k), c.y * (1 - k), c.z * (1 - k));
    this.node.scale.set(k, k, k);
    this.mesh.clear();

    for (const [name, node] of figure.nodes) {
      if (/lod|^eyes|eye_shade|^root$/.test(name) || !figure.joints.has(name)) {
        continue;
      }

      const a = figure.joints.position(name),
        socket = name.startsWith('socket'),
        ends = (node.children as Node3D[]).filter(
          n => n.name && figure.nodes.has(n.name) && !/lod|^socket|_twist|^eyes|eye_shade/.test(n.name),
        );
      const color: number[] = socket
        ? [0.95, 0.55, 0.12, 1]
        : /twist|lid|scarf|skirt|antenna/.test(name)
          ? [0.2, 0.62, 0.6, 1]
          : /_l$/.test(name)
            ? [0.36, 0.56, 0.86, 1]
            : /_r$/.test(name)
              ? [0.86, 0.42, 0.34, 1]
              : [0.8, 0.78, 0.7, 1];

      const draw = (b: Vec3): void => {
        const d = V.sub(b, a),
          l = V.len(d);

        if (l < 0.004) {
          return;
        }

        const q = Q.between([0, 1, 0], V.unit(d)),
          w = clamp(l * 0.16, 0.004, 0.032);
        this.mesh.add({
          position: { x: a[0], y: a[1], z: a[2] },
          rotation: { x: q[0], y: q[1], z: q[2], w: q[3] },
          scale: { x: w, y: l, z: w },
          color: [color[0] * 0.6, color[1] * 0.6, color[2] * 0.6, 1],
        });
      };

      if (ends.length) {
        for (const e of ends) {
          draw(figure.joints.position(e.name!));
        }
      } else {
        draw(V.add(a, Q.rot(figure.joints.rotation(name), [0, socket ? 0.07 : /eye|lid/.test(name) ? 0.012 : 0.03, 0])));
      }
    }
  }
}
