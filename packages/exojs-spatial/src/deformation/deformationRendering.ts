import { DataTexture, type RenderTexture, Texture, TextureFormat } from '@codexo/exojs';

import { Material3D } from '#Material3D';
import { Matrix4 } from '#math/Matrix4';
import type { Mesh3D } from '#Mesh3D';
import type { SceneColorPass } from '#rendering/sceneColor';
import { SpatialShader } from '#SpatialShader';
import type { SpatialTextureBindingSet } from '#spatialTypes';

import { createDeformationShaderSources } from './deformationShaderSources';
import type { MeshDeformation3D } from './MeshDeformation3D';
import type { MorphTargets3D } from './MorphTargets3D';
import type { SkinWeights3D } from './SkinWeights3D';

type NumericTexture = DataTexture<TextureFormat.Rgba32F>;

interface SharedTexture {
  readonly texture: NumericTexture;
  readonly unsubscribe: () => void;
  references: number;
}

interface ShaderLease {
  readonly shader: SpatialShader;
  readonly release: () => void;
}

const skinTextures = new WeakMap<SkinWeights3D, SharedTexture>();
const morphTextures = new WeakMap<MorphTargets3D, SharedTexture>();
type ShaderCache = Map<SpatialShader | null, { shader: SpatialShader; references: number }>;
const sharedTables: ShaderCache = new Map();
const splitTables: ShaderCache = new Map();

const numericTexture = (texels: number): NumericTexture => {
  if (!Number.isSafeInteger(texels) || texels < 1 || texels > 4096 * 4096) {
    throw new RangeError('A deformation resource must fit at most 4096 × 4096 numeric texels.');
  }

  const width = Math.min(4096, 2 ** Math.ceil(Math.log2(Math.sqrt(texels))));

  return new DataTexture({ width, height: Math.ceil(texels / width), format: TextureFormat.Rgba32F });
};

const acquireTexture = <T extends SkinWeights3D | MorphTargets3D>(
  cache: WeakMap<T, SharedTexture>,
  source: T,
  create: (source: T) => NumericTexture,
): { texture: NumericTexture; release: () => void } => {
  if (source.destroyed) {
    throw new Error('Cannot prepare a destroyed deformation definition.');
  }

  let shared = cache.get(source);

  if (shared === undefined) {
    const texture = create(source);
    shared = { texture, references: 0, unsubscribe: source.onDestroy.subscribe(() => texture.destroy()) };
    cache.set(source, shared);
  }

  const resource = shared;
  resource.references++;
  let released = false;

  return {
    texture: resource.texture,
    release: () => {
      if (released) {
        return;
      }

      released = true;

      if (--resource.references === 0) {
        cache.delete(source);
        resource.unsubscribe();
        resource.texture.destroy();
      }
    },
  };
};

const createSkinTexture = (source: SkinWeights3D): NumericTexture => {
  const texture = numericTexture((source.vertexCount * source.influences) / 2);
  const data = texture.buffer;

  for (let index = 0; index < source.joints.length; index += 4) {
    for (let component = 0; component < 4; component++) {
      data[index * 2 + component] = source.joints[index + component] ?? 0;
      data[index * 2 + component + 4] = source.weights[index + component] ?? 0;
    }
  }

  return texture;
};

const createMorphTexture = (source: MorphTargets3D): NumericTexture => {
  let texels = source.targetCount;

  for (const target of source.targets) {
    for (const delta of [target.position, target.normal, target.tangent]) {
      if (delta !== null) {
        texels += source.vertexCount;
      }
    }
  }

  const texture = numericTexture(texels);
  const data = texture.buffer;
  let offset = source.targetCount;

  for (let targetIndex = 0; targetIndex < source.targetCount; targetIndex++) {
    const target = source.targets[targetIndex];

    if (target === undefined) {
      throw new Error('Missing morph target.');
    }

    const attributes = [target.position, target.normal, target.tangent];

    for (let attribute = 0; attribute < 3; attribute++) {
      const delta = attributes[attribute];
      data[targetIndex * 4 + attribute] = delta == null ? -1 : offset;

      if (delta != null) {
        for (let vertex = 0; vertex < source.vertexCount; vertex++) {
          for (let axis = 0; axis < 3; axis++) {
            data[(offset + vertex) * 4 + axis] = delta[vertex * 3 + axis] ?? 0;
          }
        }

        offset += source.vertexCount;
      }
    }
  }

  return texture;
};

const acquireShader = (source: SpatialShader | null, split: boolean): ShaderLease => {
  const shaderResources = split ? splitTables : sharedTables;
  let shared = shaderResources.get(source);

  if (shared === undefined) {
    shared = {
      references: 0,
      shader: new SpatialShader({
        ...createDeformationShaderSources(source, split),
        attributes: source?.attributes ?? [],
        castShadow: source?.castShadow ?? true,
        weighted: source?.weighted ?? true,
        label: `${source?.label ?? 'spatial'}-deformation`,
      }),
    };
    shaderResources.set(source, shared);
  }

  const resource = shared;
  resource.references++;
  let released = false;

  return {
    shader: resource.shader,
    release: () => {
      if (released) {
        return;
      }

      released = true;

      if (--resource.references === 0) {
        shaderResources.delete(source);
        resource.shader.destroy();
      }
    },
  };
};

