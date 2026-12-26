import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { copyFile, lstat, mkdir, open, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export interface FileEntry {
  path: string;
  bytes: number;
  sha256: string;
}
export interface RuntimeInputs {
  runtime: string;
  inventory: string;
  archive: string;
  lock?: string;
}
export interface StageOptions extends RuntimeInputs {
  host: string;
  notices: string;
  manifest: string;
  content: string;
  out: string;
  executableName?: string;
}
type OptionalFixedInputs = 'notices' | 'archive' | 'inventory';
type PortableStageOptions = Omit<StageOptions, OptionalFixedInputs> & Partial<Pick<StageOptions, OptionalFixedInputs>>;

export interface LaunchOptions {
  manifest: string;
  url?: string;
  devtools?: boolean;
  debugPort?: number;
  logFile?: string;
  gpuDiagnostics?: boolean;
  exitAfterMs?: number;
}
export interface PackagingManifest {
  formatVersion: number;
  id: string;
  name: string;
  version: string;
  content?: string;
  entry?: string;
  runtime?: { path?: string; distribution?: string };
  profile?: string;
}

const here = path.dirname(fileURLToPath(import.meta.url));
const defaultLock = path.join(here, '../dependencies.lock.json');

export const sha256File = async (filename: string) => {
  const hash = createHash('sha256');

  for await (const chunk of createReadStream(filename)) {
    hash.update(chunk);
  }

  return hash.digest('hex');
};

const portablePath = (value: string) => {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    Buffer.byteLength(value) > 2048 ||
    /[\\%\u0000-\u001f\u007f:?*<>|"#]/u.test(value) ||
    /[\uD800-\uDFFF]/u.test(value.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]/gu, ''))
  ) {
    throw new Error('Artifact paths must be portable relative paths.');
  }

  for (const segment of value.split('/')) {
    if (
      segment === '' ||
      segment === '.' ||
      segment === '..' ||
      Buffer.byteLength(segment) > 255 ||
      /[ .]$/u.test(segment) ||
      /^(?:con|prn|aux|nul|clock\$|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/iu.test(segment)
    ) {
      throw new Error('Artifact path contains an invalid component.');
    }
  }

  return value;
};

const sameOrAncestor = (parent: string, child: string): boolean => child === parent || child.startsWith(`${parent}/`);

/** Validates names before copying a directory into a case-insensitive Windows distribution. */
export const validateInventoryPaths = (names: readonly string[]): void => {
  const seen = new Set<string>();

  for (const name of names) {
    const key = portablePath(name).toLowerCase();

    if (seen.has(key)) {
      throw new Error(`Windows filename collision: ${name}`);
    }

    seen.add(key);
  }
};

/** Includes equality and follows the selected filesystem's drive and case rules. */
export const isOutputInsideInput = (
  input: string,
  output: string,
  platform: 'win32' | 'posix' = process.platform === 'win32' ? 'win32' : 'posix',
): boolean => {
  const paths = platform === 'win32' ? path.win32 : path.posix;
  const relative = paths.relative(paths.resolve(input), paths.resolve(output));

  return relative === '' || (relative !== '..' && !relative.startsWith(`..${paths.sep}`) && !paths.isAbsolute(relative));
};

