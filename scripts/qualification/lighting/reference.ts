/** Independent double-precision geometry and diffuse-transport references. No engine imports. */
export type ReferenceVector = readonly [number, number, number];

export interface ReferenceSurface {
  readonly a: ReferenceVector;
  readonly b: ReferenceVector;
  readonly c: ReferenceVector;
  readonly normal: ReferenceVector;
  readonly radiance: ReferenceVector;
}

export interface ReferenceCamera {
  readonly eye: ReferenceVector;
  readonly target: ReferenceVector;
  readonly projection: 'perspective' | 'orthographic';
  readonly fovY: number;
  readonly orthoHeight: number;
  readonly aspect: number;
  readonly near?: number;
  readonly far?: number;
}

export interface ReferenceScene {
  readonly name: string;
  readonly surfaces: readonly ReferenceSurface[];
  readonly camera: ReferenceCamera;
  readonly probes: ReadonlyArray<{ readonly name: string; readonly position: ReferenceVector }>;
  readonly limitation: string | null;
}

export interface ReferenceHit {
  readonly distance: number;
  readonly position: ReferenceVector;
  readonly normal: ReferenceVector;
  readonly radiance: ReferenceVector;
}

export interface ReferenceSnapshot {
  readonly width: number;
  readonly height: number;
  readonly camera: ReferenceCamera;
  readonly depth: Float64Array;
  readonly normals: Float64Array;
  readonly radiance: Float64Array;
}

export interface ReferenceEstimate {
  readonly incoming: ReferenceVector;
  readonly visibility: number;
  readonly samples: number;
}

export interface ReferenceQuality {
  readonly radius: number;
  readonly thickness: number;
  readonly rays: number;
  readonly slices: number;
  readonly steps: number;
}

const add = (a: ReferenceVector, b: ReferenceVector): ReferenceVector => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const subtract = (a: ReferenceVector, b: ReferenceVector): ReferenceVector => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const scale = (a: ReferenceVector, s: number): ReferenceVector => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a: ReferenceVector, b: ReferenceVector): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: ReferenceVector, b: ReferenceVector): ReferenceVector => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const normalize = (a: ReferenceVector): ReferenceVector => scale(a, 1 / Math.hypot(...a));
const clamp = (value: number, min: number, max: number): number => Math.max(min, Math.min(max, value));
const wrap = (angle: number): number => angle - Math.floor((angle + Math.PI) / (Math.PI * 2)) * (Math.PI * 2);

const cameraBasis = (camera: ReferenceCamera): { forward: ReferenceVector; right: ReferenceVector; up: ReferenceVector } => {
  const forward = normalize(subtract(camera.target, camera.eye));
  const right = normalize(cross(forward, [0, 1, 0]));

  return { forward, right, up: cross(right, forward) };
};

export const referenceCameraPosition = (camera: ReferenceCamera, u: number, v: number, depth: number): ReferenceVector => {
  const { forward, right, up } = cameraBasis(camera);
  const halfHeight = camera.projection === 'perspective' ? Math.tan(camera.fovY * 0.5) * depth : camera.orthoHeight * 0.5;

  return add(
    add(camera.eye, scale(forward, depth)),
    add(scale(right, (u * 2 - 1) * halfHeight * camera.aspect), scale(up, (1 - v * 2) * halfHeight)),
  );
};

export const referenceProject = (camera: ReferenceCamera, position: ReferenceVector): readonly [number, number, number] => {
  const { forward, right, up } = cameraBasis(camera);
  const delta = subtract(position, camera.eye);
  const depth = dot(delta, forward);
  const halfHeight = camera.projection === 'perspective' ? Math.tan(camera.fovY * 0.5) * depth : camera.orthoHeight * 0.5;

  return [0.5 + dot(delta, right) / (2 * halfHeight * camera.aspect), 0.5 - dot(delta, up) / (2 * halfHeight), depth];
};

