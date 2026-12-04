import { allocationObserverDisabledReason, installObserverMethods, nullableCounterDelta, readObserverMethod } from './observerMethods';

export interface GraphicsBufferTrafficCounts {
  readonly sourceWriteCalls: number | null;
  readonly sourceWriteBytes: number | null;
  readonly objectCreateCalls: number | null;
  readonly storageRequestCalls: number | null;
  readonly storageRequestedBytes: number | null;
  readonly mappedAtCreationCalls: number | null;
  readonly mappedAtCreationRequestedBytes: number | null;
}

export interface GraphicsBufferTrafficAvailability {
  readonly sourceWrites: string | null;
  readonly objectCreates: string | null;
  readonly storageRequests: string | null;
  readonly mappedAtCreation: string | null;
}

type TrafficTarget =
  | { readonly backend: 'webgl2'; readonly context: object }
  | { readonly backend: 'webgpu'; readonly device: object; readonly queue: object };

type BufferCall = (this: object, first: unknown, second: unknown, third: unknown, fourth?: unknown, fifth?: unknown) => unknown;
type CreateCall = (this: object, descriptor?: unknown) => unknown;
type NumericGetter = (this: unknown) => number;
const typedArrayPrototype = Object.getPrototypeOf(Uint8Array.prototype) as object;
const typedArrayLength = Object.getOwnPropertyDescriptor(typedArrayPrototype, 'length')!.get as NumericGetter;
const typedArrayByteLength = Object.getOwnPropertyDescriptor(typedArrayPrototype, 'byteLength')!.get as NumericGetter;
const typedArrayTag = Object.getOwnPropertyDescriptor(typedArrayPrototype, Symbol.toStringTag)!.get as (
  this: unknown,
) => string | undefined;
const arrayBufferByteLength = Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, 'byteLength')!.get as NumericGetter;
const dataViewByteLength = Object.getOwnPropertyDescriptor(DataView.prototype, 'byteLength')!.get as NumericGetter;
const sharedBufferByteLength =
  typeof SharedArrayBuffer === 'undefined'
    ? null
    : (Object.getOwnPropertyDescriptor(SharedArrayBuffer.prototype, 'byteLength')!.get as NumericGetter);
const unsupportedRange = 'unavailable after an unsupported or invalid source range';
const unsupportedStorage = 'unavailable after an unsupported or coercion-sensitive storage request';
const unsupportedMapping = 'unavailable after an unrecognized returned buffer mapping state';
const unavailableApi = 'buffer API methods unavailable or not replaceable';

const isCount = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

/** Source offsets/sizes are elements for typed arrays, bytes for DataView and buffers. */
export const graphicsBufferSourceBytes = (
  source: unknown,
  offset: unknown = 0,
  size?: unknown,
  zeroMeansRemaining = false,
): number | null => {
  if (!isCount(offset) || (size !== undefined && !isCount(size))) {
    return null;
  }

  let elements: number;
  let bytesPerElement = 1;

  try {
    if (ArrayBuffer.isView(source)) {
      if (typedArrayTag.call(source) === undefined) {
        elements = dataViewByteLength.call(source);
      } else {
        elements = typedArrayLength.call(source);
        bytesPerElement = elements === 0 ? 1 : typedArrayByteLength.call(source) / elements;
      }
    } else if (sharedBufferByteLength !== null && source instanceof SharedArrayBuffer) {
      elements = sharedBufferByteLength.call(source);
    } else {
      elements = arrayBufferByteLength.call(source);
    }
  } catch {
    // Unknown objects are not coerced or inspected through user-defined getters.
    return null;
  }

  const length = size === undefined || (zeroMeansRemaining && size === 0) ? elements - offset : size;

  return isCount(length) && offset <= elements && length <= elements - offset ? length * bytesPerElement : null;
};