/** Packaging preflight only. The native executable remains the authority for the full manifest schema. */
export const validatePackagingManifest = (manifest: PackagingManifest) => {
  if (manifest === null || typeof manifest !== 'object' || Array.isArray(manifest) || manifest.formatVersion !== 1) {
    throw new Error('Expected application manifest formatVersion 1.');
  }

  if (
    typeof manifest.id !== 'string' ||
    manifest.id.length > 128 ||
    !/^[a-z][a-z0-9.-]*\.[a-z0-9-]+$/u.test(manifest.id) ||
    manifest.id.includes('..')
  ) {
    throw new Error('Application id must be a lowercase reverse-domain identifier.');
  }

  for (const name of ['name', 'version'] as const) {
    if (typeof manifest[name] !== 'string' || manifest[name].length === 0 || Buffer.byteLength(manifest[name]) > 4096) {
      throw new Error(`Missing or invalid application ${name}.`);
    }
  }

  const content = portablePath(manifest.content ?? 'game');
  const entry = portablePath(manifest.entry ?? 'index.html');
  const runtime = portablePath(manifest.runtime?.path ?? 'runtime');

  if (!entry.toLowerCase().endsWith('.html')) {
    throw new Error('Application entry must be an HTML file.');
  }

  const distribution = manifest.runtime?.distribution ?? 'fixed';
  if (distribution !== 'fixed' && distribution !== 'cef') {
    throw new Error('Portable artifacts must include the complete Fixed Version or CEF runtime.');
  }
  if (distribution === 'cef' && manifest.runtime?.path !== undefined) {
    throw new Error('CEF is bundled alongside its application executable.');
  }

  const occupied = [content.toLowerCase(), 'application.json', 'artifact.json', 'notices'];
  if (distribution === 'fixed') occupied.push(runtime.toLowerCase());

  for (let index = 0; index < occupied.length; index++) {
    for (let other = index + 1; other < occupied.length; other++) {
      if (sameOrAncestor(occupied[index], occupied[other]) || sameOrAncestor(occupied[other], occupied[index])) {
        throw new Error('Application, runtime and metadata destinations must not overlap.');
      }
    }
  }

  return { content, entry, runtime, distribution };
};

/** Recursively inventories regular files; never follows links or accepts case-colliding Windows paths. */
export const inventoryTree = async (directory: string) => {
  const base = path.resolve(directory);
  const rootStat = await lstat(base);

  if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) {
    throw new Error('Artifact input must be a real directory.');
  }

  const files: FileEntry[] = [];
  const walk = async (relative: string): Promise<void> => {
    const entries = await readdir(path.join(base, relative), { withFileTypes: true });
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    validateInventoryPaths(entries.map(entry => (relative === '' ? entry.name : `${relative}/${entry.name}`)));

    for (const entry of entries) {
      const name = relative === '' ? entry.name : `${relative}/${entry.name}`;

      if (entry.isSymbolicLink()) {
        throw new Error(`Artifact links are forbidden: ${name}`);
      }

      if (entry.isDirectory()) {
        await walk(name);
      } else if (entry.isFile()) {
        const absolute = path.join(base, name);
        files.push({ path: name, bytes: (await stat(absolute)).size, sha256: await sha256File(absolute) });
      } else {
        throw new Error(`Artifact special files are forbidden: ${name}`);
      }
    }
  };
  await walk('');

  return files;
};

/** Canonical root binds the extracted file inventory to the reviewed dependency lock. */
export const hashInventory = (files: readonly FileEntry[]): string =>
  createHash('sha256')
    .update(
      [...files]
        .sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0))
        .map(file => `${file.path}\t${file.bytes}\t${file.sha256}\n`)
        .join(''),
      'utf8',
    )
    .digest('hex');

