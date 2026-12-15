/// <reference lib="dom" />
/// <reference types="@webgpu/types" />

export interface ParticlePopulationCellOptions {
  version: 'baseline' | 'candidate';
  mode: 'webgpu';
  count: number;
  scenario: 'dense' | 'sparse' | 'expiry';
  repetitions: number;
  requireHardware?: boolean;
  expectedAdapter?: string;
  /** Runs the device-owned program in the baseline arm too, for matched device-population comparisons. */
  deviceBaseline?: boolean;
}

/** Browser workload: frozen host-authored baseline against the native device population. */
export const runParticlePopulationCell = async (options: ParticlePopulationCellOptions) => {
  const { version, count, scenario, repetitions } = options;
  const core = (await import(`/${version}/esm/index.js`)) as typeof import('@codexo/exojs');
  const particles = (await import(`/${version}/esm/particles/index.js`)) as typeof import('@codexo/exojs/particles');
  const adapter = await navigator.gpu.requestAdapter();

  if (adapter === null) {
    throw new Error('No WebGPU adapter.');
  }

  const info = adapter.info;
  const adapterInfo = {
    vendor: info.vendor,
    architecture: info.architecture,
    device: info.device,
    description: info.description,
    // Exposed only with --enable-webgpu-developer-features; null otherwise.
    driver: (info as GPUAdapterInfo & { driver?: string }).driver ?? null,
    isFallbackAdapter: info.isFallbackAdapter,
  };
  const adapterText = JSON.stringify(adapterInfo).toLowerCase();
  const software = info.isFallbackAdapter || /swiftshader|lavapipe|llvmpipe|software/.test(adapterText);
  const physical = !software && /nvidia|radeon|amd|intel|apple|adreno|mali|0x10de|0x1002|0x8086/.test(adapterText);

  if ((options.requireHardware && !physical) || (options.expectedAdapter && !adapterText.includes(options.expectedAdapter.toLowerCase()))) {
    throw new Error(`Adapter does not satisfy hardware qualification: ${adapterText}`);
  }

  const timestampQuerySupported = adapter.features.has('timestamp-query');
  const device = await adapter.requestDevice({ requiredFeatures: timestampQuerySupported ? ['timestamp-query'] : [] });
  const errors: string[] = [];
  device.addEventListener('uncapturederror', event => {
    errors.push(event.error.message);
  });

  interface ComputeTiming {
    gpuDurationMs: number | null;
    gpuPassCount: number | null;
    gpuTimestampPasses: Array<{ label: string; beginningNs: string; endNs: string; durationNs: string | null }> | null;
    gpuTimestampInvalidReason: string | null;
    gpuTimestampResolveSubmissionMs: number | null;
    gpuTimestampReadbackWaitMs: number | null;
  }

  // Each benchmark cell owns its device hooks and query resources independently.
  const createComputeTimer = () => {
    if (!device.features.has('timestamp-query')) {
      return null;
    }

    const passCapacity = 64;
    const queryCapacity = passCapacity * 2;
    const bufferBytes = queryCapacity * 8;
    const releases: Array<() => void> = [];
    const restores: Array<() => void> = [];
    const passes: Array<{ label: string; beginning: number; end: number; submissions: number }> = [];
    let active = false;
    let pending = false;
    let destroyed = false;
    let unknownSubmission = false;

    const restore = (): void => {
      for (const reset of restores.splice(0).reverse()) {
        reset();
      }

      active = false;
    };

    const destroy = (): void => {
      restore();

      for (const release of releases.splice(0).reverse()) {
        release();
      }

      destroyed = true;
    };

    const replaceMethod = (target: object, key: string, method: unknown): void => {
      const original = Object.getOwnPropertyDescriptor(target, key);

      Object.defineProperty(
        target,
        key,
        original && 'value' in original
          ? { ...original, value: method }
          : { configurable: true, enumerable: original?.enumerable ?? false, writable: true, value: method },
      );
      restores.push(() => {
        if (original) {
          Object.defineProperty(target, key, original);
        } else if (!Reflect.deleteProperty(target, key)) {
          throw new Error(`Cannot restore the benchmark's ${key} instrumentation.`);
        }
      });
    };

    let querySet: GPUQuerySet;
    let resolveBuffer: GPUBuffer;
    let readBuffer: GPUBuffer;

    try {
      querySet = device.createQuerySet({ type: 'timestamp', count: queryCapacity, label: 'particle-benchmark-compute-timestamps' });
      releases.push(() => querySet.destroy());
      resolveBuffer = device.createBuffer({
        size: bufferBytes,
        usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC,
        label: 'particle-benchmark-timestamp-resolve',
      });
      releases.push(() => resolveBuffer.destroy());
      readBuffer = device.createBuffer({
        size: bufferBytes,
        usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
        label: 'particle-benchmark-timestamp-readback',
      });
      releases.push(() => readBuffer.destroy());
    } catch (error) {
      destroy();

      throw error;
    }

    const begin = (): void => {
      if (active || pending || destroyed) {
        throw new Error('The previous compute timestamp sample must be collected before starting another.');
      }

      passes.length = 0;
      unknownSubmission = false;
      const commandPasses = new WeakMap<GPUCommandBuffer, typeof passes>();
      const createEncoder = device.createCommandEncoder;
      const submit = device.queue.submit;

      const wrapEncoder = function (this: GPUDevice, ...args: Parameters<GPUDevice['createCommandEncoder']>): GPUCommandEncoder {
        const encoder = createEncoder.apply(this, args);
        const beginPass = encoder.beginComputePass;
        const finish = encoder.finish;
        const encoded: typeof passes = [];

        replaceMethod(encoder, 'beginComputePass', function (this: GPUCommandEncoder, descriptor?: GPUComputePassDescriptor) {
          if (descriptor?.timestampWrites !== undefined) {
            throw new Error('Compute timestamp instrumentation cannot replace caller-owned timestamp queries.');
          }

          if (passes.length >= passCapacity) {
            throw new Error(`Compute timestamp pass capacity ${passCapacity} exceeded; this sample is not measurable.`);
          }

          const beginning = passes.length * 2;
          const record = { label: descriptor?.label ?? '', beginning, end: beginning + 1, submissions: 0 };
          const pass = beginPass.call(this, {
            ...descriptor,
            // Read inherited or non-enumerable dictionary members on their original receiver too.
            label: record.label,
            timestampWrites: { querySet, beginningOfPassWriteIndex: record.beginning, endOfPassWriteIndex: record.end },
          });
          passes.push(record);
          encoded.push(record);

          return pass;
        });
        replaceMethod(encoder, 'finish', function (this: GPUCommandEncoder, ...finishArgs: Parameters<GPUCommandEncoder['finish']>) {
          const commands = finish.apply(this, finishArgs);
          commandPasses.set(commands, encoded);

          return commands;
        });

        return encoder;
      };

      const wrapSubmit = function (this: GPUQueue, commandBuffers: Iterable<GPUCommandBuffer>): undefined {
        const submitted = Array.from(commandBuffers);
        const result = submit.call(this, submitted);

        for (const commandBuffer of submitted) {
          const encoded = commandPasses.get(commandBuffer);

          if (encoded === undefined) {
            unknownSubmission = true;
          }

          for (const pass of encoded ?? []) {
            pass.submissions++;
          }
        }

        return result;
      };

      try {
        replaceMethod(device, 'createCommandEncoder', wrapEncoder);
        replaceMethod(device.queue, 'submit', wrapSubmit);
        active = true;
        pending = true;
      } catch (error) {
        restore();

        throw error;
      }
    };

    const collect = async (): Promise<ComputeTiming> => {
      if (active || !pending || destroyed) {
        throw new Error('Compute timestamp collection must follow a completed instrumented submission.');
      }

      if (unknownSubmission || passes.some(pass => pass.submissions !== 1)) {
        throw new Error('Compute timestamp coverage is incomplete: every encoded pass must be submitted exactly once in its sample.');
      }

      const rawPasses: Array<{ label: string; beginningNs: string; endNs: string; durationNs: string | null }> = [];
      let totalNs = 0n;
      let invalidReason: string | null = null;
      let resolveSubmissionMs = 0;
      let readbackWaitMs = 0;

      if (passes.length > 0) {
        const size = passes.length * 16;
        const startResolve = performance.now();
        const encoder = device.createCommandEncoder({ label: 'particle-benchmark-timestamp-resolve' });
        encoder.resolveQuerySet(querySet, 0, passes.length * 2, resolveBuffer, 0);
        encoder.copyBufferToBuffer(resolveBuffer, 0, readBuffer, 0, size);
        device.queue.submit([encoder.finish()]);
        resolveSubmissionMs = performance.now() - startResolve;
        const startReadback = performance.now();
        await readBuffer.mapAsync(GPUMapMode.READ, 0, size);
        readbackWaitMs = performance.now() - startReadback;

        try {
          const raw = new BigUint64Array(readBuffer.getMappedRange(0, size));

          for (const pass of passes) {
            const beginning = raw[pass.beginning];
            const end = raw[pass.end];
            const delta = end - beginning;
            const valid = delta >= 0n && delta <= BigInt(Number.MAX_SAFE_INTEGER);
            rawPasses.push({
              label: pass.label,
              beginningNs: beginning.toString(),
              endNs: end.toString(),
              durationNs: valid ? delta.toString() : null,
            });

            if (valid) {
              totalNs += delta;
            } else {
              invalidReason = 'The device timestamp counter reset or produced a non-representable delta; raw pairs are retained.';
            }
          }
        } finally {
          readBuffer.unmap();
        }
      }

      if (totalNs > BigInt(Number.MAX_SAFE_INTEGER)) {
        invalidReason = 'The summed timestamp delta exceeds exact integer precision; raw pairs are retained.';
      }

      pending = false;

      return {
        gpuDurationMs: invalidReason === null ? Number(totalNs) / 1e6 : null,
        gpuPassCount: passes.length,
        gpuTimestampPasses: rawPasses,
        gpuTimestampInvalidReason: invalidReason,
        gpuTimestampResolveSubmissionMs: resolveSubmissionMs,
        gpuTimestampReadbackWaitMs: readbackWaitMs,
      };
    };

    return { begin, end: restore, collect, destroy, passCapacity, queryCapacity, allocatedBufferBytes: bufferBytes * 2 };
  };

  let allocatedBytes = 0;
  let buffers = 0;
  const createBufferDescriptor = Object.getOwnPropertyDescriptor(device, 'createBuffer');
  const originalCreateBuffer = device.createBuffer;

  const restoreCreateBuffer = (): void => {
    if (createBufferDescriptor) {
      Object.defineProperty(device, 'createBuffer', createBufferDescriptor);
    } else if (!Reflect.deleteProperty(device, 'createBuffer')) {
      throw new Error('Cannot restore startup buffer allocation instrumentation.');
    }
  };

  const countBufferAllocation: GPUDevice['createBuffer'] = function (this: GPUDevice, descriptor) {
    allocatedBytes += descriptor.size;
    buffers++;

    return originalCreateBuffer.call(this, descriptor);
  };

  let retainedSystem: InstanceType<typeof particles.ParticleSystem> | undefined;
  let computeTimer: ReturnType<typeof createComputeTimer> = null;

  try {
    Object.defineProperty(
      device,
      'createBuffer',
      createBufferDescriptor && 'value' in createBufferDescriptor
        ? { ...createBufferDescriptor, value: countBufferAllocation }
        : { configurable: true, enumerable: createBufferDescriptor?.enumerable ?? false, writable: true, value: countBufferAllocation },
    );
    const startupStart = performance.now();
    const deviceOwned = version === 'candidate' || options.deviceBaseline === true;
    const system = (retainedSystem = new particles.ParticleSystem({
      capacity: count,
      device,
      ...(deviceOwned
        ? {
            gpuProgram: new particles.GpuParticleProgram({
              stages: [
                { lifetime: 0.125, velocityX: 1 },
                { lifetime: 10, velocityX: 1 },
              ],
            }),
          }
        : {}),
    }));
    system.update(core.Time.seconds(0));
    await device.queue.onSubmittedWorkDone();
    const startupMs = performance.now() - startupStart;
    restoreCreateBuffer();

    const emit = (amount: number, short: boolean): void => {
      if (deviceOwned) {
        system.emitGpu(amount, { stage: short ? 0 : 1, seed: 42 });
      } else {
        for (let index = 0; index < amount; index++) {
          const particle = system.emit();

          if (particle === null) {
            throw new Error('Baseline exhausted an unexpected capacity.');
          }

          particle.position.set(0, 0);
          particle.velocity.set(1, 0);
          particle.lifetime = short ? 0.125 : 10;
        }
      }
    };

    const samples: Array<
      ComputeTiming & {
        spawnMs: number;
        updateMs: number;
        completionWaitMs: number;
        live: number;
        uploadCount: number;
        uploadBytes: number;
        dispatches: number;
      }
    > = [];

    // Benchmark-only allocations do not inflate the population's startup allocation measurements.
    computeTimer = createComputeTimer();

    for (let sample = -1; sample < repetitions; sample++) {
      system.clearParticles();
      await device.queue.onSubmittedWorkDone();
      let spawnMs = 0;

      if (scenario !== 'dense') {
        const survivors = scenario === 'sparse' ? Math.min(128, count) : 0;
        emit(count - survivors, true);
        emit(survivors, false);
        system.update(core.Time.seconds(0));

        if (scenario === 'sparse') {
          system.update(core.Time.seconds(0.25));
        }

        await device.queue.onSubmittedWorkDone();
      } else {
        const start = performance.now();
        emit(count, false);
        spawnMs = performance.now() - start;
      }

      computeTimer?.begin();
      let updateMs: number;
      const startUpdate = performance.now();

      try {
        system.update(core.Time.seconds(scenario === 'expiry' ? 0.25 : scenario === 'dense' ? 0 : 1 / 120));
        // Populations may defer their submission to a consumer; older builds submit inside update.
        (system.gpuPopulation as { publish?: () => void } | null)?.publish?.();
        updateMs = performance.now() - startUpdate;
      } finally {
        computeTimer?.end();
      }

      const startWait = performance.now();
      await device.queue.onSubmittedWorkDone();
      const completionWaitMs = performance.now() - startWait;
      // Resolve, copy and map only after the measured submission and its separately timed queue wait.
      const gpuTiming: ComputeTiming = computeTimer
        ? await computeTimer.collect()
        : {
            gpuDurationMs: null,
            gpuPassCount: null,
            gpuTimestampPasses: null,
            gpuTimestampInvalidReason: null,
            gpuTimestampResolveSubmissionMs: null,
            gpuTimestampReadbackWaitMs: null,
          };
      const live = deviceOwned ? (await system.readGpuDiagnostics()).alive : system.aliveCount;
      const expected = scenario === 'expiry' ? 0 : scenario === 'sparse' ? Math.min(128, count) : count;

      if (live !== expected) {
        throw new Error(`Population correctness failed: expected ${expected}, observed ${live}.`);
      }

      if (errors.length > 0) {
        throw new Error(errors.join('\n'));
      }

      if (sample >= 0) {
        samples.push({
          ...gpuTiming,
          spawnMs,
          updateMs,
          completionWaitMs,
          live,
          uploadCount: system.lastUploadCount,
          uploadBytes: system.lastUploadBytes,
          dispatches: system.lastDispatchCount,
        });
      }
    }

    const median = (values: number[]): number => values.sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0;
    const gpuDurations = samples.map(sample => sample.gpuDurationMs).filter((value): value is number => value !== null);

    return {
      version,
      mode: 'webgpu',
      strategy: deviceOwned ? 'device-owned' : 'host-authored',
      count,
      scenario,
      adapterInfo,
      softwareAdapter: software,
      startupMs,
      startupScope: 'Population construction, initial zero-time update and initial queue-completion wait; excludes timer resources.',
      allocatedBufferBytes: allocatedBytes,
      allocatedBuffers: buffers,
      gpuDurationMs: gpuDurations.length > 0 ? median(gpuDurations) : null,
      gpuTiming: {
        supported: computeTimer !== null,
        featureAdvertised: timestampQuerySupported,
        source: computeTimer ? 'timestamp-query-compute-passes' : null,
        unavailableReason: computeTimer ? null : 'The granted WebGPU device does not support timestamp-query.',
        validSamples: gpuDurations.length,
        invalidSamples: computeTimer ? samples.length - gpuDurations.length : 0,
        passCapacity: computeTimer?.passCapacity ?? 0,
        queryCapacity: computeTimer?.queryCapacity ?? 0,
        allocatedBufferBytes: computeTimer?.allocatedBufferBytes ?? 0,
        allocatedBuffers: computeTimer ? 2 : 0,
        querySets: computeTimer ? 1 : 0,
        cpuInstrumentation: computeTimer
          ? 'Update submission includes per-pass timer wrapper/record creation overhead; it scales with the observed pass count and is not subtracted.'
          : 'No compute timestamp instrumentation.',
      },
      framePacing: null,
      medianSpawnMs: median(samples.map(sample => sample.spawnMs)),
      medianUpdateMs: median(samples.map(sample => sample.updateMs)),
      medianCompletionWaitMs: median(samples.map(sample => sample.completionWaitMs)),
      structural: { uploadCount: samples[0]?.uploadCount ?? 0, uploadBytes: samples[0]?.uploadBytes ?? 0 },
      samples,
    };
  } finally {
    try {
      restoreCreateBuffer();
    } finally {
      try {
        computeTimer?.destroy();
      } finally {
        try {
          retainedSystem?.destroy();
        } finally {
          device.destroy();
        }
      }
    }
  }
};
