import { DesktopError } from './DesktopError.ts';
import { DesktopRuntime, readBoundedBody } from './DesktopRuntime.ts';
import type { DesktopConnectOptions, DesktopMarker } from './desktopTypes.ts';
import { validateEndpoint, validateEnvironment } from './desktopValidation.ts';
import { nativeRequest } from './nativeTransport.ts';

/** A plain browser import has no side effects and performs no capability network probe. */
export const connectDesktop = async (options: DesktopConnectOptions = {}): Promise<DesktopRuntime | null> => {
  const marker = (globalThis as typeof globalThis & { __EXO_DESKTOP__?: DesktopMarker }).__EXO_DESKTOP__;

  if (options.endpoint === undefined && marker === undefined) {
    return null;
  }

  if (options.endpoint === undefined && marker?.protocolVersion !== 1) {
    throw new DesktopError('protocol', 'Unsupported injected native protocol version.');
  }

  const endpoint = validateEndpoint(options.endpoint ?? marker!.endpoint);
  const fetcher = options.fetch ?? globalThis.fetch.bind(globalThis);
  const maxQueued = options.maxQueuedRequests ?? 64;

  if (!Number.isSafeInteger(maxQueued) || maxQueued < 0 || maxQueued > 1024) {
    throw new DesktopError('bounds', 'The native pending request limit must be an integer from 0 to 1024.');
  }

  const bytes = await nativeRequest(
    endpoint,
    '/__exo/runtime',
    fetcher,
    options.signal === undefined ? {} : { signal: options.signal },
    async response => {
      if (!response.ok) {
        throw new DesktopError('host', `Native handshake failed with status ${response.status}.`, response.status);
      }

      return readBoundedBody(response, 64 * 1024);
    },
  );
  let data: unknown;

  try {
    data = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    throw new DesktopError('protocol', 'Native handshake is not valid JSON.');
  }

  return new DesktopRuntime(validateEnvironment(data), endpoint, fetcher, maxQueued);
};
