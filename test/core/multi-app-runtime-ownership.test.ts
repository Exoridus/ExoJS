import { Application } from '#core/Application';
import { MeshMaterial } from '#rendering/material/MeshMaterial';
import { createGpuGraphicsStroke, retainGpuGraphicsStrokeMaterial } from '#rendering/primitives/gpuGraphicsStroke';
import { Shader } from '#rendering/shader/Shader';
import { BlendModes } from '#rendering/types';

const forceGc = async (): Promise<void> => {
  const gc = (globalThis as { gc?: () => void }).gc;

  if (gc === undefined) {
    throw new Error('Runtime hardening GC tests require --expose-gc.');
  }

  for (let attempt = 0; attempt < 4; attempt++) {
    await new Promise(resolve => setTimeout(resolve, 0));
    gc();
  }
};

const minimalShaderSource = {
  glsl: { vertex: 'void main() { gl_Position = vec4(0.0); }', fragment: 'void main() {}' },
  wgsl: '@vertex fn vs() -> @builtin(position) vec4f { return vec4f(0.0); } @fragment fn fs() -> @location(0) vec4f { return vec4f(0.0); }',
};

describe('MaterialKey weak registry lifetime', () => {
  test('ephemeral Materials and Shaders keep stable keys while alive and are reclaimable under forced GC', async () => {
    const liveShader = new Shader(minimalShaderSource);
    const liveMatA = new MeshMaterial({ shader: liveShader });
    const liveMatB = new MeshMaterial({ shader: liveShader });

    expect(liveMatA.pipelineKey).toBe(liveMatB.pipelineKey);
    expect(liveMatA.bindKey).not.toBe(liveMatB.bindKey);

    const createEphemeral = (): { shaderRef: WeakRef<Shader>; materialRef: WeakRef<MeshMaterial> } => {
      const shader = new Shader(minimalShaderSource);
      const material = new MeshMaterial({ shader, blendMode: BlendModes.Additive });
      void material.pipelineKey;
      void material.bindKey;
      material.destroy();

      return { shaderRef: new WeakRef(shader), materialRef: new WeakRef(material) };
    };

    const refs = createEphemeral();

    await forceGc();
    expect(refs.materialRef.deref()).toBeUndefined();
    expect(refs.shaderRef.deref()).toBeUndefined();

    liveMatA.destroy();
    liveMatB.destroy();
  });
});

describe('gpuGraphicsStroke shared material lease safety', () => {
  test('idempotent lease release and owner teardown preserve shared material for another live Application', () => {
    const strokeOptions = {
      cap: 'butt',
      join: 'miter',
      miterLimit: 4,
      minScreenWidth: 1.25,
      widthSpace: 'local',
      dash: [] as number[],
      dashOffset: 0,
      alignment: 'center',
    } as const;
    const strokeA = createGpuGraphicsStroke({
      points: [0, 0, 10, 0],
      width: 2,
      closed: false,
      options: strokeOptions,
    });
    const strokeB = createGpuGraphicsStroke({
      points: [0, 0, 20, 0],
      width: 2,
      closed: false,
      options: strokeOptions,
    });

    expect(strokeA).not.toBeNull();
    expect(strokeB).not.toBeNull();
    expect(strokeA!.material).toBe(strokeB!.material);

    const disposeSpy = vi.fn();
    const unregister = strokeB!.material.onDispose(disposeSpy);
    const releaseLeaseA = retainGpuGraphicsStrokeMaterial(strokeA!.material)!;

    try {
      // Destroying App A's stroke and releasing its lease multiple times must not dispose App B's live material.
      strokeA!.destroy();
      strokeA!.destroy();
      releaseLeaseA();
      releaseLeaseA();
      expect(disposeSpy).not.toHaveBeenCalled();

      // Once App B destroys its stroke, refcount hits 0 and the shared material disposes cleanly.
      strokeB!.destroy();
      expect(disposeSpy).toHaveBeenCalledTimes(1);
    } finally {
      unregister();
      strokeA!.destroy();
      strokeB!.destroy();
      releaseLeaseA();
    }
  });
});

describe('InputSystem multi-canvas focus arbitration', () => {
  test('focusing a second Application canvas in the same document blurs the first even without a host DOM blur event', async () => {
    const canvasA = document.createElement('canvas');
    const canvasB = document.createElement('canvas');

    document.body.append(canvasA, canvasB);

    const appA = new Application({ canvas: { element: canvasA, width: 64, height: 64 }, backend: { type: 'webgpu' }, hello: false });
    const appB = new Application({ canvas: { element: canvasB, width: 64, height: 64 }, backend: { type: 'webgpu' }, hello: false });

    try {
      canvasA.dispatchEvent(new FocusEvent('focus'));
      expect(appA.input.canvasFocused).toBe(true);
      expect(appB.input.canvasFocused).toBe(false);

      canvasB.dispatchEvent(new FocusEvent('focus'));
      expect(appB.input.canvasFocused).toBe(true);
      expect(appA.input.canvasFocused).toBe(false);

      appB.input.onCanvasFocusChange.add(focused => {
        if (!focused) {
          canvasB.dispatchEvent(new FocusEvent('focus'));
        }
      });
      canvasA.dispatchEvent(new FocusEvent('focus'));
      expect(appB.input.canvasFocused).toBe(true);
      expect(appA.input.canvasFocused).toBe(false);
    } finally {
      await appA.destroy();
      await appB.destroy();
      canvasA.remove();
      canvasB.remove();
    }
  });
});
