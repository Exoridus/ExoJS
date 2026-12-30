# Compose with a local Studio agent

Use one dedicated, visible Chromium page, a trusted checkout and an agent you trust to drive that browser. Use only material authorized for your host. Playwright controls the browser through a private pipe. Studio's grant limits the WebMCP contract. It cannot sandbox a browser driver or protect against hostile same-origin scripts. Keep personal profiles, credentials and unrelated tabs out of this browser.

## Connect once

After the workspace build, start `pnpm --dir site dev --host 127.0.0.1` on port 4321. From the repository root in a persistent MCP Node REPL with Node 24, Playwright and native `emitAudio` support, run this code.

```js
const { createRequire } = await import('node:module');
const req = createRequire(nodeRepl.cwd + '/site/package.json');
const { chromium } = req('playwright');
const { connectStudio } = req('./scripts/music-studio-agent.ts');
const browser = await chromium.launch({ headless: false, args: ['--enable-blink-features=WebMCP'] });
const page = await browser.newPage();
page.on('dialog', d => nodeRepl.write(d.message()));
const studio = await connectStudio(page);
const summary = () => studio.call({ name: 'get_project_summary' });
```

Check that the musician can see the window. Close it if they cannot. The helper opens a blank score at the pinned development URL from `about:blank`. Passing an existing audition page keeps its document and unsaved score. The normal Studio route retains its original demo, WebMCP prompts and playback controls.

1. Choose the project before granting. For a new composition, keep the empty score and optionally name it under File. For existing material, use File to open an editable project and handle any replacement prompt yourself.
2. Check the displayed project and trusted local agent. Click **Allow this session** once for score edits and isolated audio. The grant lasts for this connection and project, including long inference pauses. Keep the tab visible. The agent cannot grant itself access via a Studio command. The helper supplies the private capability. Never log it or WAV payloads.
3. **Follow agent** follows committed phrases. Turn it off to inspect elsewhere. Green outlines show changed clips and notes briefly. Amber bands mark isolated rendering. The real playhead and speaker mix are independent. You can play, navigate, select and inspect while the agent works.
4. **Undo to A** shows the score before the last gesture. **Redo to B** returns to the edit. **Keep A** makes A editable and leaves B in undo history. Taking over or disconnecting during preview keeps the visible score with B undoable. These history operations can stop playback. A new edit invalidates old note indices and any pending capture.
5. **Take over** revokes immediately. Disconnect with `await studio.disconnect()`. Reconnect to the same page with `connectStudio(page)` and grant again. The relay pulses every four seconds independently of tool calls. A gap of 15 seconds, navigation or project replacement revokes access. A suspended driver or browser can miss heartbeats. Keep the driver alive and disconnect it when the owning client ends. Studio can detect loss of its relay, not a model change behind a still-running relay. Reconnect only with the musician's consent. The current score stays editable on disconnect. After reload, use File > Recover autosave before editing if storage in the same profile is available. Recovery requires confirmation and only restores the latest saved score, not undo history. Save the project from File before closing the temporary browser with `await browser.close()`. This page has a separate recovery slot. Browser permissions and human save, export and project controls stay outside the grant.

## Write one musical gesture

The existing Offbeat exercise works on an empty default Upright project. It adds 16 notes in one transaction.

```js
await req('./scripts/music-studio-exercise.ts').writeExercise(studio);
const listen = async (start, end, tracks = 'master', mode = 'offline') => {
  const { revision } = await summary();
  const { handle, ...stats } = await studio.call({ name: 'capture_audio', revision, start, end, tracks, mode });
  const block = await studio.audio(handle);
  nodeRepl.write(stats);
  await nodeRepl.emitAudio('data:' + block.mimeType + ';base64,' + block.data);
};
await listen(0, 10);
```

Forward the MCP audio block through native model input (in Codex code mode, `audio(block)`). Stop if the client exposes only text, a player without model audio input or no block. Listen before inspecting. For blind comparisons withhold diagnostics and the score until the answer is recorded.

In Offbeat, listen for a high attack at 2.875 s. Try a softer accent only on the unmodified exercise.

```js
const part = await studio.call({ name: 'inspect_range', track: 0, start: 5.75, end: 6, offset: 0 });
const { clip, index, beat, duration, note } = part.notes[0];
await studio.call({
  name: 'edit_score',
  revision: part.revision,
  changes: [{ name: 'update_note', track: 0, clip, index, beat, duration, note, velocity: 0.68 }],
});
await listen(0, 10);
```

Listen again at fixed mixer settings. Write a time-stamped musical observation, compare a transition with a little preceding context, then keep or revert the gesture. Equal faders do not establish equal perceived loudness. Peak, clipped samples, RMS and frame continuity describe the digital signal. Isolate a track with `'0'` or a group with `'0,2'` to check balance.