export const referenceQuad = (
  center: ReferenceVector,
  halfU: ReferenceVector,
  halfV: ReferenceVector,
  radiance: ReferenceVector = [0, 0, 0],
): readonly ReferenceSurface[] => {
  const a = subtract(subtract(center, halfU), halfV);
  const b = add(subtract(center, halfV), halfU);
  const c = add(add(center, halfU), halfV);
  const d = add(subtract(center, halfU), halfV);
  const normal = normalize(cross(halfU, halfV));

  return [
    { a, b, c, normal, radiance },
    { a, b: c, c: d, normal, radiance },
  ];
};

export const referenceTrace = (
  surfaces: readonly ReferenceSurface[],
  origin: ReferenceVector,
  direction: ReferenceVector,
  maxDistance = Infinity,
): ReferenceHit | null => {
  let nearest = maxDistance;
  let selected: ReferenceSurface | null = null;

  for (const surface of surfaces) {
    const edge1 = subtract(surface.b, surface.a);
    const edge2 = subtract(surface.c, surface.a);
    const determinantVector = cross(direction, edge2);
    const determinant = dot(edge1, determinantVector);

    if (Math.abs(determinant) < 1e-12) {
      continue;
    }

    const originDelta = subtract(origin, surface.a);
    const u = dot(originDelta, determinantVector) / determinant;

    if (u < 0 || u > 1) {
      continue;
    }

    const q = cross(originDelta, edge1);
    const v = dot(direction, q) / determinant;

    if (v < 0 || u + v > 1) {
      continue;
    }

    const distance = dot(edge2, q) / determinant;

    if (distance > 1e-7 && distance < nearest) {
      nearest = distance;
      selected = surface;
    }
  }

  if (selected === null) {
    return null;
  }

  return {
    distance: nearest,
    position: add(origin, scale(direction, nearest)),
    normal: selected.normal,
    radiance: dot(selected.normal, direction) < 0 ? selected.radiance : [0, 0, 0],
  };
};

const radicalInverse = (value: number): number => {
  let result = 0;
  let weight = 0.5;

  while (value > 0) {
    result += (value % 2) * weight;
    value = Math.floor(value / 2);
    weight *= 0.5;
  }

  return result;
};

export const referenceDiffuse = (
  surfaces: readonly ReferenceSurface[],
  position: ReferenceVector,
  normal: ReferenceVector,
  samples = 32768,
  radius = Infinity,
  environment: ReferenceVector = [0, 0, 0],
): ReferenceEstimate => {
  const n = normalize(normal);
  const tangent = normalize(cross(Math.abs(n[2]) < 0.9 ? [0, 0, 1] : [0, 1, 0], n));
  const bitangent = cross(n, tangent);
  const origin = add(position, scale(n, 1e-6));
  const result = [0, 0, 0];
  let misses = 0;

  for (let index = 0; index < samples; index++) {
    const distanceSquared = (index + 0.5) / samples;
    const angle = radicalInverse(index) * Math.PI * 2;
    const direction = add(
      add(scale(tangent, Math.sqrt(distanceSquared) * Math.cos(angle)), scale(bitangent, Math.sqrt(distanceSquared) * Math.sin(angle))),
      scale(n, Math.sqrt(1 - distanceSquared)),
    );
    const hit = referenceTrace(surfaces, origin, direction, radius);
    const incident = hit?.radiance ?? environment;

    if (hit === null) {
      misses++;
    }

    for (let channel = 0; channel < 3; channel++) {
      result[channel] += incident[channel];
    }
  }

  return { incoming: [result[0] / samples, result[1] / samples, result[2] / samples], visibility: misses / samples, samples };
};

/** Closed-form differential Lambertian view factor to a centered parallel rectangle. */
export const referenceRectangleFactor = (halfWidth: number, halfHeight: number, distance: number): number => {
  const widthDenominator = Math.hypot(halfWidth, distance);
  const heightDenominator = Math.hypot(halfHeight, distance);

  return (
    (2 / Math.PI) *
    ((halfWidth / widthDenominator) * Math.atan(halfHeight / widthDenominator) +
      (halfHeight / heightDenominator) * Math.atan(halfWidth / heightDenominator))
  );
};

