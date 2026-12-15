import { parseArgList, parseArgs, parsePositiveInt, unclaimedArgs } from '../shared/args';
import { parsePlatformDeclaration, parseRenderingBrowser } from '../shared/provenance';
import type { AcquisitionSettings } from './model';

export interface BenchmarkOptions {
  readonly settings: AcquisitionSettings;
  readonly out?: string;
  readonly resume?: string;
  readonly report?: string;
  readonly baseline?: string;
  readonly qualify?: string;
  readonly complete?: string;
  readonly worker?: string;
  readonly help: boolean;
  readonly list: boolean;
  readonly dryRun: boolean;
  readonly unlock: boolean;
}

const BOOLEAN_FLAGS = ['smoke', 'software', 'capture', 'cpu-profile', 'monitor', 'dry-run', 'help', 'list', 'unlock'];
const VALUE_FLAGS = [
  'engine',
  'backend',
  'domain',
  'scenario',
  'config',
  'load',
  'runs',
  'frames',
  'warmup-frames',
  'steps',
  'cycles',
  'instrumentation',
  'runtime',
  'browser',
  'platform',
  'out',
  'resume',
  'report',
  'baseline',
  'qualify',
  'complete',
  'worker',
  'idle-seconds',
  'idle-cpu',
  'idle-gpu',
  'idle-timeout',
  'timeout',
  'retries',
];

const integer = (name: string, value: string, max: number): number => {
  const parsed = parsePositiveInt(`--${name}`, value);

  if (!Number.isSafeInteger(parsed) || parsed > max) {
    throw new Error(`--${name} must not exceed ${max}.`);
  }

  return parsed;
};

const list = (name: string, value: string): string[] => {
  const entries = value.split(',');

  if (entries.some(entry => entry.length === 0 || /\s/.test(entry))) {
    throw new Error(`--${name} requires a comma-separated list without empty entries or spaces.`);
  }

  return [...new Set(entries)];
};

const choice = <T extends string>(name: string, value: string, choices: readonly T[]): T => {
  if (!choices.includes(value as T)) {
    throw new Error(`--${name} must be one of ${choices.join(', ')} (got '${value}').`);
  }

  return value as T;
};

const duration = (name: string, value: string): number => {
  const match = /^(\d+)([smh])$/.exec(value);
  const units: Record<string, number> = { s: 1000, m: 60_000, h: 3_600_000 };
  const milliseconds = match === null ? 0 : Number(match[1]) * units[match[2]!]!;

  if (milliseconds <= 0 || milliseconds > 2_147_483_647) {
    throw new Error(`--${name} requires a bounded positive duration, for example 30m.`);
  }

  return milliseconds;
};

