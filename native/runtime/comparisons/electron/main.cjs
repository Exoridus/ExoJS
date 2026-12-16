/* Electron remains an optional comparative control outside the pnpm workspace. */
const { app, BrowserWindow, session } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

const started = performance.now();
const options = { url: '', debugPort: 0, devtools: false, gpuDiagnostics: false, exitAfterMs: 0, logFile: '', userData: '' };
const argv = process.argv.slice(2);
for (let index = 0; index < argv.length; index += 1) {
  const argument = argv[index];
  const value = () => {
    index += 1;
    if (index >= argv.length) {
      throw new Error(`Missing value after ${argument}`);
    }
    return argv[index];
  };
  if (argument === '--url') {
    options.url = value();
  } else if (argument === '--debug-port') {
    options.debugPort = Number(value());
    if (!Number.isInteger(options.debugPort) || options.debugPort < 1024 || options.debugPort > 65535) {
      throw new Error('Invalid comparison debug port');
    }
  } else if (argument === '--log-file') {
    options.logFile = path.resolve(value());
  } else if (argument === '--user-data') {
    options.userData = path.resolve(value());
  } else if (argument === '--exit-after-ms') {
    options.exitAfterMs = Number(value());
    if (!Number.isInteger(options.exitAfterMs) || options.exitAfterMs < 1 || options.exitAfterMs > 600000) {
      throw new Error('Invalid comparison lifetime');
    }
  } else if (argument === '--devtools') {
    options.devtools = true;
  } else if (argument === '--gpu-diagnostics') {
    options.gpuDiagnostics = true;
  } else {
    throw new Error(`Unknown comparison option: ${argument}`);
  }
}
const entry = new URL(options.url);
if (entry.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(entry.hostname) || entry.username || entry.password) {
  throw new Error('Electron comparison requires an explicit loopback HTTP URL');
}
if (options.logFile) {
  fs.mkdirSync(path.dirname(options.logFile), { recursive: true });
}
/** @param {string} event @param {Record<string, unknown>} [fields] */
const log = (event, fields = {}) => {
  const line = `${JSON.stringify({ event, elapsedMs: performance.now() - started, pid: process.pid, ...fields })}\n`;
  process.stderr.write(line);
  if (options.logFile) {
    fs.appendFileSync(options.logFile, line);
  }
};

app.enableSandbox();
if (options.userData) {
  fs.mkdirSync(options.userData, { recursive: true });
  app.setPath('userData', options.userData);
}
if (options.debugPort) {
  app.commandLine.appendSwitch('remote-debugging-address', '127.0.0.1');
  app.commandLine.appendSwitch('remote-debugging-port', String(options.debugPort));
}
if (options.gpuDiagnostics) {
  app.commandLine.appendSwitch('enable-webgpu-developer-features');
}
log('host.start', {
  host: 'electron-comparison',
  electronVersion: process.versions.electron,
  browserVersion: process.versions.chrome,
  nodeVersion: process.versions.node,
  gpuDiagnostics: options.gpuDiagnostics,
  debugPort: options.debugPort,
  nativeServices: false,
  browserStorage: 'persistent',
});

app
  .whenReady()
  .then(async () => {
    const browserSession = session.fromPartition('persist:exo-comparison');
    browserSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    browserSession.setPermissionCheckHandler(() => false);
    browserSession.on('will-download', event => event.preventDefault());
    const window = new BrowserWindow({
      width: 1280,
      height: 720,
      useContentSize: true,
      show: true,
      autoHideMenuBar: true,
      webPreferences: {
        session: browserSession,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        nodeIntegrationInWorker: false,
        webSecurity: true,
        allowRunningInsecureContent: false,
        devTools: options.devtools || Boolean(options.debugPort),
      },
    });
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    /** @param {Electron.Event} event @param {string} url */
    const restrictNavigation = (event, url) => {
      try {
        if (new URL(url).origin !== entry.origin) {
          event.preventDefault();
        }
      } catch {
        event.preventDefault();
      }
    };
    window.webContents.on('will-navigate', details => restrictNavigation(details, details.url));
    window.webContents.on('will-frame-navigate', details => restrictNavigation(details, details.url));
    window.webContents.on('will-redirect', details => restrictNavigation(details, details.url));
    window.webContents.on('will-attach-webview', event => event.preventDefault());
    window.webContents.on('render-process-gone', (_event, details) => {
      log('browser.process-failed', { ...details });
      app.exit(70);
    });
    window.webContents.on('did-fail-load', (_event, code, description, _url, isMainFrame) => {
      if (isMainFrame && code !== -3) {
        log('page.navigation', { success: false, error: code, description });
        app.exit(70);
      }
    });
    window.webContents.on('did-finish-load', () => log('page.navigation', { success: true }));
    log('browser.controller', { rendererPid: window.webContents.getOSProcessId() });
    if (options.devtools) {
      window.webContents.openDevTools({ mode: 'detach' });
    }
    await window.loadURL(entry.href);
    if (options.exitAfterMs) {
      setTimeout(() => window.close(), options.exitAfterMs);
    }
  })
  .catch(error => {
    log('host.fatal', { error: error.message });
    app.exit(70);
  });
app.on('window-all-closed', () => app.quit());
app.on('will-quit', () => log('host.exit', { code: 0 }));
