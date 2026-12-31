import type { Node3D } from '#rendering/3d/Node3D';
import { PunctualLight3D } from '#lighting/3d/PunctualLight3D';
import type { SpatialEnvironment } from '#lighting/3d/SpatialEnvironment';

import { fail, GLTF_LIMITS, type GltfRecord, integer, name, number, record, records, requireGltfValue, tuple } from './gltfData';
import type { GltfNodeDefinition, GltfTables } from './gltfDocument';

/** Immutable KHR_lights_punctual source definition, shared by every referencing node. */
export interface GltfLightDefinition {
  readonly name: string;
  readonly type: PunctualLight3D['type'];
  readonly color: readonly [number, number, number];
  readonly intensity: number;
  readonly range: number | undefined;
  readonly spot: { readonly innerConeAngle: number; readonly outerConeAngle: number } | undefined;
}

/** One selected-scene light. The native light and its color are independent per node and instance. */
export interface GltfLightInstance {
  readonly nodeIndex: number;
  readonly node: Node3D;
  readonly lightIndex: number;
  readonly definition: GltfLightDefinition;
  readonly light: PunctualLight3D;
}

const extension = 'KHR_lights_punctual';

const readSpot = (source: GltfRecord, path: string): GltfLightDefinition['spot'] => {
  if (source.type !== 'spot') {
    if (source.spot !== undefined) {
      fail(path, 'only a spot light may specify cone angles.');
    }

    return undefined;
  }

  const spot = record(source.spot, path);
  const innerConeAngle = spot.innerConeAngle === undefined ? 0 : number(spot.innerConeAngle, `${path}.innerConeAngle`, 0, Math.PI / 2);
  const outerConeAngle =
    spot.outerConeAngle === undefined ? Math.PI / 4 : number(spot.outerConeAngle, `${path}.outerConeAngle`, 0, Math.PI / 2);

  if (innerConeAngle >= outerConeAngle) {
    fail(`${path}.outerConeAngle`, 'the outer cone angle must exceed the inner angle.');
  }

  return Object.freeze({ innerConeAngle, outerConeAngle });
};

const readLight = (source: GltfRecord, path: string): GltfLightDefinition => {
  const { type } = source;

  if (type !== 'point' && type !== 'spot' && type !== 'directional') {
    return fail(`${path}.type`, 'expected a point, spot or directional light.');
  }

  const color = tuple(source.color, `${path}.color`, 3, [1, 1, 1]) as GltfLightDefinition['color'];

  if (color.some(component => component < 0 || component > 1)) {
    fail(`${path}.color`, 'expected linear RGB components in [0, 1].');
  }

  const range = source.range === undefined ? undefined : number(source.range, `${path}.range`, 0);

  if (range !== undefined && (type === 'directional' || Math.fround(range) === 0)) {
    fail(`${path}.range`, 'only point and spot lights may specify a positive range.');
  }

  return Object.freeze({
    name: name(source.name, `${path}.name`),
    type,
    color,
    intensity: source.intensity === undefined ? 1 : number(source.intensity, `${path}.intensity`, 0),
    range,
    spot: readSpot(source, `${path}.spot`),
  });
};

export const readGltfLights = (tables: GltfTables): readonly GltfLightDefinition[] => {
  if (!tables.extensions.has(extension)) {
    return Object.freeze([]);
  }

  const path = `extensions.${extension}`;
  const source = record(record(tables.json.extensions, 'extensions')[extension], path);
  const lights = records(source.lights, `${path}.lights`, GLTF_LIMITS.nodes, false);

  if (lights.length === 0) {
    fail(`${path}.lights`, 'expected at least one light.');
  }

  return Object.freeze(lights.map((light, index) => readLight(light, `${path}.lights[${index}]`)));
};

export const readGltfNodeLight = (source: GltfRecord, path: string, lightCount: number): number | undefined => {
  if (source.extensions === undefined) {
    return undefined;
  }

  const extensions = record(source.extensions, `${path}.extensions`);

  if (!Object.hasOwn(extensions, extension)) {
    return undefined;
  }

  const location = `${path}.extensions.${extension}`;

  return integer(record(extensions[extension], location).light, `${location}.light`, 0, lightCount - 1);
};

export const createGltfLights = (
  root: Node3D,
  nodes: readonly Node3D[],
  definitions: readonly GltfNodeDefinition[],
  lights: readonly GltfLightDefinition[],
): readonly GltfLightInstance[] => {
  const instances: GltfLightInstance[] = [];

  if (lights.length === 0) {
    return Object.freeze(instances);
  }

  for (const [nodeIndex, { light: lightIndex }] of definitions.entries()) {
    if (lightIndex === undefined) {
      continue;
    }

    const node = requireGltfValue(nodes[nodeIndex]);
    let ancestor = node.parent;

    while (ancestor !== null && ancestor !== root) {
      ancestor = ancestor.parent;
    }

    if (ancestor === null) {
      continue;
    }

    const definition = requireGltfValue(lights[lightIndex]);
    const light = new PunctualLight3D(definition.type, node);
    light.color = [...definition.color];
    light.intensity = definition.intensity;
    light.range = definition.range;

    if (definition.spot !== undefined) {
      light.innerConeAngle = definition.spot.innerConeAngle;
      light.outerConeAngle = definition.spot.outerConeAngle;
    }

    instances.push(Object.freeze({ nodeIndex, node, lightIndex, definition, light }));
  }

  return Object.freeze(instances);
};

/** Register atomically. Release by identity so other instances and application lights survive. */
export const bindGltfLights = (environment: SpatialEnvironment, lights: readonly GltfLightInstance[]): { destroy(): void } => {
  const target = environment.punctualLights;

  if (environment.pointLights.length + target.length + lights.length > environment.maxPointLights) {
    throw new RangeError('glTF lights exceed the environment light limit. Increase maxPointLights or bind fewer lights.');
  }

  for (const { light } of lights) {
    if (light.node.destroyed || target.includes(light)) {
      throw new Error('Cannot bind a destroyed or already registered glTF light.');
    }
  }

  const releases = lights.map(({ node, light }) => {
    const release = (): void => {
      if (!node.destroyed) {
        node.onDestroy.remove(release);
      }

      const index = target.indexOf(light);

      if (index !== -1) {
        target.splice(index, 1);
      }
    };

    node.onDestroy.add(release);
    target.push(light);

    return release;
  });

  return {
    destroy(): void {
      for (const release of releases) {
        release();
      }

      releases.length = 0;
    },
  };
};
