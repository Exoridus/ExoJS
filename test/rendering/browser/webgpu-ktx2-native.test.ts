import { openWebGpuColorHarness } from './_colorProbeHarness';
import { defineNativeBasisCancellationProbe } from './_nativeBasisCancellation';
import { defineNativeBasisKtx2Probes } from './_nativeBasisKtx2Probes';
import { defineNativeBasisMipProbes } from './_nativeBasisMipProbes';

defineNativeBasisKtx2Probes('WebGPU', openWebGpuColorHarness);
defineNativeBasisMipProbes('WebGPU', openWebGpuColorHarness);
defineNativeBasisCancellationProbe('WebGPU');
