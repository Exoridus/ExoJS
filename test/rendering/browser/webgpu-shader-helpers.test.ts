import { reflectComputeBindings } from '#rendering/webgpu/compute/reflectBindings';
import { WebGpuComputePipeline } from '#rendering/webgpu/compute/WebGpuComputePipeline';

import { createWebGpuTestBackend, readWebGpuFrame, renderWebGpuEncoded } from './_backendSetup';
import { probeShaderHelpers, probeSize } from './_shaderHelperProbe';

test('native helpers with vertex matrix, fragment struct array and texture after two blocks', async ctx => {
  const backend = await createWebGpuTestBackend(probeSize);

  try {
    await probeShaderHelpers(async root => ((await renderWebGpuEncoded(ctx, backend, root)) ? readWebGpuFrame(backend, probeSize) : null));
  } finally {
    backend.destroy();
  }
});

test('compute uses the same include resolver and ignores nested commented bindings', async () => {
  const backend = await createWebGpuTestBackend(probeSize);
  const device = backend.device;
  const output = device.createBuffer({ size: 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
  const readback = device.createBuffer({ size: 4, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });

  try {
    const wgsl = `/* /* nested */ @group(3) @binding(1) var fake: sampler;
#include "exo/missing"
*/
#include "exo/random"
#include "exo/hash"
@group(0) @binding(0) var<storage, read_write> result: u32;
@compute @workgroup_size(1) fn main() { result=exo_hash(1u); }`;
    const bindingGroups = reflectComputeBindings(wgsl);
    expect(bindingGroups).toEqual([[{ kind: 'buffer', binding: 0, type: 'storage' }]]);
    device.pushErrorScope('validation');
    const pipeline = WebGpuComputePipeline.create(device, { wgsl, workgroupSize: 1, bindingGroups });
    const commands = device.createCommandEncoder();
    const pass = commands.beginComputePass();
    pipeline.dispatch(pass, 1, [pipeline.createBindGroup(0, [{ binding: 0, buffer: output }])]);
    pass.end();
    commands.copyBufferToBuffer(output, 0, readback, 0, 4);
    device.queue.submit([commands.finish()]);
    expect((await device.popErrorScope())?.message ?? null).toBeNull();
    await readback.mapAsync(GPUMapMode.READ);
    expect(new Uint32Array(readback.getMappedRange())[0]).toBe(0x688990c0);
    readback.unmap();
  } finally {
    output.destroy();
    readback.destroy();
    backend.destroy();
  }
});
