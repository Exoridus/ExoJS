import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';

const mode = process.argv[2];
const pidFile = process.argv[3];

if (process.env['EXOJS_VALIDATION_DIAGNOSTICS'] === '1' && (mode === 'tree' || mode === 'stubborn')) {
  process.stderr.write(`validation-fixture-node ${JSON.stringify({ mode, version: process.version, execPath: process.execPath })}\n`);
}

if (mode === 'streams') {
  process.stdout.write(`stdout:${process.env['EXOJS_OUTPUT']}\n`);
  process.stderr.write('stderr\n');
} else if (mode === 'failure') {
  for (let i = 0; i < 125; i++) {
    process.stdout.write(`line-${i}\n`);
  }

  process.stdout.write('last-line');
  process.exitCode = 7;
} else if (mode === 'lookalike') {
  // A supervised command's own output can carry the supervisor's line shapes
  // without being an announcement of anything.
  process.stdout.write('PASS stage one\n');
  process.stderr.write('RUN benchmark\n');
} else if (mode === 'long-line') {
  process.stdout.write('x'.repeat(200_000));
  process.exitCode = 7;
} else if (mode === 'sleep' || mode === 'stubborn') {
  if (mode === 'stubborn') {
    process.on('SIGTERM', () => {});
  }

  if (pidFile) {
    writeFileSync(pidFile, String(process.pid));
  }

  process.stdout.write('ready\n');
  // Bounded even when testing the old supervisor, which has no timeout.
  setTimeout(
    () => {
      if (pidFile) {
        writeFileSync(`${pidFile}.expired`, 'expired');
      }

      process.exit(0);
    },
    process.platform === 'win32' ? 15_000 : 1800,
  );
} else if (mode === 'tree' || mode === 'orphan' || mode === 'detached-tree' || mode === 'quiet-tree') {
  const child = spawn(process.execPath, [import.meta.filename, 'stubborn', pidFile!], {
    stdio: mode === 'quiet-tree' ? 'ignore' : ['ignore', 'inherit', 'inherit'],
    // On Windows libuv kills non-detached children when the launcher exits.
    // On POSIX the orphan must stay in the supervisor's process group.
    detached: mode === 'detached-tree' || (mode === 'orphan' && process.platform === 'win32'),
  });
  process.stdout.write(`child=${child.pid}\n`);

  if (mode === 'orphan') {
    // Exiting while the create request is still in flight leaves no descendant at all on Windows,
    // which would make the ownership check pass without ever exercising a surviving orphan.
    child.once('spawn', () => process.exit(0));
    child.once('error', () => process.exit(1));
  } else {
    setTimeout(
      () => {
        if (pidFile) {
          writeFileSync(`${pidFile}.root-expired`, 'expired');
        }

        process.exit(0);
      },
      process.platform === 'win32' ? 15_100 : 1900,
    );
  }
} else {
  throw new Error(`Unknown validation fixture: ${mode}`);
}
