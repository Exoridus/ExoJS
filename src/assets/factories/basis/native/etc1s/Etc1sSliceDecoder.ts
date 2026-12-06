// Adapted from the Apache-2.0 Basis Universal ETC1S reference; see README.md.
import { checkedValue } from './checkedValue';
import { Etc1sBitReader } from './Etc1sBitReader';
import { type Etc1sCodebooks } from './Etc1sCodebooks';

/** Incremental image entropy state; instances never share predictors or selector history. */
export class Etc1sSliceDecoder {
  private readonly reader: Etc1sBitReader;
  private readonly endpointRows: Uint16Array;
  private readonly predictions: Uint8Array;
  private readonly history: Uint16Array;
  private historyRover: number;
  private position = 0;
  private prediction = 0;
  private previousPrediction = 0;
  private predictionRun = 0;
  private selectorRun = 0;
  private previousEndpoint = 0;
  private quadrantPosition = 0;

  public constructor(
    bytes: Uint8Array,
    private readonly width: number,
    private readonly height: number,
    private readonly books: Etc1sCodebooks,
  ) {
    this.reader = new Etc1sBitReader(bytes);
    this.endpointRows = new Uint16Array(width * 2);
    this.predictions = new Uint8Array(width);
    this.history = new Uint16Array(books.historySize);
    this.historyRover = books.historySize >>> 1;
  }

  public next(): number {
    const remaining = this.width * this.height - this.position;

    if (remaining <= 0) {
      throw new Error('ETC1S slice has no remaining blocks.');
    }

    const x = this.position % this.width;
    const y = Math.floor(this.position / this.width);
    const endpoint = this.readEndpoint(x, y);
    const selector = this.readSelector(remaining);
    this.position++;

    if (this.position === this.width * this.height && (this.predictionRun !== 0 || this.selectorRun !== 0)) {
      throw new Error('ETC1S repeat extends beyond the image.');
    }

    return (endpoint | (selector << 16)) >>> 0;
  }

  private readPrediction(x: number, y: number): void {
    if ((x & 1) !== 0) {
      return;
    }

    if ((y & 1) !== 0) {
      this.prediction = checkedValue(this.predictions[x]);

      return;
    }

    if (this.predictionRun > 0) {
      this.predictionRun--;
      this.prediction = this.previousPrediction;
    } else {
      this.prediction = this.books.endpointPrediction.decode(this.reader);

      if (this.prediction === 256) {
        const quadrants = Math.ceil(this.width / 2) * Math.ceil(this.height / 2) - this.quadrantPosition;
        this.predictionRun = this.reader.variableLength(4, quadrants) + 2;

        if (this.quadrantPosition === 0 || this.predictionRun >= quadrants) {
          throw new Error('ETC1S endpoint prediction repeat is invalid.');
        }

        this.prediction = this.previousPrediction;
      } else {
        this.previousPrediction = this.prediction;
      }
    }

    this.quadrantPosition++;
    this.predictions[x] = this.prediction >>> 4;
  }

  private readEndpoint(x: number, y: number): number {
    this.readPrediction(x, y);
    const predictor = this.prediction & 3;
    this.prediction >>>= 2;
    let endpoint: number;
    const row = y & 1;

    switch (predictor) {
      case 0:
        if (x === 0) {
          throw new Error('ETC1S left predictor lies outside the image.');
        }

        endpoint = this.previousEndpoint;
        break;
      case 1:
        if (y === 0) {
          throw new Error('ETC1S upper predictor lies outside the image.');
        }

        endpoint = checkedValue(this.endpointRows[(row ^ 1) * this.width + x]);
        break;
      case 2:
        if (x === 0 || y === 0) {
          throw new Error('ETC1S upper-left predictor lies outside the image.');
        }

        endpoint = checkedValue(this.endpointRows[(row ^ 1) * this.width + x - 1]);
        break;
      default:
        endpoint = this.previousEndpoint + this.books.endpointDelta.decode(this.reader);

        if (endpoint >= this.books.endpointCount) {
          endpoint -= this.books.endpointCount;
        }
    }

    if (endpoint >= this.books.endpointCount) {
      throw new Error('ETC1S endpoint index lies outside its codebook.');
    }

    this.endpointRows[row * this.width + x] = endpoint;
    this.previousEndpoint = endpoint;

    return endpoint;
  }

  private readSelector(remaining: number): number {
    const books = this.books;
    let symbol: number;

    if (this.selectorRun > 0) {
      this.selectorRun--;
      symbol = books.selectorCount;
    } else {
      symbol = books.selectorModel.decode(this.reader);

      if (symbol === books.selectorCount + books.historySize) {
        const run = books.selectorRun.decode(this.reader);
        this.selectorRun = (run === 63 ? this.reader.variableLength(7, remaining) : run) + 3;

        if (this.selectorRun > remaining) {
          throw new Error('ETC1S selector repeat exceeds the remaining image.');
        }

        this.selectorRun--;
        symbol = books.selectorCount;
      }
    }

    if (symbol >= books.selectorCount) {
      const index = symbol - books.selectorCount;

      if (index >= books.historySize) {
        throw new Error('ETC1S selector history index is invalid.');
      }

      const selector = checkedValue(this.history[index]);
      this.history[index] = checkedValue(this.history[index >>> 1]);
      this.history[index >>> 1] = selector;

      return selector;
    }

    this.history[this.historyRover++] = symbol;

    if (this.historyRover === books.historySize) {
      this.historyRover = books.historySize >>> 1;
    }

    return symbol;
  }
}
