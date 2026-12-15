import { createWebGpuTestBackend } from './_backendSetup';
import { multiViewFoundationSuite } from './_multiViewFoundation';

multiViewFoundationSuite(() => createWebGpuTestBackend(64));
