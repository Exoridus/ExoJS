/** A structural, read-only spatial vector. */
export interface Vector3Like {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

/** Mutable double-precision spatial vector. Mutators return the receiver. */
export class Vector3 implements Vector3Like {
  private _x: number;
  private _y: number;
  private _z: number;

  public constructor(x = 0, y = 0, z = 0) {
    this._x = x;
    this._y = y;
    this._z = z;
  }

  public get x(): number {
    return this._x;
  }

  public set x(value: number) {
    this.set(value, this._y, this._z);
  }

  public get y(): number {
    return this._y;
  }

  public set y(value: number) {
    this.set(this._x, value, this._z);
  }

  public get z(): number {
    return this._z;
  }

  public set z(value: number) {
    this.set(this._x, this._y, value);
  }

  public get length(): number {
    return Math.hypot(this._x, this._y, this._z);
  }

  public get lengthSquared(): number {
    return this.dot(this);
  }

  public set(x: number, y: number, z: number): this {
    if (x !== this._x || y !== this._y || z !== this._z) {
      this._x = x;
      this._y = y;
      this._z = z;
      this._changed();
    }

    return this;
  }

  public copy(value: Vector3Like): this {
    return this.set(value.x, value.y, value.z);
  }

  public clone(): Vector3 {
    return new Vector3(this._x, this._y, this._z);
  }

  public add(value: Vector3Like): this {
    return this.set(this._x + value.x, this._y + value.y, this._z + value.z);
  }

  public subtract(value: Vector3Like): this {
    return this.set(this._x - value.x, this._y - value.y, this._z - value.z);
  }

  public multiplyScalar(value: number): this {
    return this.set(this._x * value, this._y * value, this._z * value);
  }

  public addScaledVector(value: Vector3Like, scale: number): this {
    return this.set(this._x + value.x * scale, this._y + value.y * scale, this._z + value.z * scale);
  }

  public dot(value: Vector3Like): number {
    return this._x * value.x + this._y * value.y + this._z * value.z;
  }

  public cross(value: Vector3Like): this {
    return this.crossVectors(this, value);
  }

  public crossVectors(a: Vector3Like, b: Vector3Like): this {
    return this.set(a.y * b.z - a.z * b.y, a.z * b.x - a.x * b.z, a.x * b.y - a.y * b.x);
  }

  /** Normalize without overflowing on large finite components. Zero stays zero. */
  public normalize(): this {
    const maximum = Math.max(Math.abs(this._x), Math.abs(this._y), Math.abs(this._z));

    if (!Number.isFinite(maximum)) {
      throw new RangeError('Vector3.normalize() requires finite components.');
    }

    if (maximum === 0) {
      return this;
    }

    const x = this._x / maximum;
    const y = this._y / maximum;
    const z = this._z / maximum;
    const length = Math.sqrt(x * x + y * y + z * z);

    return this.set(x / length, y / length, z / length);
  }

  public distanceTo(value: Vector3Like): number {
    return Math.hypot(this._x - value.x, this._y - value.y, this._z - value.z);
  }

  public lerp(value: Vector3Like, alpha: number): this {
    return this.set(
      this._x * (1 - alpha) + value.x * alpha,
      this._y * (1 - alpha) + value.y * alpha,
      this._z * (1 - alpha) + value.z * alpha,
    );
  }

  public equals(value: Vector3Like): boolean {
    return this._x === value.x && this._y === value.y && this._z === value.z;
  }

  public toArray(out: Record<number, number>, offset = 0): void {
    out[offset] = this._x;
    out[offset + 1] = this._y;
    out[offset + 2] = this._z;
  }

  /** Observable owners override this; ordinary vectors do not carry a listener. */
  protected _changed(): void {
    // Value vectors have no owner.
  }
}
