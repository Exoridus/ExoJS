# Local agent audition

Use a trusted local checkout and only audio you have permission to share with your model host. The site has no model credentials or audio endpoint. A developer controls one dedicated Chromium page over Playwright's private pipe. The host can control that browser. Do not use a personal browser profile or load untrusted scripts there.

## Start

After the workspace build, run `pnpm --dir site dev --host 127.0.0.1` on port 4321. From the repository root in an MCP Node REPL with Node 24, Playwright and native `emitAudio` support, run the following in a persistent session.

```js
const { createRequire } = await import('node:module');
const req = createRequire(nodeRepl.cwd + '/site/package.json');
const { chromium } = req('playwright');
const { connectStudio } = req('./scripts/music-studio-agent.ts');
const browser = await chromium.launch({ headless: false, args: ['--enable-blink-features=WebMCP'] });
const page = await browser.newPage();
page.on('dialog', d => nodeRepl.write(d.message()));
const studio = await connectStudio(page);
```

The dialog listener keeps Playwright from dismissing native approval prompts automatically. Review each prompt in the visible browser. If dialogs are inaccessible, close the session. Never auto-approve a user's edits. Click **Enable for 10 minutes** in Studio. Choose File > New project or open your own editable score. Keep the tab visible. Use **Cancel capture** to abort or **Disconnect** to revoke. Save the project before closing the temporary browser with `await browser.close()`.

The relay pins the exact top-level development URL. Only the first attachment gets the in-page retrieval function. The page and its same-origin scripts are trusted. A fresh document requires a new connection and consent. The normal site does not provide capture. No direct MCP server registration is needed for this route.

## Listen, change one thing, compare

1. Read `await studio.call({name:'get_project_summary'})`. Confirm the score, loop, revision and track indices. For the original **Offbeat** exercise on an empty default Upright project, run `await req('./scripts/music-studio-exercise.ts').writeExercise(studio)`. This enters 16 notes through the existing individually approved commands. For longer existing scores use the normal project import. The listening loop needs a single edit per comparison, so it adds no bulk mutation or extra history format.
2. Use the same absolute quarter-note interval and mixer settings for A and B. At 120 BPM the example covers five seconds. Allow at least 30 seconds plus approval time for the host tool call.

```js
const listen = async revision => {
  const meta = await studio.call({ name: 'capture_audio', revision, start: 0, end: 10, tracks: 'master' });
  const block = await studio.audio(meta.handle);
  nodeRepl.write(meta);
  await nodeRepl.emitAudio('data:' + block.mimeType + ';base64,' + block.data);
};
await listen((await studio.call({ name: 'get_project_summary' })).revision);
```

3. Forward the returned MCP audio block through the host's native audio input (in Codex code mode, `audio(block)`). Stop if the client exposes only text, a player without model audio input, or no block. Never log the payload. For blind comparisons withhold `meta` and the score until answers are recorded.
4. State the listening judgment with a timestamp before inspecting the cause. In A the high attack at 2.875 s stands out sharply. Inspect just that region. Only apply the example edit to the unmodified exercise. Recheck the revision and the note before approving.

```js
const part = await studio.call({ name: 'inspect_range', track: 0, start: 5.75, end: 6, offset: 0 });
const { clip, index, beat, duration, note } = part.notes[0];
if (part.revision !== (await studio.call({ name: 'get_project_summary' })).revision) throw Error('Reinspect');
const edited = await studio.call({ name: 'update_note', track: 0, clip, index, beat, duration, note, velocity: 0.68 });
await listen(edited.revision);
```

5. In B, listen for a softer accent against the unchanged bass. Keep the edit or use `await studio.call({name:'undo'})` while it is still the latest operation. Compare at fixed gain without peak normalization. Peak, clipped samples and continuity are digital diagnostics. Perceived balance is a judgment. Equal fader positions do not guarantee equal integrated loudness.

## Contract and checks

- `inspect_range` pages up to 32 overlapping source notes per track in clip/index order. Offset counts matching notes. Note beats are clip-relative. Playback beats and seconds are absolute. Reinspect indices after any revision change.
- `capture_audio` takes the current revision, [start, end) in project beats and `master` or comma-separated zero-based track indices such as `0,2`. Mute, solo and expression rules still apply. The tempo map must yield 5-15 seconds within the score. The range plays once with the normal slice/retrigger behavior. No earlier effect tails, microphone, metronome or live input are included.
- A separate instance of the Studio engine plays through its post-effects, post-pan, post-gain master with the speaker connection removed. Normal stopped, running, paused and loop states are independent. Uncommitted gestures are excluded. Commits, rollbacks, undo and project replacement invalidate the capture. A pending preset that rolls back invalidates any unconsumed result.
- One capture, a 30 s timeout, eight 2048-frame worklet blocks, stereo at the graph rate up to 192 kHz, and one 15 s single-use handle. A new capture drops the old handle. Gaps fail the request. At 48 kHz a five-second PCM16 WAV is 960044 bytes (1280060 base64 characters in the private relay). No streaming, resampling, file export or compression.
- Run `pnpm --dir site exec tsx scripts/music-studio-audition.ts` against the local dev server. The isolated automated fixture accepts its own test dialogs. It checks approvals, cancellation, transport isolation, a left-only attack at 250 ms, WAV framing, the A/B peak change and undo. Run `pnpm --dir site exec tsx scripts/music-studio-webmcp.ts http://127.0.0.1:4321/ExoJS/tools/music-studio/` for the ordinary editor. Neither test establishes model hearing.
