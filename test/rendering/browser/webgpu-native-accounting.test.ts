import { MeshParticles, particlesExtension, ParticleSystem } from '@codexo/exojs/particles';
import { TileMapNode } from '@codexo/exojs/tilemap';

import { Color } from '#core/Color';
import { materializeRendererBindings } from '#extensions/materialize';
import { Container } from '#rendering/Container';
import { createFilterShader, ShaderFilter } from '#rendering/filters/ShaderFilter';
import { Geometry } from '#rendering/geometry/Geometry';
import { SpriteMaterial } from '#rendering/material/SpriteMaterial';
import { Mesh } from '#rendering/mesh/Mesh';
import { RenderingContext } from '#rendering/RenderingContext';
import { RetainedContainer } from '#rendering/RetainedContainer';
import { Shader } from '#rendering/shader/Shader';
import { Sprite } from '#rendering/sprite/Sprite';
import { Text } from '#rendering/text/Text';
import { RenderTexture } from '#rendering/texture/RenderTexture';
import { Texture } from '#rendering/texture/Texture';
import { UniformType } from '#rendering/uniforms/UniformType';

import { createWebGpuTestBackend } from './_backendSetup';
import { singleTileMap, wireTilemapRenderers } from './_tilemapScene';

const bytesWritten = (data: AllowSharedBufferSource, dataOffset?: number, size?: number): number => {
  const elementBytes = ArrayBuffer.isView(data) && 'BYTES_PER_ELEMENT' in data ? Number(data.BYTES_PER_ELEMENT) : 1;

  return size === undefined ? data.byteLength - (dataOffset ?? 0) * elementBytes : size * elementBytes;
};

interface ObservedBufferWrite {
  readonly bufferId: number;
  readonly label: string;
  readonly bytes: number;
}

const observeBufferWrites = (queue: GPUQueue): ObservedBufferWrite[] => {
  const writes: ObservedBufferWrite[] = [];
  const bufferIds = new Map<GPUBuffer, number>();
  const writeBuffer = queue.writeBuffer.bind(queue);

  vi.spyOn(queue, 'writeBuffer').mockImplementation((buffer, offset, data, dataOffset, size) => {
    writeBuffer(buffer, offset, data, dataOffset, size);
    let bufferId = bufferIds.get(buffer);

    if (bufferId === undefined) {
      bufferId = bufferIds.size;
      bufferIds.set(buffer, bufferId);
    }

    writes.push({ bufferId, label: buffer.label, bytes: bytesWritten(data, dataOffset, size) });
  });

  return writes;
};

