import { Color } from '#core/Color';
import { Component } from '#core/Component';
import { Rectangle } from '#math/Rectangle';
import { Container } from '#rendering/Container';
import { BlurFilter } from '#rendering/filters/BlurFilter';
import { Geometry } from '#rendering/geometry/Geometry';
import { LinearGradient } from '#rendering/gradient/LinearGradient';
import { MeshMaterial } from '#rendering/material/MeshMaterial';
import { Mesh } from '#rendering/mesh/Mesh';
import { PixelSnapMode } from '#rendering/pixelSnap';
import { CompiledGraphics } from '#rendering/primitives/CompiledGraphics';
import { Graphics } from '#rendering/primitives/Graphics';
import { GraphicsPath } from '#rendering/primitives/GraphicsPath';
import { Shader } from '#rendering/shader/Shader';
import { Texture } from '#rendering/texture/Texture';
import { BlendModes } from '#rendering/types';

const resources: Array<{ destroy(): void }> = [];

const own = <T extends { destroy(): void }>(resource: T): T => {
  resources.push(resource);

  return resource;
};

const rectangle = (source: Graphics, color: Color = Color.white, x = 0): Mesh => {
  source.fillColor = color;
  source.drawRectangle(x, 0, 2, 3);

  return source.getChildAt(source.children.length - 1);
};

const outputMesh = (compiled: CompiledGraphics, index = 0): Mesh => compiled.getChildAt(index) as Mesh;

afterEach(() => {
  vi.restoreAllMocks();

  for (const resource of resources.splice(0).reverse()) {
    resource.destroy();
  }
});

