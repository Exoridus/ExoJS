/** The built-in `sound` format: short clips, fully decoded for low-latency playback. */
export const soundFormat = {
  id: 'sound',
  extensions: ['ogg', 'mp3', 'wav', 'm4a', 'aac'],
} as const;
