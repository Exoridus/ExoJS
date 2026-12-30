import { Envelope } from '@codexo/exojs/audio';

import { expressionCurve } from './editing';
import { DECODED_SAMPLE_CAP, type Engine, sampleBytes } from './engine';
import { defaultMixerFx, playbackLookAhead, type Project, type Region, score } from './project';

export type AudioExportFormat = 'wav' | 'ogg';
export type AudioExportScope = 'whole' | 'loop';

export type AudioExportProgress = {
  phase: 'preparing' | 'rendering' | 'encoding';
  progress: number;
  detail: string;
};

export type AudioExportResult = {
  bytes: Uint8Array;
  format: AudioExportFormat;
  mimeType: string;
  extension: string;
  sampleRate: number;
  channels: number;
  duration: number;
  rms?: number;
  peak: number;
  clippedSamples: number;
};

export const supportsOggOpusExport = async (): Promise<boolean> => {
  if (typeof AudioEncoder === 'undefined' || typeof AudioData === 'undefined') {
    return false;
  }

  try {
    const support = await AudioEncoder.isConfigSupported({
      codec: 'opus',
      sampleRate: 48000,
      numberOfChannels: 2,
      bitrate: 160000,
    });

    return !!support.supported;
  } catch {
    return false;
  }
};

export const measurePeak = (buffer: AudioBuffer): { peak: number; clippedSamples: number } => {
  let peak = 0;
  let clippedSamples = 0;

  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const data = buffer.getChannelData(c);

    for (const sample of data) {
      const abs = Math.abs(sample);

      if (abs > peak) {
        peak = abs;
      }

      if (abs > 1) {
        clippedSamples++;
      }
    }
  }

  return { peak, clippedSamples };
};

export const encodeWav = (buffer: AudioBuffer, skip = 0): { bytes: Uint8Array; peak: number; clippedSamples: number; rms: number } => {
  const channels = buffer.numberOfChannels;
  const frames = buffer.length - skip;
  const sampleRate = buffer.sampleRate;
  const blockAlign = channels * 2;
  const dataSize = frames * blockAlign;
  const out = new ArrayBuffer(44 + dataSize);
  const view = new DataView(out);

  const writeStr = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i++) {
      view.setUint8(offset + i, text.charCodeAt(i));
    }
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, channels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, dataSize, true);

  const channelData = Array.from({ length: channels }, (_, c) => buffer.getChannelData(c));
  let offset = 44;
  let energy = 0;
  let peak = 0;
  let clippedSamples = 0;

  for (let i = 0; i < frames; i++) {
    for (let c = 0; c < channels; c++) {
      const sample = channelData[c][i + skip];
      energy += sample * sample;
      const abs = Math.abs(sample);

      if (abs > peak) {
        peak = abs;
      }

      if (abs > 1) {
        clippedSamples++;
      }

      const clamped = Math.max(-1, Math.min(1, sample));
      view.setInt16(offset, clamped < 0 ? Math.round(clamped * 0x8000) : Math.round(clamped * 0x7fff), true);
      offset += 2;
    }
  }

  return { bytes: new Uint8Array(out), peak, clippedSamples, rms: Math.sqrt(energy / (frames * channels)) };
};

// RFC 3533 Ogg CRC32 lookup table (polynomial 0x04c11db7, MSB-first, no reflection).
const oggCrcTable = (() => {
  const table = new Uint32Array(256);

  for (let i = 0; i < 256; i++) {
    let r = i << 24;

    for (let j = 0; j < 8; j++) {
      r = (r & 0x80000000) !== 0 ? ((r << 1) ^ 0x04c11db7) >>> 0 : (r << 1) >>> 0;
    }

    table[i] = r >>> 0;
  }

  return table;
})();

const oggCrc = (page: Uint8Array): number => {
  let crc = 0;

  for (const byte of page) {
    crc = ((crc << 8) ^ oggCrcTable[((crc >>> 24) ^ byte) & 0xff]) >>> 0;
  }

  return crc >>> 0;
};

