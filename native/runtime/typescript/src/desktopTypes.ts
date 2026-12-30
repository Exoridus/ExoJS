export type DesktopProfile = 'development' | 'debug' | 'profiling' | 'release';

export type DesktopFileRoot = 'content' | 'saves' | 'config' | 'cache';

export type DesktopWritableRoot = Exclude<DesktopFileRoot, 'content'>;

/** Host facts do not imply that a browser API or physical GPU adapter is available. */
export interface DesktopEnvironment {
  readonly protocolVersion: 1;
  readonly host: {
    readonly name: string;
    readonly version: string;
    readonly browserVersion: string;
    readonly platform: string;
    readonly architecture: string;
  };
  readonly profile: DesktopProfile;
  readonly capabilities: {
    readonly files: Readonly<Record<DesktopFileRoot, boolean>>;
    readonly window: { readonly fullscreen: boolean };
    readonly shutdown: boolean;
    /** The host accepts explicit per-request stop signals. Fetch abort remains best-effort. */
    readonly cancellation: boolean;
  };
  readonly limits: {
    readonly maxReadBytes: number;
    readonly maxWriteBytes: number;
    readonly maxConcurrentRequests: number;
  };
  readonly rendering: { readonly configured: 'auto' | 'webgl2' | 'webgpu' };
}

/** A size-bounded source, not a container reader or an asset identity. */
export interface DesktopFileSource {
  readonly size: bigint;
  readonly root: DesktopFileRoot;
  readonly path: string;
  /** Reads exactly length bytes. A closed source and out-of-bounds ranges reject. */
  read(offset: bigint, length: number, signal?: AbortSignal): Promise<Uint8Array<ArrayBuffer>>;
  /** Cancels this source's pending reads; does not dispose the shared runtime client. */
  close(): void;
}

/** Injected only into a host-authorized main document, never a proof of native trust. */
export interface DesktopMarker {
  readonly protocolVersion: 1;
  readonly endpoint: string;
}

export interface DesktopConnectOptions {
  /** Explicit opt-in for a local development/test server. Browsers are otherwise never probed. */
  readonly endpoint?: string;
  readonly signal?: AbortSignal;
  /** Override is useful for independent transport tests; native authorization remains server-side. */
  readonly fetch?: typeof globalThis.fetch;
  /** Maximum queued requests in addition to the host's active request limit. Default 64. */
  readonly maxQueuedRequests?: number;
}
