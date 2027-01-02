/** Message levels in increasing order. In production, the logger forwards only errors to its sinks. */
export enum LogSeverity {
  Debug = 0,
  Info = 1,
  Warning = 2,
  Error = 3,
}

/**
 * Per-call metadata for {@link Logger.debug}/{@link Logger.info}/{@link Logger.warn}/{@link Logger.error}.
 *
 * - `source` renders as `[ExoJS][source]` in the default console sink (omit
 *   it for a bare `[ExoJS]` prefix).
 * - `once` deduplicates by key: the second and later calls sharing the same
 *   key are dropped before sink dispatch, so pass a stable per-callsite key
 *   (e.g. `` `bitmaptext:${fontId}:${codepoint}` ``) to avoid per-frame spam.
 *   A key is claimed only by a call that survives severity filtering, so the
 *   `Debug`/`Info`/`Warning` calls a production build strips cost nothing and
 *   never shadow a later `error()` that reuses the key. The set of claimed
 *   keys is retained for the lifetime of the {@link Logger} and never
 *   evicted - that permanence is the guarantee `once` exists to provide, so
 *   keep keys drawn from a bounded, per-callsite vocabulary rather than from
 *   unbounded runtime data.
 */
export interface LogOptions {
  source?: string;
  data?: Record<string, unknown>;
  error?: Error;
  once?: string;
}

/** The normalized record dispatched to every {@link LogSink}. */
export interface LogEntry {
  readonly severity: LogSeverity;
  readonly message: string;
  readonly source?: string;
  readonly data?: Record<string, unknown>;
  readonly error?: Error;
}

/** A subscriber invoked with every dispatched {@link LogEntry}. */
export type LogSink = (entry: LogEntry) => void;

/**
 * Engine-wide log dispatcher. Below `LogSeverity.Error`, calls are dropped
 * outright in production builds (`__DEV__` is `false`); `error()` always
 * reaches every registered sink. In development a {@link createConsoleSink}
 * is installed by default - see {@link logger}.
 * Sink failures are isolated so logging cannot interrupt engine error handling.
 */
export class Logger {
  private _sinks: readonly LogSink[] = [];
  private readonly _seenOnce = new Set<string>();

  private _log(severity: LogSeverity, message: string, options?: LogOptions): void {
    // Severity filtering comes first so a call that production drops never
    // touches the dedup set: keys are recorded only for entries that are
    // actually dispatched, which keeps `_seenOnce` from growing without bound
    // in shipped builds and stops a stripped low-severity call from consuming
    // the key a later `error()` needs.
    if (!__DEV__ && severity < LogSeverity.Error) {
      return;
    }

    if (options?.once !== undefined) {
      if (this._seenOnce.has(options.once)) {
        return;
      }

      this._seenOnce.add(options.once);
    }

    const entry: LogEntry = {
      severity,
      message,
      ...(options?.source !== undefined && { source: options.source }),
      ...(options?.data !== undefined && { data: options.data }),
      ...(options?.error !== undefined && { error: options.error }),
    };

    for (const sink of this._sinks) {
      try {
        sink(entry);
      } catch {
        // Reporting a failed sink through this logger would recurse into the same sink.
      }
    }
  }

  public debug(message: string, options?: LogOptions): void {
    this._log(LogSeverity.Debug, message, options);
  }

  public info(message: string, options?: LogOptions): void {
    this._log(LogSeverity.Info, message, options);
  }

  public warn(message: string, options?: LogOptions): void {
    this._log(LogSeverity.Warning, message, options);
  }

  public error(message: string, options?: LogOptions): void {
    this._log(LogSeverity.Error, message, options);
  }

  /** Register a sink; call the returned function to unsubscribe it. */
  public addSink(sink: LogSink): () => void {
    // Change the list on registration, so logging itself can walk a stable list.
    const registration: LogSink = entry => sink(entry);
    this._sinks = [...this._sinks, registration];

    return () => {
      this._sinks = this._sinks.filter(current => current !== registration);
    };
  }

  /** @internal - clears the {@link LogOptions.once} dedup set. For unit tests only. */
  public _resetOnce(): void {
    this._seenOnce.clear();
  }
}

export const logger = new Logger();

const consolePrefixStyle = 'color:#7dd3fc;font-weight:bold;';

/**
 * Create the default browser console {@link LogSink}: renders a `%c`-styled
 * `[ExoJS]` (or `[ExoJS][source]`) badge ahead of the message, routing to
 * `console.error`/`console.warn`/`console.log` by severity and forwarding
 * `entry.error`/`entry.data` as extra arguments. Browser-targeted only - no
 * Node/Deno console detection.
 */
export const createConsoleSink = (): LogSink => entry => {
  const prefix = entry.source !== undefined ? `%c[ExoJS][${entry.source}]` : '%c[ExoJS]';
  let method: 'log' | 'warn' | 'error' = 'log';

  if (entry.severity >= LogSeverity.Error) {
    method = 'error';
  } else if (entry.severity >= LogSeverity.Warning) {
    method = 'warn';
  }

  if (entry.error) {
    console[method](prefix, consolePrefixStyle, entry.message, entry.error);
  } else if (entry.data) {
    console[method](prefix, consolePrefixStyle, entry.message, entry.data);
  } else {
    console[method](prefix, consolePrefixStyle, entry.message);
  }
};

if (__DEV__) {
  logger.addSink(createConsoleSink());
}

let _helloShown = false;

/**
 * Print a one-time `%c`-styled startup banner (`ExoJS v{version}`, plus the
 * render backend when known). No-op outside development builds and no-op
 * after the first call in a process - safe to call unconditionally from
 * {@link Application} startup. Opt out via `new Application({ hello: false })`.
 * @internal
 */
export const hello = (info?: { backend?: string }): void => {
  if (!__DEV__ || _helloShown) {
    return;
  }

  _helloShown = true;

  const suffix = info?.backend !== undefined ? ` (${info.backend})` : '';

  console.log(`%cExoJS v${__VERSION__}${suffix}`, consolePrefixStyle);
};

/** @internal - clears the {@link hello} one-time latch. For unit tests only. */
export const _resetHello = (): void => {
  _helloShown = false;
};