const makeOggPage = (packets: Uint8Array[], headerType: number, granulePos: bigint, serial: number, sequenceNumber: number): Uint8Array => {
  const segments: number[] = [];
  let bodyLength = 0;

  for (const pkt of packets) {
    bodyLength += pkt.length;
    let rem = pkt.length;

    while (rem >= 255) {
      segments.push(255);
      rem -= 255;
    }

    segments.push(rem);
  }

  const page = new Uint8Array(27 + segments.length + bodyLength);
  const view = new DataView(page.buffer);
  page[0] = 0x4f; // 'O'
  page[1] = 0x67; // 'g'
  page[2] = 0x67; // 'g'
  page[3] = 0x53; // 'S'
  page[4] = 0; // version
  page[5] = headerType;
  view.setBigUint64(6, granulePos, true);
  view.setUint32(14, serial, true);
  view.setUint32(18, sequenceNumber, true);
  view.setUint32(22, 0, true); // CRC placeholder
  page[26] = segments.length;

  for (let i = 0; i < segments.length; i++) {
    page[27 + i] = segments[i];
  }

  let bodyOffset = 27 + segments.length;

  for (const pkt of packets) {
    page.set(pkt, bodyOffset);
    bodyOffset += pkt.length;
  }

  view.setUint32(22, oggCrc(page), true);

  return page;
};

const encodeOggOpus = async (
  buffer: AudioBuffer,
  signal?: AbortSignal,
  onProgress?: (p: AudioExportProgress) => void,
): Promise<Uint8Array> => {
  const supported = await supportsOggOpusExport();

  if (!supported) {
    throw Error('Ogg/Opus offline encoding is not supported in this browser. Export WAV instead.');
  }

  signal?.throwIfAborted();

  if (buffer.sampleRate !== 48000) {
    throw Error('Ogg/Opus offline encoding requires 48000 Hz audio.');
  }

  const sampleRate = buffer.sampleRate;
  const channels = buffer.numberOfChannels;
  const preSkip = 312;
  const chunks: Array<{ data: Uint8Array; durationFrames: number }> = [];
  let encodeError: Error | undefined;

  const encoder = new AudioEncoder({
    output: chunk => {
      const data = new Uint8Array(chunk.byteLength);
      chunk.copyTo(data);
      const frames = chunk.duration ? Math.round((chunk.duration / 1_000_000) * sampleRate) : 960;
      chunks.push({ data, durationFrames: frames });
    },
    error: err => {
      encodeError = err instanceof Error ? err : Error(String(err));
    },
  });

  encoder.configure({
    codec: 'opus',
    sampleRate,
    numberOfChannels: channels,
    bitrate: 160000,
  });

  const blockFrames = 960;
  const totalFrames = buffer.length;
  const paddedFrames = totalFrames + preSkip;
  const channelPlanes = Array.from({ length: channels }, (_, c) => buffer.getChannelData(c));

  try {
    for (let offset = 0; offset < paddedFrames; offset += blockFrames) {
      signal?.throwIfAborted();

      if (encodeError) {
        throw encodeError;
      }

      const count = Math.min(blockFrames, paddedFrames - offset);
      const planar = new Float32Array(count * channels);
      const copyCount = Math.max(0, Math.min(count, totalFrames - offset));

      if (copyCount > 0) {
        for (let c = 0; c < channels; c++) {
          planar.set(channelPlanes[c].subarray(offset, offset + copyCount), c * count);
        }
      }

      const audioData = new AudioData({
        format: 'f32-planar',
        sampleRate,
        numberOfFrames: count,
        numberOfChannels: channels,
        timestamp: Math.round((offset / sampleRate) * 1_000_000),
        data: planar,
      });
      encoder.encode(audioData);
      audioData.close();

      if ((offset / blockFrames) % 25 === 0) {
        onProgress?.({
          phase: 'encoding',
          progress: Math.min(0.95, offset / Math.max(1, paddedFrames)),
          detail: 'Encoding Ogg/Opus',
        });
      }
    }

    await encoder.flush();

    if (encodeError) {
      throw encodeError;
    }
  } finally {
    if (encoder.state !== 'closed') {
      encoder.close();
    }
  }

  signal?.throwIfAborted();

  // Build RFC 7845 OpusHead and OpusTags packets.
  const opusHead = new Uint8Array(19);
  const headView = new DataView(opusHead.buffer);
  const encoderText = new TextEncoder();
  opusHead.set(encoderText.encode('OpusHead'), 0);
  opusHead[8] = 1; // version
  opusHead[9] = channels;
  headView.setUint16(10, preSkip, true);
  headView.setUint32(12, sampleRate, true);
  headView.setInt16(16, 0, true); // output gain
  opusHead[18] = 0; // channel mapping family 0

  const vendor = encoderText.encode('ExoJS Music Studio');
  const opusTags = new Uint8Array(8 + 4 + vendor.length + 4);
  const tagsView = new DataView(opusTags.buffer);
  opusTags.set(encoderText.encode('OpusTags'), 0);
  tagsView.setUint32(8, vendor.length, true);
  opusTags.set(vendor, 12);
  tagsView.setUint32(12 + vendor.length, 0, true);

  const serial = 0x45584f31;
  const pages: Uint8Array[] = [];
  let seq = 0;
  pages.push(makeOggPage([opusHead], 0x02, 0n, serial, seq++));
  pages.push(makeOggPage([opusTags], 0x00, 0n, serial, seq++));

  let granule = 0n;
  const packetsPerPage = 25;

  for (let i = 0; i < chunks.length; i += packetsPerPage) {
    const sliceChunks = chunks.slice(i, i + packetsPerPage);
    const isLast = i + packetsPerPage >= chunks.length;
    const prevGranule = granule;

    for (const c of sliceChunks) {
      granule += BigInt(c.durationFrames);
    }

    const expectedEnd = BigInt(totalFrames + preSkip);
    let pageGranule = granule;

    if (isLast && expectedEnd < granule && expectedEnd >= prevGranule) {
      pageGranule = expectedEnd;
    }

    pages.push(
      makeOggPage(
        sliceChunks.map(c => c.data),
        isLast ? 0x04 : 0x00,
        pageGranule,
        serial,
        seq++,
      ),
    );
  }

  const totalLen = pages.reduce((sum, pg) => sum + pg.length, 0);
  const out = new Uint8Array(totalLen);
  let pos = 0;

  for (const pg of pages) {
    out.set(pg, pos);
    pos += pg.length;
  }

  return out;
};

