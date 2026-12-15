import type { CdpProfile } from '../rendering/types';

export const CPU_SAMPLE_INTERVAL_US = 250;

type BaseNode = CdpProfile['nodes'][number];
export type CpuSampleNode = BaseNode & {
  readonly children?: readonly number[];
  readonly callFrame: BaseNode['callFrame'] & { readonly columnNumber?: number };
};
export type SpatialCpuProfile = CdpProfile & { readonly nodes: readonly CpuSampleNode[] };

export interface CpuProfileReceipt {
  readonly file: string;
  readonly sha256: string;
  readonly samplingInterval: number;
}

export const summarizeCpuProfile = (profile: SpatialCpuProfile, source: (node: CpuSampleNode) => string) => {
  const { samples, timeDeltas, nodes, startTime, endTime } = profile;

  if (!samples?.length || samples.length !== timeDeltas?.length || !Number.isFinite(endTime - startTime) || endTime <= startTime) {
    throw new Error('CPU profile has no aligned samples or invalid timing bounds.');
  }

  const byId = new Map(nodes.map(node => [node.id, node]));
  const parents = new Map<number, number>();

  for (const node of nodes) {
    for (const child of node.children ?? []) {
      if (!byId.has(child) || parents.has(child)) {
        throw new Error('CPU profile call tree is invalid.');
      }

      parents.set(child, node.id);
    }
  }

  if (byId.size !== nodes.length) {
    throw new Error('CPU profile contains duplicate nodes.');
  }

  let timestamp = 0;
  let latest = 0;
  let reorderedSamples = 0;
  const timeline = samples.map((id, index) => {
    const delta = timeDeltas[index]!;
    timestamp += delta;

    if (!byId.has(id) || !Number.isFinite(timestamp) || timestamp < 0 || timestamp < latest - CPU_SAMPLE_INTERVAL_US) {
      throw new Error('CPU profile contains an invalid sample.');
    }

    if (delta < 0) {
      reorderedSamples++;
    }

    latest = Math.max(latest, timestamp);

    return { id, timestamp };
  });

  if (reorderedSamples > 0) {
    // CDP can emit samples out of time order within one sampling interval.
    timeline.sort((a, b) => a.timestamp - b.timestamp);
  }

  const self = new Map<number, number>();
  let previous = 0;

  for (const entry of timeline) {
    self.set(entry.id, (self.get(entry.id) ?? 0) + entry.timestamp - previous);
    previous = entry.timestamp;
  }

  const inclusive = new Map<number, number>();
  let idleUs = 0;
  let gcUs = 0;
  let programUs = 0;
  let activeUs = 0;

  for (const [id, duration] of self) {
    const { functionName } = byId.get(id)!.callFrame;

    if (functionName === '(idle)') {
      idleUs += duration;
    } else if (functionName === '(program)') {
      programUs += duration;
    } else if (functionName === '(garbage collector)') {
      gcUs += duration;
    } else {
      activeUs += duration;
      let ancestor: number | undefined = id;
      const visited = new Set<number>();

      while (ancestor !== undefined) {
        if (visited.has(ancestor)) {
          throw new Error('CPU profile call tree contains a cycle.');
        }

        visited.add(ancestor);
        inclusive.set(ancestor, (inclusive.get(ancestor) ?? 0) + duration);
        ancestor = parents.get(ancestor);
      }
    }
  }

  const combined = new Map<string, { functionName: string; source: string; selfMs: number; inclusiveMs: number }>();

  for (const [id, sampled] of inclusive) {
    const node = byId.get(id)!;
    const { functionName } = node.callFrame;

    if (functionName === '(root)') {
      continue;
    }

    const filename = source(node);
    const key = `${functionName}@${filename}`;
    const existing = combined.get(key);

    if (existing) {
      existing.selfMs += (self.get(id) ?? 0) / 1000;
      existing.inclusiveMs += sampled / 1000;
    } else {
      combined.set(key, { functionName, source: filename, selfMs: (self.get(id) ?? 0) / 1000, inclusiveMs: sampled / 1000 });
    }
  }

  const rows = [...combined.values()];

  return {
    samples: samples.length,
    reorderedSamples,
    wallMs: (endTime - startTime) / 1000,
    sampledJsMs: activeUs / 1000,
    idleMs: idleUs / 1000,
    programMs: programUs / 1000,
    gcMs: gcUs / 1000,
    self: [...rows].sort((a, b) => b.selfMs - a.selfMs).slice(0, 25),
    inclusive: rows.sort((a, b) => b.inclusiveMs - a.inclusiveMs).slice(0, 25),
  };
};
