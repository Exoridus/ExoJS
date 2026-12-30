import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';
import type { BrowserWindowConstructorOptions } from 'electron';

const require = createRequire(import.meta.url);
const source = fs.readFileSync(new URL('./main.cjs', import.meta.url), 'utf8');

class TestApp extends EventEmitter {
  sandbox = false;
  exitCode: number | undefined;
  commandLine = { appendSwitch: () => {} };
  enableSandbox() {
    this.sandbox = true;
  }
  whenReady() {
    return Promise.resolve();
  }
  quit() {}
  exit(code: number) {
    this.exitCode = code;
  }
  setPath() {}
}

class TestSession extends EventEmitter {
  permissions: ((contents: unknown, permission: string, callback: (allowed: boolean) => void) => void) | undefined;
  check: (() => boolean) | undefined;
  setPermissionRequestHandler(handler: NonNullable<TestSession['permissions']>) {
    this.permissions = handler;
  }
  setPermissionCheckHandler(handler: NonNullable<TestSession['check']>) {
    this.check = handler;
  }
}

class TestContents extends EventEmitter {
  open: (() => { action: string }) | undefined;
  setWindowOpenHandler(handler: NonNullable<TestContents['open']>) {
    this.open = handler;
  }
  getOSProcessId() {
    return 123;
  }
  openDevTools() {}
}

class TestWindow {
  options: BrowserWindowConstructorOptions;
  webContents = new TestContents();
  url = '';
  constructor(options: BrowserWindowConstructorOptions) {
    this.options = options;
  }
  async loadURL(url: string) {
    this.url = url;
  }
}

const launch = async (args: string[]) => {
  const app = new TestApp();
  const browserSession = new TestSession();
  let window: TestWindow | undefined;
  class BrowserWindow extends TestWindow {
    constructor(options: BrowserWindowConstructorOptions) {
      super(options);
      window = this;
    }
  }
  vm.runInNewContext(
    source,
    {
      require: (name: string) =>
        name === 'electron' ? { app, BrowserWindow, session: { fromPartition: () => browserSession } } : require(name),
      process: {
        argv: ['electron', 'app', ...args],
        pid: 123,
        versions: { electron: '45.7.0', chrome: 'fixture', node: 'fixture' },
        stderr: { write: () => {} },
      },
      performance,
      URL,
      setTimeout,
    },
    { filename: 'main.cjs' },
  );
  await new Promise(setImmediate);
  assert.ok(window);
  return { app, window, browserSession };
};

test('comparison renderer has no Node or native capability bridge', async () => {
  const { app, window, browserSession } = await launch(['--url', 'http://127.0.0.1:5173/consumer']);
  assert.ok(window.options.webPreferences);
  assert.equal(app.sandbox, true);
  assert.equal(window.options.webPreferences.sandbox, true);
  assert.equal(window.options.webPreferences.contextIsolation, true);
  assert.equal(window.options.webPreferences.nodeIntegration, false);
  assert.equal(window.options.webPreferences.nodeIntegrationInWorker, false);
  assert.equal(window.options.webPreferences.webSecurity, true);
  assert.equal(window.options.webPreferences.preload, undefined);
  assert.equal(browserSession.check?.(), false);
  let permission;
  browserSession.permissions?.(null, 'camera', allowed => {
    permission = allowed;
  });
  assert.equal(permission, false);
  assert.equal(window.webContents.open?.().action, 'deny');
});

test('current Electron navigation event shape restricts frames and redirects', async () => {
  const { window } = await launch(['--url', 'http://127.0.0.1:5173/consumer']);
  for (const event of ['will-navigate', 'will-frame-navigate', 'will-redirect']) {
    for (const [url, expected] of [
      ['http://127.0.0.1:5173/next', false],
      ['https://example.com/', true],
      ['file:///C:/Windows/win.ini', true],
    ]) {
      let prevented = false;
      window.webContents.emit(event, {
        url,
        preventDefault: () => {
          prevented = true;
        },
      });
      assert.equal(prevented, expected, `${event}: ${url}`);
    }
  }
});

test('comparison rejects remote origins, loopback lookalikes and credentials', async () => {
  for (const url of ['https://example.com/', 'http://localhost.example.com/', 'http://user:password@localhost:5173/']) {
    await assert.rejects(launch(['--url', url]), /explicit loopback HTTP URL/);
  }
});

test('comparison rejects invalid debugger ports and unsupported browser switches', async () => {
  await assert.rejects(launch(['--url', 'http://localhost:5173/', '--debug-port', 'abc']), /Invalid comparison debug port/);
  await assert.rejects(launch(['--url', 'http://localhost:5173/', '--no-sandbox']), /Unknown comparison option/);
});