const matchRegions = (regions: Region[], note: number, velocity: number) =>
  regions.filter(r => note >= r.keyRange[0] && note <= r.keyRange[1] && velocity >= r.velocityRange[0] && velocity <= r.velocityRange[1]);

export const renderOfflineAudio = async (
  p: Project,
  engine: Engine,
  options: {
    format: AudioExportFormat;
    scope: AudioExportScope;
    includeTail?: boolean;
    audition?: boolean;
    sampleRate?: number;
    signal?: AbortSignal;
    onProgress?: (p: AudioExportProgress) => void;
  },
): Promise<AudioExportResult> => {
  const { format, scope, signal, onProgress } = options;
  const sampleRate = options.sampleRate ?? 48000;
  const includeTail = options.includeTail ?? scope === 'whole';

  if (format === 'ogg' && !(await supportsOggOpusExport())) {
    throw Error('Ogg/Opus offline encoding is not supported in this browser. Export WAV instead.');
  }

  signal?.throwIfAborted();
  const sequence = score(p);
  const startBeat = scope === 'loop' ? p.start : 0;
  const endBeat = scope === 'loop' ? p.end : sequence.length;

  if (endBeat <= startBeat) {
    throw Error('Export range must have positive length.');
  }

  const startSec = sequence.tempo.beatToTime(startBeat);
  const endSec = sequence.tempo.beatToTime(endBeat);
  const bodyDuration = Math.max(0.01, endSec - startSec);
  const anySolo = p.tracks.some(t => t.solo);
  let automationEvents = 0;
  const audibleTracks = p.tracks.map((track, index) => {
    const audible = !track.muted && (!anySolo || track.solo);
    const curve = audible ? expressionCurve(track, sequence.tempo) : [];
    const notes = sequence.tracks[index].notes
      .filter(n => audible && n.beat + n.duration > startBeat && n.beat < endBeat)
      .map(n => {
        const beat = Math.max(startBeat, n.beat);
        const releaseBeat = Math.min(endBeat, n.beat + n.duration);
        let first = 0,
          last = curve.length;

        while (first < last) {
          const mid = Math.floor((first + last) / 2);

          if (curve[mid].beat <= beat) {
            first = mid + 1;
          } else {
            last = mid;
          }
        }

        // Bound the overlap across all voices before allocating any Web Audio nodes.
        while (last < curve.length && curve[last].beat < releaseBeat) {
          if (++automationEvents > 100000) {
            throw Error('Reduce overlapping expression automation');
          }

          last++;
        }

        return { note: n.note, velocity: n.velocity ?? 1, beat, endBeat: releaseBeat, first, last };
      });

    return { track, audible, notes, curve };
  });

  const maxRelease = audibleTracks.reduce(
    (max, item) => (item.audible && item.notes.length ? Math.max(max, ...item.track.regions.map(r => r.envelope.release)) : max),
    0.15,
  );
  const tailSeconds = includeTail ? Math.min(4, Math.max(0.35, maxRelease + 0.25)) : 0;
  const totalDuration = bodyDuration + tailSeconds;
  const totalFrames = Math.max(1, options.audition ? Math.round(totalDuration * sampleRate) : Math.ceil(totalDuration * sampleRate));

  if (totalFrames > sampleRate * 60 * 15) {
    throw Error('Export exceeds 15-minute offline rendering limit.');
  }

  // Collect only the sample keys required by audible notes inside the export range.
  const requiredSamples = new Set<string>();

  const reservation = options.audition ? playbackLookAhead(p, sequence) : 0;
  let voices = 0;

  for (const item of audibleTracks) {
    if (!item.audible) {
      continue;
    }

    if (options.audition && item.notes.length) {
      if (item.track.controls.some(c => c.pan !== undefined || c.pitchBend !== undefined)) {
        throw Error('Use live mode for pan or pitch automation');
      }

      const ends: number[] = [];

      for (const n of item.notes) {
        const t = sequence.tempo.beatToTime(n.beat);

        for (let i = ends.length - 1; i >= 0; i--) {
          if (ends[i] <= t - reservation) {
            ends.splice(i, 1);
          }
        }

        for (const r of matchRegions(item.track.regions, n.note, n.velocity)) {
          ends.push(r.oneShot ? Infinity : sequence.tempo.beatToTime(n.endBeat) + r.envelope.release);

          if (++voices > 2048) {
            throw Error('Reduce audition density');
          }
        }

        if (ends.length > item.track.maxVoices) {
          throw Error('Use live mode for voice stealing');
        }
      }
    }

    for (const n of item.notes) {
      for (const r of matchRegions(item.track.regions, n.note, n.velocity)) {
        requiredSamples.add(r.sample);
      }
    }
  }

  // The live master runs through silence before its first attack. Settle the
  // compressor detector for the same lead time, then omit that prefix from WAV.
  const leadFrames = options.audition && (p.fx?.compressor.enabled || p.fx?.limiter.enabled) ? Math.ceil(sampleRate * 0.15) : 0;
  const lead = leadFrames / sampleRate;
  const ctx = new OfflineAudioContext(2, totalFrames + leadFrames, sampleRate);
  const decoded = new Map<string, AudioBuffer>();
  const sampleList = [...requiredSamples];

  let decodedBytes = 0;

  for (let i = 0; i < sampleList.length; i++) {
    signal?.throwIfAborted();
    const key = sampleList[i];
    onProgress?.({
      phase: 'preparing',
      progress: sampleList.length ? i / sampleList.length : 1,
      detail: `Loading sample ${i + 1} of ${sampleList.length}`,
    });

    const cached = options.audition ? (await engine.sound(p, key, signal)).audioBuffer : engine.cache.get(key)?.sound.audioBuffer;

    if (options.audition) {
      if (!cached) {
        throw Error('Missing decoded sample');
      }

      decodedBytes += cached.length * cached.numberOfChannels * 4;

      if (decodedBytes > DECODED_SAMPLE_CAP) {
        throw Error('Reduce audition sample set');
      }
    }

    // Live sources resample the cached PCM at playback, even when the device rate differs.
    if (cached && (options.audition || cached.sampleRate === sampleRate)) {
      decoded.set(key, cached);
    } else {
      const raw = await sampleBytes(p, key, signal);
      signal?.throwIfAborted();
      decoded.set(key, await ctx.decodeAudioData(raw));
    }
  }

  signal?.throwIfAborted();
  onProgress?.({ phase: 'rendering', progress: 0.1, detail: 'Scheduling tracks and effects' });

  // Build master signal chain matching live AudioBus order:
  // input -> lowpass (Q=1) -> optional EQ (250/1000/4000 Hz) -> optional Compressor -> optional Limiter -> pan -> output gain.
  const masterInput = ctx.createGain();
  masterInput.gain.setValueAtTime(1, 0);

  const lowpass = ctx.createBiquadFilter();
  lowpass.type = 'lowpass';
  lowpass.frequency.setValueAtTime(p.cutoff, 0);
  lowpass.Q.setValueAtTime(1, 0);

  masterInput.connect(lowpass);

  let tailNode: AudioNode = lowpass;
  const fx = p.fx ?? defaultMixerFx();

  if (fx.eq.enabled) {
    const low = ctx.createBiquadFilter();
    low.type = 'lowshelf';
    low.frequency.setValueAtTime(250, 0);
    low.gain.setValueAtTime(fx.eq.low, 0);

    const mid = ctx.createBiquadFilter();
    mid.type = 'peaking';
    mid.frequency.setValueAtTime(1000, 0);
    mid.Q.setValueAtTime(1, 0);
    mid.gain.setValueAtTime(fx.eq.mid, 0);

    const high = ctx.createBiquadFilter();
    high.type = 'highshelf';
    high.frequency.setValueAtTime(4000, 0);
    high.gain.setValueAtTime(fx.eq.high, 0);

    tailNode.connect(low);
    low.connect(mid);
    mid.connect(high);
    tailNode = high;
  }

  if (fx.compressor.enabled) {
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.setValueAtTime(fx.compressor.threshold, 0);
    comp.knee.setValueAtTime(12, 0);
    comp.ratio.setValueAtTime(fx.compressor.ratio, 0);
    comp.attack.setValueAtTime(fx.compressor.attack, 0);
    comp.release.setValueAtTime(fx.compressor.release, 0);
    tailNode.connect(comp);
    tailNode = comp;
  }

  if (fx.limiter.enabled) {
    const lim = ctx.createDynamicsCompressor();
    lim.threshold.setValueAtTime(fx.limiter.threshold, 0);
    lim.knee.setValueAtTime(0, 0);
    lim.ratio.setValueAtTime(20, 0);
    lim.attack.setValueAtTime(0.003, 0);
    lim.release.setValueAtTime(fx.limiter.release, 0);
    tailNode.connect(lim);
    tailNode = lim;
  }

  const masterPanner = ctx.createStereoPanner();
  masterPanner.pan.setValueAtTime(p.pan, 0);

  const masterGain = ctx.createGain();
  masterGain.gain.setValueAtTime(p.master, 0);

  tailNode.connect(masterPanner);
  masterPanner.connect(masterGain);
  masterGain.connect(ctx.destination);

  // Schedule each audible track's expression automation and notes.
  for (const item of audibleTracks) {
    if (!item.audible || !item.notes.length) {
      continue;
    }

    const trackGain = ctx.createGain();
    trackGain.gain.setValueAtTime(item.track.volume, 0);

    const curve = item.curve.map(segment => ({
      start: lead + sequence.tempo.beatToTime(segment.beat) - startSec,
      end: lead + sequence.tempo.beatToTime(segment.end) - startSec,
      from: segment.from,
      to: segment.to,
    }));
    trackGain.connect(masterInput);

    // TimelineControls initializes at attack and starts no further ramps after note-off.
    // A ramp already in progress continues through release.
    const expressionAt = (attack: number, first: number, end: number) => {
      if (!curve.length) {
        return trackGain;
      }

      const node = ctx.createGain();
      const last = curve[first - 1];

      if (last && last.end > attack) {
        const fraction = (attack - last.start) / (last.end - last.start);
        node.gain.setValueAtTime(last.from + (last.to - last.from) * fraction, attack);
        node.gain.linearRampToValueAtTime(last.to, last.end);
      } else {
        node.gain.value = last?.to ?? 1;
      }

      for (let i = first; i < end; i++) {
        const point = curve[i];

        if (point.end > point.start) {
          node.gain.setValueAtTime(point.from, point.start);
          node.gain.linearRampToValueAtTime(point.to, point.end);
        } else {
          node.gain.setValueAtTime(point.to, point.start);
        }
      }

      node.connect(trackGain);

      return node;
    };

    for (const n of item.notes) {
      const noteStart = lead + Math.max(0, sequence.tempo.beatToTime(n.beat) - startSec);
      const noteEnd = Math.max(noteStart, lead + sequence.tempo.beatToTime(n.endBeat) - startSec);
      const exprGain = expressionAt(noteStart, n.first, n.last);
      const regions = matchRegions(item.track.regions, n.note, n.velocity);

      for (const r of regions) {
        const buf = decoded.get(r.sample);

        if (!buf) {
          continue;
        }

        const source = ctx.createBufferSource();
        source.buffer = buf;
        const pitch = r.fixedPitch ? 0 : n.note - r.rootNote;
        // playbackRate is k-rate. Scheduling it on a mid-quantum attack starts the sample at unity for the first block.
        source.playbackRate.value = 2 ** (((pitch + r.transpose) * 100 + r.tune) / 1200);

        if (!r.oneShot && r.loop && r.loop[1] > r.loop[0]) {
          source.loop = true;
          source.loopStart = r.loop[0];
          source.loopEnd = Math.min(buf.duration, r.loop[1]);
        }

        const voiceGain = ctx.createGain();
        const envelope = new Envelope(r.envelope);
        const amplitude = ctx.createGain();
        amplitude.gain.value = n.velocity * n.velocity * r.gain;
        source.connect(amplitude);
        amplitude.connect(voiceGain);

        // A source can start one frame before its gain automation at a rounded sample boundary.
        if (envelope.attack > 0) {
          voiceGain.gain.value = 0;
        }

        envelope.trigger(voiceGain.gain, noteStart);

        if (!r.oneShot) {
          envelope.releaseAt(voiceGain.gain, noteEnd);
        }

        const pan = Math.max(-1, Math.min(1, r.pan + item.track.pan));

        if (pan !== 0) {
          const panner = ctx.createStereoPanner();
          panner.pan.value = pan;
          voiceGain.connect(panner);
          panner.connect(exprGain);
        } else {
          voiceGain.connect(exprGain);
        }

        if ((r.start ?? 0) >= buf.duration) {
          throw Error('Sample start exceeds recording length');
        }

        source.start(noteStart, r.start ?? 0);

        if (!r.oneShot) {
          source.stop(noteEnd + envelope.release);
        }
      }
    }
  }

  signal?.throwIfAborted();
  onProgress?.({ phase: 'rendering', progress: 0.45, detail: `Rendering ${totalDuration.toFixed(1)}s offline` });
  const rendered = await ctx.startRendering();
  signal?.throwIfAborted();

  onProgress?.({
    phase: 'encoding',
    progress: 0.8,
    detail: format === 'wav' ? 'Encoding WAV (16-bit PCM)' : 'Encoding Ogg/Opus',
  });

  if (format === 'wav') {
    const wavInfo = encodeWav(rendered, leadFrames);
    onProgress?.({ phase: 'encoding', progress: 1, detail: 'Done' });

    return {
      bytes: wavInfo.bytes,
      format: 'wav',
      mimeType: 'audio/wav',
      extension: 'wav',
      sampleRate: rendered.sampleRate,
      channels: rendered.numberOfChannels,
      duration: totalFrames / sampleRate,
      rms: wavInfo.rms,
      peak: wavInfo.peak,
      clippedSamples: wavInfo.clippedSamples,
    };
  }

  const stats = measurePeak(rendered);
  const oggBytes = await encodeOggOpus(rendered, signal, onProgress);
  onProgress?.({ phase: 'encoding', progress: 1, detail: 'Done' });

  return {
    bytes: oggBytes,
    format: 'ogg',
    mimeType: 'audio/ogg',
    extension: 'ogg',
    sampleRate: rendered.sampleRate,
    channels: rendered.numberOfChannels,
    duration: rendered.duration,
    peak: stats.peak,
    clippedSamples: stats.clippedSamples,
  };
};
