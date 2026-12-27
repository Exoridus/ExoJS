import { ceiling, type LinkStats, type NetworkStats, profiles, type Sample, type Trace } from './protocol.ts';

const valid: (condition: unknown) => asserts condition = condition => {
  if (!condition) {
    throw new TypeError('Invalid ExoJS trace');
  }
};

const number = (value: unknown) => {
  valid(typeof value === 'number' && Number.isFinite(value) && Math.abs(value) < 1e15);

  return value;
};

const label = (value: unknown) => {
  valid(typeof value === 'string' && value.length <= 48);

  return value;
};

const list = (value: unknown, limit: number, size: number) => {
  valid(Array.isArray(value) && value.length <= limit);

  for (const row of value) {
    valid(Array.isArray(row) && row.length === size);
  }
};

const numbers = (value: unknown, size: number) => {
  valid(Array.isArray(value) && value.length === size);
  value.forEach(number);
};

const link = (p: LinkStats) => {
  [p.id, p.tick, p.ack, p.input, p.pending, p.replay, p.queued, p.bytes, p.retries, p.stalls, p.corrections].forEach(number);

  if (p.rtt !== null) {
    number(p.rtt);
  }

  if (p.last !== null) {
    numbers(p.last, 5);
  }
};

const network = (n: NetworkStats) => {
  valid(
    typeof n.profile === 'string' &&
      Object.hasOwn(profiles, n.profile) &&
      ['predict', 'snap', 'interpolate'].includes(n.mode) &&
      typeof n.connected === 'boolean',
  );
  number(n.seed);
  numbers(n.probes, 3);
  valid(Array.isArray(n.peers) && n.peers.length <= 2);
  n.peers.forEach(link);
};

/** Treat the inspected page as untrusted. No calls, URLs or markup cross this boundary. */
export const decode = (raw: unknown): Trace => {
  valid(typeof raw === 'string' && raw.length <= 600000);
  const trace = JSON.parse(raw) as Trace;
  const s = trace.sample;
  valid(
    (s.backend === 'webgl2' || s.backend === 'webgpu') &&
      typeof s.capture === 'boolean' &&
      typeof s.visible === 'boolean' &&
      typeof s.picking === 'boolean',
  );
  [s.frame, s.elapsed, s.cpu, s.memory, s.spatial, s.uploads, s.selected, s.overhead].forEach(number);

  for (const value of [s.gpu, s.gpuFrame, s.encoder]) {
    if (value !== null) {
      number(value);
    }
  }

  valid(s.scope === null || s.scope === 'gl-stream' || s.scope === 'render-passes');
  numbers(s.position, 3);
  list(s.passes, 16, 7);
  list(s.targets, 16, 4);

  for (const [name, ...rest] of s.passes) {
    label(name);
    rest.forEach(number);
  }

  for (const [name, w, h, on] of s.targets) {
    label(name);
    number(w);
    number(h);
    valid(typeof on === 'boolean');
  }

  if (s.network !== null) {
    network(s.network);
  }

  if (trace.tree !== undefined) {
    list(trace.tree, ceiling, 7);
    list(trace.resources, ceiling, 3);
    const seen = new Set([0]);

    for (const [id, parent, name, ...rest] of trace.tree) {
      valid(Number.isSafeInteger(id) && id > 0 && id < 1e8 && !seen.has(id) && seen.has(parent));
      seen.add(id);
      label(name);
      rest.forEach(number);
    }

    for (const [id, name, size] of trace.resources!) {
      number(id);
      label(name);
      number(size);
    }

    valid(seen.has(s.selected) && s.selected > 0 && typeof trace.truncated === 'boolean');
  }

  return trace;
};

// Only allowlisted measurements leave the panel. Discard page labels, extra fields and object data.
export const evidence = (s: Sample) => {
  const n = s.network;

  return {
    version: 1,
    backend: s.backend,
    frame: s.frame,
    selected: s.selected,
    cpuMs: s.cpu,
    intervalMs: s.elapsed,
    gpuMs: s.gpu,
    gpuSource: s.gpuFrame,
    scope: s.scope,
    estimatedBytes: s.memory,
    spatialBytes: s.spatial,
    uploadBytes: s.uploads,
    encoderPasses: s.encoder,
    passes: s.passes.map(([, cpuMs, draws, opaque, shadow, transparent, uploadBytes], index) => ({
      index,
      cpuMs,
      draws,
      opaque,
      shadow,
      transparent,
      uploadBytes,
    })),
    targets: s.targets.map(([, w, h, active]) => [w, h, active]),
    network: n && {
      profile: n.profile,
      seed: n.seed,
      mode: n.mode,
      connected: n.connected,
      probes: n.probes,
      peers: n.peers.map(p => ({
        tick: p.tick,
        ack: p.ack,
        input: p.input,
        pending: p.pending,
        replayed: p.replay,
        rtt: p.rtt,
        queued: p.queued,
        bytes: p.bytes,
        retries: p.retries,
        stalls: p.stalls,
        corrections: p.corrections,
        last: p.last,
      })),
    },
  };
};