export const referenceCapture = (scene: ReferenceScene, width: number, height: number): ReferenceSnapshot => {
  const depth = new Float64Array(width * height);
  const normals = new Float64Array(width * height * 3);
  const radiance = new Float64Array(width * height * 3);
  const { forward } = cameraBasis(scene.camera);

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const u = (x + 0.5) / width;
      const v = (y + 0.5) / height;
      const origin = scene.camera.projection === 'perspective' ? scene.camera.eye : referenceCameraPosition(scene.camera, u, v, 0);
      const direction = normalize(subtract(referenceCameraPosition(scene.camera, u, v, 1), origin));
      const hit = referenceTrace(scene.surfaces, origin, direction);

      if (hit === null) {
        continue;
      }

      const offset = y * width + x;
      depth[offset] = dot(subtract(hit.position, scene.camera.eye), forward);
      normals.set(hit.normal, offset * 3);
      radiance.set(hit.radiance, offset * 3);
    }
  }

  return { width, height, camera: scene.camera, depth, normals, radiance };
};

const snapshotSample = (snapshot: ReferenceSnapshot, u: number, v: number): ReferenceHit | null => {
  if (u < 0 || u >= 1 || v < 0 || v >= 1) {
    return null;
  }

  const x = Math.floor(u * snapshot.width);
  const y = Math.floor(v * snapshot.height);
  const offset = y * snapshot.width + x;
  const depth = snapshot.depth[offset];

  if (depth <= 0) {
    return null;
  }

  const base = offset * 3;

  return {
    distance: depth,
    position: referenceCameraPosition(snapshot.camera, (x + 0.5) / snapshot.width, (y + 0.5) / snapshot.height, depth),
    normal: [snapshot.normals[base], snapshot.normals[base + 1], snapshot.normals[base + 2]],
    radiance: [snapshot.radiance[base], snapshot.radiance[base + 1], snapshot.radiance[base + 2]],
  };
};

export const referencePixel = (snapshot: ReferenceSnapshot, x: number, y: number): ReferenceHit | null =>
  snapshotSample(snapshot, (x + 0.5) / snapshot.width, (y + 0.5) / snapshot.height);

/** Numerical quadrature, intentionally independent of the shader's antiderivative. */
export const referenceAngularMeasure = (normalAngle: number, low: number, high: number, samples = 256): number => {
  const step = (high - low) / samples;
  let result = 0;

  for (let index = 0; index < samples; index++) {
    const theta = low + (index + 0.5) * step;
    result += Math.max(Math.cos(theta - normalAngle), 0) * Math.abs(Math.sin(theta)) * step;
  }

  return result;
};

/**
 * Production angular decomposition (azimuth-uniform slices around the view direction, 32 projected solid-angle
 * sectors) with sector occupancy taken from exact geometry. Isolates integration, normalization, clamping and
 * one-sided emission from screen-space sampling.
 */
export const referenceSliceIntegral = (
  surfaces: readonly ReferenceSurface[],
  position: ReferenceVector,
  normal: ReferenceVector,
  eye: ReferenceVector,
  slices: number,
): ReferenceVector => {
  const n = normalize(normal);
  const view = normalize(subtract(eye, position));
  const sliceX = normalize(cross(Math.abs(view[1]) < 0.99 ? [0, 1, 0] : [1, 0, 0], view));
  const sliceY = cross(view, sliceX);
  const origin = add(position, scale(n, 1e-6));
  const sectorWidth = Math.PI / 32;
  const result = [0, 0, 0];
  let total = 0;

  for (let slice = 0; slice < slices; slice++) {
    const phi = ((slice + 0.5) * Math.PI) / slices;
    const tangent = add(scale(sliceX, Math.cos(phi)), scale(sliceY, Math.sin(phi)));
    const normalAngle = Math.atan2(dot(n, tangent), dot(n, view));
    const projectedLength = Math.hypot(dot(n, tangent), dot(n, view));

    for (let sector = 0; sector < 32; sector++) {
      const low = normalAngle - Math.PI / 2 + sector * sectorWidth;
      const weight = projectedLength * referenceAngularMeasure(normalAngle, low, low + sectorWidth, 64);
      const theta = low + sectorWidth / 2;
      const hit = referenceTrace(surfaces, origin, add(scale(view, Math.cos(theta)), scale(tangent, Math.sin(theta))));
      total += weight;

      for (let channel = 0; channel < 3 && hit !== null; channel++) {
        result[channel] += hit.radiance[channel] * weight;
      }
    }
  }

  return [result[0] / total, result[1] / total, result[2] / total];
};