## Compare without changing the open score

After an edit, read `comparison` and `revision` from `get_project_summary`. While a pair exists, request `capture_audio` with that revision and optional `version: 'A'` (previous) or `version: 'B'` (latest). Omitting version uses the visible score. Fetch each handle before requesting the next. These auditions leave playback, history and the current version alone. Check each version's tempo and extent when choosing a range.

Continue editing B directly if it is current. To adopt A, or resume B while A is displayed, use `studio.call({ name: 'select_revision', revision, target: 'A' })` or target `'B'`. Use the returned revision and reinspect indices. A deliberate choice of A ends the comparison and preserves B in undo history. A manual preview of A rejects edits until the choice is explicit. Never override an unexpected revision change.

## Contract

- `get_project_summary` includes the revision, loop, track counts, mute/solo and bounded marker, meter and tempo previews. `inspect_track` and `inspect_range` page at most 32 entries. Range queries use absolute quarter-note beats, half-open intervals and offsets in clip/index order. Source note beats are clip-relative. Playback positions and seconds are absolute.
- `inspect_harmony` takes absolute `start`, `end` and a frame `offset`. Read up to 32 chronological spans per page with the returned column names. Each attack or held note is a [track, MIDI key] pair. Intervals are semitones above the lowest key, in ascending order, including duplications. Empty voices mean a rest. For example, follow 14 down to 12 while the bass holds, then listen for the ninth resolving. These are written gates after clip trims, ties and mute/solo, before tuning, drum mapping, pitch bends, sample attacks or release tails. Solo fewer parts for more than 32 simultaneous notes. Use `inspect_range` for editable indices.
- `inspect_instrument` returns the key and velocity boundaries, sample start, gain, attack and release for each layer in root order. Times are seconds.
- `edit_score` accepts one current revision and 1-256 ordered operations. Indices are zero-based in the evolving draft. Delete multiple indices in descending order. Reinspect after a commit, undo or race. Validation runs before publishing the draft as one history entry. Empty phrases, invalid values, clip collisions, stale revisions and gestures affecting more than 256 discrete notes fail atomically.
- Use `create_track`, `assign_instrument`, `create_clip`, `arrange_clip` (track, clip, absolute start, length), `add_note`, `update_note`, `remove_note` (track, clip, index), `set_track_mix`, `set_expression`, `remove_expression`, `set_tempo_point` or `remove_tempo_point`. For example, `{name:'transform_phrase',track:0,clip:0,start:4,end:8,transpose:2,offsetBeats:0,gain:0.9}` moves notes starting in that clip-relative interval up two semitones and scales velocity. The schema describes each operation.
- Inside `edit_score`, use `{name:'shape_phrase',track:0,clip:0,start:4,end:8,low:60,high:84,transpose:0,offsetBeats:0.03,gate:0.9,fromGain:1,toGain:0.8}` to play the upper line slightly behind the bass, shorten its notes and taper velocity. The inclusive key band selects untied notes by original onset in [start,end). Velocity multipliers interpolate linearly over that interval before the shift. A selected tie, nonpositive multiplier or out-of-range result rejects the batch. Clip edges still gate playback.
- `capture_audio` accepts 5-15 seconds within the current score. Mute and solo still apply. Both modes use the same sliced score, with retriggered overlapping notes and releases inside the interval. No earlier tails, extra post-roll, microphone, metronome or live input. Choose a longer range to hear a release.
- The default offline render uses the Studio export graph and decoded sample cache at the device output rate. For pitch-bend or pan automation and potential voice stealing explicitly choose `mode:'live'`. The live path uses a separate master with its speaker connection removed. Neither mode exports a file. Shorten dense ranges or select fewer tracks if offline scheduling exceeds 2048 layers.
- One active request, a 30-second deadline, stereo up to 192 kHz and one single-use WAV handle for 15 seconds. Cancellation discards results even if the browser is finishing an offline render. The live tap uses eight 2048-frame worklet blocks and rejects gaps. At 48 kHz, five seconds of PCM16 is 960044 bytes before relay encoding.

## Verify locally

Run `pnpm --dir site exec tsx scripts/music-studio-session.ts`, `pnpm --dir site exec tsx scripts/music-studio-audition.ts` and `pnpm --dir site exec tsx scripts/music-studio-parity.ts` against the development server. The isolated test pages drive their own controls. The parity fixture compares clipped gates, velocity layers, tempo and expression changes, muted and soloed tracks, stereo pan, EQ, compressor and limiter. Use `pnpm --dir site exec tsx scripts/music-studio-webmcp.ts http://127.0.0.1:4321/ExoJS/tools/music-studio/` for the regular editor. These tests measure digital behavior. Native listening requires a real host trial.
