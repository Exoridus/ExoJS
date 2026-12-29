---
name: exojs-audio
description: Implement ExoJS sound effects, music, live streams, spatial audio, or browser audio unlock and voice lifecycle.
---

# ExoJS browser audio workflow

Read the [version and resource map](references/resources.md), then match its identity to your project. The core package provides `Sound` for decoded, overlapping clips, `Music` for finite streamed tracks, and `AudioStream` for live sources.

- Load required audio explicitly through the owning asset scope. Pass a typed `Music` descriptor for a finite streamed track; a plain sound file path resolves according to the asset registry. Audio asset readiness and the browser's user-gesture unlock are separate events.
- Use scene audio for playback bound to that scene and application audio for intentionally long-lived playback. The returned `Voice` carries playback controls. Retain the voice for stop, fades or seek when the selected source supports it. Replaying a `Music` track replaces its current playhead.
- Read the spatial audio guide before wiring emitters and listeners. Use `@codexo/exojs/audio/dsp` only for features exported by the matching release, such as supported effects or analysis.
- Reproduce silence with real pointer or keyboard input and check resource readiness, context state, bus gain, scene ownership and media network errors before changing playback logic.

Follow the audio basics guide for a scene-owned playback example and the crossfade example for managing two voices.