describe('CompiledGraphics snapshots', () => {
  test('an empty source produces an empty owned Container', () => {
    const source = own(new Graphics());
    const compiled = own(new CompiledGraphics(source));

    expect(compiled).toBeInstanceOf(Container);
    expect(compiled.children).toHaveLength(0);
    expect(compiled.meshCount).toBe(0);
    expect(compiled.geometryBytes).toBe(0);
    expect(source.destroyed).toBe(false);
  });

  test('combines adjacent solid colors without quantizing the authored alpha', () => {
    const source = own(new Graphics());
    const first = rectangle(source, new Color(0x125ea3, 0.38));
    const second = rectangle(source, new Color(0xf1a751, 0.38), 7);
    const compiled = own(new CompiledGraphics(source));
    const mesh = outputMesh(compiled);

    expect(compiled.meshCount).toBe(1);
    expect(mesh.geometry?.usage).toBe('static');
    expect(mesh.geometry?.topology).toBe('triangle-list');
    expect(mesh.vertices).toEqual(new Float32Array([...first.vertices, ...second.vertices]));
    expect(mesh.indices).toEqual(new Uint16Array([0, 1, 2, 1, 3, 2, 4, 5, 6, 5, 7, 6]));
    expect(mesh.colors).toEqual(
      new Uint32Array([0xffa35e12, 0xffa35e12, 0xffa35e12, 0xffa35e12, 0xff51a7f1, 0xff51a7f1, 0xff51a7f1, 0xff51a7f1]),
    );
    expect(mesh.tint.toArray()).toEqual(new Float32Array([255, 255, 255, 0.38]));
    expect(mesh.tint.a).toBe(0.38);
    expect(compiled.geometryBytes).toBe(8 * 12 + 12 * 2);
    expect(mesh.vertices.buffer).not.toBe(first.vertices.buffer);
    expect(mesh.indices?.buffer).not.toBe(first.indices?.buffer);
  });

  test('splits only adjacent runs with exactly equal alpha and never groups across another run', () => {
    const source = own(new Graphics());

    rectangle(source, new Color(0xaa2200, 0.38));
    rectangle(source, new Color(0x22aa00, 0.38), 1);
    rectangle(source, new Color(0x0022aa, 0.38000000000001), 2);
    rectangle(source, new Color(0xaa0022, 0.38), 3);

    const compiled = own(new CompiledGraphics(source));

    expect(compiled.meshCount).toBe(3);
    expect(compiled.children.map(child => (child as Mesh).vertexCount)).toEqual([8, 4, 4]);
    expect(compiled.children.map(child => (child as Mesh).tint.a)).toEqual([0.38, 0.38000000000001, 0.38]);
  });

  test('uses native zIndex order and keeps document order for equal zIndex', () => {
    const source = own(new Graphics());
    const first = rectangle(source, Color.red, 1);
    const second = rectangle(source, Color.green, 2);
    const third = rectangle(source, Color.blue, 3);
    const fourth = rectangle(source, Color.white, 4);

    first.zIndex = 2;
    second.zIndex = 0;
    third.zIndex = 2;
    fourth.zIndex = 1;

    const children = source.children;
    const compiled = own(new CompiledGraphics(source));

    expect(outputMesh(compiled).vertices).toEqual(
      new Float32Array([...second.vertices, ...fourth.vertices, ...first.vertices, ...third.vertices]),
    );
    expect(source.children).toBe(children);
    expect(source.children).toEqual([first, second, third, fourth]);
    expect(compiled.preserveDrawOrder).toBe(true);
  });

  test('copies the root local transform and bakes each child transform once', () => {
    const parent = own(new Container());
    const source = own(new Graphics());
    const child = rectangle(source);

    parent.setPosition(1000, -900).setRotation(28);
    parent.addChild(source);
    source.setPosition(12.5, -3).setRotation(33).setScale(1.2, -0.5).setOrigin(3, 4);
    source.skewX = 4;
    source.skewY = -7;
    source.zIndex = 9;
    source.visible = false;
    child.setPosition(7, 11).setRotation(90).setScale(-2, 3).setOrigin(1, 1);

    const originalVertices = child.vertices.slice();
    const compiled = own(new CompiledGraphics(source));

    expect(compiled.parent).toBeNull();
    expect(source.parent).toBe(parent);
    expect(compiled.getTransform().equals(source.getTransform())).toBe(true);
    expect(compiled.position).not.toBe(source.position);
    expect(compiled.origin).not.toBe(source.origin);
    expect(compiled.scale).not.toBe(source.scale);
    expect(compiled.zIndex).toBe(9);
    expect(compiled.visible).toBe(false);
    expect(outputMesh(compiled).vertices).toEqual(new Float32Array([4, 9, 4, 13, 13, 9, 13, 13]));
    expect(outputMesh(compiled).getTransform().equals({ a: 1, b: 0, c: 0, d: 1, x: 0, y: 0 })).toBe(true);
    expect(child.vertices).toEqual(originalVertices);
  });

  test('bakes native child skew without retessellating its triangles', () => {
    const source = own(new Graphics());
    const child = rectangle(source);

    child.skewX = 45;

    const compiled = own(new CompiledGraphics(source));

    expect(outputMesh(compiled).vertices).toEqual(new Float32Array([0, 0, 2, 2, 0, 3, 2, 5]));
    expect(outputMesh(compiled).indices).toEqual(child.indices);
  });

  test('includes immediate fills, strokes and flattened paths in their authored order', () => {
    const source = own(new Graphics());

    source.fillColor = new Color(0x7a418b);
    source.lineColor = new Color(0x193a5d);
    source.lineWidth = 2;
    source.drawRoundedRectangle(0, 0, 16, 10, 3);
    source.drawShape(new GraphicsPath().moveTo(20, 0).lineTo(28, 4).lineTo(21, 9).closePath());
    source.drawLine(0, 20, 30, 20);

    const vertices = source.children.flatMap(child => [...(child as Mesh).vertices]);
    const compiled = own(new CompiledGraphics(source));

    expect(compiled.meshCount).toBe(1);
    expect(outputMesh(compiled).vertices).toEqual(new Float32Array(vertices));
    expect(outputMesh(compiled).indexCount).toBe(source.children.reduce((count, child) => count + (child as Mesh).indexCount, 0));
  });

  test('omits hidden children and does not follow later visibility changes', () => {
    const source = own(new Graphics());
    const visible = rectangle(source, Color.red);
    const hidden = rectangle(source, Color.blue, 20);

    hidden.visible = false;

    const compiled = own(new CompiledGraphics(source));

    hidden.visible = true;
    visible.visible = false;
    expect(compiled.meshCount).toBe(1);
    expect(outputMesh(compiled).vertices).toEqual(visible.vertices);
  });

  test('owns independent buffers after later source mutation, clear and destruction', () => {
    const source = own(new Graphics());
    const child = rectangle(source, Color.red);
    const compiled = own(new CompiledGraphics(source));
    const mesh = outputMesh(compiled);
    const vertices = mesh.vertices.slice();
    const indices = mesh.indices!.slice();
    const colors = mesh.colors!.slice();
    const data = mesh.geometry!.vertexData.slice(0);

    child.vertices[0] = 100;
    child.indices![0] = 3;
    child.tint = Color.blue;
    child.setPosition(90, 90);
    source.clear();
    source.destroy();

    expect(mesh.destroyed).toBe(false);
    expect(mesh.vertices).toEqual(vertices);
    expect(mesh.indices).toEqual(indices);
    expect(mesh.colors).toEqual(colors);
    expect(mesh.geometry!.vertexData).toEqual(data);
  });

  test.each([65535, 65536, 65539])('preserves indices for a compiled run of %i vertices', vertexCount => {
    const source = own(new Graphics());
    const path: number[] = [];

    for (let point = 0; point < 32766; point++) {
      path.push(point, 0);
    }

    source.lineWidth = 1;
    source.lineColor = Color.white;
    source.drawPath(path);
    source.lineWidth = 0;
    source.fillColor = Color.white;

    if (vertexCount === 65536) {
      source.drawRectangle(0, 10, 2, 3);
    } else {
      source.drawPolygon([0, 10, 2, 10, 0, 13]);

      if (vertexCount === 65539) {
        source.drawRectangle(4, 10, 2, 3);
      }
    }

    const compiled = own(new CompiledGraphics(source));
    const mesh = outputMesh(compiled);
    const last = source.getChildAt(source.children.length - 1);
    const lastOffset = vertexCount - last.vertexCount;

    expect(mesh.vertexCount).toBe(vertexCount);
    expect(mesh.indexFormat).toBe(vertexCount >= 65536 ? 'uint32' : 'uint16');
    expect([...mesh.indices!.slice(-last.indexCount)]).toEqual([...last.indices!].map(index => lastOffset + index));
    expect(compiled.geometryBytes).toBe(vertexCount * 12 + mesh.indexCount * (vertexCount >= 65536 ? 4 : 2));
  });
});

