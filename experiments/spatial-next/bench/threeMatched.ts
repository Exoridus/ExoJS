/**
 * Three.js WebGL2 reference observations (pinned version injected via Vite dev server alias).
 *
 * Resolution, geometry scale and camera trajectories agree with the spatial lab.
 * Textures, lighting, culling and presentation boundaries still differ; these
 * observations do not support engine speed ratios or image-parity claims.
 */

export interface ThreeBenchmarkResult {
  id: string;
  label: string;
  engine: string;
  version: string;
  backend: 'webgl2';
  frames: number;
  cpuMedianMs: number;
  cpuP95Ms: number;
  cpuP99Ms: number;
  gpuMedianMs: number | null;
  gpuP95Ms: number | null;
  drawCalls: number;
  triangles: number;
  notes: string;
  comparisonStatus: 'unmatched-reference';
  comparisonLimitations: readonly string[];
}

const percentile = (sorted: readonly number[], p: number): number => {
  if (sorted.length === 0) {
    return 0;
  }

  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.floor((sorted.length - 1) * p)))]!;
};

const round3 = (v: number): number => Math.round(v * 1000) / 1000;
const waitRaf = (): Promise<void> => new Promise(r => requestAnimationFrame(() => r()));

const makeCanvasTex = (hue: number, alpha = 1): HTMLCanvasElement => {
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 64;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = `hsla(${hue}, 78%, 56%, ${alpha})`;
  ctx.fillRect(2, 2, 60, 60);
  ctx.strokeStyle = 'rgba(20,24,34,0.9)';
  ctx.lineWidth = 3;
  ctx.strokeRect(2, 2, 60, 60);

  return c;
};

