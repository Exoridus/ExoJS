import { createWebGl2TestBackend } from './_backendSetup';
import { multiViewFoundationSuite } from './_multiViewFoundation';

multiViewFoundationSuite(() => createWebGl2TestBackend(64));
