import type { Body } from './Body';
import { dot, type Rot, type Vec } from './math';

// Each principal Hamiltonian rotates about the current world axis. Keeping L
// fixed in world space implicitly applies the inverse rotation to body L.
const flow = (delta: Rot, axis: Vec, initial: Vec, momentum: Vec, dtOverI: number): void => {
  axis.rotate(initial, delta);
  delta.integrate(axis, dtOverI * dot(axis, momentum));
};

export const drift = (body: Body, h: number, delta: Rot, axis: Vec, momentum: Vec): void => {
  const w = body.angularVelocity,
    q = body.rotation;
  const kind = body.inertiaClass;

  if (kind === 'locked' || kind === 'isotropic') {
    q.integrate(w, h);

    return;
  }

  const [x, y, z] = body.compound?.axes ?? body.axes;
  const i = body.inertia;
  delta.set(0, 0, 0, 1);

  if (kind !== 'triaxial') {
    const yz = kind === 'axisymmetric-y' ? y : z;
    const n = kind === 'axisymmetric-x' ? x : yz;
    const other = n === y ? i.y : i.z;
    const parallel = n === x ? i.x : other;
    const transverse = n === x ? i.y : i.x;
    const spin = (1 - parallel / transverse) * dot(n, w);
    // Euler-Poinsot: local spin followed by world precession about L/I_perp.
    q.integrate(n, h * spin);
    delta.integrate(axis.copy(w).add(n, -spin), h);
    w.rotate(w, delta);
  } else {
    momentum
      .copy(x)
      .scale(i.x * dot(x, w))
      .add(y, i.y * dot(y, w))
      .add(z, i.z * dot(z, w));
    const twiceEnergy = dot(momentum, w);
    const inv = body.inverseMoments;
    // Energy bounds angular travel even if spin transfers to the lightest axis.
    const steps = Math.max(1, Math.ceil((h * Math.sqrt(twiceEnergy * Math.max(inv.x, inv.y, inv.z))) / 0.125));

    if (steps > 64) {
      // Unresolved phase: retain only precession along L, preserving energy and L.
      delta.integrate(momentum, (h * twiceEnergy) / dot(momentum, momentum));
      w.rotate(w, delta);
    } else {
      const dt = h / steps;

      for (let j = 0; j < steps; j++) {
        flow(delta, axis, x, momentum, 0.5 * dt * inv.x);
        flow(delta, axis, y, momentum, 0.5 * dt * inv.y);
        flow(delta, axis, z, momentum, dt * inv.z);
        flow(delta, axis, y, momentum, 0.5 * dt * inv.y);
        flow(delta, axis, x, momentum, 0.5 * dt * inv.x);
      }

      axis.rotate(x, delta);
      w.copy(axis).scale(inv.x * dot(momentum, axis));
      axis.rotate(y, delta);
      w.add(axis, inv.y * dot(momentum, axis));
      axis.rotate(z, delta);
      w.add(axis, inv.z * dot(momentum, axis));
    }
  }

  q.mul(delta, q);
  const scale = 1 / Math.sqrt(dot(q, q) + q.w * q.w);
  q.set(q.x * scale, q.y * scale, q.z * scale, q.w * scale);
};
