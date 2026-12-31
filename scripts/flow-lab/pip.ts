import { Color, type Scene } from '@codexo/exojs';
import { AnimationClip, AnimationController } from '@codexo/exojs/animation';
import { PointLight3D } from '@codexo/exojs/lighting/3d';
import {
  Camera3D,
  createBox3D,
  createCylinder3D,
  createSphere3D,
  createTorus3D,
  type Geometry3D,
  Material3D,
  Mesh3D,
  Node3D,
  SpatialView,
} from '@codexo/exojs/rendering/3d';

const gestures = {
  settle: new AnimationClip({ duration: 0.65, tracks: { tilt: [[0, 0]], wave: [[0, 0]], lift: [[0, 0]], turn: [[0, 0]] } }),
  greet: new AnimationClip({
    tracks: {
      wave: [
        [0, 0, 'sineInOut'],
        [0.39, 2.25, 'sineInOut'],
        [0.6, 1.73, 'sineInOut'],
        [0.82, 2.42, 'sineInOut'],
        [1.04, 1.91, 'sineInOut'],
        [1.24, 2.29, 'sineInOut'],
        [1.7, 0],
      ],
      tilt: [
        [0, 0, 'sineInOut'],
        [0.45, 0.2, 'sineInOut'],
        [1.35, -0.1, 'sineInOut'],
        [1.7, 0.05],
      ],
      lift: [
        [0, 0, 'sineInOut'],
        [0.35, 0.25, 'sineInOut'],
        [1.7, 0],
      ],
    },
  }),
  lift: new AnimationClip({
    tracks: {
      lift: [
        [0, 0, 'sineInOut'],
        [0.32, -0.18, 'cubicInOut'],
        [1.35, 0.68, 'sineInOut'],
        [2.2, 0.26],
      ],
      turn: [
        [0, 0, 'sineInOut'],
        [1.22, -1.1, 'sineInOut'],
        [2.2, -0.42],
      ],
      wave: [
        [0, 0, 'sineInOut'],
        [1.06, 2.5, 'sineInOut'],
        [2.2, 0.28],
      ],
      tilt: [
        [0, 0, 'sineInOut'],
        [1.3, 0.28, 'sineInOut'],
        [2.2, 0.04],
      ],
    },
  }),
  bow: new AnimationClip({
    tracks: {
      lift: [
        [0, 0, 'sineInOut'],
        [0.46, 0.14, 'sineInOut'],
        [1.24, -0.42, 'sineInOut'],
        [2.2, 0],
      ],
      turn: [
        [0, 0, 'sineInOut'],
        [1.44, 1.22, 'sineInOut'],
        [2.2, 0.35],
      ],
      tilt: [
        [0, 0, 'sineInOut'],
        [1.13, -0.32, 'sineInOut'],
        [2.2, -0.04],
      ],
      wave: [
        [0, 0, 'sineInOut'],
        [0.86, 1.46, 'sineInOut'],
        [2.2, 0],
      ],
    },
  }),
};