/** Counts requested API work, not physical transfers, accepted commands, or driver memory. */
export const observeGraphicsBufferTraffic = (target: TrafficTarget, enabled = true) => {
  let sourceWriteCalls = 0;
  let sourceWriteBytes = 0;
  let objectCreateCalls = 0;
  let storageRequestCalls = 0;
  let storageRequestedBytes = 0;
  let mappedAtCreationCalls = 0;
  let mappedAtCreationRequestedBytes = 0;
  let sourceIssue: string | null = enabled ? null : allocationObserverDisabledReason;
  let objectIssue = sourceIssue;
  let storageIssue = sourceIssue;
  let mappingIssue = sourceIssue ?? (target.backend === 'webgl2' ? 'not available in WebGL2' : null);
  let restore = (): void => {};

  if (enabled) {
    let installed: (() => void) | null = null;

    if (target.backend === 'webgl2') {
      const createBuffer = readObserverMethod(target.context, 'createBuffer') as CreateCall | undefined;
      const bufferData = readObserverMethod(target.context, 'bufferData') as BufferCall | undefined;
      const bufferSubData = readObserverMethod(target.context, 'bufferSubData') as BufferCall | undefined;

      if (typeof createBuffer === 'function' && typeof bufferData === 'function' && typeof bufferSubData === 'function') {
        const observedCreateBuffer: CreateCall = function () {
          // eslint-disable-next-line prefer-rest-params -- Preserve uncommon arity without a rest array on every native call.
          const result = arguments.length === 0 ? createBuffer.call(this) : Reflect.apply(createBuffer, this, arguments);
          objectCreateCalls++;

          return result;
        };

        const observedBufferData: BufferCall = function (binding, source, usage, offset, length) {
          const storageOnly = typeof source === 'number' && arguments.length === 3;
          const bytes = storageOnly
            ? isCount(source)
              ? source
              : null
            : arguments.length >= 4 && !ArrayBuffer.isView(source)
              ? null
              : graphicsBufferSourceBytes(source, offset, length, true);
          let result: unknown;

          if (arguments.length === 3) {
            result = bufferData.call(this, binding, source, usage);
          } else if (arguments.length === 4) {
            result = bufferData.call(this, binding, source, usage, offset);
          } else if (arguments.length === 5) {
            result = bufferData.call(this, binding, source, usage, offset, length);
          } else {
            // eslint-disable-next-line prefer-rest-params -- Preserve uncommon arity without a rest array on every native call.
            result = Reflect.apply(bufferData, this, arguments);
          }

          storageRequestCalls++;

          if (bytes === null) {
            storageIssue = unsupportedStorage;

            if (!storageOnly) {
              sourceIssue = unsupportedRange;
            }
          } else {
            storageRequestedBytes += bytes;

            if (!storageOnly) {
              sourceWriteCalls++;
              sourceWriteBytes += bytes;
            }
          }

          return result;
        };

        const observedBufferSubData: BufferCall = function (binding, destination, source, offset, length) {
          const bytes =
            arguments.length >= 4 && !ArrayBuffer.isView(source) ? null : graphicsBufferSourceBytes(source, offset, length, true);
          let result: unknown;

          if (arguments.length === 3) {
            result = bufferSubData.call(this, binding, destination, source);
          } else if (arguments.length === 4) {
            result = bufferSubData.call(this, binding, destination, source, offset);
          } else if (arguments.length === 5) {
            result = bufferSubData.call(this, binding, destination, source, offset, length);
          } else {
            // eslint-disable-next-line prefer-rest-params -- Preserve uncommon arity without a rest array on every native call.
            result = Reflect.apply(bufferSubData, this, arguments);
          }

          if (bytes === null) {
            sourceIssue = unsupportedRange;
          } else {
            sourceWriteCalls++;
            sourceWriteBytes += bytes;
          }

          return result;
        };

        installed = installObserverMethods([
          { target: target.context, name: 'createBuffer', replacement: observedCreateBuffer },
          { target: target.context, name: 'bufferData', replacement: observedBufferData },
          { target: target.context, name: 'bufferSubData', replacement: observedBufferSubData },
        ]);
      }
    } else {
      const createBuffer = readObserverMethod(target.device, 'createBuffer') as CreateCall | undefined;
      const writeBuffer = readObserverMethod(target.queue, 'writeBuffer') as BufferCall | undefined;

      if (typeof createBuffer === 'function' && typeof writeBuffer === 'function') {
        const observedCreateBuffer: CreateCall = function (descriptor) {
          // eslint-disable-next-line prefer-rest-params -- Preserve uncommon arity without a rest array on every native call.
          const buffer = arguments.length === 1 ? createBuffer.call(this, descriptor) : Reflect.apply(createBuffer, this, arguments);
          objectCreateCalls++;
          storageRequestCalls++;
          let bytes: unknown;
          let mapped: unknown;

          // Read native result metadata after WebIDL conversion. Inspecting the
          // input dictionary would evaluate accessors or Proxy traps twice.
          try {
            if (buffer !== null && typeof buffer === 'object') {
              const result = buffer as { readonly size?: unknown; readonly mapState?: unknown };
              bytes = result.size;
              mapped = result.mapState;
            }
          } catch {
            // A non-native result cannot supply trustworthy capacity metadata.
          }

          if (isCount(bytes)) {
            storageRequestedBytes += bytes;
          } else {
            storageIssue = unsupportedStorage;
          }

          if (mapped === 'mapped' && isCount(bytes)) {
            mappedAtCreationCalls++;
            mappedAtCreationRequestedBytes += bytes;
          } else if (mapped !== 'unmapped') {
            mappingIssue = unsupportedMapping;
          }

          return buffer;
        };

        const observedWriteBuffer: BufferCall = function (buffer, destination, source, offset, size) {
          const bytes = graphicsBufferSourceBytes(source, offset, size);
          let result: unknown;

          if (arguments.length === 3) {
            result = writeBuffer.call(this, buffer, destination, source);
          } else if (arguments.length === 4) {
            result = writeBuffer.call(this, buffer, destination, source, offset);
          } else if (arguments.length === 5) {
            result = writeBuffer.call(this, buffer, destination, source, offset, size);
          } else {
            // eslint-disable-next-line prefer-rest-params -- Preserve uncommon arity without a rest array on every native call.
            result = Reflect.apply(writeBuffer, this, arguments);
          }

          if (bytes === null) {
            sourceIssue = unsupportedRange;
          } else {
            sourceWriteCalls++;
            sourceWriteBytes += bytes;
          }

          return result;
        };

        installed = installObserverMethods([
          { target: target.device, name: 'createBuffer', replacement: observedCreateBuffer },
          { target: target.queue, name: 'writeBuffer', replacement: observedWriteBuffer },
        ]);
      }
    }

    if (installed === null) {
      sourceIssue = unavailableApi;
      objectIssue = unavailableApi;
      storageIssue = unavailableApi;
      mappingIssue = unavailableApi;
    } else {
      restore = installed;
    }
  }

  return {
    read: (): GraphicsBufferTrafficCounts => ({
      sourceWriteCalls: sourceIssue === null ? sourceWriteCalls : null,
      sourceWriteBytes: sourceIssue === null ? sourceWriteBytes : null,
      objectCreateCalls: objectIssue === null ? objectCreateCalls : null,
      storageRequestCalls: storageIssue === null ? storageRequestCalls : null,
      storageRequestedBytes: storageIssue === null ? storageRequestedBytes : null,
      mappedAtCreationCalls: mappingIssue === null ? mappedAtCreationCalls : null,
      mappedAtCreationRequestedBytes: mappingIssue === null ? mappedAtCreationRequestedBytes : null,
    }),
    availability: (): GraphicsBufferTrafficAvailability => ({
      sourceWrites: sourceIssue,
      objectCreates: objectIssue,
      storageRequests: storageIssue,
      mappedAtCreation: mappingIssue,
    }),
    restore,
  };
};

export const graphicsBufferTrafficDelta = (
  current: GraphicsBufferTrafficCounts,
  previous: GraphicsBufferTrafficCounts,
): GraphicsBufferTrafficCounts => ({
  sourceWriteCalls: nullableCounterDelta(current.sourceWriteCalls, previous.sourceWriteCalls),
  sourceWriteBytes: nullableCounterDelta(current.sourceWriteBytes, previous.sourceWriteBytes),
  objectCreateCalls: nullableCounterDelta(current.objectCreateCalls, previous.objectCreateCalls),
  storageRequestCalls: nullableCounterDelta(current.storageRequestCalls, previous.storageRequestCalls),
  storageRequestedBytes: nullableCounterDelta(current.storageRequestedBytes, previous.storageRequestedBytes),
  mappedAtCreationCalls: nullableCounterDelta(current.mappedAtCreationCalls, previous.mappedAtCreationCalls),
  mappedAtCreationRequestedBytes: nullableCounterDelta(current.mappedAtCreationRequestedBytes, previous.mappedAtCreationRequestedBytes),
});