/** CPU model of the production estimator, not a GPU timing or independent transport reference. */
export const referenceRayMarchModel = (
  snapshot: ReferenceSnapshot,
  x: number,
  y: number,
  quality: ReferenceQuality,
  intersection: 'initial-depth-window' | 'depth-crossing' | 'local-plane' = 'local-plane',
): ReferenceEstimate => {
  const receiver = referencePixel(snapshot, x, y);

  if (receiver === null) {
    return { incoming: [0, 0, 0], visibility: 1, samples: 0 };
  }

  const n = normalize(receiver.normal);
  const tangent = normalize(cross(Math.abs(n[1]) < 0.95 ? [0, 1, 0] : [1, 0, 0], n));
  const bitangent = cross(n, tangent);
  const origin = add(receiver.position, scale(n, Math.max(0.002, quality.thickness * 0.05)));
  const { forward } = cameraBasis(snapshot.camera);
  const result = [0, 0, 0];
  let blocked = 0;
  let samples = 0;
  const crossingRefinement = intersection === 'depth-crossing';

  for (let ray = 0; ray < quality.rays; ray++) {
    const r2 = (ray + 0.5) / quality.rays;
    const angle = ray * 2.399963229728653;
    const direction = add(
      add(scale(tangent, Math.sqrt(r2) * Math.cos(angle)), scale(bitangent, Math.sqrt(r2) * Math.sin(angle))),
      scale(n, Math.sqrt(1 - r2)),
    );
    let previousDistance = 0;

    for (let step = 0; step < quality.steps; step++) {
      const currentDistance = (quality.radius * (step + 1)) / quality.steps;
      const samplePosition = add(origin, scale(direction, currentDistance));
      const [u, v, depth] = referenceProject(snapshot.camera, samplePosition);

      if (depth <= 0 || u < 0 || u >= 1 || v < 0 || v >= 1) {
        break;
      }

      let hit = snapshotSample(snapshot, u, v);
      samples++;

      if (hit === null) {
        previousDistance = currentDistance;

        continue;
      }

      if (intersection === 'local-plane') {
        const denominator = dot(hit.normal, direction);
        const distanceOnPlane = dot(subtract(hit.position, origin), hit.normal) / denominator;

        if (
          Math.abs(denominator) > 1e-5 &&
          distanceOnPlane >= previousDistance &&
          distanceOnPlane <= currentDistance + quality.radius / quality.steps &&
          distanceOnPlane > Math.max(0.002, quality.thickness * 0.05) &&
          distanceOnPlane <= quality.radius
        ) {
          const candidate = add(origin, scale(direction, distanceOnPlane));
          const [candidateU, candidateV, candidateDepth] = referenceProject(snapshot.camera, candidate);
          const validated = snapshotSample(snapshot, candidateU, candidateV);
          samples++;

          if (
            candidateDepth > 0 &&
            validated !== null &&
            dot(validated.normal, hit.normal) > 0.95 &&
            Math.abs(dot(subtract(candidate, validated.position), validated.normal)) <= quality.thickness &&
            dot(subtract(validated.position, receiver.position), n) >= -quality.thickness
          ) {
            blocked++;

            if (dot(validated.normal, direction) < 0) {
              for (let channel = 0; channel < 3; channel++) {
                result[channel] += validated.radiance[channel];
              }
            }

            break;
          }
        }

        previousDistance = currentDistance;

        continue;
      }

      let gap = depth - hit.distance;
      const stepDepth = (quality.radius / quality.steps) * Math.abs(dot(direction, forward));

      if (gap < 0 || (!crossingRefinement && gap > quality.thickness + stepDepth)) {
        previousDistance = currentDistance;

        continue;
      }

      if (crossingRefinement) {
        let low = previousDistance;
        let high = currentDistance;

        for (let refinement = 0; refinement < 8; refinement++) {
          const middle = (low + high) * 0.5;
          const candidate = add(origin, scale(direction, middle));
          const [candidateU, candidateV, candidateDepth] = referenceProject(snapshot.camera, candidate);
          const candidateSurface = snapshotSample(snapshot, candidateU, candidateV);
          samples++;

          if (candidateSurface !== null && candidateDepth >= candidateSurface.distance) {
            high = middle;
            hit = candidateSurface;
          } else {
            low = middle;
          }
        }

        gap = referenceProject(snapshot.camera, add(origin, scale(direction, high)))[2] - hit.distance;
      }

      const delta = subtract(hit.position, receiver.position);

      if (dot(delta, n) < -quality.thickness) {
        if (crossingRefinement) {
          break;
        }

        previousDistance = currentDistance;

        continue;
      }

      if (!crossingRefinement && dot(delta, delta) > quality.radius * quality.radius) {
        previousDistance = currentDistance;

        continue;
      }

      blocked++;

      if (
        dot(hit.normal, direction) < 0 &&
        (!crossingRefinement || (gap <= quality.thickness && dot(delta, delta) <= quality.radius * quality.radius))
      ) {
        for (let channel = 0; channel < 3; channel++) {
          result[channel] += hit.radiance[channel];
        }
      }

      break;
    }
  }

  return {
    incoming: [result[0] / quality.rays, result[1] / quality.rays, result[2] / quality.rays],
    visibility: 1 - blocked / quality.rays,
    samples,
  };
};

