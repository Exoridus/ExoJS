import { Application, Color, FixedResolutionCanvasSizing, Scene, type Seconds } from '@codexo/exojs';
import { type RenderingContext } from '@codexo/exojs/rendering';
import {
  Camera3D,
  createBox3D,
  createCylinder3D,
  createSphere3D,
  createTorus3D,
  type Geometry3D,
  LitMaterial3D,
  type Material3D,
  Mesh3D,
  Node3D,
  SpatialView,
  UnlitMaterial3D,
} from '@codexo/exojs/rendering/3d';

import { inspect } from './bridge.ts';
import { Mission } from './Mission.ts';
import { SpatialInspector } from './SpatialInspector.ts';

const params = new URLSearchParams(location.search);
const reduced = params.has('reduced');
const width = reduced ? 480 : 1200,
  height = reduced ? 216 : 540;
const stage = document.getElementById('stage')!;
const sonar = document.getElementById('sonar')!;
const release = document.getElementById('release')!;
const status = document.getElementById('backend')!;
class Breakwater extends Scene {
  private world = new Node3D('Breakwater');
  private fleet = new Node3D('Pilots');
  private view!: SpatialView;
  private scan: SpatialView | null = null;
  private scanning = false;
  private net = new Mission();
  private probe?: SpatialInspector;
  private dispose?: () => void;
  private keys = new Set<string>();
  private time = 0;