/** Internal per-instance binding, with shared immutable skin/morph GPU resources. */
class DeformationMaterial extends Material3D {
  private readonly _pose: NumericTexture;
  private readonly _textures: Array<Texture | RenderTexture> = Array.from({ length: 12 }, () => Texture.white);
  private _bindings: SpatialTextureBindingSet;
  private readonly _releases: Array<() => void> = [];
  private readonly _matrix = new Matrix4();
  private _shaderLease: ShaderLease | null = null;
  private _sourceShader: SpatialShader | null | undefined;
  private _sourceVersion = -1;
  private _deformationVersion = -1;

  public constructor(
    private readonly _mesh: Mesh3D,
    private readonly _deformation: MeshDeformation3D,
  ) {
    super();
    this._pose = numericTexture(4 + _deformation.palette.length / 4 + (_deformation.morph?.weights.count ?? 0));
    this._textures[11] = this._pose;
    this._bindings = { textures: this._textures };

    try {
      if (_deformation.skin !== null) {
        const resource = acquireTexture(skinTextures, _deformation.skin.weights, createSkinTexture);
        this._textures[9] = resource.texture;
        this._releases.push(resource.release);
      }

      if (_deformation.morph !== null) {
        const resource = acquireTexture(morphTextures, _deformation.morph.targets, createMorphTexture);
        this._textures[10] = resource.texture;
        this._releases.push(resource.release);
      }

      this.update();
    } catch (error) {
      try {
        this.destroy();
      } catch {
        // Preserve the preparation failure after releasing every acquired resource.
      }

      throw error;
    }
  }

  public override get textureBindings(): SpatialTextureBindingSet {
    return this._bindings;
  }

  public override writeColor(out: Float32Array, offset = 0): void {
    this._mesh.material.writeColor(out, offset);
  }

  public override writeUvRect(out: Float32Array, offset: number): void {
    this._mesh.material.writeUvRect(out, offset);
  }

  public update(): void {
    const source = this._mesh.material;

    if (source.destroyed || source.shader?.destroyed === true) {
      throw new Error('Deformed meshes require a live material and shader.');
    }

    if (source.version !== this._sourceVersion) {
      this._syncMaterial(source);
      this._sourceVersion = source.version;
    }

    this._deformation.update(this._mesh.getRenderMatrix(this._matrix));

    if (this._deformationVersion !== this._deformation.version) {
      this._syncPose();
      this._deformationVersion = this._deformation.version;
      this.invalidateCache();
    }
  }

  public override destroy(): void {
    if (this.destroyed) {
      return;
    }

    let first: unknown;

    try {
      super.destroy();
    } catch (error) {
      first = error;
    }

    const releases = [() => this._pose.destroy(), () => this._shaderLease?.release(), ...this._releases];
    this._releases.length = 0;

    for (const release of releases) {
      try {
        release();
      } catch (error) {
        first ??= error;
      }
    }

    if (first !== undefined) {
      throw first instanceof Error ? first : new Error('Deformation resource teardown failed.', { cause: first });
    }
  }

  public override get _sceneColorPass(): SceneColorPass | null {
    return this._mesh.material._sceneColorPass;
  }

  private _syncMaterial(source: Material3D): void {
    const table = source.textureBindings;

    if (table?.textureArray != null) {
      throw new Error('Deformation requires a fixed texture table.');
    }

    const split = table !== null && table.textures.length > 9;
    const layoutChanged = split !== (this._bindings.deformationTextures !== undefined);

    if (split) {
      this._bindings = { ...table, deformationTextures: [this._textures[9] as Texture, this._textures[10] as Texture, this._pose] };
    } else {
      for (let slot = 0; slot < 9; slot++) {
        const texture = table?.textures[slot] ?? (slot === 0 ? source.sampleTexture : Texture.white);
        this._textures[slot] = texture;
      }

      this._bindings = { textures: this._textures, samplers: table?.samplers ?? [] };
    }

    this.transparency = source.transparency;
    this.cullMode = source.cullMode;
    this.emissive = source.emissive;
    this.specular = source.specular;
    this.receiveShadow = source.receiveShadow;
    this.castShadow = source.castShadow;
    this.unlit = source.unlit;
    this.opacity = source.opacity;
    this.color = source.color;

    if (layoutChanged || this._sourceShader !== source.shader) {
      const next = acquireShader(source.shader, split);
      const previous = this._shaderLease;
      this._shaderLease = next;
      this._sourceShader = source.shader;

      try {
        this.shader = next.shader;
      } finally {
        previous?.release();
      }
    }
  }

  private _syncPose(): void {
    const deformation = this._deformation;
    const data = this._pose.buffer;
    data[0] = deformation.geometry.vertexCount;
    data[1] = deformation.skin?.weights.influences ?? 0;
    data[2] = deformation.skin?.pose.jointCount ?? 0;
    data.set(deformation.palette, 16);
    let active = 0;
    const weights = deformation.morph?.weights.values;

    if (weights !== undefined) {
      for (let target = 0; target < weights.length; target++) {
        const weight = weights[target] ?? 0;

        if (weight !== 0) {
          const offset = 16 + deformation.palette.length + active++ * 4;
          data[offset] = target;
          data[offset + 1] = weight;
        }
      }
    }

    data[3] = active;
    this._pose.commit();
  }
}

export const createDeformationMaterial = (mesh: Mesh3D, deformation: MeshDeformation3D): Material3D =>
  new DeformationMaterial(mesh, deformation);

export const updateDeformationMaterial = (material: Material3D): void => {
  if (!(material instanceof DeformationMaterial)) {
    throw new TypeError('Expected a native deformation material binding.');
  }

  material.update();
};

export const destroyDeformationMaterial = (material: Material3D): void => material.destroy();
