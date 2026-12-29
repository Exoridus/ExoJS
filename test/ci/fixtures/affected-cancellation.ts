import { spawn } from 'node:child_process';
import { existsSync, readFileSync, watch } from 'node:fs';
import { join, resolve } from 'node:path';

import { expect, onTestFinished } from 'vitest';

// Keep each phase open until the real cancellation arrives. A sleep can end
// before the parent is scheduled, especially during parallel CLI tests.
export const runningTest = `
import { writeFileSync } from 'node:fs';
import { it } from 'vitest';

it('running', async ({ signal }) => {
  writeFileSync('.workspace/executed', 'yes');
  writeFileSync('.workspace/started', 'yes');
  if (!signal.aborted) await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
});
`;

export const startupConfig = `
import { writeFileSync } from 'node:fs';

export default async () => {
  await new Promise(resolve => {
    process.on('message', message => {
      if (message?.type === 'affected-run-cancel') resolve();
    });
    process.once('disconnect', resolve);
    writeFileSync('.workspace/started', 'yes');
  });
  return {
    cacheDir: '.cache/vite',
    plugins: [{ name: 'cleanup-probe', closeBundle() { writeFileSync('.workspace/closed', 'yes'); } }],
    test: { name: 'fixture', include: ['test/*.test.ts'], maxWorkers: 1 },
  };
};
`;

export const cancelWhenStarted = async (
  root: string,
  args: string[],
  transport: 'signal' | 'controller',
  signal: 'SIGINT' | 'SIGTERM',
  env = process.env,
): Promise<void> => {
  const child = spawn(process.execPath, transport === 'controller' ? [resolve('test/ci/fixtures/affected-controller.ts'), ...args] : args, {
    cwd: root,
    env,
    stdio: transport === 'controller' ? ['ignore', 'pipe', 'pipe', 'ipc'] : ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout!.on('data', chunk => {
    output += String(chunk);
  });
  child.stderr!.on('data', chunk => {
    output += String(chunk);
  });
  const completed = new Promise<number | null>((resolvePromise, reject) => {
    child.once('error', reject);
    child.once('close', resolvePromise);
  });

  // Use the test's deadline for the whole lifecycle, including a stalled child.
  onTestFinished(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGKILL');
      await completed;
    }
  });

  const started = join(root, '.workspace/started');
  const watcher = watch(join(root, '.workspace'));
  onTestFinished(() => {
    watcher.close();
  });

  try {
    const ready = new Promise<void>((resolvePromise, reject) => {
      const check = () => {
        if (existsSync(started)) {
          resolvePromise();
        }
      };

      watcher.on('error', reject);
      watcher.on('change', check);
      check();
    });
    await Promise.race([ready, completed]);
  } finally {
    watcher.close();
  }

  expect({ started: existsSync(started), output }).toMatchObject({ started: true });

  if (transport === 'controller') {
    child.send(signal);
  } else {
    child.kill(signal);
  }

  expect({ code: await completed, output }).toMatchObject({ code: signal === 'SIGINT' ? 130 : 143 });
  expect(readFileSync(join(root, '.workspace/closed'), 'utf8')).toBe('yes');
};