/** Projected-line traversal model; camera clipping uses independent analytical planes. */
export const referenceProjectedRayModel = (
  snapshot: ReferenceSnapshot,
  x: number,
  y: number,
  quality: ReferenceQuality,
): ReferenceEstimate => {
  const receiver = referencePixel(snapshot, x, y);

  if (receiver === null) {
    return { incoming: [0, 0, 0], visibility: 1, samples: 0 };
  }

  const n = normalize(receiver.normal);
  const tangent = normalize(cross(Math.abs(n[1]) < 0.95 ? [0, 1, 0] : [1, 0, 0], n));
  const bitangent = cross(n, tangent);
  const bias = Math.max(0.002, quality.thickness * 0.05);
  const origin = add(receiver.position, scale(n, bias));
  const basis = cameraBasis(snapshot.camera);
  const perspective = snapshot.camera.projection === 'perspective';
  const halfHeight = perspective ? Math.tan(snapshot.camera.fovY * 0.5) : snapshot.camera.orthoHeight * 0.5;

  const planes = (position: ReferenceVector): readonly number[] => {
    const delta = subtract(position, snapshot.camera.eye);
    const depth = dot(delta, basis.forward);
    const w = perspective ? depth : 1;
    const horizontal = dot(delta, basis.right) / (halfHeight * snapshot.camera.aspect);
    const vertical = dot(delta, basis.up) / halfHeight;

    return [
      w + horizontal,
      w - horizontal,
      w + vertical,
      w - vertical,
      depth - (snapshot.camera.near ?? 0.1),
      (snapshot.camera.far ?? 1000) - depth,
    ];
  };

  const originPlanes = planes(origin);
  const [startU, startV, startDepth] = referenceProject(snapshot.camera, origin);
  const startW = perspective ? startDepth : 1;
  const result = [0, 0, 0];
  let blocked = 0;
  let samples = 0;

  for (let ray = 0; ray < quality.rays; ray++) {
    const r2 = (ray + 0.5) / quality.rays;
    const angle = ray * 2.399963229728653;
    const direction = add(
      add(scale(tangent, Math.sqrt(r2) * Math.cos(angle)), scale(bitangent, Math.sqrt(r2) * Math.sin(angle))),
      scale(n, Math.sqrt(1 - r2)),
    );
    const endPlanes = planes(add(origin, scale(direction, quality.radius)));
    let endFraction = 1;

    for (let plane = 0; plane < originPlanes.length; plane++) {
      if (endPlanes[plane] < 0) {
        const start = Math.max(originPlanes[plane], 0);
        endFraction = Math.min(endFraction, start / (start - endPlanes[plane]));
      }
    }

    if (endFraction <= 0) {
      continue;
    }

    const endDistance = quality.radius * endFraction * 0.99999;
    const [endU, endV, endDepth] = referenceProject(snapshot.camera, add(origin, scale(direction, endDistance)));
    const endW = perspective ? endDepth : 1;
    const span = Math.max(Math.abs((endU - startU) * snapshot.width), Math.abs((endV - startV) * snapshot.height));
    const count = Math.max(1, Math.min(Math.ceil(span), quality.steps));
    const distanceAt = (fraction: number): number => (endDistance * fraction) / endW / ((1 - fraction) / startW + fraction / endW);
    let previousDistance = 0;

    for (let step = 1; step <= count; step++) {
      const fraction = step / count;
      const distance = distanceAt(fraction);
      const nextDistance = distanceAt(Math.min((step + 1) / count, 1));
      const hit = snapshotSample(snapshot, startU + (endU - startU) * fraction, startV + (endV - startV) * fraction);
      samples++;

      if (hit !== null) {
        const denominator = dot(hit.normal, direction);
        const root = dot(subtract(hit.position, origin), hit.normal) / denominator;

        if (Math.abs(denominator) > 1e-5 && root >= previousDistance && root <= nextDistance && root > bias && root <= quality.radius) {
          const candidate = add(origin, scale(direction, root));
          const [u, v, depth] = referenceProject(snapshot.camera, candidate);
          const validated = snapshotSample(snapshot, u, v);
          samples++;

          if (
            depth > 0 &&
            validated !== null &&
            dot(validated.normal, hit.normal) > 0.95 &&
            Math.abs(dot(subtract(candidate, validated.position), validated.normal)) <= quality.thickness
          ) {
            blocked++;

            if (dot(validated.normal, direction) < 0) {
              for (let channel = 0; channel < 3; channel++) {
                result[channel] += validated.radiance[channel];
              }
            }

            break;
          }
        }
      }

      previousDistance = distance;
    }
  }

  return {
    incoming: [result[0] / quality.rays, result[1] / quality.rays, result[2] / quality.rays],
    visibility: 1 - blocked / quality.rays,
    samples,
  };
};