const runThreeMatched = async (
  threeUrl: string,
  options: { warmupFrames?: number; measureFrames?: number; filter?: readonly string[] } = {},
): Promise<ThreeBenchmarkResult[]> => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const THREE: any = await import(/* @vite-ignore */ threeUrl);
  const warmupFrames = options.warmupFrames ?? 18;
  const measureFrames = options.measureFrames ?? 60;
  const version = `r${String(THREE.REVISION ?? 'unknown')}`;
  const results: ThreeBenchmarkResult[] = [];
  const selected = options.filter && options.filter.length > 0 ? new Set(options.filter) : null;

  const runCase = async (
    id: string,
    label: string,
    notes: string,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    setup: (scene: any, camera: any) => { step: (f: number) => void; dispose: () => void },
  ): Promise<void> => {
    if (selected !== null && !selected.has(id)) {
      return;
    }

    const canvas = document.createElement('canvas');
    canvas.width = 960;
    canvas.height = 600;
    document.body.appendChild(canvas);

    const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' });
    renderer.setPixelRatio(1);
    renderer.setSize(960, 600, false);
    renderer.setClearColor(0x0f1421, 1);

    const gl: WebGL2RenderingContext = renderer.getContext();
    const timerExt = gl.getExtension('EXT_disjoint_timer_query_webgl2');

    const scene = new THREE.Scene();
    scene.add(new THREE.HemisphereLight(0x94b8f2, 0x3d3833, 0.52));
    const sun = new THREE.DirectionalLight(0xfff0d6, 1.05);
    sun.position.set(16, 24, 14);
    scene.add(sun);

    const camera = new THREE.PerspectiveCamera(48, 960 / 600, 0.3, 160);
    const { step, dispose } = setup(scene, camera);

    const cpuSamples: number[] = [];
    const gpuSamples: number[] = [];
    const pendingQueries: WebGLQuery[] = [];
    let lastDraws = 0;
    let lastTris = 0;

    for (let f = 0; f < warmupFrames + measureFrames; f++) {
      await waitRaf();

      // Drain completed GPU timer queries
      if (timerExt !== null) {
        while (pendingQueries.length > 0) {
          const q = pendingQueries[0]!;
          const avail = gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE);

          if (!avail) {
            break;
          }

          pendingQueries.shift();
          const disjoint = gl.getParameter(timerExt.GPU_DISJOINT_EXT);

          if (!disjoint) {
            const ns = Number(gl.getQueryParameter(q, gl.QUERY_RESULT));
            gpuSamples.push(ns / 1e6);
          }

          gl.deleteQuery(q);
        }
      }

      const t0 = performance.now();
      let activeQuery: WebGLQuery | null = null;

      if (timerExt !== null && f >= warmupFrames) {
        activeQuery = gl.createQuery();

        if (activeQuery !== null) {
          gl.beginQuery(timerExt.TIME_ELAPSED_EXT, activeQuery);
        }
      }

      step(f);
      renderer.render(scene, camera);

      if (timerExt !== null && activeQuery !== null) {
        gl.endQuery(timerExt.TIME_ELAPSED_EXT);
        pendingQueries.push(activeQuery);
      }

      const t1 = performance.now();

      if (f >= warmupFrames) {
        cpuSamples.push(t1 - t0);
        lastDraws = renderer.info.render.calls;
        lastTris = renderer.info.render.triangles;
      }
    }

    // Drain remaining queries briefly
    if (timerExt !== null) {
      for (let wait = 0; wait < 8 && pendingQueries.length > 0; wait++) {
        await waitRaf();

        while (pendingQueries.length > 0) {
          const q = pendingQueries[0]!;

          if (!gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE)) {
            break;
          }

          pendingQueries.shift();

          if (!gl.getParameter(timerExt.GPU_DISJOINT_EXT)) {
            gpuSamples.push(Number(gl.getQueryParameter(q, gl.QUERY_RESULT)) / 1e6);
          }

          gl.deleteQuery(q);
        }
      }

      for (const q of pendingQueries) {
        gl.deleteQuery(q);
      }
    }

    cpuSamples.sort((a, b) => a - b);
    gpuSamples.sort((a, b) => a - b);

    results.push({
      id,
      label,
      engine: 'three.js',
      version,
      backend: 'webgl2',
      frames: measureFrames,
      cpuMedianMs: round3(percentile(cpuSamples, 0.5)),
      cpuP95Ms: round3(percentile(cpuSamples, 0.95)),
      cpuP99Ms: round3(percentile(cpuSamples, 0.99)),
      gpuMedianMs: gpuSamples.length > 0 ? round3(percentile(gpuSamples, 0.5)) : null,
      gpuP95Ms: gpuSamples.length > 0 ? round3(percentile(gpuSamples, 0.95)) : null,
      drawCalls: lastDraws,
      triangles: lastTris,
      notes,
      comparisonStatus: 'unmatched-reference',
      comparisonLimitations: [
        'Three.js uses different texture pixels, resolution and alpha distribution.',
        'Lighting, fog and tint differ; the transparent Three.js material is unlit.',
        'ExoJS includes an offscreen render and presentation composite; Three.js presents directly.',
        'Three.js uses aggregate InstancedMesh culling; the ExoJS orbit workload culls individual instances.',
        'GPU timer boundaries differ and are not an end-to-end frame-latency measurement.',
      ],
    });

    dispose();
    renderer.dispose();
    canvas.remove();
  };

  // Helper to fill matched 3D grid into Three.js InstancedMesh
  const buildInstancedGrid = (count: number, spread: number) => {
    const geo = new THREE.BoxGeometry(1, 1, 1);
    const tex = new THREE.CanvasTexture(makeCanvasTex(160, 1));
    const mat = new THREE.MeshLambertMaterial({ map: tex });
    const mesh = new THREE.InstancedMesh(geo, mat, count);
    const dummy = new THREE.Object3D();
    const side = Math.ceil(Math.cbrt(count));

    for (let i = 0; i < count; i++) {
      const ix = i % side;
      const iy = Math.floor(i / side) % side;
      const iz = Math.floor(i / (side * side));
      dummy.position.set(
        (ix / Math.max(1, side - 1) - 0.5) * spread,
        (iy / Math.max(1, side - 1) - 0.5) * (spread * 0.45),
        (iz / Math.max(1, side - 1) - 0.5) * spread,
      );
      dummy.scale.set(0.45, 0.45, 0.45);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
    }

    mesh.instanceMatrix.needsUpdate = true;

    return { mesh, geo, mat, tex, dummy };
  };

  // 1. Static 4,096 opaque boxes
  await runCase('static-opaque-4k', 'Three.js Static 4,096 opaque boxes', 'Single InstancedMesh, steady camera', (scene, cam) => {
    const { mesh, geo, mat, tex } = buildInstancedGrid(4096, 24);
    scene.add(mesh);
    cam.position.set(Math.sin(0.6) * Math.cos(0.42) * 34, Math.sin(0.42) * 34, Math.cos(0.6) * Math.cos(0.42) * 34);
    cam.lookAt(0, 0, 0);

    return {
      step: () => {},
      dispose: () => {
        geo.dispose();
        mat.dispose();
        tex.dispose();
      },
    };
  });

  // 2. Orbit 8,192 opaque boxes
  await runCase('orbit-persistent-8k', 'Three.js Orbit 8,192 opaque boxes', 'Single InstancedMesh, orbiting camera', (scene, cam) => {
    const { mesh, geo, mat, tex } = buildInstancedGrid(8192, 22);
    scene.add(mesh);

    return {
      step: f => {
        const yaw = f * 0.03;
        const cp = Math.cos(0.4);
        cam.position.set(Math.sin(yaw) * cp * 38, Math.sin(0.4) * 38, Math.cos(yaw) * cp * 38);
        cam.lookAt(0, 0, 0);
      },
      dispose: () => {
        geo.dispose();
        mat.dispose();
        tex.dispose();
      },
    };
  });

  // 3. Sparse 1% moving (82 of 8,192) using Three.js partial upload range (`addUpdateRange`)
  await runCase(
    'sparse-1pct-dirty-8k',
    'Three.js Sparse 1% moving (82/8,192) — addUpdateRange',
    'Uses InstancedMesh.instanceMatrix.addUpdateRange(0, 82*16)',
    (scene, cam) => {
      const { mesh, geo, mat, tex, dummy } = buildInstancedGrid(8192, 24);
      scene.add(mesh);
      cam.position.set(Math.sin(0.55) * Math.cos(0.4) * 38, Math.sin(0.4) * 38, Math.cos(0.55) * Math.cos(0.4) * 38);
      cam.lookAt(0, 0, 0);

      return {
        step: f => {
          for (let i = 0; i < 82; i++) {
            dummy.position.set(-12 + (i % 10) * 2.4, Math.sin(f * 0.1 + i) * 2.5, -12 + Math.floor(i / 10) * 2.4);
            dummy.scale.set(0.45, 0.45, 0.45);
            dummy.updateMatrix();
            mesh.setMatrixAt(i, dummy.matrix);
          }

          mesh.instanceMatrix.clearUpdateRanges();
          mesh.instanceMatrix.addUpdateRange(0, 82 * 16);
          mesh.instanceMatrix.needsUpdate = true;
        },
        dispose: () => {
          geo.dispose();
          mat.dispose();
          tex.dispose();
        },
      };
    },
  );

  // 4. 16-texture transparent 8,192 quads (standard Three.js sorted transparent Meshes: 1 draw per object when textures interleave)
  for (const forceSinglePass of [false, true]) {
    await runCase(
      forceSinglePass ? 'tex16-transp-single-pass-8k' : 'tex16-transp-8k',
      `Three.js 16-tex Transparent 8,192 quads (${forceSinglePass ? 'single-pass' : 'default double-sided'} sorted Meshes)`,
      'Ordinary sorted Mesh reference; optimized instancing/texture-array reference remains a production qualification requirement.',
      (scene, cam) => {
        const geo = new THREE.PlaneGeometry(0.85, 0.85);
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const mats: any[] = [];
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const texs: any[] = [];

        for (let t = 0; t < 16; t++) {
          const tex = new THREE.CanvasTexture(makeCanvasTex(Math.round((t / 16) * 360), 0.55));
          const mat = new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false, side: THREE.DoubleSide });
          mat.forceSinglePass = forceSinglePass;
          texs.push(tex);
          mats.push(mat);
        }

        const side = Math.ceil(Math.cbrt(8192));

        for (let i = 0; i < 8192; i++) {
          const ix = i % side;
          const iy = Math.floor(i / side) % side;
          const iz = Math.floor(i / (side * side));
          const texSlot = (Math.imul(i, 2654435761) >>> 28) % 16;
          const m = new THREE.Mesh(geo, mats[texSlot]);
          m.scale.set(0.45, 0.45, 0.45);
          m.position.set(
            (ix / Math.max(1, side - 1) - 0.5) * 24,
            (iy / Math.max(1, side - 1) - 0.5) * 10.8,
            (iz / Math.max(1, side - 1) - 0.5) * 24,
          );
          scene.add(m);
        }

        return {
          step: f => {
            const yaw = f * 0.02;
            const cp = Math.cos(0.35);
            cam.position.set(Math.sin(yaw) * cp * 36, Math.sin(0.35) * 36, Math.cos(yaw) * cp * 36);
            cam.lookAt(0, 0, 0);
          },
          dispose: () => {
            geo.dispose();

            for (const m of mats) {
              m.dispose();
            }

            for (const tx of texs) {
              tx.dispose();
            }
          },
        };
      },
    );
  }

  return results;
};

(window as unknown as { __RUN_THREE_MATCHED__: typeof runThreeMatched }).__RUN_THREE_MATCHED__ = runThreeMatched;
