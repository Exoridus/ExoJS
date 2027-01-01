import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { Page } from 'playwright';
import { WebSocket } from 'ws';
import { once } from 'node:events';
import { socketWire } from '@codexo/exojs-server';
import { SessionClient } from '@codexo/exojs-server/client';
import { schema } from './session.ts';
import { launch } from './launch.ts';
import { start } from './server.ts';

let browser = await launch(true);
const errors: string[] = [];
const output = join(import.meta.dirname, '../../.workspace/voice');
mkdirSync(output, { recursive: true });
const receipt: Record<string, unknown> = { node: process.version, browser: browser.version() };
const until = async (label: string, check: () => boolean | Promise<boolean>) => {
  const begin = performance.now();
  do {
    if (await check()) return performance.now() - begin;
    await delay(20);
  } while (performance.now() - begin < 12000);
  throw new Error('Timed out waiting for ' + label);
};

async function open(url: string, compact = false) {
  const page = await browser.newPage({ viewport: compact ? { width: 500, height: 650 } : { width: 1250, height: 800 } });
  page.setDefaultTimeout(7500);
  page.on('crash', () => errors.push('Page crashed'));
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => {
    if (m.type() === 'error') errors.push(m.text());
  });
  await page.addInitScript(() => {
    const get = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    const tracks: MediaStreamTrack[] = [];
    Object.assign(window, { captureTracks: tracks });
    navigator.mediaDevices.getUserMedia = async constraints => {
      const stream = await get(constraints);
      tracks.push(...stream.getTracks());
      return stream;
    };
  });
  await page.goto(url);
  await page.click('#join');
  await page.waitForFunction(() => document.querySelector('#status')?.textContent === 'Mic off');
  return page;
}
const meter = async (page: Page) => Number(await page.getAttribute('#meter', 'data-level'));
const capture = (page: Page) =>
  page.evaluate(() => (window as unknown as { captureTracks: MediaStreamTrack[] }).captureTracks.map(t => t.readyState));

async function membership(lab: Awaited<ReturnType<typeof start>>) {
  const credential = new URL(lab.links[0]!).hash.slice(1);
  const join = async (grant: string) => {
    const ws = new WebSocket(lab.origin.replace('http', 'ws') + '/world', { origin: lab.origin });
    await once(ws, 'open');
    return SessionClient.join(socketWire(ws), schema, { session: 'inlet', credential: grant });
  };
  const pilot = await join(credential);
  const key = pilot.view[0]!;
  assert.notEqual(key, pilot.id);
  assert.notEqual(key, credential);
  await assert.rejects(join(credential));
  await assert.rejects(join(key));
  const ticket = async (target: string) => {
    assert(pilot.connection.send(JSON.stringify({ op: 'ticket', data: target, request: 1 })));
    let result: string | null | undefined;
    await until('private ticket response', () => {
      while (pilot.connection.queued) {
        const msg = JSON.parse(pilot.connection.receive()!.text);
        if (msg.op === 'ticket') result = msg.ticket;
      }
      return result !== undefined;
    });
    return result;
  };
  const other = await join(new URL(lab.links[1]!).hash.slice(1));
  assert.equal(await ticket(other.view[0]!), null);
  // The host still sees the first socket as open when the replacement arrives.
  const attach = async () => {
    const grant = await ticket(key);
    assert(grant);
    const socket = new WebSocket(lab.origin.replace('http', 'ws') + '/voice', { origin: lab.origin });
    await once(socket, 'open');
    const reply = once(socket, 'message', { signal: AbortSignal.timeout(5000) });
    socket.send(JSON.stringify({ id: 1, op: 'join', data: grant }));
    assert.equal(JSON.parse((await reply)[0].toString()).id, 1);
    return socket;
  };
  const old = await attach();
  const displaced = once(old, 'close', { signal: AbortSignal.timeout(5000) });
  const current = await attach();
  assert.equal((await displaced)[0], 4003);
  assert.equal(current.readyState, WebSocket.OPEN);
  assert.equal(lab.voice.peers.size, 1);
  const revoked = once(current, 'close', { signal: AbortSignal.timeout(5000) });
  const pending = await ticket(key);
  assert(pending);
  assert.equal(lab.world.redeem(pilot.resume.token), undefined);
  assert.equal(lab.world.redeem(credential), undefined);
  pilot.close();
  other.close();
  await until('membership revoked', () => !lab.world.read(key) && !lab.world.read(other.view[0]!));
  assert.equal((await revoked)[0], 4003);
  assert.equal(lab.world.redeem(pending), undefined);
  receipt.replacement = { liveSocketsAfterReplacement: 1, revokedOnLogout: true };
  const replacement = await join(credential);
  assert.notEqual(replacement.id, pilot.id);
  assert.notEqual(replacement.view[0], key);
  replacement.close();
  await until('replacement revoked', () => !lab.world.read(replacement.view[0]!));
}