/** Fail before filesystem writes, builds, locks or browser startup. */
export const parseBenchmarkOptions = (input: readonly string[]): BenchmarkOptions => {
  const argv = input.filter(arg => arg !== '--');
  const args = parseArgs(argv);

  if (unclaimedArgs(argv).length > 0) {
    throw new Error('Unexpected positional argument. See pnpm bench --help.');
  }

  for (const [name, value] of args) {
    if (![...BOOLEAN_FLAGS, ...VALUE_FLAGS].includes(name)) {
      throw new Error(`Unknown option --${name}. See pnpm bench --help.`);
    }

    if (parseArgList(argv, name).length !== 1) {
      throw new Error(`Duplicate option --${name}; use one comma-separated selector.`);
    }

    if (BOOLEAN_FLAGS.includes(name) ? value !== 'true' : value === 'true' || value.trim() === '') {
      throw new Error(`--${name} ${BOOLEAN_FLAGS.includes(name) ? 'is a boolean flag' : 'requires a value'}.`);
    }
  }

  const smoke = args.has('smoke');
  const actions = ['resume', 'report', 'qualify', 'complete', 'worker', 'unlock', 'help', 'list'].filter(flag => args.has(flag));

  if (actions.length > 1) {
    throw new Error(`Choose one action: ${actions.join(', ')}.`);
  }

  if (args.has('baseline') && !args.has('report')) {
    throw new Error('--baseline requires --report; comparisons never start measurements.');
  }

  if (args.has('dry-run') && actions.some(action => !['resume', 'complete'].includes(action))) {
    throw new Error('--dry-run describes an acquisition plan; it cannot be combined with a report, qualification or maintenance action.');
  }

  if (actions.some(action => ['resume', 'complete', 'worker', 'report', 'qualify', 'unlock'].includes(action))) {
    const allowed = new Set([...actions, 'baseline', 'out', 'dry-run']);

    for (const flag of args.keys()) {
      if (!allowed.has(flag)) {
        throw new Error(`--${actions[0]} uses recorded acquisition settings; --${flag} cannot change their identity.`);
      }
    }
  }

  if (args.has('monitor') && (smoke || args.has('software') || args.get('runtime') === 'source')) {
    throw new Error('--monitor qualifies production hardware measurements and cannot be combined with smoke, software or source mode.');
  }

  if (args.has('capture') && args.has('monitor')) {
    throw new Error('Capture holds scenes after timing; acquire it separately from monitored release evidence.');
  }

  if (
    args.has('cpu-profile') &&
    (args.get('domain') !== 'rendering' ||
      !args.has('engine') ||
      !args.has('scenario') ||
      !args.has('backend') ||
      args.has('monitor') ||
      (args.has('browser') && args.get('browser') !== 'chromium'))
  ) {
    throw new Error(
      '--cpu-profile requires explicit --domain=rendering, --engine, --scenario and --backend selectors in diagnostic Chromium mode.',
    );
  }

  const platform = args.get('platform');
  parsePlatformDeclaration(platform);
  const loadRaw = args.get('load') ?? (smoke ? 'low' : 'primary');
  const load = ['low', 'primary', 'high', 'all'].includes(loadRaw)
    ? choice('load', loadRaw, ['low', 'primary', 'high', 'all'] as const)
    : list('load', loadRaw).map(value => integer('load', value, 1_000_000));
  const stabilitySeconds = integer('idle-seconds', args.get('idle-seconds') ?? '15', 120);

  if (stabilitySeconds < 10) {
    throw new Error('--idle-seconds must be at least 10 to establish a stable idle window.');
  }

  const nonnegative = (name: string, fallback: number, max: number): number => {
    const raw = args.get(name) ?? String(fallback);
    const value = Number(raw);

    if (!/^\d+$/.test(raw) || !Number.isSafeInteger(value) || value > max) {
      throw new Error(`--${name} must be an integer between 0 and ${max}.`);
    }

    return value;
  };

  const engines = list('engine', args.get('engine') ?? (smoke ? 'exojs' : 'all'));
  const domains = list('domain', args.get('domain') ?? 'all').flatMap(domain =>
    domain === 'all' ? (['rendering', 'physics'] as const) : [choice('domain', domain, ['rendering', 'physics'] as const)],
  );
  const settings: AcquisitionSettings = {
    engines,
    configs: list('config', args.get('config') ?? (smoke ? 'current,native' : 'current,default,webgl2,native')),
    backends: list('backend', args.get('backend') ?? (smoke ? 'webgl2' : 'webgl2,webgpu')).map(value =>
      choice('backend', value, ['webgl2', 'webgpu'] as const),
    ),
    domains: [...new Set(domains)],
    scenarios: list('scenario', args.get('scenario') ?? (smoke ? 'static-heavy,many-dynamic' : 'all')),
    load,
    runs: integer('runs', args.get('runs') ?? '1', 100),
    frames: integer('frames', args.get('frames') ?? (smoke ? '5' : '300'), 3000),
    warmupFrames: integer('warmup-frames', args.get('warmup-frames') ?? (smoke ? '2' : '90'), 10_000),
    ...(args.has('steps') || smoke ? { steps: integer('steps', args.get('steps') ?? '20', 100_000) } : {}),
    cycles: integer('cycles', args.get('cycles') ?? '1', 1000),
    instrumentation: list('instrumentation', args.get('instrumentation') ?? 'timing').map(value =>
      choice('instrumentation', value, ['timing', 'gpu', 'deep'] as const),
    ),
    runtime:
      choice('runtime', args.get('runtime') ?? 'production', ['production', 'source'] as const) === 'production'
        ? 'production-esm'
        : 'vite-source',
    browser: parseRenderingBrowser(args.get('browser')),
    software: args.has('software') || smoke,
    capture: args.has('capture'),
    cpuProfile: args.has('cpu-profile'),
    smoke,
    ...(platform !== undefined && { platform }),
    monitored: args.has('monitor'),
    loadPolicy: {
      stabilityMs: stabilitySeconds * 1000,
      idle: { cpu: nonnegative('idle-cpu', 15, 30), gpu: nonnegative('idle-gpu', 10, 30) },
      idleTimeoutMs: duration('idle-timeout', args.get('idle-timeout') ?? '10m'),
      measurement: 'coverage-only',
      retries: nonnegative('retries', 1, 2),
    },
    timeoutMs: duration('timeout', args.get('timeout') ?? (smoke ? '3m' : '45m')),
  };

  return {
    settings,
    ...Object.fromEntries(
      ['out', 'resume', 'report', 'baseline', 'qualify', 'complete', 'worker']
        .filter(flag => args.has(flag))
        .map(flag => [flag, args.get(flag)!]),
    ),
    help: args.has('help'),
    list: args.has('list'),
    dryRun: args.has('dry-run'),
    unlock: args.has('unlock'),
  };
};

