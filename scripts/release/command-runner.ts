/**
 * Injectable command runner for the coordinated-release orchestration.
 *
 * The release logic (build-once verification, ordered publish, dist-tag
 * promotion) is expressed against this interface rather than calling
 * `child_process` directly. Production code injects {@link createExecRunner}
 * (real processes); tests inject a fake runner that pattern-matches argv and
 * returns scripted results - so every publish ordering, idempotent-resume and
 * partial-failure path is exercised without a real npm registry or network.
 */
import { execFile, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

export interface CommandInvocation {
  /** Executable, e.g. `'npm'` or `'git'`. */
  command: string;
  /** Argument vector, e.g. `['publish', 'pkg.tgz', '--dry-run']`. */
  args: readonly string[];
  /** Working directory for the invocation. */
  cwd?: string;
  /** Explicit non-secret environment overrides for an isolated qualification. */
  env?: Readonly<Record<string, string>>;
}

export interface CommandResult {
  code: number;
  stdout: string;
  stderr: string;
  /** Complete output of the invocation, when the runner was asked to keep logs. */
  logPath?: string;
}

export interface CommandRunner {
  run(invocation: CommandInvocation): CommandResult;
}

let logSequence = 0;

/**
 * Writes the full record of one invocation to a file no other invocation can
 * own: the name carries the time, the process and a per-process sequence, and
 * the file is created exclusively. A failing run's output therefore survives
 * the rerun that follows it. Returns the path, or `undefined` when the log
 * could not be written (a log failure never changes what the command did).
 */
export const writeCommandLog = (
  logDirectory: string,
  invocation: CommandInvocation,
  result: Omit<CommandResult, 'logPath'>,
): string | undefined => {
  const label =
    [invocation.command, ...invocation.args.filter(arg => !arg.startsWith('-'))]
      .slice(0, 3)
      .join('-')
      .replace(/[^a-z0-9]+/gi, '-')
      .replace(/^-+|-+$/g, '')
      .toLowerCase() || 'command';
  const path = resolve(logDirectory, `release-${label}-${Date.now()}-${process.pid}-${logSequence++}.log`);

  try {
    mkdirSync(logDirectory, { recursive: true });
    writeFileSync(
      path,
      `$ ${invocation.command} ${invocation.args.join(' ')}\ncwd=${invocation.cwd ?? process.cwd()}\nexit=${result.code}\n--- stdout ---\n${result.stdout}\n--- stderr ---\n${result.stderr}\n`,
      { flag: 'wx' },
    );
  } catch {
    return undefined;
  }

  return path;
};

export interface ExecRunnerOptions {
  echo?: boolean;
  /** Keep the complete output of every invocation here, one unique file each, and name it when a command fails. */
  logDirectory?: string;
}

/**
 * The executable and argv that start `command`. On Windows, `npm` and `pnpm`
 * are batch shims that `spawn` cannot start without a shell, so their
 * JavaScript entry points run under the current Node instead.
 */
export const resolveInvocation = (command: string, args: readonly string[]): { executable: string; argv: string[] } => {
  const nodeCli =
    process.platform === 'win32' && (command === 'npm' || command === 'pnpm')
      ? resolve(
          dirname(process.execPath),
          'node_modules',
          ...(command === 'npm' ? ['npm', 'bin', 'npm-cli.js'] : ['corepack', 'dist', 'pnpm.js']),
        )
      : undefined;

  return nodeCli && existsSync(nodeCli)
    ? { executable: process.execPath, argv: [nodeCli, ...args] }
    : { executable: command, argv: [...args] };
};

/**
 * Real runner: executes the process synchronously and captures output. Never
 * throws on a non-zero exit - the orchestration inspects `code` and decides.
 */
export const createExecRunner = (options: ExecRunnerOptions = {}): CommandRunner => ({
  run(invocation) {
    const { command, args, cwd } = invocation;

    if (options.echo) {
      process.stdout.write(`$ ${command} ${args.join(' ')}\n`);
    }

    const { executable, argv } = resolveInvocation(command, args);
    const spawned = spawnSync(executable, argv, {
      cwd,
      env: invocation.env === undefined ? process.env : { ...process.env, ...invocation.env },
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
    });
    const outcome: Omit<CommandResult, 'logPath'> = spawned.error
      ? { code: 1, stdout: spawned.stdout ?? '', stderr: String(spawned.error.message ?? spawned.error) }
      : { code: spawned.status ?? 1, stdout: spawned.stdout ?? '', stderr: spawned.stderr ?? '' };
    const logPath = options.logDirectory === undefined ? undefined : writeCommandLog(options.logDirectory, invocation, outcome);

    if (logPath !== undefined && outcome.code !== 0) {
      process.stderr.write(`  ${command} ${args.join(' ')} exited ${outcome.code}; full log: ${logPath}\n`);
    }

    return logPath === undefined ? outcome : { ...outcome, logPath };
  },
});

export interface AsyncCommandRunner {
  run(invocation: CommandInvocation): Promise<CommandResult>;
}

/** Like {@link createExecRunner}, but concurrent: for read-only queries that may run side by side. */
export const createAsyncExecRunner = (): AsyncCommandRunner => ({
  run: ({ command, args, cwd, env }) =>
    new Promise(done => {
      const { executable, argv } = resolveInvocation(command, args);

      execFile(
        executable,
        argv,
        { cwd, env: env === undefined ? process.env : { ...process.env, ...env }, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
        (error, stdout, stderr) => {
          const code = error ? (typeof error.code === 'number' ? error.code : 1) : 0;

          done({ code, stdout, stderr: stderr || (error && !stdout ? error.message : '') });
        },
      );
    }),
});

/**
 * Records every invocation it receives and answers via a caller-supplied
 * responder. Used by the release tests to script npm behaviour deterministically.
 */
export const createRecordingRunner = (
  responder: (invocation: CommandInvocation, index: number) => CommandResult,
): CommandRunner & { invocations: CommandInvocation[] } => {
  const invocations: CommandInvocation[] = [];

  return {
    invocations,
    run(invocation) {
      const index = invocations.length;
      invocations.push(invocation);

      return responder(invocation, index);
    },
  };
};

/** Convenience helper for fake responders. */
export const ok = (stdout = ''): CommandResult => ({ code: 0, stdout, stderr: '' });

/** Convenience helper for fake responders. */
export const fail = (stderr = 'error', code = 1): CommandResult => ({ code, stdout: '', stderr });
