import { spawn } from 'node:child_process';
import { cpus } from 'node:os';
import { createInterface } from 'node:readline';

export const SAMPLE_MS = 1000;
const MAX_SAMPLE_GAP_MS = 2500;
const MAX_CLOCK_DRIFT_MS = 500;
const MONITOR_FAILURE_MS = 30_000;

export interface LoadLimits {
  readonly cpu: number;
  readonly gpu: number;
}

interface GpuReading {
  readonly model: string;
  readonly driver: string;
  readonly percent: number;
}

export interface LoadSample {
  readonly at: string;
  /** Monotonic milliseconds in the supervisor process. */
  readonly time: number;
  readonly cpu: number | null;
  readonly gpu: GpuReading | null;
}

export interface LoadMonitor {
  subscribe: (onSample: (sample: LoadSample) => void) => () => void;
}

type SampleClock = Pick<LoadSample, 'time' | 'at'>;

export const loadClock = (): SampleClock => ({ time: performance.now(), at: new Date().toISOString() });

export const continuousLoadClock = (previous: SampleClock, next: SampleClock): boolean => {
  const elapsed = next.time - previous.time;
  const wallElapsed = Date.parse(next.at) - Date.parse(previous.at);

  return (
    elapsed >= 0 &&
    elapsed <= MAX_SAMPLE_GAP_MS &&
    wallElapsed >= 0 &&
    wallElapsed <= MAX_SAMPLE_GAP_MS &&
    Math.abs(elapsed - wallElapsed) <= MAX_CLOCK_DRIFT_MS
  );
};

export const parseNvidiaReading = (line: string): GpuReading | null => {
  const [model, driver, utilization, extra] = line.split(',').map(value => value.trim());

  if (extra !== undefined || !model || !driver || !/^\d{1,3}$/.test(utilization ?? '') || Number(utilization) > 100) {
    return null;
  }

  return { model, driver, percent: Number(utilization) };
};

const cpuTimes = (): { idle: number; total: number } =>
  cpus().reduce(
    ({ idle, total }, { times }) => ({
      idle: idle + times.idle,
      total: total + times.idle + times.user + times.nice + times.sys + times.irq,
    }),
    { idle: 0, total: 0 },
  );

/** One persistent query process, no process spawn or browser round trip per sample. */
export const startLoadMonitor = (device: Omit<GpuReading, 'percent'>) => {
  const child = spawn(
    'nvidia-smi',
    ['--query-gpu=name,driver_version,utilization.gpu', '--format=csv,noheader,nounits', '-lms', String(SAMPLE_MS)],
    { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] },
  );
  let gpu: { clock: SampleClock; reading: GpuReading } | undefined;
  const lines = createInterface({ input: child.stdout });
  lines.on('line', line => {
    const reading = parseNvidiaReading(line);

    gpu = reading?.model === device.model && reading.driver === device.driver ? { clock: loadClock(), reading } : undefined;
  });

  const invalidate = (): void => {
    gpu = undefined;
  };

  child.on('error', invalidate);
  child.on('exit', invalidate);

  const subscribers = new Set<(sample: LoadSample) => void>();
  let previous = cpuTimes();
  let previousClock = loadClock();
  const timer = setInterval(() => {
    const clock = loadClock();
    const current = cpuTimes();
    const elapsed = current.total - previous.total;
    const idle = current.idle - previous.idle;
    const cpu =
      continuousLoadClock(previousClock, clock) && elapsed > 0 && idle >= 0 && idle <= elapsed ? (100 * (elapsed - idle)) / elapsed : null;
    const sample: LoadSample = { ...clock, cpu, gpu: gpu !== undefined && continuousLoadClock(gpu.clock, clock) ? gpu.reading : null };
    previous = current;
    previousClock = clock;

    for (const onSample of subscribers) {
      onSample(sample);
    }
  }, SAMPLE_MS);

  return {
    subscribe: (onSample: (sample: LoadSample) => void): (() => void) => {
      subscribers.add(onSample);

      return () => {
        subscribers.delete(onSample);
      };
    },
    close: (): void => {
      clearInterval(timer);
      subscribers.clear();
      lines.close();
      child.kill();
    },
  };
};