/** An original articulated courier. Geometry and materials are shared across the rig. */
export const courier = (scene: Scene) => {
  const root = scene.track(new Node3D());
  const camera = scene.track(new Camera3D({ fovY: 0.625 }));
  const view = scene.track(new SpatialView(root, camera, { present: false, samples: 4, clear: new Color(0, 0) }));
  const env = view.environment;
  env.sun.direction.set(-0.65, 0.74, 0.5);
  env.sun.color = [1, 0.83, 0.62];
  env.sun.intensity = 1.85;
  env.skyAmbient = [0.6, 0.8, 1.25];
  env.groundAmbient = [0.5, 0.33, 0.44];
  env.ambientIntensity = 0.73;
  const rim = new PointLight3D({ color: [0.24, 0.79, 1], intensity: 7, radius: 5, position: { x: 1.55, y: 1.4, z: -1 } });
  const bounce = new PointLight3D({ color: [1, 0.28, 0.06], intensity: 4, radius: 4, position: { x: -1.6, y: -1, z: 0.7 } });
  env.pointLights.push(rim, bounce);

  const ball = scene.track(createSphere3D(1, 36, 24));
  const box = scene.track(createBox3D(1, 1, 1));
  const pipe = scene.track(createCylinder3D(1, 1, 1, 32));
  const ring = scene.track(createTorus3D(1, 0.057, 48, 8));
  const paint = (color: number, specular = 0.26, unlit = false) => scene.track(new Material3D({ color, specular, unlit }));
  const saffron = paint(0xff891c, 0.58);
  const gold = paint(0xffc15c, 0.65);
  const shell = paint(0xffefd0, 0.44);
  const red = paint(0xe63c24);
  const dark = paint(0x282639, 0.46);
  const visor = paint(0x07152a, 0.12);
  const glass = paint(0x16465b, 0.38);
  const shine = paint(0x7affff, 0, true);
  const pearl = paint(0xfff3a5, 0, true);

  const pivot = (parent: Node3D, x: number, y: number, z: number) => {
    const node = new Node3D().setPosition(x, y, z);
    parent.addChild(node);

    return node;
  };

  const part = (parent: Node3D, geo: Geometry3D, m: Material3D, x: number, y: number, z: number, w: number, h = w, d = w) => {
    const mesh = new Mesh3D(geo, m).setPosition(x, y, z).setScale(w, h, d);
    parent.addChild(mesh);

    return mesh;
  };

  const body = pivot(root, 0, 0, 0);
  const head = pivot(body, 0, 0.38, 0);
  part(head, ball, saffron, 0, 0, 0, 1.01, 0.8, 0.84);
  part(head, ball, shell, 0, -0.065, 0.265, 0.977, 0.727, 0.72);
  part(head, ball, dark, 0, -0.06, 0.385, 0.93, 0.66, 0.67);
  part(head, ball, visor, 0, -0.05, 0.489, 0.896, 0.596, 0.617);
  part(head, ball, glass, 0, 0.305, 0.962, 0.328, 0.031, 0.028);
  // Cap, brass lamp and a windswept aerial.
  part(head, ball, saffron, 0, 0.432, 0.07, 0.919, 0.479, 0.86);
  part(head, ball, red, 0, 0.446, 0.478, 0.937, 0.085, 0.72).setRotationEuler(0, -0.052);
  part(head, ball, saffron, 0, 0.494, 0.47, 0.95, 0.092, 0.73).setRotationEuler(0, -0.052);
  part(head, pipe, dark, 0, 0.92, 0, 0.177, 0.11, 0.177);
  part(head, pipe, gold, 0, 0.994, 0, 0.142, 0.075, 0.142);
  const antenna = pivot(head, 0, 1.02, 0);
  part(antenna, pipe, dark, 0, 0.19, 0, 0.033, 0.44, 0.033);
  part(antenna, ball, red, 0, 0.48, 0, 0.122);
  part(antenna, ball, pearl, -0.039, 0.51, 0.094, 0.038);
  const eyes: Mesh3D[] = [];
  const arms: Node3D[] = [];

  for (const s of [-1, 1]) {
    const eye = part(head, ball, shine, s * 0.309, -0.024, 1.062, 0.079, 0.174, 0.045);
    eye.setRotationEuler(s * 0.25);
    eyes.push(eye);
    part(head, ball, glass, s * 0.51, -0.201, 0.949, 0.09, 0.021, 0.027).setRotationEuler(s * 0.52, 0.3);
    const ear = pivot(head, s * 0.964, 0, 0);
    ear.setRotationEuler(0, 0, (s * -Math.PI) / 2);
    part(ear, pipe, dark, 0, 0, 0, 0.348, 0.208, 0.348);
    part(ear, pipe, gold, 0, 0.119, 0, 0.29, 0.13, 0.29);
    part(ear, pipe, red, 0, 0.19, 0, 0.201, 0.041, 0.201);
    part(ear, pipe, pearl, 0, 0.217, 0, 0.089, 0.025, 0.089);
    // Folded metal wings and a segmented mitten on each side.
    const wing = pivot(body, s * 0.54, -0.49, -0.35);
    wing.setRotationEuler(s * 0.33, 0, s * 0.39);

    for (let i = 0; i < 3; i++) {
      part(wing, ball, i === 0 ? gold : shell, s * (0.66 - 0.108 * i), -i * 0.134, 0, 0.68 - i * 0.1, 0.099, 0.14);
    }

    const arm = pivot(body, s * 0.63, -0.663, 0.075);
    arms.push(arm);
    part(arm, ball, dark, 0, 0, 0, 0.179);
    part(arm, pipe, gold, 0, -0.22, 0, 0.092, 0.33, 0.092);
    part(arm, ball, saffron, 0, -0.375, 0, 0.19, 0.243, 0.19);
    part(arm, pipe, shell, 0, -0.483, 0, 0.19, 0.095, 0.19);
    part(arm, ball, dark, 0, -0.663, 0.04, 0.178, 0.191, 0.2);
    part(arm, ball, dark, -s * 0.108, -0.606, 0.159, 0.102);
    part(body, ball, dark, s * 0.284, -1.251, -0.032, 0.19, 0.256, 0.17);
    part(body, ball, saffron, s * 0.31, -1.411, 0.06, 0.226, 0.195, 0.319);
    part(body, ball, dark, s * 0.31, -1.523, 0.05, 0.226, 0.085, 0.33);
  }

  part(body, ball, saffron, 0, -0.764, 0, 0.639, 0.582, 0.54);
  part(body, ring, shell, 0, -1.028, 0, 0.555, 0.985, 0.46);
  part(body, ball, red, 0, -0.39, 0.035, 0.715, 0.188, 0.656);
  part(body, ball, red, 0.436, -0.475, 0.435, 0.16);
  part(body, box, dark, 0, -0.799, 0.53, 0.551, 0.358, 0.059);
  part(body, box, shell, 0, -0.799, 0.567, 0.498, 0.294, 0.025);

  for (const s of [-1, 1]) {
    part(body, box, red, s * 0.117, -0.746, 0.59, 0.305, 0.03, 0.023).setRotationEuler(0, 0, s * 0.56);
  }

  part(body, ball, red, 0, -0.826, 0.614, 0.059, 0.059, 0.023);

  const pose = { wave: 0, turn: 0, tilt: 0, lift: 0 };
  const animation = scene.track(new AnimationController({ target: pose, states: gestures, initial: 'settle' }));
  const lens = { zoom: 1, yaw: 0.12 };
  const light = { warm: 0, cold: 0 };

  const update = (t: number, aspect: number) => {
    const tall = aspect < 0.92;
    const distance = (tall ? Math.max(11.9, 7.3 / aspect) : Math.max(9.1, 12.6 / aspect)) / lens.zoom;
    const offset = tall ? 0 : distance * aspect * 0.112;
    camera.setOrbit(lens.yaw, 0.045, distance, -offset * Math.cos(lens.yaw), tall ? -distance * 0.102 : 0, offset * Math.sin(lens.yaw));
    body.setPosition(0, Math.sin(t * 2.15) * 0.092 + pose.lift, 0);
    body.setRotationEuler(-0.24 + Math.sin(t * 0.86) * 0.12 + pose.turn, -0.075, Math.sin(t * 1.59) * 0.047 + pose.tilt * 0.52);
    head.setRotationEuler(0.096 + Math.sin(t * 0.9) * 0.12, 0.04 + Math.cos(t * 2) * 0.043, pose.tilt);
    antenna.setRotationEuler(0, -0.1, -0.33 + Math.cos(t * 3) * 0.13);

    for (let i = 0; i < 2; i++) {
      const s = i === 0 ? -1 : 1;
      eyes[i]!.scale.y = 0.174 * Math.max(0.055, Math.min(1, Math.abs(((t + 3.2) % 4) - 2) * 10));
      arms[i]!.setRotationEuler(0, -0.25 - pose.wave * 0.2, s * (0.34 + Math.sin(t * 2) * 0.15 + (i ? pose.wave : pose.wave * 0.15)));
    }

    rim.intensity = 6 + light.cold * 17;
    bounce.intensity = 4 + light.warm * 11;
  };

  return { animation, view, lens, light, update };
};