/**
 * Boolean sectors and numerical angular integration avoid the production bit operations and closed form.
 * Mirrors the production traversal: one texel per step along the projected slice (capped by `steps`),
 * sample positions reconstructed on the exact slice line from the texel's depth, a finite-thickness
 * interval for every sample, and a continuous interval between consecutive samples of one surface.
 */
export const referenceBitmaskModel = (snapshot: ReferenceSnapshot, x: number, y: number, quality: ReferenceQuality): ReferenceEstimate => {
  const receiver = referencePixel(snapshot, x, y);

  if (receiver === null) {
    return { incoming: [0, 0, 0], visibility: 1, samples: 0 };
  }

  const u = (x + 0.5) / snapshot.width;
  const v = (y + 0.5) / snapshot.height;
  const n = normalize(receiver.normal);
  const view = normalize(subtract(referenceCameraPosition(snapshot.camera, u, v, receiver.distance * 0.5), receiver.position));
  const sectorWidth = Math.PI / 32;
  const { forward, right, up } = cameraBasis(snapshot.camera);
  const result = [0, 0, 0];
  let occupiedWeight = 0;
  let totalWeight = 0;
  let samples = 0;

  // Slices are uniform in azimuth around the view direction, as the projected solid-angle decomposition requires.
  const screenX = subtract(referenceCameraPosition(snapshot.camera, u + 1 / snapshot.width, v, receiver.distance), receiver.position);
  const sliceX = normalize(subtract(screenX, scale(view, dot(screenX, view))));
  const sliceY = cross(view, sliceX);

  for (let slice = 0; slice < quality.slices; slice++) {
    const phi = ((slice + 0.5) * Math.PI) / quality.slices;
    const tangent = add(scale(sliceX, Math.cos(phi)), scale(sliceY, Math.sin(phi)));
    const normalAngle = Math.atan2(dot(n, tangent), dot(n, view));
    const projectedLength = Math.hypot(dot(n, tangent), dot(n, view));

    if (projectedLength < 1e-6) {
      continue;
    }

    const weights = Array.from({ length: 32 }, (_, sector) => {
      const low = normalAngle - Math.PI / 2 + sector * sectorWidth;

      return projectedLength * referenceAngularMeasure(normalAngle, low, low + sectorWidth, 32);
    });
    totalWeight += weights.reduce((sum, weight) => sum + weight, 0);
    const occupied = Array.from({ length: 32 }, () => false);
    // First-order projection of the tangent, as the shaders compute the slice reach.
    const cameraDelta = subtract(receiver.position, snapshot.camera.eye);
    const depth = dot(cameraDelta, forward);
    const halfHeight =
      snapshot.camera.projection === 'perspective' ? Math.tan(snapshot.camera.fovY * 0.5) * depth : snapshot.camera.orthoHeight * 0.5;
    const correction = snapshot.camera.projection === 'perspective' ? dot(tangent, forward) / depth : 0;
    const tipU =
      u + (0.5 * quality.radius * (dot(tangent, right) - dot(cameraDelta, right) * correction)) / (halfHeight * snapshot.camera.aspect);
    const tipV = v - (0.5 * quality.radius * (dot(tangent, up) - dot(cameraDelta, up) * correction)) / halfHeight;
    const span = Math.hypot((tipU - u) * snapshot.width, (tipV - v) * snapshot.height);
    const count = Math.max(1, Math.min(Math.ceil(span), quality.steps));

    const occupy = (first: number, second: number, radiance: ReferenceVector | null): void => {
      let low = Math.min(first, second);
      let high = Math.max(first, second);

      if (low > Math.PI / 2) {
        low -= Math.PI * 2;
        high -= Math.PI * 2;
      }

      if (high < -Math.PI / 2) {
        low += Math.PI * 2;
        high += Math.PI * 2;
      }

      low = clamp(low, -Math.PI / 2, Math.PI / 2);
      high = clamp(high, -Math.PI / 2, Math.PI / 2);

      for (let sector = 0; sector < 32; sector++) {
        const angle = -Math.PI / 2 + (sector + 0.5) * sectorWidth;

        if (occupied[sector] || angle < low || angle >= high) {
          continue;
        }

        occupied[sector] = true;
        occupiedWeight += weights[sector];

        if (radiance !== null) {
          for (let channel = 0; channel < 3; channel++) {
            result[channel] += radiance[channel] * weights[sector];
          }
        }
      }
    };

    for (const side of [1, -1]) {
      let previous: { position: ReferenceVector; normal: ReferenceVector; angle: number } | null = null;

      for (let step = 1; step <= count; step++) {
        const fraction = (step / count) * side;
        const sampleU = u + (tipU - u) * fraction;
        const sampleV = v + (tipV - v) * fraction;

        if (sampleU < 0 || sampleU >= 1 || sampleV < 0 || sampleV >= 1) {
          break;
        }

        const hit = snapshotSample(snapshot, sampleU, sampleV);
        samples++;

        if (hit === null) {
          previous = null;
          continue;
        }

        // Reconstruct on the exact slice line: a texel-center position lies off the slice plane.
        const position = referenceCameraPosition(snapshot.camera, sampleU, sampleV, hit.distance);
        const delta = subtract(position, receiver.position);
        const distanceSquared = dot(delta, delta);

        if (distanceSquared < 1e-8 || distanceSquared > quality.radius * quality.radius) {
          previous = null;
          continue;
        }

        const back = subtract(delta, scale(view, quality.thickness));

        if (dot(back, back) < 1e-10) {
          previous = null;
          continue;
        }

        const frontAngle = Math.atan2(dot(delta, tangent), dot(delta, view));
        const backAngle = Math.atan2(dot(back, tangent), dot(back, view));
        const first = wrap(frontAngle - normalAngle);
        const radiance = dot(hit.normal, delta) < 0 ? hit.radiance : null;

        if (
          previous !== null &&
          dot(previous.normal, hit.normal) > 0.95 &&
          Math.abs(dot(subtract(position, previous.position), previous.normal)) <= quality.thickness
        ) {
          occupy(previous.angle, previous.angle + wrap(first - previous.angle), radiance);
        }

        occupy(first, first + wrap(backAngle - frontAngle), radiance);
        previous = { position, normal: hit.normal, angle: first };
      }
    }
  }

  const denominator = Math.max(totalWeight, 1e-6);

  return {
    incoming: [result[0] / denominator, result[1] / denominator, result[2] / denominator],
    visibility: clamp(1 - occupiedWeight / denominator, 0, 1),
    samples,
  };
};

