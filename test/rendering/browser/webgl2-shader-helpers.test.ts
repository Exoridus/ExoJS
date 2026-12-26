import { Container } from '#rendering/Container';
import { ShaderFilter } from '#rendering/filters/ShaderFilter';
import { Shader } from '#rendering/shader/Shader';
import { Sprite } from '#rendering/sprite/Sprite';
import { Texture } from '#rendering/texture/Texture';
import { UniformType } from '#rendering/uniforms/UniformType';

import { createWebGl2TestBackend, readWebGl2Frame, readWebGl2Pixel, renderWebGl2Encoded } from './_backendSetup';
import { probeShaderHelpers, probeSize } from './_shaderHelperProbe';

test('native helpers with vertex matrix, fragment struct array and texture after two blocks', async () => {
  const backend = await createWebGl2TestBackend(probeSize);

  try {
    await probeShaderHelpers(async root => {
      renderWebGl2Encoded(backend, root);

      return readWebGl2Frame(backend, probeSize);
    });
  } finally {
    backend.destroy();
  }
});

test.each([false, true])('shared filter program restores values and textures across A/B/A, loss and release (typed=%s)', async typed => {
  const backend = await createWebGl2TestBackend(probeSize);
  const gl = backend.context;
  const links = vi.spyOn(gl, 'linkProgram');
  const deletes = vi.spyOn(gl, 'deleteProgram');
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = probeSize;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = 'black';
  ctx.fillRect(0, 0, probeSize, probeSize);
  const black = new Texture(canvas);
  const root = new Container();
  root.addChild(new Sprite(black));
  const glsl = `#version 300 es
precision highp float;
uniform sampler2D pattern;
${typed ? '' : 'uniform float gain;'}
out vec4 color;
void main(){
 color=vec4(${typed ? 'uniforms.' : ''}gain,texture(pattern,vec2(0.5)).r,0.0,1.0);
}`;
  const shader = new Shader({ glsl, ...(typed ? { uniformSchema: { gain: UniformType.Float as const } } : {}) });
  const make = (gain: number, pattern: Texture) => new ShaderFilter({ shader, uniforms: { gain }, textures: { pattern } });
  const first = make(1, black);
  const second = make(0, Texture.white);

  const draw = (filter: typeof first) => {
    root.filters = [filter];
    renderWebGl2Encoded(backend, root);
    expect(readWebGl2Pixel(backend, 8, 8)).toEqual(filter === first ? [255, 0, 0, 255] : [0, 255, 0, 255]);
  };

  const alternate = () => {
    draw(first);
    const count = links.mock.calls.length;
    const program = links.mock.calls.find(([p]) => gl.getUniformLocation(p, 'pattern') !== null)?.[0];
    expect(program).toBeDefined();
    draw(second);
    draw(first);
    expect(links).toHaveBeenCalledTimes(count);

    return program;
  };

  try {
    const before = alternate();
    const ext = gl.getExtension('WEBGL_lose_context')!;
    const lost = new Promise<void>(resolve => backend.onContextLost.once(() => resolve()));
    const restored = new Promise<void>(resolve => backend.onContextRestored.once(() => resolve()));
    ext.loseContext();
    await lost;
    ext.restoreContext();
    await restored;
    links.mockClear();
    const after = alternate();
    expect(after).not.toBe(before);
    first.destroy();
    expect(deletes.mock.calls.some(([program]) => program === after)).toBe(false);
    draw(second);
    second.destroy();
    expect(deletes.mock.calls.filter(([program]) => program === after)).toHaveLength(1);
  } finally {
    links.mockRestore();
    deletes.mockRestore();
    root.filters = [];
    first.destroy();
    second.destroy();
    root.destroy();
    black.destroy();
    backend.destroy();
  }
});