export const BENCHMARK_HELP = `One benchmark acquisition, multiple evidence consumers.

pnpm bench                              All implemented workloads, primary loads, one repetition; --runs=3 adds independent repetitions
pnpm bench --engine=exojs --backend=webgpu
pnpm bench --domain=physics --scenario=raycast --load=low
pnpm bench --domain=spatial --dry-run   Native 3D comparison with its own frozen production and visual admission protocol
pnpm bench --scenario=particles --load=all --runs=7
pnpm bench --smoke                       Small software functional check; never hardware qualification
pnpm bench --domain=rendering --engine=exojs --backend=webgl2 --scenario=dirty-10 --cpu-profile
pnpm bench --dry-run                     Exact cells, exclusions and sampling totals; no browser or build
pnpm bench --resume=path/benchmark.json   Continue compatible missing cells, retaining previous attempts
pnpm bench --report=path/benchmark.json  Regenerate HTML/Markdown without acquisition
pnpm bench --report=new/benchmark.json --baseline=old/benchmark.json
pnpm bench --qualify=path/benchmark.json Validate release evidence without acquisition
pnpm bench --complete=path/benchmark.json Explicitly acquire missing mandatory cells

Selectors: --engine, --config, --backend, --domain, --scenario, --load=low|primary|high|all|1000,10000
Sampling: --runs=1 --frames=300 --warmup-frames=90 --steps=<physics steps> --cycles=1
Instrumentation: --instrumentation=timing|gpu|deep (comma-separated values acquire separate passes)
Identity: --runtime=production|source (production default, requires a fresh pnpm build), --browser=chromium|webkit --platform=11
Hardware: --monitor enables NVIDIA idle/load evidence; --idle-timeout=10m --timeout=45m --retries=1
Files: --out=<fresh directory>; default packages/exojs-bench/.runs/<timestamp>. Raw failures are retained.
--capture saves separate visual diagnostics. --list lists workloads. --unlock recovers only a dead lock.
--cpu-profile preserves V8 attribution in a separate diagnostic pass; it never becomes a frame-time or GPU measurement.

Regular sampling is diagnostic until mandatory workload, repetition, executable and hardware evidence passes.
Historical v0.21 envelopes use --qualify and --report under their original protocol; --complete never upgrades them.
Host utilization cannot prove the absence of all competing external workloads.
`;