export const createLightingReferenceScenes = (): readonly ReferenceScene[] => {
  const camera: ReferenceCamera = {
    eye: [0, 1.4, 5],
    target: [0, 0.8, 0],
    projection: 'perspective',
    fovY: Math.PI / 3,
    orthoHeight: 5,
    aspect: 1.5,
  };
  const floor = referenceQuad([0, 0, 0], [3, 0, 0], [0, 0, -3]);
  const areaLight = referenceQuad([0, 2, 0], [1, 0, 0], [0, 0, 1], [4, 1, 0.25]);
  const probes = [
    { name: 'center', position: [0, 0, 0] as const },
    { name: 'left', position: [-0.8, 0, 0] as const },
    { name: 'right', position: [0.8, 0, 0] as const },
  ];
  const blocker = referenceQuad([0, 1, 0], [1.4, 0, 0], [0, 0, 1.4]);
  const thinWall = referenceQuad([0, 0.65, 0], [0, 0.65, 0], [0, 0, 1.2]);

  return [
    { name: 'parallel-area-emitter', surfaces: [...floor, ...areaLight], camera, probes, limitation: null },
    {
      name: 'colored-interior',
      surfaces: [
        ...floor,
        ...referenceQuad([-2.2, 1.5, 0], [0, 1.5, 0], [0, 0, 3], [1.8, 0.04, 0.02]),
        ...referenceQuad([2.2, 1.5, 0], [0, 0, 3], [0, 1.5, 0], [0.02, 0.12, 1.4]),
        ...referenceQuad([0, 1.5, -3], [2.2, 0, 0], [0, 1.5, 0], [0.08, 0.08, 0.08]),
      ],
      camera,
      probes,
      limitation: 'The first depth layer omits surfaces behind visible geometry.',
    },
    {
      name: 'thin-wall',
      surfaces: [...floor, ...referenceQuad([1, 1.6, 0], [0.7, 0, 0], [0, 0, 0.9], [4, 1, 0.25]), ...thinWall],
      camera,
      probes,
      limitation: 'A zero-thickness geometric wall is compared with the explicitly configured depth-slab approximation.',
    },
    {
      name: 'occluder-closed',
      surfaces: [...floor, ...areaLight, ...blocker],
      camera,
      probes,
      limitation: 'The reference sees real geometric blocking, independent of which surface the camera sees.',
    },
    {
      name: 'occluder-open',
      surfaces: [...floor, ...areaLight, ...referenceQuad([2.8, 1, 0], [1.4, 0, 0], [0, 0, 1.4])],
      camera,
      probes,
      limitation: 'The blocker changes position without temporal history.',
    },
    {
      name: 'offscreen-emitter',
      surfaces: [...floor, ...referenceQuad([3, 1.2, 0], [0, 0, 1], [0, 0.9, 0], [4, 1, 0.25])],
      camera: { ...camera, fovY: Math.PI / 6 },
      probes: [probes[0]],
      limitation: 'The emitter lies outside the captured image. Screen-space GI is expected to omit it.',
    },
  ];
};
