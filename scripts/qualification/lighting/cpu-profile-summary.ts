/** Attribute a V8 .cpuprofile from the lighting runner to original sources through the bundle's source map. */
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';

interface CallFrame {
  readonly functionName: string;
  readonly url: string;
  readonly lineNumber: number;
  readonly columnNumber: number;
}
interface ProfileNode {
  readonly id: number;
  readonly callFrame: CallFrame;
}
interface Profile {
  readonly nodes: readonly ProfileNode[];
  readonly samples: readonly number[];
  readonly timeDeltas: readonly number[];
}
interface SourceMap {
  readonly sources: readonly string[];
  readonly names: readonly string[];
  readonly mappings: string;
}
type Segment = readonly [column: number, source: number, line: number, name: number];

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { map: { type: 'string' }, top: { type: 'string', default: '40' }, filter: { type: 'string' } },
});
const profilePath = positionals[0];

if (profilePath === undefined) {
  console.log(
    'node --import tsx scripts/qualification/lighting/cpu-profile-summary.ts <cell.cpuprofile> [--map <bundle.js.map>] [--top 40] [--filter <source substring>]',
  );
  process.exit(1);
}

const base64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/** Decodes source map v3 mappings into per-generated-line segments sorted by column. */
const decode = (map: SourceMap): Segment[][] => {
  const lines: Segment[][] = [];
  let source = 0;
  let line = 0;
  let name = 0;

  for (const text of map.mappings.split(';')) {
    const segments: Segment[] = [];
    let column = 0;

    for (const part of text.split(',')) {
      if (part === '') {
        continue;
      }

      const fields: number[] = [];
      let value = 0;
      let shift = 0;

      for (const char of part) {
        const digit = base64.indexOf(char);
        value += (digit & 31) << shift;

        if ((digit & 32) === 0) {
          fields.push(value & 1 ? -(value >>> 1) : value >>> 1);
          value = 0;
          shift = 0;
        } else {
          shift += 5;
        }
      }

      column += fields[0] ?? 0;

      if (fields.length >= 4) {
        source += fields[1]!;
        line += fields[2]!;
        name += fields[4] ?? 0;
        segments.push([column, source, line, fields.length >= 5 ? name : -1]);
      }
    }

    lines.push(segments);
  }

  return lines;
};

const profile = JSON.parse(readFileSync(profilePath, 'utf8')) as Profile;
const map = values.map === undefined ? null : (JSON.parse(readFileSync(values.map, 'utf8')) as SourceMap);
const lines = map === null ? null : decode(map);
const self = new Map<number, number>();

for (let index = 0; index < profile.samples.length; index++) {
  const id = profile.samples[index]!;
  self.set(id, (self.get(id) ?? 0) + (profile.timeDeltas[index] ?? 0));
}

const locate = (frame: CallFrame): { source: string; label: string } => {
  if (lines === null || map === null || !frame.url.endsWith('.js') || frame.lineNumber < 0) {
    return { source: frame.url === '' ? '(native)' : frame.url, label: frame.functionName || '(anonymous)' };
  }

  const segments = lines[frame.lineNumber] ?? [];
  let found: Segment | undefined;

  for (const segment of segments) {
    if (segment[0] > frame.columnNumber) {
      break;
    }

    found = segment;
  }

  if (found === undefined) {
    return { source: frame.url, label: frame.functionName || '(anonymous)' };
  }

  const source = (map.sources[found[1]] ?? '?').replace(/^.*?\/(src|packages|scripts|examples)\//, '$1/');

  return { source, label: `${found[3] >= 0 ? map.names[found[3]] : frame.functionName || '(anonymous)'} ${source}:${found[2] + 1}` };
};

const byFunction = new Map<string, number>();
const bySource = new Map<string, number>();
let total = 0;
let idle = 0;

for (const node of profile.nodes) {
  const micros = self.get(node.id) ?? 0;

  if (micros === 0) {
    continue;
  }

  const { source, label } = locate(node.callFrame);
  total += micros;

  if (node.callFrame.functionName === '(idle)') {
    idle += micros;

    continue;
  }

  if (values.filter !== undefined && !source.includes(values.filter)) {
    continue;
  }

  byFunction.set(label, (byFunction.get(label) ?? 0) + micros);
  bySource.set(source, (bySource.get(source) ?? 0) + micros);
}

const top = Number(values.top);

const print = (title: string, entries: Map<string, number>): void => {
  console.log(`\n${title} (self time; ${(total / 1000).toFixed(1)} ms sampled, ${((total - idle) / 1000).toFixed(1)} ms busy; % of busy)`);

  for (const [key, micros] of [...entries].sort((left, right) => right[1] - left[1]).slice(0, top)) {
    console.log(
      `${(micros / 1000).toFixed(1).padStart(9)} ms ${((micros / Math.max(1, total - idle)) * 100).toFixed(1).padStart(5)}%  ${key}`,
    );
  }
};

print('By source file', bySource);
print('By function', byFunction);
