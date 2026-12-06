import { openWebGpuColorHarness } from './_colorProbeHarness';
import { defineNativeBasisKtx2Probes } from './_nativeBasisKtx2Probes';

defineNativeBasisKtx2Probes('WebGPU', openWebGpuColorHarness);
