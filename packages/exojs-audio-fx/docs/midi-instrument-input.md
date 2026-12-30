# Web MIDI instruments

`MidiInstrumentInput` attaches one native instrument to an already-authorized, caller-selected Web MIDI input. Permission, input choice and port ownership remain with the application. The adapter requests no access itself, creates no AudioContext and never enables SysEx.

```ts
import { MidiInstrumentInput } from '@codexo/exojs/audio/music';

// Invoke from an explicit application action, such as a Connect MIDI button.
const access = await navigator.requestMIDIAccess({ sysex: false });
const input = access.inputs.values().next().value;

if (input) {
  const midi = new MidiInstrumentInput(input, app.audio, piano, {
    pitchBendRange: 2,
    channels: [0], // Optional, zero-based; omit to receive all sixteen channels.
    onControl: event => {
      if (event.controller === 1) {
        // Map modulation to an application-owned effect or articulation.
      }
    },
    onPressure: event => {
      const performer = midi.getPerformance(event.channel);

      if (event.note !== undefined) {
        performer?.setNoteExpression(event.note, { expression: event.pressure });
      }
    },
  });

  // On scene teardown: detaches listeners and stops only this adapter's notes.
  // midi.destroy();
}
```

Each channel has an independent `InstrumentPerformance`: identical keys, sustain, velocity, bend and expression cannot release or modulate another channel's notes. Note-on velocity is normalized; zero velocity is note-off. CC64 uses the MIDI threshold 64 for sustain. Fourteen-bit pitch bend is centered at 8192; both endpoints reach the configured semitone range exactly. CC7 channel volume and CC11 expression multiply into native expression gain. CC10 pan has an exact center at 64. Controller changes use native parameter interpolation with the instrument's default 10 ms transition.

CC123 sends held-key note-offs through sustain. CC120 stops channel voices immediately while retaining controller state. CC121 releases sustain, centers bend and resets expression to 1 while retaining channel volume and pan. All valid controllers are also available through `onControl`; CC1 modulation and channel/polyphonic pressure have no universal sampler mapping, so the application maps them explicitly. `getPerformance(channel)` exposes an existing performer for those bounded mappings. Program change, bank select, RPN pitch-range negotiation and MPE zone configuration do not automatically replace the instrument; choose the appropriate bank program explicitly.

`onClock` reports MIDI clock, start, continue, stop and song-position-pointer messages. Position is in MIDI beats of six clocks. These are external transport observations; they do not silently change an authored timeline or become sample-accurate playback instructions. The callback preserves the input event's `timeStamp` in the `performance.now()` millisecond domain. Notes and controls are played when their input message is delivered. Hardware input transport, browser message delivery, audio scheduling and acoustic output latency remain separate quantities; the adapter does not retroactively schedule a late device event into rendered audio.

Disconnection or a closed port stops owned notes and resets channel state. Reconnection can reuse the borrowed input; destruction removes both listeners without closing a port another owner may use. Input received while browser audio is locked follows `AudioSystem.play`'s skip policy, so unlocking cannot replay a queued burst.

## Local device qualification

The automated adapter tests inject valid and malformed protocol messages, isolate channels, compare controller/bend endpoints, exercise all-sound-off versus sustain, and verify cleanup/disconnection. Native browser tests separately render the instrument controls into PCM. They do not establish physical-device behavior.

For a local hardware check, open **Native Instrument Studio**, explicitly connect a device, play the same pitch on two channels, hold sustain while releasing keys, move bend through center and both extremes, then disconnect with notes held. Verify that only the correct channel responds and that disconnect releases all owned notes. Reconnect, close the scene and confirm that another application-owned adapter can still use the port. Record the device, browser, OS, sample rate and selected pitch-bend range. Use independent electrical/acoustic loopback and timestamp capture if measuring physical latency; an input-event timestamp alone is insufficient.

References: [MIDI 1.0 messages](https://midi.org/summary-of-midi-1-0-messages), [MIDI controller assignments](https://midi.org/midi-1-0-control-change-messages), [Web MIDI specification](https://www.w3.org/TR/webmidi/).
