import {
  identity,
  invert,
  lookAt,
  multiply,
  orthographic,
  perspective,
  project,
  screenRay,
  type DepthRange,
  type Vec3,
} from './spatialMath';

/** Research-only camera. No existing ExoJS View or node is widened. */
export class SpatialCamera {
  public readonly view = identity();
  public readonly projection = identity();
  public readonly viewProjection = identity();
  public readonly inverse = identity();
  public readonly uniforms = new Float32Array(32);
  public eye: Vec3 = [9, 8, 12];
  public target: Vec3 = [0, 0, 0];
  public yaw = 0.65;
  public pitch = 0.55;
  public distance = 19;
  public fov = 0.85;
  public near = 0.1;
  public far = 150;
  public orthographic = false;
  public revision = 0;

  public constructor(
    public width: number,
    public height: number,
    public readonly depthRange: DepthRange,
  ) {
    this.update();
  }

  public update(): void {
    const cp = Math.cos(this.pitch);
    this.eye = [
      this.target[0] + Math.sin(this.yaw) * cp * this.distance,
      this.target[1] + Math.sin(this.pitch) * this.distance,
      this.target[2] + Math.cos(this.yaw) * cp * this.distance,
    ];
    lookAt(this.eye, this.target, [0, 1, 0], this.view);
    const aspect = this.width / this.height;
    const half = this.distance * Math.tan(this.fov / 2);
    if (this.orthographic) {
      orthographic(-half * aspect, half * aspect, -half, half, this.near, this.far, this.depthRange, this.projection);
    } else {
      perspective(this.fov, aspect, this.near, this.far, this.depthRange, this.projection);
    }
    multiply(this.projection, this.view, this.viewProjection);
    if (invert(this.viewProjection, this.inverse) === null) throw new Error('Singular spatial camera.');
    this.uniforms.set(this.viewProjection);
    this.uniforms.set([this.view[0]!, this.view[4]!, this.view[8]!, 0], 16);
    this.uniforms.set([this.view[1]!, this.view[5]!, this.view[9]!, 0], 20);
    this.uniforms.set([...this.eye, 1], 24);
    this.uniforms.set([1, 0, 0, 0], 28);
    this.revision++;
  }

  public project(point: Vec3): ReturnType<typeof project> {
    return project(point, this.viewProjection, this.width, this.height, this.depthRange);
  }

  public ray(x: number, y: number): ReturnType<typeof screenRay> {
    return screenRay(x, y, this.inverse, this.width, this.height, this.depthRange);
  }
}
