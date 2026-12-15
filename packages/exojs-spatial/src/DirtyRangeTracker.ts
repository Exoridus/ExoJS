export interface DirtyRange {
  start: number;
  count: number;
}

export class DirtyRangeTracker {
  public readonly blockSize: number;
  public readonly maxRuns: number;

  #consumptionVersion = 0;
  #words = new Uint32Array(0);
  #minBlock = Infinity;
  #maxBlock = -1;
  #fullDirty = false;
  readonly #result = { ranges: [{ start: 0, count: 0 }], count: 0 };

  public constructor(blockSize = 64, maxRuns = 4) {
    if (!Number.isSafeInteger(blockSize) || blockSize < 1 || !Number.isSafeInteger(maxRuns) || maxRuns < 1) {
      throw new RangeError('Dirty range dimensions must be positive integers.');
    }

    this.blockSize = blockSize;
    this.maxRuns = maxRuns;
  }

  public get consumptionVersion(): number {
    return this.#consumptionVersion;
  }

  public get hasDirty(): boolean {
    return this.#fullDirty || this.#maxBlock >= this.#minBlock;
  }

  public ensureCapacity(slotCount: number): void {
    const blocks = Math.ceil(slotCount / this.blockSize);
    const wordsNeeded = Math.ceil(blocks / 32);

    if (wordsNeeded > this.#words.length) {
      const next = new Uint32Array(Math.max(wordsNeeded, this.#words.length * 2, 4));
      next.set(this.#words);
      this.#words = next;
    }
  }

  public markAll(slotCount: number): void {
    this.ensureCapacity(slotCount);
    this.#fullDirty = true;
    this.#minBlock = 0;
    this.#maxBlock = Math.max(0, Math.ceil(slotCount / this.blockSize) - 1);
  }

  public markSlot(slot: number): void {
    if (this.#fullDirty) {
      return;
    }

    const block = Math.floor(slot / this.blockSize);
    const wordIndex = block >>> 5;

    if (wordIndex >= this.#words.length) {
      this.ensureCapacity(slot + 1);
    }

    this.#words[wordIndex] = (this.#words[wordIndex] ?? 0) | (1 << (block & 31));

    if (block < this.#minBlock) {
      this.#minBlock = block;
    }

    if (block > this.#maxBlock) {
      this.#maxBlock = block;
    }
  }

  public markRange(startSlot: number, count: number): void {
    if (count <= 0 || this.#fullDirty) {
      return;
    }

    const endSlot = startSlot + count - 1;

    const firstBlock = Math.floor(startSlot / this.blockSize);
    const lastBlock = Math.floor(endSlot / this.blockSize);

    if (lastBlock >>> 5 >= this.#words.length) {
      this.ensureCapacity(endSlot + 1);
    }

    for (let block = firstBlock; block <= lastBlock; block++) {
      const wordIndex = block >>> 5;
      this.#words[wordIndex] = (this.#words[wordIndex] ?? 0) | (1 << (block & 31));
    }

    if (firstBlock < this.#minBlock) {
      this.#minBlock = firstBlock;
    }

    if (lastBlock > this.#maxBlock) {
      this.#maxBlock = lastBlock;
    }
  }

  /** Collect all dirty slots, using one covering span when the run limit is exceeded. */
  public consume(activeSlotCount: number): { readonly ranges: readonly DirtyRange[]; readonly count: number } {
    return this.consumeNext(activeSlotCount, -1);
  }

  /**
   * Consume at most maxRuns ranges, leaving any remainder dirty for the next call.
   * Includes at most maxGap clean slots between runs; negative maxGap retains the covering-span fallback.
   * Storage grows only to consumed demand and is reused on subsequent calls.
   */
  public consumeNext(activeSlotCount: number, maxGap: number): { readonly ranges: readonly DirtyRange[]; readonly count: number } {
    const result = this.#result;
    const ranges = result.ranges;
    result.count = 0;

    if (activeSlotCount <= 0 || !this.hasDirty) {
      this.clear();

      return result;
    }

    if (this.#fullDirty) {
      ranges[0]!.start = 0;
      ranges[0]!.count = activeSlotCount;
      this.clear();
      result.count = 1;

      return result;
    }

    const maxValidBlock = Math.min(this.#maxBlock, Math.ceil(activeSlotCount / this.blockSize) - 1);
    let runCount = 0;
    let runStart = -1;
    let previous: DirtyRange | undefined;

    // A final zero bit closes the last run through the same path as interior runs.
    for (let block = this.#minBlock; block <= maxValidBlock + 1; block++) {
      const word = block <= maxValidBlock ? (this.#words[block >>> 5] ?? 0) : 0;

      if ((word & (1 << (block & 31))) !== 0) {
        if (runStart < 0) {
          runStart = block;
        }
      } else if (runStart >= 0) {
        const start = runStart * this.blockSize;
        const end = Math.min(block * this.blockSize, activeSlotCount);

        if (previous !== undefined && start - previous.start - previous.count <= maxGap) {
          previous.count = end - previous.start;
        } else if (runCount < this.maxRuns) {
          previous = ranges[runCount] ??= { start: 0, count: 0 };
          runCount++;
          previous.start = start;
          previous.count = end - start;
        } else {
          if (maxGap >= 0) {
            // Retain the unreturned run, including bits sharing the last consumed word.
            const nextWord = runStart >>> 5;
            this.#words.fill(0, this.#minBlock >>> 5, nextWord);
            this.#words[nextWord] = this.#words[nextWord]! & (-1 << (runStart & 31));
            this.#minBlock = runStart;
            this.#consumptionVersion++;
          } else {
            ranges[0]!.start = this.#minBlock * this.blockSize;
            ranges[0]!.count = Math.min((maxValidBlock + 1) * this.blockSize, activeSlotCount) - ranges[0]!.start;
            runCount = 1;
            this.clear();
          }

          result.count = runCount;

          return result;
        }

        runStart = -1;
      }

      if (block < maxValidBlock && (word === 0 || word === 0xffffffff)) {
        // Skip uniform words after handling their first bit, without crossing the sentinel.
        block = Math.min(maxValidBlock, block + 31 - (block & 31));
      }
    }

    this.clear();
    result.count = runCount;

    return result;
  }

  public clear(): void {
    if (this.hasDirty) {
      this.#consumptionVersion++;
      this.#words.fill(0, this.#minBlock >>> 5, this.#fullDirty ? this.#words.length : (this.#maxBlock >>> 5) + 1);
    }

    this.#minBlock = Infinity;
    this.#maxBlock = -1;
    this.#fullDirty = false;
  }
}
