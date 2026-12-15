import { CHROMIUM_WEBGL2_ARGS, CHROMIUM_WEBGPU_ARGS } from '../../../scripts/ci/browser-profiles.ts';

export type GraphicsBrowserProfile = 'ci' | 'native';

const nativeWebGlArguments = CHROMIUM_WEBGL2_ARGS.filter(argument => argument !== '--use-angle=swiftshader');

export const parseGraphicsBrowserProfile = (value: string | undefined): GraphicsBrowserProfile => {
  if (value === undefined || value === 'ci') {
    return 'ci';
  }

  if (value === 'native') {
    return 'native';
  }

  throw new Error(`Unknown Graphics browser profile: ${value}; expected ci or native.`);
};

export const graphicsBrowserArguments = (backend: string, profile: GraphicsBrowserProfile): readonly string[] => {
  if (backend === 'webgpu') {
    return profile === 'ci' ? CHROMIUM_WEBGPU_ARGS : [...CHROMIUM_WEBGPU_ARGS, '--enable-webgpu-developer-features'];
  }

  if (backend === 'webgl2') {
    return profile === 'ci' ? CHROMIUM_WEBGL2_ARGS : nativeWebGlArguments;
  }

  throw new Error(`Unknown Graphics backend: ${backend}`);
};

interface GraphicsAdapterIdentity {
  readonly renderer?: string | null;
  readonly description?: string | null;
  readonly vendor?: string | null;
  readonly device?: string | null;
  readonly isFallbackAdapter?: boolean | null;
}

const softwareAdapter = /swiftshader|llvmpipe|softpipe|lavapipe|software|basic render|\bwarp\b|virtualbox|vmware/iu;
const hardwareName = /\b(?:nvidia|geforce|quadro|radeon|amd|intel|apple|adreno|qualcomm|mali|arm|powervr)\b/iu;
const unknownName = /\b(?:unknown|unavailable|generic)\b/iu;
const hardwareVendorId = /^(?:0x)?(?:10de|1002|8086|106b|13b5|5143)$/iu;

/** Fail closed: requesting a native browser profile does not prove which adapter it obtained. */
export const assertNativeGraphicsAdapter = (identity: GraphicsAdapterIdentity): void => {
  const fields = [identity.renderer, identity.description, identity.vendor, identity.device];

  if (identity.isFallbackAdapter === true || fields.some(value => value !== undefined && value !== null && softwareAdapter.test(value))) {
    throw new Error(`Native Graphics profile requires hardware; received software/fallback adapter: ${JSON.stringify(identity)}`);
  }

  const namedHardware = [identity.renderer, identity.description].some(
    value => value !== undefined && value !== null && hardwareName.test(value) && !unknownName.test(value),
  );
  const vendor = identity.vendor?.trim() ?? '';
  const device = identity.device?.trim() ?? '';
  const identifiedDevice =
    (hardwareName.test(vendor) || hardwareVendorId.test(vendor)) && /^0x[\da-f]+$/iu.test(device) && !/^0x0+$/iu.test(device);

  if (!namedHardware && !identifiedDevice) {
    throw new Error(`Native Graphics profile requires an identifiable hardware adapter: ${JSON.stringify(identity)}`);
  }
};
