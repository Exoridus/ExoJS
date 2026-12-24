# ExoJS Music Studio

Run `pnpm build:all` after installing the workspace, then `pnpm --dir site dev`. Open the Music Studio header link or `/ExoJS/tools/music-studio/` on the local site. Playback needs a user gesture. No microphone, account, model provider or MIDI device is required.

## Editing

Choose a demo or New project in the title menu. Select a colored clip to edit its local notes. Drag a clip or note to move it, or drag its right edge to resize. Click the ruler to seek. Shortening a clip hides out-of-range notes and gates notes at its end. Expand it to recover them. Copy clip makes an independent copy. The initial loop covers 16 quarter notes. Extend Out or disable Loop to hear later clips.

Click the piano grid to draw, shift-click to extend selection and right-click to remove. A through L with intervening black keys audition starting at middle C. Space toggles transport outside controls. Delete, Ctrl/Cmd+C, Ctrl/Cmd+V and Ctrl/Cmd+Z work on the workspace. Add Shift to undo for redo. Structural changes stop the transport at its current position. Master gain, pan, filter, track gain, mute, solo and constant tempo can change during playback.

Choose Sample / SFZ to replace a mapping or Layer to add samples. Select a region to inspect its waveform and hold it to audition the root. Samples must decode in the current browser. For SFZ, select the mapping and all uniquely named WAV files together. The editor accepts native pitched attack mappings with squared velocity and explicit loop_mode=no_loop or loop_mode=one_shot. It rejects frame offsets, frame loops, random and sequence groups, release triggers, choke groups and fixed velocity. Edit loops in seconds after importing. SF2 and SF3 need SoundFont generator, modulator and sample decoding semantics outside this mapping.

MIDI connects the first available Web MIDI input. The native adapter owns channel performance, pedal and disconnect behavior. Arm Rec, choose the channel in Mixer and play through the selected clip. The recorder bakes pedal into note lengths. Stop before replaying recorded notes. Recording retains one held attack per key and truncates a crossing gate at the loop end. No external clock sync or hardware latency correction.

Game is a preview. Section markers seek the transport. The three intensity thresholds correspond to Exploration, Combat and Boss. During playback each state schedules native track mute changes on the selected beat or bar boundary with a one-quarter-note fade. Layers keep phase. The preview does not infer a beat or require Music Intelligence.

## Project and runtime

Save and Reopen use a named IndexedDB slot. Recover loads the separate last autosave. Make a portable backup before clearing site storage or changing browser origins. Version 1 JSON stores title, ordered tempo and meter maps, loop range, master controls, markers and ordered tracks. Each track stores mix, intensity threshold, MIDI identity and automation, sample regions, voice limit and clips. Clip starts are absolute quarter notes. Note beats are clip-relative. Keys are MIDI 0-127, velocity is in (0,1] and volume in [0,1]. Project validation limits the editor to 32 tracks, 4096 quarter notes and 50000 notes. Undo retains up to 40 snapshots.

Custom samples use project-local keys and base64 data. Built-in keys reference catalog version 1. Portable projects need this catalog. Export ExoJS + TypeScript for a standalone ZIP with every referenced sample, source manifest, native sequence, instruments and timeline. Unzip into a Vite application with the matching build of `@codexo/exojs`, serve the directory and press Play. The example registers native asset types on its own Application. The optional `exo.config.ts` lets the matching ExoJS build CLI run `exo assets pack` over the same asset root. The example plays loose assets. The generated example also includes the state selector and intensity thresholds. Section navigation stays in the editor.

Open reads PPQ Standard MIDI Files of type 0 or 1 using MidiFile. The initial timbres approximate pitched and percussion parts. The project keeps original bytes for exact recovery via Original MIDI. The edited writer emits type 1 at 480 PPQ with channel, bank, program, notes, velocity, controller, pressure, pitch bend, tempo and meter events. It rebuilds programs at attacks. Simultaneous conflicting programs, overlapping equal keys, same-tick order, pedal timing, very short notes and duplicate channel automation can differ. Markers and cue points export as markers. The writer omits SysEx, other text, lyrics and unsupported metadata. See the [native format limits](../../../packages/exojs-audio-fx/docs/musical-assets.md).

## Architecture and commands

The site owns the React editor and session. The project compiles to an immutable MusicalSequence bound through AudioTimeline. The player supplies the playhead. AudioSystem, InstrumentPerformance, MidiInstrumentInput, LowpassFilter and AudioAnalyser own the audio graph. Sample preparation deduplicates loads, shares decoded Sound instances and cancels outstanding requests on project changes. The 64 MiB retained PCM cap is checked after decoding. Temporary decoder memory and the browser's audio buffers are additional. A single import accepts up to 18 MB of encoded audio. Save only material you can share.

The adapter in [commands.ts](commands.ts) detects [Chrome WebMCP](https://developer.chrome.com/docs/ai/webmcp) or the [ToolManager draft](https://webmachinelearning.github.io/webmcp/). It registers object schemas with AbortSignal cleanup. Tools use zero-based indices. Queries return bounded metadata. Every browser mutation, transport operation and download prompts for approval. Project data is untrusted. No tool reads arbitrary paths or runs user code.

A client can call get_project_summary, list_instruments, create_track, assign_instrument and create_clip, then use add_note and update_note with note data supplied by the musician. Set the tempo and loop, use set_track_mix and playback_control, then validate_project and export_project. inspect_instrument reports the region roots. The command test uses an existing demo transcription. A CLI or classic MCP host can implement Host with History, an explicit output destination and its own authorization policy. Reuse the schema and executor, and reject playback if no browser audio host is available.

## Provenance and checks

[Catalog](catalog.json) records per-sample URLs, revisions, authors, CC0 declarations, transformations and SHA-256 digests for source and output. Sources are [VSCO 2 Community Edition](https://github.com/sgossner/VSCO-2-CE/tree/440300901dfe9275fd84e0b7763af1f8443ae62e) and the credited [Sample Pi one-shots](https://github.com/alex-esc/sample-pi/tree/f14596be37abf227bf77d198c9b0b60d9eb4dca9). The three editable sketches are quantized transcriptions of original Sound performances generated on 2026-12-24. Each layers the same performance across multiple timbres. They are separate from the CC0 sample library.

Run from the site directory after building ExoJS.

- `node --import tsx scripts/prepare-music-samples.ts` reproduces the WAVs with FFmpeg 7.1.1 and checks both digests before writing.
- `node --import tsx --test scripts/music-studio.test.ts` covers project, SMF and command boundaries.
- `node --import tsx scripts/music-studio-browser.ts [studio URL]` runs Chromium and Firefox against a running site. It checks editing, recovery, transport, fake MIDI, a large clip, downloaded ZIP playback and digital signal. Set STUDIO_SHOTS to a private output directory for captures. Decoded bytes are cumulative across resets. The active source count includes scheduled sources. These measurements do not measure speakers or hardware latency.

The timeline exposes track gain, mute and solo, but its per-track buses are private. The meter and spectrum show the actual master output. Offline WAV and stems need an offline timeline scheduler and independently routable outputs. The live AudioSystem owns a shared real-time context and lookahead timer. The decoder's offline context cannot render that graph. Audio clips currently use one-shot sample regions. There is no separate audio trim lane, time stretching, sampled electric piano or mobile touch qualification.
