// Compare the two panner axis mappings using the same repeatable burst of filtered noise.
export const sweep = (context: AudioContext, corrected: boolean): AudioBufferSourceNode => {
  const buffer = context.createBuffer(1, 3 * context.sampleRate, context.sampleRate);
  const wave = buffer.getChannelData(0);
  let seed = 97,
    low = 0;

  for (let i = 0; i < wave.length; i++) {
    seed = (seed * 16807) % 2147483647;
    low += 0.12 * (seed / 2147483647 - 0.5 - low);
    const t = i / context.sampleRate;
    wave[i] = low * Math.min(1, t * 5, (3 - t) * 5) * (0.65 + 0.25 * Math.cos(88 * t));
  }

  const source = context.createBufferSource();
  source.buffer = buffer;
  const pan = context.createPanner();
  pan.panningModel = 'equalpower';
  pan.rolloffFactor = 0;
  pan.positionY.value = corrected ? 0 : -100;
  pan.positionZ.value = corrected ? -100 : 0;
  const start = context.currentTime + 0.03;
  pan.positionX.setValueAtTime(-200, start);
  pan.positionX.linearRampToValueAtTime(200, start + 3);
  source.connect(pan).connect(context.destination);
  source.start(start);

  return source;
};