async function media() {
  const lab = await start(0, false);
  const { voice, world, router } = lab;
  const peers = () => Array.from(voice.peers.values());
  const edges = () => peers().reduce((n, p) => n + Array.from(p.edges.values()).filter(e => e.ready && !e.consumer?.paused).length, 0);
  const stats = async () => {
    let rx = 0,
      tx = 0,
      mediaRx = 0,
      mediaTx = 0;
    for (const p of peers()) {
      for (const transport of [p.up!, p.down!]) {
        const s = (await transport.getStats()).find(s => s.type === 'transport')!;
        rx += s.bytesReceived;
        tx += s.bytesSent;
        mediaRx += s.rtpBytesReceived;
        mediaTx += s.rtpBytesSent;
      }
    }
    return { rx, tx, mediaRx, mediaTx };
  };
  try {
    await membership(lab);
    const denied = await new Promise<number>((resolve, reject) => {
      const socket = new WebSocket(lab.origin.replace('http', 'ws') + '/voice', { origin: lab.origin });
      socket.on('open', () => socket.send(JSON.stringify({ id: 1, op: 'join', data: 'Kite' })));
      socket.on('close', code => resolve(code));
      socket.on('error', reject);
    });
    assert.equal(denied, 4003);
    const pages: Page[] = [];
    for (const link of lab.links) pages.push(await open(link, pages.length > 0));
    const [a, b] = [pages[0]!, pages[1]!];
    const pilot = (name: string) => peers().find(p => world.read(p.key)?.name === name)!;
    const kite = pilot('Kite');
    let wren = pilot('Wren');
    assert.equal(voice.peers.size, 4);
    assert.equal(edges(), 0);
    const startTime = performance.now();
    await a.click('#signal');
    const first = await until('first decoded noise', async () => (await meter(b)) > 0.0005);
    receipt.firstAudioMs = performance.now() - startTime;
    receipt.afterClickMs = first;
    assert.equal(edges(), 3);
    const pulses: number[] = [],
      quiet: number[] = [];
    for (let i = 0; i < 5; i++) {
      await a.click('#mute');
      await until('paused', () => !!kite.producer?.paused);
      quiet.push(await until('mute quiet', async () => (await meter(b)) < 0.0001));
      assert.ok((await meter(b)) < 0.0001);
      const before = performance.now();
      await a.click('#mute');
      await until('heard', async () => (await meter(b)) > 0.0005);
      pulses.push(performance.now() - before);
    }
    receipt.clickToMeterMs = pulses;
    receipt.pauseToQuietMs = quiet;
    for (const page of pages.slice(1)) await page.click('#signal');
    await until(
      '4 producers / 12 consumers',
      () => edges() === 12 && peers().every(p => p.up?.dtlsState === 'connected' && p.down?.dtlsState === 'connected'),
    );
    await delay(1200);
    const before = await stats();
    const t = performance.now();
    await delay(5000);
    const after = await stats();
    const elapsed = performance.now() - t;
    const kbps = (k: keyof typeof before) => (8 * (after[k] - before[k])) / elapsed;
    receipt.steady = {
      before,
      after,
      elapsed,
      rxKbps: kbps('rx'),
      txKbps: kbps('tx'),
      rtpRxKbps: kbps('mediaRx'),
      rtpTxKbps: kbps('mediaTx'),
      producers: 4,
      consumers: edges(),
      meters: await Promise.all(pages.map(meter)),
      iceRtt: await Promise.all(pages.map(p => p.innerText('#rtt'))),
    };
    assert.ok(kbps('mediaTx') > kbps('mediaRx') * 2);
    for (const p of pages) {
      assert.deepEqual(await capture(p), []);
      assert.ok((await meter(p)) > 0.0001);
    }
    await a.screenshot({ path: join(output, 'crew.png') });
    await a.click('#team');
    await until('mutual team policy', () => edges() === 8 && kite.edges.size === 1);
    assert.ok(!kite.edges.has(wren.key) && !wren.edges.has(kite.key));
    await a.click('#team');
    await until('rejoin proximity', () => edges() === 12);
    await a.click('#deaf');
    await until('deafen', () => edges() === 9 && !!kite.producer?.paused);
    await a.click('#deaf');
    await until('restore', () => edges() === 12);
    world.set(kite.key, { publish: false });
    await until(
      'publish loss preserves incoming audio',
      async () =>
        edges() === 9 &&
        !kite.producer &&
        kite.edges.size === 3 &&
        (await meter(a)) > 0.0005 &&
        (await a.innerText('#status')) === 'Mic off',
    );
    world.set(kite.key, { publish: true });
    await a.click('#signal');
    await until('explicit republish after permission restored', () => edges() === 12);
    const cut = performance.now();
    world.set(wren.key, { room: 'away' });
    await until('room cutoff', () => edges() === 6 && !wren.edges.size);
    receipt.roomCutoffMs = performance.now() - cut;
    assert.ok(wren.down!.closed && wren.up!.closed);
    await until('revoked room', async () => (await b.innerText('#status')) === 'denied');
    assert.equal(await meter(b), 0);
    world.set(wren.key, { room: 'inlet' });
    await b.click('#join');
    await until('listen again', () => edges() === 9);
    wren = pilot('Wren');
    await b.click('#signal');
    await until('room readmission', () => edges() === 12);
    const oldUp = kite.up!,
      oldDown = kite.down!;
    const reconnect = performance.now();
    kite.socket.terminate();
    await until(
      'reconnected as listener',
      async () => oldUp.closed && oldDown.closed && edges() === 9 && !!pilot('Kite') && (await meter(a)) > 0.0005,
    );
    receipt.reconnectMs = performance.now() - reconnect;
    assert.equal(pilot('Kite').producer, undefined);
    assert.deepEqual(await capture(a), []);
    await a.click('#signal');
    await until('republish', () => edges() === 12);
    world.set(wren.key, { hidden: true });
    await until('hidden player removal', () => edges() === 6 && wren.down!.closed && wren.up!.closed && !voice.peers.has(wren.key));
    assert.ok(peers().every(p => !p.edges.has(wren.key)));
    await b.waitForFunction(() => document.querySelector('#status')?.textContent === 'denied');
    await b.click('#join');
    await delay(350);
    assert.ok(world.read(wren.key) && !voice.peers.has(wren.key));
    assert.equal(await b.innerText('#status'), 'denied');
    const cleanup = performance.now();
    await Promise.all(pages.map(p => p.close()));
    await until('zero SFU transports', async () => voice.peers.size === 0 && (await router.dump()).transportIds.length === 0);
    receipt.cleanup = {
      elapsedMs: performance.now() - cleanup,
      peers: voice.peers.size,
      transports: (await router.dump()).transportIds.length,
      adds: voice.added,
      drops: voice.removed,
    };
    assert.equal(voice.added, voice.removed);
    receipt.isolation = {
      invalidTicket: denied,
      teamEdges: 8,
      listenOnlyEdges: 9,
      deafEdges: 9,
      roomEdges: 6,
      roomTransportsClosed: true,
      hiddenEdges: 6,
    };
  } finally {
    lab.close();
  }
}