describe('CompiledGraphics eligibility', () => {
  class LiveComponent extends Component {}
  class CustomMesh extends Mesh {}

  const unsupportedState: ReadonlyArray<readonly [string, (source: Graphics, mesh: Mesh) => void]> = [
    [
      'root filters',
      source => {
        source.filters = [own(new BlurFilter())];
      },
    ],
    [
      'child filters',
      (_source, mesh) => {
        mesh.filters = [own(new BlurFilter())];
      },
    ],
    [
      'root mask',
      source => {
        source.mask = own(new Rectangle(0, 0, 1, 1));
      },
    ],
    [
      'child mask',
      (_source, mesh) => {
        mesh.mask = own(new Rectangle(0, 0, 1, 1));
      },
    ],
    [
      'root clipping',
      source => {
        source.clip = true;
      },
    ],
    [
      'child clipping',
      (_source, mesh) => {
        mesh.clip = true;
      },
    ],
    [
      'root raster cache',
      source => {
        source.cacheAsTexture = true;
      },
    ],
    [
      'child raster cache',
      (_source, mesh) => {
        mesh.cacheAsTexture = true;
      },
    ],
    [
      'root cull area',
      source => {
        source.cullArea = own(new Rectangle(0, 0, 1, 1));
      },
    ],
    [
      'child cull area',
      (_source, mesh) => {
        mesh.cullArea = own(new Rectangle(0, 0, 1, 1));
      },
    ],
    [
      'non-normal blending',
      (_source, mesh) => {
        mesh.blendMode = BlendModes.Additive;
      },
    ],
    [
      'pixel snapping',
      (_source, mesh) => {
        mesh.pixelSnapMode = PixelSnapMode.Position;
      },
    ],
    [
      'root component',
      source => {
        source.addComponent(new LiveComponent());
      },
    ],
    [
      'child component',
      (_source, mesh) => {
        mesh.addComponent(new LiveComponent());
      },
    ],
    [
      'child texture',
      (_source, mesh) => {
        mesh.texture = own(new Texture());
      },
    ],
    [
      'external Mesh subclass',
      source => {
        source.addChild(new CustomMesh({ vertices: new Float32Array([0, 0, 2, 0, 0, 3]) }));
      },
    ],
    [
      'live shape',
      source => {
        source.addShape(own(new Rectangle(0, 0, 2, 3)));
      },
    ],
  ];

  test.each(unsupportedState)('rejects %s before creating output or changing the source', (_name, change) => {
    const source = own(new Graphics());

    rectangle(source, new Color(0xff0000, 0.25));
    const late = rectangle(source, new Color(0x0000ff, 0.75));

    change(source, late);
    const children = source.children;
    const constructMesh = vi.spyOn(Mesh.prototype, 'recomputeLocalBounds');

    expect(() => new CompiledGraphics(source)).toThrow(/CompiledGraphics/);
    expect(constructMesh).not.toHaveBeenCalled();
    expect(source.children).toBe(children);
    expect(children.every(child => child.parent === source && !child.destroyed)).toBe(true);
    expect(source.destroyed).toBe(false);
  });

  test('validates invisible children too', () => {
    const source = own(new Graphics());
    const hidden = rectangle(source);
    const texture = own(new Texture());

    hidden.visible = false;
    hidden.texture = texture;

    expect(() => new CompiledGraphics(source)).toThrow(/CompiledGraphics/);
    expect(texture.destroyed).toBe(false);
    expect(hidden.parent).toBe(source);
  });

  test('rejects gradient content without releasing the Graphics-owned texture', () => {
    const source = own(new Graphics());

    source.fillStyle = new LinearGradient(
      [
        { offset: 0, color: Color.red },
        { offset: 1, color: Color.blue },
      ],
      [0, 0],
      [1, 0],
    );
    source.drawRectangle(0, 0, 10, 10);

    const mesh = source.getChildAt(0);

    expect(() => new CompiledGraphics(source)).toThrow(/CompiledGraphics/);
    expect(mesh.texture?.destroyed).toBe(false);
    expect(mesh.parent).toBe(source);
  });

  test.each(['plain', 'colored', 'custom material', 'Geometry'] as const)('rejects an externally added %s mesh', kind => {
    const source = own(new Graphics());
    const vertices = new Float32Array([0, 0, 2, 0, 0, 3]);
    const geometry =
      kind === 'Geometry'
        ? own(
            new Geometry({
              attributes: [{ name: 'a_position', size: 2, type: 'f32', normalized: false, offset: 0 }],
              vertexData: vertices,
              stride: 8,
            }),
          )
        : null;
    const material =
      kind === 'custom material' ? own(new MeshMaterial({ shader: new Shader({ glsl: { vertex: 'v', fragment: 'f' } }) })) : null;
    const mesh = new Mesh({
      ...(geometry === null ? { vertices } : { geometry }),
      ...(kind === 'colored' ? { colors: new Uint32Array([0xffffffff, 0xff0000ff, 0xff00ff00]) } : {}),
      ...(material === null ? {} : { material }),
    });

    source.addChild(mesh);

    expect(() => new CompiledGraphics(source)).toThrow(/CompiledGraphics/);
    expect(mesh.destroyed).toBe(false);
    expect(mesh.parent).toBe(source);
  });

  test('rejects a mesh generated by another Graphics', () => {
    const source = own(new Graphics());
    const other = own(new Graphics());
    const mesh = rectangle(other);

    source.addChild(mesh);

    expect(() => new CompiledGraphics(source)).toThrow(/CompiledGraphics/);
    expect(mesh.parent).toBe(source);
  });

  test('rejects destroyed Graphics and custom Graphics subclasses', () => {
    class CustomGraphics extends Graphics {}

    const dead = own(new Graphics());

    dead.destroy();
    expect(() => new CompiledGraphics(dead)).toThrow(/CompiledGraphics/);
    expect(() => new CompiledGraphics(own(new CustomGraphics()))).toThrow(/CompiledGraphics/);
  });

  test.each(['vertex', 'child transform', 'root transform', 'float32 overflow', 'index'] as const)(
    'rejects invalid %s before creating output',
    kind => {
      const source = own(new Graphics());
      const mesh = rectangle(source);

      if (kind === 'vertex') {
        mesh.vertices[0] = Number.NaN;
      } else if (kind === 'child transform') {
        mesh.x = Number.POSITIVE_INFINITY;
      } else if (kind === 'root transform') {
        source.y = Number.NaN;
      } else if (kind === 'float32 overflow') {
        mesh.scale.x = 1e39;
      } else {
        mesh.indices![0] = 65535;
      }

      const constructMesh = vi.spyOn(Mesh.prototype, 'recomputeLocalBounds');

      expect(() => new CompiledGraphics(source)).toThrow(/CompiledGraphics/);
      expect(constructMesh).not.toHaveBeenCalled();
      expect(mesh.parent).toBe(source);
    },
  );
});

