import { clamp } from './math';

/** Edge of one tile on the stage, in logical pixels. */
export const TILE = 80;
/** `#` ground, `=` ledge that can be jumped through, `*` star, `t` torch, `d` door, the rest is decoration. */
const MAP = [
  '                                                ',
  '                                                ',
  '                                                ',
  '                                 *              ',
  '                                                ',
  '                  *             ===             ',
  '        *        ===       ===             *    ',
  '                        *                       ',
  '            ===        ##                 ===   ',
  '  g t      m   f  t    ##g    r  t   g  m  t  d ',
  '#############  ############  #######  ##########',
  '#############  ############  #######  ##########',
] as const;

export const COLUMNS = MAP[0].length;
export const ROWS = MAP.length;
export const WIDTH = COLUMNS * TILE;

const at = (column: number, row: number): string => MAP[row]?.[column] ?? ' ';
export const isGround = (column: number, row: number): boolean => at(column, row) === '#';
export const isLedge = (column: number, row: number): boolean => at(column, row) === '=';

/** Every tile of one kind as column and row. */
export const tiles = (kind: string): ReadonlyArray<readonly [number, number]> =>
  MAP.flatMap((line, row) => Array.from(line).flatMap((tile, column) => (tile === kind ? [[column, row] as const] : [])));

const SPEED = 390;
const JUMP = 1120;
const GRAVITY = 2700;
const HALF = 30;
const HEIGHT = 104;
const START = [4 * TILE, 10 * TILE] as const;

/** The visitor behind the o: runs, jumps and collects. `x` is the middle of the feet, `y` the ground below them. */
export class GardenWalker {
  public x: number = START[0];
  public y: number = START[1];
  public facing: 1 | -1 = 1;
  public grounded = true;
  public running = false;
  public readonly collected = new Set<number>();
  /** From left to right, the order in which the visitor passes them. */
  public readonly stars = tiles('*')
    .map(([column, row]) => [(column + 0.5) * TILE, (row + 0.5) * TILE] as const)
    .sort(([a], [b]) => a - b);
  public readonly door = ((tiles('d')[0]?.[0] ?? 0) + 0.5) * TILE;
  private rise = 0;
  private safe: number = START[0];

  public get done(): boolean {
    return this.collected.size === this.stars.length;
  }

  /** The visitor stands in the open door. */
  public get atDoor(): boolean {
    return this.done && this.grounded && Math.abs(this.x - this.door) < TILE * 0.4;
  }

  public reset(): void {
    [this.x, this.y] = START;
    this.safe = START[0];
    this.rise = 0;
    this.facing = 1;
    this.grounded = true;
    this.collected.clear();
  }

  public jump(): void {
    if (this.grounded) {
      this.rise = JUMP;
      this.grounded = false;
    }
  }

  /** One step of at most a twentieth of a second. `direction` runs from -1 to 1. */
  public step(seconds: number, direction: number): void {
    this.running = Math.abs(direction) > 0.05;

    if (this.running) {
      this.facing = direction > 0 ? 1 : -1;
      const x = clamp(this.x + direction * SPEED * seconds, HALF, WIDTH - HALF);
      const side = Math.floor((x + HALF * this.facing) / TILE);
      const blocked = [4, HEIGHT / 2, HEIGHT - 4].some(above => isGround(side, Math.floor((this.y - above) / TILE)));

      if (!blocked) {
        this.x = x;
      }
    }

    const before = this.y;
    this.rise -= GRAVITY * seconds;
    this.y -= this.rise * seconds;
    this.grounded = false;
    const feet = [this.x - HALF + 4, this.x + HALF - 4].map(x => Math.floor(x / TILE));

    if (this.rise <= 0) {
      const row = Math.floor(this.y / TILE);

      if (before <= row * TILE + 0.5 && feet.some(column => isGround(column, row) || isLedge(column, row))) {
        this.y = row * TILE;
        this.rise = 0;
        this.grounded = true;

        if (feet.every(column => isGround(column, row))) {
          this.safe = this.x;
        }
      }
    } else if (feet.some(column => isGround(column, Math.floor((this.y - HEIGHT) / TILE)))) {
      this.rise = 0;
      this.y = before;
    }

    // Falling into a gap costs a moment and nothing else.
    if (this.y > (ROWS + 2) * TILE) {
      this.x = this.safe;
      this.y = START[1] - TILE * 3;
      this.rise = 0;
    }

    this.stars.forEach(([x, y], i) => {
      if (Math.abs(x - this.x) < 56 && Math.abs(y - (this.y - HEIGHT / 2)) < 78) {
        this.collected.add(i);
      }
    });
  }

  /** What the visitor does while nobody plays: walk to the next star and jump where that helps. */
  public stroll(): number {
    const next = this.stars.findIndex((_, i) => !this.collected.has(i));
    const [goal, height] = this.stars[next] ?? [this.door, START[1]];
    const direction = Math.abs(goal - this.x) < 8 ? 0 : Math.sign(goal - this.x);
    const ahead = Math.floor((this.x + direction * (HALF + 34)) / TILE);
    const below = Math.floor((this.y + 4) / TILE);
    const gap = !isGround(ahead, below) && !isLedge(ahead, below);
    const wall = isGround(ahead, below - 1);
    const above = height < this.y - HEIGHT;
    const step = above && [1, 2].some(rows => isLedge(ahead + direction, below - rows));

    if (this.grounded && ((direction !== 0 && (gap || wall || step)) || (above && Math.abs(goal - this.x) < 130))) {
      this.jump();
    }

    return direction * 0.8;
  }
}