export const verifyRuntimeInventory = async ({ runtime, inventory, archive, lock = defaultLock }: RuntimeInputs) => {
  const pinned = JSON.parse(await readFile(lock, 'utf8')).webview2Fixed;
  const expected = JSON.parse(await readFile(inventory, 'utf8'));

  if (
    (expected.version ?? expected.runtimeVersion) !== pinned.version ||
    expected.architecture !== pinned.architecture ||
    !Array.isArray(expected.files)
  ) {
    throw new Error('Runtime inventory version/architecture does not match the dependency lock.');
  }

  const archiveStat = await stat(archive);

  if (archiveStat.size !== pinned.archiveBytes || (await sha256File(archive)) !== pinned.sha256) {
    throw new Error('The Fixed Version archive failed pinned SHA-256 verification.');
  }

  const prefix = `${pinned.archiveRoot}/`;
  const expectedFiles = new Map();

  for (const item of expected.files) {
    const relative = portablePath(item.path.startsWith(prefix) ? item.path.slice(prefix.length) : item.path);

    if (
      expectedFiles.has(relative.toLowerCase()) ||
      !Number.isSafeInteger(item.bytes) ||
      item.bytes < 0 ||
      !/^[a-f0-9]{64}$/u.test(item.sha256)
    ) {
      throw new Error('Runtime inventory contains duplicate or invalid entries.');
    }

    expectedFiles.set(relative.toLowerCase(), { ...item, path: relative });
  }

  const actual = await inventoryTree(runtime);
  const totalBytes = actual.reduce((sum, item) => sum + item.bytes, 0);
  const treeSha256 = hashInventory(actual);

  if (!/^[a-f0-9]{64}$/u.test(pinned.extractedTreeSha256) || treeSha256 !== pinned.extractedTreeSha256) {
    throw new Error('Extracted runtime tree failed the pinned inventory root hash.');
  }

  if (actual.length !== pinned.extractedFileCount || expectedFiles.size !== actual.length || totalBytes !== pinned.extractedFileBytes) {
    throw new Error('The complete runtime file count/footprint differs from the locked distribution.');
  }

  for (const item of actual) {
    const expectedFile = expectedFiles.get(item.path.toLowerCase());

    if (
      expectedFile === undefined ||
      expectedFile.path !== item.path ||
      item.bytes !== expectedFile.bytes ||
      item.sha256 !== expectedFile.sha256
    ) {
      throw new Error(`Fixed Version runtime content failed verification: ${item.path}`);
    }
  }

  return {
    runtime: 'webview2-fixed',
    version: pinned.version,
    platform: pinned.platform,
    architecture: pinned.architecture,
    archiveSha256: pinned.sha256,
    treeSha256,
    archiveBytes: pinned.archiveBytes,
    installedBytes: totalBytes,
    files: actual,
  };
};

/** Verifies the flattened CEF browser payload, including the sandbox bootstrap and vendor notices. */
export const verifyCefRuntime = async (runtime: string, lock = defaultLock) => {
  const pinned = JSON.parse(await readFile(lock, 'utf8')).cefWindows;
  const buildFiles = new Set([
    'bootstrapc.exe',
    'libcef.lib',
    'exo-cef.exe',
    'exo-cef.dll',
    'exo-cef.ico',
    'ExoJS-LICENSE.txt',
    'nlohmann-json-LICENSE.txt',
    'debug.log',
  ]);
  const files = (await inventoryTree(runtime)).filter(file => !buildFiles.has(file.path));
  const installedBytes = files.reduce((sum, file) => sum + file.bytes, 0);
  const treeSha256 = hashInventory(files);

  if (
    files.length !== pinned.redistributionFileCount ||
    installedBytes !== pinned.redistributionBytes ||
    treeSha256 !== pinned.redistributionTreeSha256
  ) {
    throw new Error('CEF browser payload failed its pinned redistribution inventory.');
  }

  return {
    runtime: 'cef',
    version: pinned.version,
    browserVersion: pinned.chromiumVersion,
    platform: pinned.platform,
    architecture: pinned.architecture,
    archiveSha256: pinned.sha256,
    archiveBytes: pinned.archiveBytes,
    installedBytes,
    treeSha256,
    files,
  };
};

const inspectWindowsHost = async (filename: string) => {
  const info = await lstat(filename);

  if (!info.isFile() || info.isSymbolicLink()) {
    throw new Error('Native host must be a regular Windows executable.');
  }

  const handle = await open(filename, 'r');

  try {
    const dos = Buffer.alloc(64);
    const { bytesRead } = await handle.read(dos, 0, 64, 0);

    if (bytesRead !== 64 || dos.toString('ascii', 0, 2) !== 'MZ') {
      throw new Error('Native host is not a Windows PE executable.');
    }

    const offset = dos.readUInt32LE(60);

    if (offset < 64 || offset > info.size - 6) {
      throw new Error('Native host has an invalid PE header.');
    }

    const header = Buffer.alloc(6);
    const pe = await handle.read(header, 0, 6, offset);

    if (pe.bytesRead !== 6 || header.toString('ascii', 0, 4) !== 'PE\0\0' || header.readUInt16LE(4) !== 0x8664) {
      throw new Error('Native host is not a Windows x64 PE executable.');
    }
  } finally {
    await handle.close();
  }

  return {
    bytes: info.size,
    sha256: await sha256File(filename),
    platform: 'windows',
    architecture: 'x64',
    executionQualification: 'pending',
    signatureQualification: 'not-checked',
  };
};