describe('WebGPU native resource accounting against actual queue calls', () => {
  test('matches all native buffer writes, encoder passes and submissions through live and retained mixed rendering', async () => {
    const backend = await createWebGpuTestBackend(64);
    const context = new RenderingContext(backend);
    const target = new RenderTexture(64, 64);
    const texture = Texture.fromColor(Color.white, 8);
    const root = new Container();
    const group = new RetainedContainer();
    const sprite = new Sprite(texture);
    const text = new Text('Native', { fontSize: 12 });
    text.y = 20;
    const mesh = new Mesh({ vertices: new Float32Array([0, 0, 8, 0, 8, 8, 0, 0, 8, 8, 0, 8]) });
    mesh.tint.copy(Color.red);
    mesh.x = 20;
    group.addChild(sprite, mesh, text);
    root.addChild(group);
    const custom = new Sprite(texture);
    custom.x = 40;
    const material = new SpriteMaterial({
      shader: new Shader({
        wgsl: `
struct UserUniforms { color: vec4<f32> };
@group(2) @binding(0) var<uniform> u_user: UserUniforms;
@fragment fn fragmentMain(input: VertexOutput) -> @location(0) vec4<f32> { return u_user.color; }`,
      }),
      uniforms: { u_color: new Float32Array([0, 1, 0, 1]) },
    });
    custom.material = material;
    root.addChild(custom);
    const filtered = new RenderTexture(64, 64);
    const output = new RenderTexture(64, 64);
    const sampleSource = `@group(0) @binding(1) var source: texture_2d<f32>;
@group(0) @binding(2) var sourceSampler: sampler;`;
    const rawFilter = new ShaderFilter({
      wgsl: `${sampleSource}
struct Params { color: vec4<f32> };
@group(1) @binding(0) var<uniform> params: Params;
@fragment fn fragmentMain(@location(0) uv: vec2<f32>) -> @location(0) vec4<f32> {
  return textureSample(source, sourceSampler, uv) * params.color;
}`,
      uniforms: { u_color: new Float32Array([1, 0, 0, 1]) },
    });
    const typedFilter = ShaderFilter.from(
      createFilterShader({
        wgsl: `${sampleSource}
@fragment fn fragmentMain(@location(0) uv: vec2<f32>) -> @location(0) vec4<f32> {
  return textureSample(source, sourceSampler, uv) * uniforms.color;
}`,
        uniforms: { color: UniformType.Vec4 },
      }),
      { uniforms: { color: [1, 1, 1, 1] } },
    );
    let renderPasses = 0;
    let submissions = 0;
    const queue = backend.device.queue;
    const writes = observeBufferWrites(queue);
    const submit = queue.submit.bind(queue);
    const createEncoder = backend.device.createCommandEncoder.bind(backend.device);
    vi.spyOn(queue, 'submit').mockImplementation(commands => {
      submissions++;
      submit(commands);
    });
    vi.spyOn(backend.device, 'createCommandEncoder').mockImplementation(descriptor => {
      const encoder = createEncoder(descriptor);
      const begin = encoder.beginRenderPass.bind(encoder);
      vi.spyOn(encoder, 'beginRenderPass').mockImplementation(passDescriptor => {
        renderPasses++;

        return begin(passDescriptor);
      });

      return encoder;
    });
    backend.device.pushErrorScope('validation');

    try {
      backend.setRenderTarget(target);
      context.view = target.view;

      for (let frame = 0; frame < 5; frame++) {
        backend.resetStats();
        writes.length = 0;
        renderPasses = 0;
        submissions = 0;

        if (frame === 3) {
          sprite.x += 1;
          text.x += 1;
          material.setUniform('u_color', new Float32Array([0, 0, 1, 1]));
          rawFilter.setUniform('u_color', new Float32Array([0, 1, 0, 1]));
          typedFilter.uniforms.color.set(0, 1, 0, 1);
        }

        if (frame === 4) {
          filtered.resize(32, 32);
          output.resize(32, 32);
        }

        backend.clear(Color.black);
        context.render(root);
        backend.flush();
        rawFilter.apply(backend, target, filtered);
        typedFilter.apply(backend, filtered, output);
        const pixel = await backend.readPixels(output, 2, 2, 1, 1);
        expect(Array.from(pixel)).toEqual(frame < 3 ? [255, 0, 0, 255] : [0, 255, 0, 255]);
        const actualBytes = writes.reduce((sum, write) => sum + write.bytes, 0);
        expect({ reportedBytes: backend.stats.bufferUploadBytes, frame, writes }).toEqual({ reportedBytes: actualBytes, frame, writes });
        expect(backend.stats.encoderRenderPasses).toBe(renderPasses);
        expect(backend.stats.queueSubmissions).toBe(submissions);
      }

      await queue.onSubmittedWorkDone();
      expect(await backend.device.popErrorScope()).toBeNull();
    } finally {
      typedFilter.destroy();
      rawFilter.destroy();
      output.destroy();
      filtered.destroy();
      root.destroy();
      material.destroy();
      texture.destroy();
      target.destroy();
      context.destroy();
      backend.destroy();
    }
  });

  test('matches optional tile and CPU-simulated particle renderer uploads, including retained replay and mutable mesh geometry', async () => {
    const backend = await createWebGpuTestBackend(64);
    const queue = backend.device.queue;
    const writes = observeBufferWrites(queue);
    backend.resetStats();
    wireTilemapRenderers(backend);
    materializeRendererBindings(backend, particlesExtension.renderers ?? []);
    expect(backend.stats.bufferUploadBytes).toBe(writes.reduce((sum, write) => sum + write.bytes, 0));
    expect(backend.stats.bufferUploadBytes).toBeGreaterThan(0);

    const context = new RenderingContext(backend);
    const target = new RenderTexture(64, 64);
    const texture = Texture.fromColor(Color.white, 16);
    const root = new Container();
    const group = new RetainedContainer();
    const tiles = new TileMapNode(singleTileMap(texture));
    group.addChild(tiles);
    const quad = new ParticleSystem(texture, { capacity: 1, simulation: 'cpu' });
    quad.emit();
    quad.setPosition(40, 8);
    const vertices = new Float32Array([0, 0, 16, 0, 0, 16]);
    const geometry = new Geometry({
      attributes: [{ name: 'a_position', size: 2, type: 'f32', normalized: false, offset: 0 }],
      vertexData: vertices,
      stride: 8,
      indices: new Uint16Array([0, 1, 2]),
    });
    const mesh = new ParticleSystem(texture, { capacity: 1, simulation: 'cpu', render: new MeshParticles({ geometry }) });
    mesh.emit();
    mesh.setPosition(24, 32);
    root.addChild(group, quad, mesh);
    backend.device.pushErrorScope('validation');

    try {
      backend.setRenderTarget(target);
      context.view = target.view;

      for (let frame = 0; frame < 5; frame++) {
        backend.resetStats();
        writes.length = 0;

        if (frame === 3) {
          vertices[0] = 1;
          geometry.indices!.set([2, 1, 0]);
          geometry.invalidate();
          group.x = 1;
        } else if (frame === 4) {
          target.view.move(1, 0);
        }

        backend.clear(Color.black);
        context.render(root);
        backend.flush();
        const pixel = await backend.readPixels(target, 4, 4, 1, 1);
        expect(Array.from(pixel)).toEqual([255, 255, 255, 255]);
        const actualBytes = writes.reduce((sum, write) => sum + write.bytes, 0);
        expect({ reportedBytes: backend.stats.bufferUploadBytes, frame, writes }).toEqual({ reportedBytes: actualBytes, frame, writes });
        expect(backend.stats.drawCalls).toBeGreaterThanOrEqual(3);
      }

      await queue.onSubmittedWorkDone();
      expect(await backend.device.popErrorScope()).toBeNull();
    } finally {
      root.destroy();
      geometry.destroy();
      texture.destroy();
      target.destroy();
      context.destroy();
      backend.destroy();
    }
  });

  test.each([false, true])('repeated target disposal frees real depth handles after submission (active=%s)', async active => {
    const backend = await createWebGpuTestBackend(32);
    const initialBytes = backend.stats.gpuMemoryBytes;
    const createTexture = backend.device.createTexture.bind(backend.device);
    const allocated: GPUTexture[] = [];
    const destroyed: GPUTexture[] = [];
    vi.spyOn(backend.device, 'createTexture').mockImplementation(descriptor => {
      const texture = createTexture(descriptor);

      if (descriptor.label === 'backend:depth-attachment') {
        allocated.push(texture);
        const destroy = texture.destroy.bind(texture);
        vi.spyOn(texture, 'destroy').mockImplementation(() => {
          destroyed.push(texture);
          destroy();
        });
      }

      return texture;
    });
    backend.device.pushErrorScope('validation');

    try {
      for (let cycle = 0; cycle < 4; cycle++) {
        const target = new RenderTexture(32, 32, { depth: true });
        backend.setRenderTarget(target);
        backend.clear(Color.black);
        backend.passCoordinator.acquirePass();

        if (!active) {
          backend.setRenderTarget(null);
        }

        target.destroy();
        expect(backend.stats.gpuMemoryBytes).toBe(initialBytes);
        expect(destroyed).toEqual(allocated);
      }

      await backend.device.queue.onSubmittedWorkDone();
      expect(await backend.device.popErrorScope()).toBeNull();
    } finally {
      backend.destroy();
    }
  });
});
