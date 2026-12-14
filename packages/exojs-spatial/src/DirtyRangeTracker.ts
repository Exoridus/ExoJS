export interface DirtyRange {
  start: number;
  count: number;
}

export class DirtyRangeTracker {
  public readonly blockSize: number;
  public readonly maxRuns: number;

  private _consumptionVersion = 0;
  private _capacity = 0;
  private _words = new Uint32Array(0);
  private _minBlock = Infinity;
  private _maxBlock = -1;
  private _fullDirty = false;
  private readonly _ranges: DirtyRange[];
  private readonly _result: { ranges: readonly DirtyRange[]; count: number };

  public constructor(blockSize = 64, maxRuns = 4) {
    if (!Number.isSafeInteger(blockSize) || blockSize < 1 || !Number.isSafeInteger(maxRuns) || maxRuns < 1) {
      throw new RangeError('Dirty range dimensions must be positive integers.');
    }

    this.blockSize = blockSize;
    this.maxRuns = maxRuns;
    this._ranges = Array.from({ length: maxRuns }, () => ({ start: 0, count: 0 }));
    this._result = { ranges: this._ranges, count: 0 };
  }

  public get consumptionVersion(): number {
    return this._consumptionVersion;
  }

  public get hasDirty(): boolean {
    return this._fullDirty || this._maxBlock >= this._minBlock;
  }

  public ensureCapacity(slotCount: number): void {
    const blocks = Math.ceil(slotCount / this.blockSize);
    const wordsNeeded = Math.ceil(blocks / 32);

    if (wordsNeeded > this._words.length) {
      const next = new Uint32Array(Math.max(wordsNeeded, this._words.length * 2, 4));
      next.set(this._words);
      this._words = next;
    }

    this._capacity = slotCount;
  }

  public markAll(slotCount: number): void {
    this.ensureCapacity(slotCount);
    this._fullDirty = true;
    this._minBlock = 0;
    this._maxBlock = Math.max(0, Math.ceil(slotCount / this.blockSize) - 1);
  }

  public markSlot(slot: number): void {
    if (this._fullDirty) {
      return;
    }

    if (slot >= this._capacity) {
      this.ensureCapacity(slot + 1);
    }

    const block = Math.floor(slot / this.blockSize);
    const wordIndex = block >>> 5;
    this._words[wordIndex] = (this._words[wordIndex] ?? 0) | (1 << (block & 31));

    if (block < this._minBlock) {
      this._minBlock = block;
    }

    if (block > this._maxBlock) {
      this._maxBlock = block;
    }
  }

  public markRange(startSlot: number, count: number): void {
    if (count <= 0 || this._fullDirty) {
      return;
    }

    const endSlot = startSlot + count - 1;

    if (endSlot >= this._capacity) {
      this.ensureCapacity(endSlot + 1);
    }

    const firstBlock = Math.floor(startSlot / this.blockSize);
    const lastBlock = Math.floor(endSlot / this.blockSize);

    for (let block = firstBlock; block <= lastBlock; block++) {
      const wordIndex = block >>> 5;
      this._words[wordIndex] = (this._words[wordIndex] ?? 0) | (1 << (block & 31));
    }

    if (firstBlock < this._minBlock) {
      this._minBlock = firstBlock;
    }

    if (lastBlock > this._maxBlock) {
      this._maxBlock = lastBlock;
    }
  }

  /** Collect all dirty slots, using one covering span when the run limit is exceeded. */
  public consume(activeSlotCount: number): { readonly ranges: readonly DirtyRange[]; readonly count: number } {
    return this._consume(activeSlotCount, -1);
  }

  /**
   * Consume at most maxRuns ranges, leaving any remainder dirty for the next call.
   * Short clean gaps may be included to reduce upload calls. Returned storage is reused.
   */
  public consumeNext(activeSlotCount: number, maxGap: number): { readonly ranges: readonly DirtyRange[]; readonly count: number } {
    return this._consume(activeSlotCount, maxGap);
  }

  private _consume(activeSlotCount: number, maxGap: number): { readonly ranges: readonly DirtyRange[]; readonly count: number } {
    this._result.count = 0;

    if (activeSlotCount <= 0 || !this.hasDirty) {
      this.clear();

      return this._result;
    }

    if (this._fullDirty) {
      this._ranges[0]!.start = 0;
      this._ranges[0]!.count = activeSlotCount;
      this.clear();
      this._result.count = 1;

      return this._result;
    }

    const maxValidBlock = Math.min(this._maxBlock, Math.ceil(activeSlotCount / this.blockSize) - 1);
    let runCount = 0;
    let runStart = -1;
    let previous: DirtyRange | undefined;

    // A final zero bit closes the last run through the same path as interior runs.
    for (let block = this._minBlock; block <= maxValidBlock + 1; block++) {
      const word = block <= maxValidBlock ? (this._words[block >>> 5] ?? 0) : 0;

      if ((word & (1 << (block & 31))) !== 0) {
        if (runStart < 0) {
          runStart = block;
        }
      } else if (runStart >= 0) {
        const start = runStart * this.blockSize;
        const end = Math.min(block * this.blockSize, activeSlotCount);

        if (maxGap >= 0 && previous !== undefined && start - previous.start - previous.count <= maxGap) {
          previous.count = end - previous.start;
        } else if (runCount < this.maxRuns) {
          previous = this._ranges[runCount++]!;
          previous.start = start;
          previous.count = end - start;
        } else {
          if (maxGap >= 0) {
            // Retain the unreturned run, including bits sharing the last consumed word.
            const nextWord = runStart >>> 5;
            this._words.fill(0, this._minBlock >>> 5, nextWord);
            this._words[nextWord] = this._words[nextWord]! & (-1 << (runStart & 31));
            this._minBlock = runStart;
            this._consumptionVersion++;
          } else {
            this._ranges[0]!.start = this._minBlock * this.blockSize;
            this._ranges[0]!.count = Math.min((maxValidBlock + 1) * this.blockSize, activeSlotCount) - this._ranges[0]!.start;
            runCount = 1;
            this.clear();
          }

          this._result.count = runCount;

          return this._result;
        }

        runStart = -1;
      }

      if (block < maxValidBlock && (word === 0 || word === 0xffffffff)) {
        // Skip uniform words after handling their first bit, without crossing the sentinel.
        block = Math.min(maxValidBlock, block + 31 - (block & 31));
      }
    }

    this.clear();
    this._result.count = runCount;

    return this._result;
  }

  public clear(): void {
    if (this.hasDirty) {
      this._consumptionVersion++;
    }

    if (this._maxBlock >= this._minBlock && !this._fullDirty) {
      const firstWord = this._minBlock >>> 5;
      const lastWord = this._maxBlock >>> 5;

      this._words.fill(0, firstWord, lastWord + 1);
    } else if (this._fullDirty) {
      this._words.fill(0);
    }

    this._minBlock = Infinity;
    this._maxBlock = -1;
    this._fullDirty = false;
  }
}