const copyInventory = async (source: string, destination: string, files: readonly FileEntry[]) => {
  await mkdir(destination, { recursive: true });

  for (const file of files) {
    const target = path.join(destination, file.path);
    await mkdir(path.dirname(target), { recursive: true });
    await copyFile(path.join(source, file.path), target);

    if ((await sha256File(target)) !== file.sha256) {
      throw new Error(`Artifact changed while being copied: ${file.path}`);
    }
  }
};

/** Stages a complete portable directory; installer creation and publishing remain outside this adapter. */
export const stagePortable = async ({
  host,
  notices,
  runtime,
  inventory,
  archive,
  manifest,
  content,
  out,
  executableName = 'ExoRuntime.exe',
  lock = defaultLock,
}: PortableStageOptions) => {
  for (const [name, value] of Object.entries({ host, runtime, manifest, content, out })) {
    if (typeof value !== 'string' || value === '') {
      throw new Error(`Missing portable artifact input: ${name}`);
    }
  }

  portablePath(executableName);

  if (executableName.includes('/') || !executableName.toLowerCase().endsWith('.exe')) {
    throw new Error('Portable executableName must be a simple .exe filename.');
  }

  const manifestBytes = await readFile(manifest);

  if (manifestBytes.length > 65536) {
    throw new Error('Application manifest exceeds the native byte limit.');
  }

  const configuration = JSON.parse(manifestBytes.toString('utf8'));
  const destinations = validatePackagingManifest(configuration);
  const cef = destinations.distribution === 'cef';
  if (!cef && (!notices || !inventory || !archive)) {
    throw new Error('Fixed Version staging requires --notices, --inventory and --archive.');
  }
  if (cef && path.resolve(path.dirname(host)) !== path.resolve(runtime)) {
    throw new Error('CEF staging requires the executable beside the CEF build payload.');
  }
  const collisionNames = [destinations.content, 'notices', 'application.json', 'artifact.json'];
  if (!cef) collisionNames.push(destinations.runtime);

  if (
    collisionNames.some(
      name =>
        sameOrAncestor(executableName.toLowerCase(), name.toLowerCase()) ||
        sameOrAncestor(name.toLowerCase(), executableName.toLowerCase()),
    )
  ) {
    throw new Error('Executable filename collides with another package destination.');
  }

  const destination = path.resolve(out);

  for (const directory of [content, runtime, notices ?? runtime]) {
    if (isOutputInsideInput(directory, destination)) {
      throw new Error('Portable output must not be inside an input tree.');
    }
  }

  if (
    await lstat(destination).then(
      () => true,
      error => {
        if (error.code === 'ENOENT') {
          return false;
        }
        throw error;
      },
    )
  ) {
    throw new Error('Portable destination already exists. Use a fresh output directory.');
  }

  const hostIdentity = await inspectWindowsHost(host);
  const runtimeIdentity = cef
    ? await verifyCefRuntime(runtime, lock)
    : await verifyRuntimeInventory({ runtime, inventory: inventory!, archive: archive!, lock });
  const contentFiles = await inventoryTree(content);
  const noticeDirectory = cef ? runtime : notices!;
  const requiredNotices = cef
    ? ['ExoJS-LICENSE.txt', 'nlohmann-json-LICENSE.txt']
    : ['WebView2-SDK-LICENSE.txt', 'WebView2-SDK-NOTICE.txt'];
  const allNoticeFiles = await inventoryTree(noticeDirectory);
  const noticeFiles = cef ? allNoticeFiles.filter(file => requiredNotices.includes(file.path)) : allNoticeFiles;
  const clientName = cef ? `${path.parse(executableName).name}.dll` : undefined;
  const client = clientName ? { file: clientName, ...(await inspectWindowsHost(path.join(runtime, 'exo-cef.dll'))) } : undefined;
  const runtimeFiles = cef ? runtimeIdentity.files.filter(file => file.path !== 'bootstrap.exe') : runtimeIdentity.files;
  if (clientName) {
    if (runtimeIdentity.files.find(file => file.path === 'bootstrap.exe')?.sha256 !== hostIdentity.sha256) {
      throw new Error('CEF executable differs from the pinned official sandbox bootstrap.');
    }
    const rootFiles = runtimeFiles.map(file => file.path.split('/')[0]);
    const occupied = [...collisionNames, executableName, clientName].map(name => name.toLowerCase());
    if (rootFiles.some(file => occupied.some(name => sameOrAncestor(file.toLowerCase(), name)))) {
      throw new Error('CEF browser files collide with an application, executable or metadata destination.');
    }
    if (
      collisionNames.some(name => {
        const key = name.toLowerCase();
        const clientKey = clientName.toLowerCase();
        return sameOrAncestor(key, clientKey) || sameOrAncestor(clientKey, key);
      })
    )
      throw new Error('CEF client filename collides with another package destination.');
  }

  if (!contentFiles.some(file => file.path === destinations.entry)) {
    throw new Error('Built application entry is missing from the content tree.');
  }

  for (const required of requiredNotices) {
    if (!noticeFiles.some(file => file.path === required)) {
      throw new Error(`Install the native CMake target with its required notice: ${required}`);
    }
  }

  const temporary = `${destination}.staging-${randomUUID()}`;
  await mkdir(temporary, { recursive: true });

  try {
    const stagedHost = path.join(temporary, executableName);
    await copyFile(host, stagedHost);

    if ((await sha256File(stagedHost)) !== hostIdentity.sha256) {
      throw new Error('Native executable changed during staging.');
    }

    const icon = cef ? allNoticeFiles.find(file => file.path === 'exo-cef.ico') : undefined;
    let brandedHost;
    if (icon) {
      if (process.platform !== 'win32') throw new Error('CEF icon resources must be staged on Windows.');
      await copyInventory(runtime, temporary, [icon]);
      const stagedIcon = path.join(temporary, icon.path);
      execFileSync(
        path.join(process.env.SystemRoot ?? 'C:/Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe'),
        [
          '-NoProfile',
          '-NonInteractive',
          '-File',
          fileURLToPath(new URL('./brand-cef.ps1', import.meta.url)),
          '-Executable',
          stagedHost,
          '-Icon',
          stagedIcon,
        ],
        { windowsHide: true },
      );
      await rm(stagedIcon);
      brandedHost = {
        ...(await inspectWindowsHost(stagedHost)),
        bootstrapSha256: hostIdentity.sha256,
        iconSha256: icon.sha256,
      };
    }

    if (client) {
      const clientPath = path.join(temporary, client.file);
      await copyFile(path.join(runtime, 'exo-cef.dll'), clientPath);
      if ((await sha256File(clientPath)) !== client.sha256) throw new Error('CEF client changed during staging.');
    }
    await copyInventory(runtime, cef ? temporary : path.join(temporary, destinations.runtime), runtimeFiles);
    await copyInventory(content, path.join(temporary, destinations.content), contentFiles);
    await copyInventory(noticeDirectory, path.join(temporary, 'notices'), noticeFiles);
    await writeFile(path.join(temporary, 'application.json'), manifestBytes);
    const artifact = {
      formatVersion: 1,
      application: {
        id: configuration.id,
        version: configuration.version,
        profile: configuration.profile ?? 'release',
        manifestSha256: createHash('sha256').update(manifestBytes).digest('hex'),
      },
      host: { file: executableName, ...(brandedHost ?? hostIdentity), client },
      runtime: cef
        ? {
            ...runtimeIdentity,
            pinnedTreeSha256: runtimeIdentity.treeSha256,
            treeSha256: hashInventory(runtimeFiles),
            installedBytes: runtimeIdentity.installedBytes - hostIdentity.bytes,
            files: runtimeFiles,
          }
        : runtimeIdentity,
      content: { files: contentFiles, totalBytes: contentFiles.reduce((sum, item) => sum + item.bytes, 0) },
      notices: noticeFiles,
      qualification: {
        nativeExecution: 'pending',
        graphics: 'pending',
        offlineStartup: 'pending',
        signing: 'not-checked',
        installer: 'not-produced',
        stores: 'not-qualified',
      },
    };
    await writeFile(path.join(temporary, 'artifact.json'), `${JSON.stringify(artifact, null, 2)}\n`);
    await rename(temporary, destination);

    return {
      output: destination,
      executable: path.join(destination, executableName),
      artifact: path.join(destination, 'artifact.json'),
      runtimeBytes: artifact.runtime.installedBytes,
      hostBytes: artifact.host.bytes + (client?.bytes ?? 0),
      applicationBytes: artifact.content.totalBytes,
      qualification: artifact.qualification,
    };
  } catch (error) {
    await rm(temporary, { recursive: true, force: true });
    throw error;
  }
};