  public override init() {
    const canvas = this.app.element!;

    if (params.has('timing')) {
      this.app.backend.setGpuTimingEnabled(true);
    }

    const signal = this.lifecycleSignal;
    const root = this.track(this.world);
    const camera = this.track(new Camera3D({ projection: 'orthographic', orthoHeight: 10, near: 0.1, far: 90 }));
    camera.setOrbit(0.19, 0.62, 28, 0, 0.4, 0);
    const view = (this.view = this.track(
      new SpatialView(root, camera, {
        label: 'Harbor',
        width,
        height,
        shadowMapSize: reduced ? 256 : 1024,
        present: false,
        clear: new Color(0x14283d),
      }),
    ));
    view.environment.sun.direction.set(-0.6, 0.8, 0.42);
    view.environment.sun.color = [1, 0.85, 0.77];
    view.environment.sun.intensity = 1.5;
    view.environment.ambientIntensity = 0.66;
    view.environment.shadowEnabled = true;
    view.environment.shadowExtent = 16;
    this.root.addChild(view.display);
    const box = this.track(createBox3D(1, 1, 1));
    const drum = this.track(createCylinder3D(0.5, 0.46, 1, 12));
    const halo = this.track(createTorus3D(0.84, 0.045, 48, 8));
    const hull = this.track(createSphere3D(0.5, 32, 16));
    const mat = (color: number, lit = true) => this.track(lit ? new LitMaterial3D({ color }) : new UnlitMaterial3D({ color }));
    const sea = mat(0x15465a),
      stone = mat(0x405969),
      metal = mat(0x233349),
      gold = mat(0xffac59, false),
      ice = mat(0x68ffdc, false),
      paint = mat(0xecdfba),
      ripple = mat(0x28738a, false);

    const mesh = (
      parent: Node3D,
      name: string,
      geometry: Geometry3D,
      m: Material3D,
      x: number,
      y: number,
      z: number,
      w: number,
      h: number,
      d: number,
    ) => {
      const n = new Mesh3D(geometry, m).setPosition(x, y, z).setScale(w, h, d);
      n.name = name;
      parent.addChild(n);

      return n;
    };

    const port = new Node3D('Dry docks'),
      water = new Node3D('Tidal basin'),
      skyline = new Node3D('Signal towers');
    root.addChild(this.fleet, port, skyline, water);
    const peers = new Map<Node3D, number>();

    for (const [i, light] of [ice, gold].entries()) {
      const ship = mesh(this.fleet, i ? 'Kestrel' : 'Manta', hull, paint, 0, 1, 0, 1.52, 0.68, 1.14);
      peers.set(ship, i + 1);
      mesh(ship, 'Cockpit', hull, metal, 0, 0.34, -0.03, 0.68, 0.72, 0.68);
      mesh(ship, 'Beacon', hull, light, 0, 0.62, 0, 0.39, 0.35, 0.42);

      for (const side of [-1, 1]) {
        mesh(ship, 'Hydrofoil', box, light, side * 0.47, 0, 0.06, 0.12, 0.33, 1.24);
        mesh(ship, 'Stabilizer', box, metal, side * 0.41, 0, 0.12, 0.28, 0.21, 0.6);
        mesh(ship, 'Exhaust', box, light, side * 0.33, -0.28, 0.55, 0.09, 0.07, 0.45);
      }

      mesh(ship, 'Telemetry ring', halo, light, 0, -0.96, 0, 1, 1, 1.34).setRotationEuler(0, Math.PI / 2);
    }

    mesh(water, 'Estuary', box, sea, 0, -0.27, 0, 68, 0.4, 56);
    let seed = 783;
    const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;

    for (let i = 0; i < 640; i++) {
      mesh(
        water,
        `Wake ${i}`,
        box,
        ripple,
        (rand() - 0.5) * 28,
        0,
        (rand() - 0.5) * 19,
        0.055 + rand() ** 3 * 0.62,
        0.01,
        0.01 + rand() * 0.028,
      );
    }

    for (let i = 0; i < 26; i++) {
      const x = (i - 13) * 1.12,
        z = -6.5 - rand() * 3,
        h = 0.4 + rand() ** 2 * 5;
      const tower = mesh(skyline, `Relay ${i}`, box, metal, x, h / 2, z, 1, h, 1.6);

      for (let j = 0; j < 4; j++) {
        mesh(tower, `Signal ${j}`, box, j === 3 ? gold : stone, 0, 0.36 - j * 0.22, 0.51, 0.7, 0.045, 0.02);
      }

      mesh(tower, 'Cap', box, stone, 0, 0.55, 0, 0.82, 0.16, 0.75);
    }

    for (const side of [-1, 1]) {
      for (let i = 0; i < 5; i++) {
        const x = side * (8.4 + rand() * 2.2),
          z = (i - 2) * 2.1,
          h = rand() * 2 + 1;
        const dock = mesh(port, `Pier ${side < 0 ? 'W' : 'E'}${i}`, box, stone, x, 0.08, z, 3.8, 0.7, 1.92);
        mesh(dock, 'Guide', box, side < 0 ? ice : gold, -side * 0.45, 0.54, 0, 0.014, 0.1, 0.84);
        mesh(port, 'Reservoir', drum, paint, x, h / 2 + 0.34, z, 1.45, h, 1.45);
        mesh(port, 'Pressure cap', drum, metal, x, h + 0.41, z, 1.24, 0.15, 1.24);
        mesh(port, 'Marker', drum, gold, x, h + 0.51, z, 0.49, 0.075, 0.49);
      }
    }

    const setSize = () => stage.style.setProperty('--h', `${stage.clientHeight}px`);
    const observer = new ResizeObserver(setSize);
    observer.observe(stage);
    setSize();
    signal.addEventListener('abort', () => observer.disconnect());

    if (!params.has('off')) {
      const probe = (this.probe = new SpatialInspector({
        view,
        canvas,
        overlay: document.getElementById('outline')!,
        initial: this.fleet.children[0]!,
        peers,
        lab: this.net,
      }));
      this.dispose = inspect(probe, () => !signal.aborted);
      window.addEventListener(
        'pointerdown',
        event => {
          if (event.target === canvas && probe.pick(event)) {
            event.preventDefault();
            event.stopPropagation();
          }
        },
        { signal, capture: true },
      );
    }

    window.addEventListener(
      'keydown',
      e => {
        if (!(e.target instanceof HTMLInputElement)) {
          this.keys.add(e.code);
        }
      },
      { signal },
    );
    window.addEventListener(
      'keyup',
      e => {
        this.keys.delete(e.code);
      },
      { signal },
    );
    window.addEventListener('blur', () => this.keys.clear(), { signal });

    sonar.onclick = () => {
      if (!this.scan) {
        const eye = new Camera3D({ projection: 'orthographic', orthoHeight: 19 });
        eye.setOrbit(0.12, 1.48, 30);
        this.scan = new SpatialView(root, eye, {
          label: 'Sonar',
          width: reduced ? 512 : 1536,
          height: reduced ? 512 : 1536,
          shadowMapSize: reduced ? 256 : 1024,
          present: false,
        });
      }

      this.scanning = !this.scanning;
      sonar.textContent = this.scanning ? 'Pause sonar' : 'Run sonar';
      release.hidden = false;
    };

    release.onclick = () => {
      this.dropScan();
      sonar.textContent = 'Run sonar';
      release.hidden = true;
    };

    status.textContent = this.app.backend.backendType === 'webgpu' ? 'WebGPU' : 'WebGL2';

    if (params.has('measure')) {
      const times: number[] = [];
      const record = () =>
        queueMicrotask(() => {
          const stats = this.app.backend.stats;

          if (stats.frame <= 20) {
            return;
          }

          times.push(stats.frameTimeMs);

          if (times.length === 90) {
            times.sort((a, b) => a - b);
            status.dataset['result'] = JSON.stringify({
              frames: times.length,
              median: times[45],
              p95: times[85],
              backendBytes: stats.gpuMemoryBytes,
            });
            this.app.onFrame.remove(record);
          }
        });
      this.app.onFrame.add(record);
      signal.addEventListener('abort', () => this.app.onFrame.remove(record));
    }

    const open = document.querySelector<HTMLAnchorElement>('#open')!;
    const preview = new URL(location.href);
    preview.searchParams.set('panel', '');
    open.href = preview.href;

    if (params.has('off')) {
      open.hidden = true;
    }

    if (params.has('panel') && !params.has('off')) {
      document.getElementById('open')!.hidden = true;
      document.getElementById('inspector')!.hidden = false;
      void import('./preview.ts');
    }
  }