describe('CompiledGraphics ownership', () => {
  test('each snapshot owns separate geometry and never destroys the borrowed source', () => {
    const source = own(new Graphics());
    const original = rectangle(source);
    const first = own(new CompiledGraphics(source));
    const second = own(new CompiledGraphics(source));
    const firstMesh = outputMesh(first);
    const secondMesh = outputMesh(second);
    const release = vi.spyOn(firstMesh.geometry!, 'destroy');
    const destroyMesh = vi.spyOn(firstMesh, 'destroy');

    expect(firstMesh.geometry).not.toBe(secondMesh.geometry);
    expect(firstMesh.geometry!.vertexData).not.toBe(secondMesh.geometry!.vertexData);
    first.destroy();
    first.destroy();
    expect(release).toHaveBeenCalledTimes(1);
    expect(destroyMesh).toHaveBeenCalledTimes(1);
    expect(secondMesh.destroyed).toBe(false);
    expect(original.destroyed).toBe(false);
    expect(original.parent).toBe(source);
  });

  test('parent destruction releases owned geometry, including a generated mesh moved elsewhere', () => {
    const source = own(new Graphics());

    rectangle(source, new Color(0xffffff, 0.5));
    rectangle(source, Color.red);

    const compiled = own(new CompiledGraphics(source));
    const parent = own(new Container());
    const other = own(new Container());
    const meshes = compiled.children as readonly Mesh[];
    const releases = meshes.map(mesh => vi.spyOn(mesh.geometry!, 'destroy'));

    parent.addChild(compiled);
    other.addChild(meshes[0]!);
    parent.destroy();

    expect(compiled.destroyed).toBe(true);
    expect(meshes.every(mesh => mesh.destroyed)).toBe(true);
    expect(other.children).toHaveLength(0);

    for (const release of releases) {
      expect(release).toHaveBeenCalledTimes(1);
    }
  });

  test('does not acquire ownership of an external child Mesh geometry', () => {
    const source = own(new Graphics());
    const compiled = own(new CompiledGraphics(source));
    const geometry = own(
      new Geometry({
        attributes: [{ name: 'a_position', size: 2, type: 'f32', normalized: false, offset: 0 }],
        vertexData: new Float32Array([0, 0, 2, 0, 0, 3]),
        stride: 8,
      }),
    );
    const child = new Mesh({ geometry });
    const release = vi.spyOn(geometry, 'destroy');

    compiled.addChild(child);
    compiled.destroy();
    expect(child.destroyed).toBe(true);
    expect(release).not.toHaveBeenCalled();
  });

  test('rolls back complete candidates and the Geometry whose Mesh construction fails', () => {
    const source = own(new Graphics());

    rectangle(source, new Color(0xffffff, 0.5));
    rectangle(source, Color.red);

    const children = source.children;
    const failure = new Error('bounds allocation failed');
    const candidates: Mesh[] = [];
    const recompute = Mesh.prototype.recomputeLocalBounds;
    const releases = vi.spyOn(Geometry.prototype, 'destroy');

    vi.spyOn(Mesh.prototype, 'recomputeLocalBounds').mockImplementation(function (this: Mesh): Mesh {
      candidates.push(this);

      if (candidates.length === 2) {
        throw failure;
      }

      return recompute.call(this);
    });

    expect(() => new CompiledGraphics(source)).toThrow(failure);
    expect(candidates).toHaveLength(2);
    expect(candidates[0]!.destroyed).toBe(true);
    expect(releases.mock.contexts).toEqual(expect.arrayContaining(candidates.map(mesh => mesh.geometry)));
    expect(releases).toHaveBeenCalledTimes(2);
    expect(source.children).toBe(children);
    expect(children.every(child => !child.destroyed && child.parent === source)).toBe(true);
  });

  test('finishes cleanup after an owned mesh throws during destruction', () => {
    const source = own(new Graphics());

    rectangle(source, new Color(0xffffff, 0.5));
    rectangle(source, Color.red);

    const compiled = own(new CompiledGraphics(source));
    const meshes = compiled.children as readonly Mesh[];
    const releases = meshes.map(mesh => vi.spyOn(mesh.geometry!, 'destroy'));
    const failure = new Error('child destroy failed');
    const destroyMesh = meshes[0]!.destroy.bind(meshes[0]);

    vi.spyOn(meshes[0]!, 'destroy').mockImplementationOnce(() => {
      destroyMesh();

      throw failure;
    });

    expect(() => compiled.destroy()).toThrow(failure);
    expect(compiled.destroyed).toBe(true);
    expect(meshes.every(mesh => mesh.destroyed)).toBe(true);

    for (const release of releases) {
      expect(release).toHaveBeenCalledTimes(1);
    }

    expect(() => compiled.destroy()).not.toThrow();
  });

  test('geometry teardown is reentrant and releases later geometries after a failure', () => {
    const source = own(new Graphics());

    rectangle(source, new Color(0xffffff, 0.5));
    rectangle(source, Color.red);

    const compiled = own(new CompiledGraphics(source));
    const first = outputMesh(compiled).geometry!;
    const last = outputMesh(compiled, 1).geometry!;
    const failure = new Error('geometry disposal failed');
    const released = vi.fn();
    const reenter = vi.fn(() => {
      compiled.destroy();

      throw failure;
    });

    first._onDispose(reenter);
    last._onDispose(released);

    expect(() => compiled.destroy()).toThrow(failure);
    expect(compiled.destroyed).toBe(true);
    expect(released).toHaveBeenCalledTimes(1);
    expect(reenter).toHaveBeenCalledTimes(1);
    expect(() => compiled.destroy()).not.toThrow();
    expect(released).toHaveBeenCalledTimes(1);
    expect(reenter).toHaveBeenCalledTimes(1);
  });
});
