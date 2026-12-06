import { openWebGl2ColorHarness } from './_colorProbeHarness';
import { defineNativeBasisCancellationProbe } from './_nativeBasisCancellation';
import { defineNativeBasisKtx2Probes } from './_nativeBasisKtx2Probes';
import { defineNativeBasisMipProbes } from './_nativeBasisMipProbes';

defineNativeBasisKtx2Probes('WebGL2', openWebGl2ColorHarness);
defineNativeBasisMipProbes('WebGL2', openWebGl2ColorHarness);
defineNativeBasisCancellationProbe('WebGL2');