  private dropScan() {
    this.scanning = false;
    this.scan?.destroy();
    this.scan?.camera.destroy();
    this.scan = null;
  }

  public override update(delta: Seconds) {
    this.time += delta;
    const held = (k: string) => Number(this.keys.has(k));

    for (const [i, target] of this.net.targets.entries()) {
      const dx = i ? held('ArrowRight') - held('ArrowLeft') : held('KeyD') - held('KeyA');
      const dz = i ? held('ArrowDown') - held('ArrowUp') : held('KeyS') - held('KeyW');
      target[0] = Math.max(145, Math.min(855, target[0] + delta * 320 * dx));
      target[1] = Math.max(75, Math.min(425, target[1] + delta * 320 * dz));
    }

    this.net.advance(delta * 1000);
    this.fleet.children.forEach((ship, i) => {
      const p = this.net.position(i);

      if (p) {
        ship.setPosition((p[0] - 500) * 0.017, 1 + 0.09 * Math.sin(this.time * 2 + i), (p[1] - 250) * 0.018);
      }
    });
  }

  public override draw(context: RenderingContext) {
    if (this.probe) {
      this.probe.render(this.view, context);
    } else {
      this.view.render(context);
    }

    if (this.scan && this.scanning) {
      if (this.probe) {
        this.probe.render(this.scan, context);
      } else {
        this.scan.render(context);
      }
    }

    context.render(this.root);

    if (this.probe?.active) {
      this.probe.finish(context, [{ view: this.view, active: true }, ...(this.scan ? [{ view: this.scan, active: this.scanning }] : [])]);
    }
  }

  public override destroy() {
    this.dispose?.();
    this.dropScan();
    this.net.close();
    sonar.onclick = release.onclick = null;
    super.destroy();
  }
}
const app = new Application({
  backend: { type: params.get('backend') === 'webgpu' ? 'webgpu' : 'webgl2' },
  scenes: { Breakwater },
  canvas: { width, height, mount: stage, sizing: new FixedResolutionCanvasSizing() },
  clearColor: Color.black,
});
app.start(Breakwater).catch(error => {
  status.textContent = 'Backend unavailable. Try WebGL2.';
  console.error(error);
});