async function scene() {
  const lab = await start();
  try {
    const page = await open(lab.links[0]!);
    await until('west buoy', async () => (await meter(page)) > 0.0004);
    await delay(2100);
    for (const [width, height] of [
      [1366, 800],
      [800, 680],
      [390, 844],
    ] as const) {
      await page.setViewportSize({ width, height });
      await delay(250);
      await page.screenshot({ path: join(output, 'chart-' + width + '.png') });
    }
    const p = Array.from(lab.voice.peers.values()).find(p => lab.world.read(p.key)?.name === 'Kite')!;
    const voices = () => Array.from(p.edges.keys(), key => lab.world.read(key)?.name);
    assert.deepEqual(voices(), ['West buoy']);
    await page.keyboard.down('ArrowRight');
    await until('leave west', () => !p.edges.size);
    await until('hear east', async () => voices().includes('East buoy') && (await meter(page)) > 0.0005);
    await page.keyboard.up('ArrowRight');
    await page.click('#team');
    await until('cross-team denial', () => !p.edges.size);
    await page.click('#team');
    await until('east again', () => voices().includes('East buoy'));
    await page.setViewportSize({ width: 1250, height: 800 });
    await delay(250);
    await page.click('canvas', { position: { x: 350, y: 230 } });
    await until('pointer steering', () => voices().includes('West buoy'));
    assert.deepEqual(await capture(page), []);
    await page.waitForFunction(() => document.querySelectorAll('#device option').length > 1);
    const [id] = await page.selectOption('#device', { index: 1 });
    await page.click('#mic');
    await until('fake mic ready', () => !!p.producer?.paused);
    const actualDevice = await page.evaluate(
      () => (window as unknown as { captureTracks: MediaStreamTrack[] }).captureTracks[0]?.getSettings().deviceId,
    );
    assert.equal(actualDevice, id);
    await page.keyboard.down('v');
    await until('PTT', () => p.producer?.paused === false);
    await page.keyboard.up('v');
    await until('PTT release', () => !!p.producer?.paused);
    await page.click('#mode');
    await until('open mic', () => p.producer?.paused === false);
    await page.click('#mic');
    await until('capture release', () => !p.producer);
    assert.deepEqual(await capture(page), ['ended']);
    // Cancel an outstanding permission request, then return a late browser grant.
    await page.evaluate(() => {
      const get = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
      navigator.mediaDevices.getUserMedia = constraints =>
        new Promise(resolve => {
          window.addEventListener('lateGrant', () => resolve(get(constraints)), { once: true });
        });
    });
    await page.click('#mic');
    await page.waitForFunction(() => document.querySelector('#mic')?.textContent === 'Cancel');
    await page.click('#mic');
    await page.evaluate(() => window.dispatchEvent(new Event('lateGrant')));
    await until('late track stopped', async () => (await capture(page))[1] === 'ended');
    assert.equal(p.producer, undefined);
    await page.evaluate(() => {
      navigator.mediaDevices.getUserMedia = async () => {
        throw new DOMException('Denied', 'NotAllowedError');
      };
    });
    await page.click('#mic');
    await page.waitForFunction(() => document.querySelector('#status')?.textContent === 'Mic denied');
    assert.ok(!p.producer);
    await page.click('#join');
    await until('leave voice independently', () => !lab.voice.peers.size);
    assert.ok(lab.world.read(p.key));
    await page.click('#join');
    const buoys = () => Array.from(lab.voice.peers.values()).filter(peer => lab.world.read(peer.key)?.beacon && peer.producer);
    await until('both delegated publishers', () => buoys().length === 2);
    const publishers = buoys();
    lab.world.set(p.key, { hidden: true });
    await until('pilot and buoy revocation', () => !lab.voice.peers.size && publishers.every(peer => peer.up?.closed && peer.down?.closed));
    assert.equal((await lab.router.dump()).transportIds.length, 0);
    await page.close();
    receipt.scene = {
      route: ['West buoy', 'silence', 'East buoy', 'team denial', 'West buoy'],
      capture: 'Chromium fake device, device ID, PTT/open/release, release plus cancelled late grant, 2 ended tracks and injected denial',
      implicitCapture: 0,
      revokedBuoys: publishers.length,
    };
  } finally {
    lab.close();
  }
}

try {
  await media();
  await browser.close();
  browser = await launch(true, true);
  await scene();
  assert.deepEqual(errors, []);
  receipt.passed = true;
} finally {
  await browser.close();
  console.log(JSON.stringify({ ...receipt, errors }, null, 2));
}