/** Session C adapter: exact argv with no shell interpolation or arbitrary browser switches. */
export const desktopLaunchArguments = ({
  manifest,
  url,
  devtools = false,
  debugPort,
  logFile,
  gpuDiagnostics = false,
  exitAfterMs,
}: LaunchOptions) => {
  if (typeof manifest !== 'string' || manifest === '') {
    throw new Error('Desktop launch requires an application manifest.');
  }

  const argv = ['--app', path.resolve(manifest)];

  if (url !== undefined) {
    const target = new URL(url);

    if (
      target.protocol !== 'http:' ||
      !['127.0.0.1', '[::1]', 'localhost'].includes(target.hostname) ||
      target.username !== '' ||
      target.password !== '' ||
      target.port === ''
    ) {
      throw new Error('Development launch URLs must use explicit loopback HTTP origins.');
    }

    argv.push('--url', target.href);
  }

  if (devtools) {
    argv.push('--devtools');
  }

  if (debugPort !== undefined) {
    if (!Number.isInteger(debugPort) || debugPort < 1024 || debugPort > 65535) {
      throw new Error('Invalid loopback debugging port.');
    }

    argv.push('--debug-port', String(debugPort));
  }

  if (logFile !== undefined) {
    argv.push('--log-file', path.resolve(logFile));
  }

  if (gpuDiagnostics) {
    argv.push('--gpu-diagnostics');
  }

  if (exitAfterMs !== undefined) {
    if (!Number.isInteger(exitAfterMs) || exitAfterMs < 1 || exitAfterMs > 600000) {
      throw new Error('Invalid bounded launch duration.');
    }

    argv.push('--exit-after-ms', String(exitAfterMs));
  }

  return argv;
};

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const options: Record<string, string> = {};
  const values = process.argv.slice(2);

  for (let index = 0; index < values.length; index += 2) {
    const flag = values[index];

    if (
      ![
        '--host',
        '--notices',
        '--runtime',
        '--inventory',
        '--archive',
        '--manifest',
        '--content',
        '--out',
        '--executable-name',
        '--lock',
      ].includes(flag) ||
      values[index + 1] === undefined
    ) {
      throw new Error(
        'Usage: runtime-artifacts.ts --host EXE --runtime DIR --manifest JSON --content DIR --out DIR [--executable-name Game.exe] [--lock JSON] [--notices DIR --inventory JSON --archive CAB (WebView2)]',
      );
    }

    options[flag === '--executable-name' ? 'executableName' : flag.slice(2)] = values[index + 1];
  }

  console.log(JSON.stringify(await stagePortable(options as unknown as PortableStageOptions), null, 2));
}