/** Keep only the current stable window. Busy or discontinuous readings never survive into the accepted window. */
export const waitForIdle = async (
  monitor: LoadMonitor,
  options: {
    stabilityMs: number;
    idle: LoadLimits;
    deadline: number | undefined;
    signal: AbortSignal;
    onProgress: (sample: LoadSample) => void;
  },
): Promise<readonly LoadSample[]> => {
  const { stabilityMs, idle, deadline, signal, onProgress } = options;
  const timeout = (): Error => new Error('Idle waiting timed out before a continuous stable interval was observed.');
  signal.throwIfAborted();

  if (deadline !== undefined && deadline <= Date.now()) {
    throw timeout();
  }

  return new Promise((resolve, reject) => {
    const samples: LoadSample[] = [];
    const capacity = Math.ceil(stabilityMs / SAMPLE_MS) + 3;
    let previous = loadClock();
    let unavailableSince: number | undefined;
    let nextProgress = previous.time;
    let progressInterval = 5000;

    const finish = (error?: unknown): void => {
      unsubscribe();
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);

      if (error !== undefined) {
        reject(error);
      } else {
        resolve(samples);
      }
    };

    const abort = (): void => finish(signal.reason);
    const unsubscribe = monitor.subscribe(sample => {
      if (deadline !== undefined && Date.parse(sample.at) >= deadline) {
        finish(timeout());

        return;
      }

      if (!continuousLoadClock(previous, sample)) {
        samples.length = 0;

        if (Math.abs(Date.parse(sample.at) - Date.parse(previous.at)) >= MONITOR_FAILURE_MS) {
          unavailableSince = undefined;
        }
      }

      previous = sample;

      if (sample.cpu === null || sample.gpu === null) {
        unavailableSince ??= sample.time;

        if (sample.time - unavailableSince >= MONITOR_FAILURE_MS) {
          finish(new Error('CPU/GPU monitoring unavailable for 30 seconds; cannot qualify idle conditions.'));

          return;
        }

        samples.length = 0;
      } else {
        unavailableSince = undefined;

        if (sample.cpu > idle.cpu || sample.gpu.percent > idle.gpu) {
          samples.length = 0;
        } else {
          samples.push(sample);

          if (sample.time - samples[0]!.time >= stabilityMs) {
            finish();

            return;
          }

          if (samples.length > capacity) {
            samples.shift();
          }
        }
      }

      if (sample.time >= nextProgress) {
        try {
          onProgress(sample);
        } catch (error) {
          finish(error);
        }

        nextProgress = sample.time + progressInterval;
        progressInterval = Math.min(progressInterval * 3, 300_000);
      }
    });
    const timer = deadline === undefined ? undefined : setTimeout(() => finish(timeout()), Math.max(1, deadline - Date.now()));
    signal.addEventListener('abort', abort, { once: true });
  });
};

/** Total utilization includes the benchmark's own work. Reject monitoring gaps, never saturation alone. */
export class MeasurementCoverage {
  private previous: SampleClock;
  private observed = false;
  private interrupted = false;

  public constructor(start: SampleClock) {
    this.previous = start;
  }

  public observe(sample: LoadSample): void {
    this.interrupted ||= !continuousLoadClock(this.previous, sample) || sample.cpu === null || sample.gpu === null;
    this.previous = sample;
    this.observed = true;
  }

  public issue(end: SampleClock): string | null {
    return this.interrupted || !this.observed || !continuousLoadClock(this.previous, end)
      ? 'CPU/GPU monitoring coverage was lost during the attempt'
      : null;
  }
}
