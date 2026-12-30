/** Deterministic ExoPack fixture shared by the consumer build and its browser verification. */
export const packFixture = {
  file: 'assets/content.exopack',
  answerKey: 'assets/packed/answer.json',
  dataKey: 'assets/packed/data.bin',
  textureKey: 'assets/packed/ship.png',
  cookedKey: 'assets/packed/cooked/player.ktx2',
  answer: { answer: 42, source: 'installed-exopack' },
  dataLength: 196_608,
  dataOffset: 65_536 + 113,
  dataReadLength: 4096,
} as const;

export const packDataByte = (index: number): number => {
  let value = (index + 0x9e3779b9) >>> 0;
  value = Math.imul(value ^ (value >>> 16), 0x85ebca6b) >>> 0;
  value = Math.imul(value ^ (value >>> 13), 0xc2b2ae35) >>> 0;
  return (value ^ (value >>> 16)) & 0xff;
};

export const createPackData = (): Uint8Array<ArrayBuffer> => {
  const bytes = new Uint8Array(packFixture.dataLength);

  for (let index = 0; index < bytes.length; index++) {
    bytes[index] = packDataByte(index);
  }

  return bytes;
};
