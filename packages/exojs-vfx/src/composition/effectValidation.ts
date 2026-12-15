import type {
  EffectCue,
  EffectCurveKey,
  EffectLayerDefinition,
  EffectParameterDefinition,
  EffectProperty,
  EffectResource,
  EffectTimelineEntry,
  GpuParticleEffectLayer,
  ParticleEffectLayer,
  ParticleEffectModule,
  VisualEffectDocument,
} from './EffectDefinition';
import { EffectFormatError } from './EffectFormatError';

const identifier = /^[A-Za-z][A-Za-z0-9_.-]{0,127}$/;
const color = /^#(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/i;
const forbidden = new Set(['__proto__', 'prototype', 'constructor']);
const properties = new Set(['rate', 'size', 'speed', 'opacity', 'radius', 'strength', 'thickness', 'tint', 'enabled']);
/** Top-level keys of field layers; their separately imported runtimes validate values and nested data. */
const fieldLayerKeys = {
  distortion: [
    'field',
    'kind',
    'radius',
    'strength',
    'falloff',
    'thickness',
    'frequency',
    'speed',
    'phase',
    'directionX',
    'directionY',
    'chromatic',
    'aspect',
    'rotation',
  ],
  fluid: ['field', 'source', 'impulses'],
  light: ['kind', 'tint', 'intensity', 'radius', 'height', 'softness', 'angle', 'coneSoftness'],
};

const fail = (path: string, message: string): never => {
  throw new EffectFormatError(path, message);
};

export const effectRecord = (value: unknown, path: string): Record<string, unknown> => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return fail(path, 'expected an object');
  }

  const prototype: unknown = Object.getPrototypeOf(value);

  if (prototype !== Object.prototype && prototype !== null) {
    return fail(path, 'expected plain JSON data');
  }

  return value as Record<string, unknown>;
};

const keys = (value: Record<string, unknown>, allowed: readonly string[], path: string): void => {
  for (const key of Object.keys(value)) {
    if (forbidden.has(key) || !allowed.includes(key)) {
      fail(`${path}.${key}`, 'unknown property');
    }
  }
};

const number = (value: unknown, path: string, min = -1e9, max = 1e9): number => {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    return fail(path, `expected a finite number in [${min}, ${max}]`);
  }

  return value;
};

const integer = (value: unknown, path: string, min: number, max: number): number => {
  const result = number(value, path, min, max);

  return Number.isInteger(result) ? result : fail(path, 'expected an integer');
};

const id = (value: unknown, path: string): string =>
  typeof value === 'string' && identifier.test(value) && !forbidden.has(value) ? value : fail(path, 'expected a stable identifier');

const boolean = (value: unknown, path: string): boolean => (typeof value === 'boolean' ? value : fail(path, 'expected a boolean'));

const tint = (value: unknown, path: string): string =>
  typeof value === 'string' && color.test(value) ? value.toLowerCase() : fail(path, 'expected a hex sRGB color');

const list = (value: unknown, path: string, max = 1024): readonly unknown[] => {
  if (!Array.isArray(value) || value.length > max) {
    return fail(path, `expected an array with at most ${max} entries`);
  }

  return value;
};

const range = (value: unknown, path: string, min: number, max: number): number | readonly [number, number] => {
  if (!Array.isArray(value)) {
    return number(value, path, min, max);
  }

  if (value.length !== 2) {
    return fail(path, 'expected [min, max]');
  }

  const low = number(value[0], `${path}[0]`, min, max);
  const high = number(value[1], `${path}[1]`, low, max);

  return [low, high];
};

const curve = (value: unknown, path: string): readonly EffectCurveKey[] => {
  const result = list(value, path, 128).map((raw, index) => {
    const item = effectRecord(raw, `${path}[${index}]`);
    keys(item, ['t', 'v'], `${path}[${index}]`);

    return { t: number(item.t, `${path}[${index}].t`, 0, 1), v: number(item.v, `${path}[${index}].v`) };
  });

  if (result.length === 0) {
    fail(path, 'expected at least one key');
  }

  result.sort((a, b) => a.t - b.t);

  for (let index = 1; index < result.length; index++) {
    if (result[index]?.t === result[index - 1]?.t) {
      fail(path, 'duplicate key time');
    }
  }

  return result;
};

/** A bounded JSON clone, also rejecting executable author values and dangerous property names. */
const json = (value: unknown, path: string, depth = 0, budget?: { left: number }): unknown => {
  const remaining = budget ?? { left: 65536 };

  if (depth > 32 || --remaining.left < 0) {
    return fail(path, 'custom data exceeds structural limits');
  }

  if (value === null || typeof value === 'boolean') {
    return value;
  }

  if (typeof value === 'number') {
    // Wide enough for packed uint32 values such as RGBA colors.
    return number(value, path, -0xffffffff, 0xffffffff);
  }

  if (typeof value === 'string') {
    return value.length <= 16384 ? value : fail(path, 'text is too long');
  }

  if (Array.isArray(value)) {
    return list(value, path, 4096).map((entry, index) => json(entry, `${path}[${index}]`, depth + 1, remaining));
  }

  const record = effectRecord(value, path);
  const result: Record<string, unknown> = {};

  for (const key of Object.keys(record).sort()) {
    if (forbidden.has(key)) {
      fail(`${path}.${key}`, 'reserved property name');
    }

    result[key] = json(record[key], `${path}.${key}`, depth + 1, remaining);
  }

  return result;
};

const selection = <T extends string>(value: unknown, allowed: readonly T[], path: string): T =>
  typeof value === 'string' && allowed.includes(value as T) ? (value as T) : fail(path, `expected ${allowed.join(' or ')}`);

const particleModules = (value: unknown, path: string): readonly ParticleEffectModule[] => {
  const moduleTypes = new Set<string>();

  return list(value, path, 16).map((raw, index): ParticleEffectModule => {
    const modulePath = `${path}[${index}]`;
    const module = effectRecord(raw, modulePath);
    const moduleType = module.type;

    if (typeof moduleType !== 'string' || moduleTypes.has(moduleType)) {
      return fail(modulePath, 'module types must be unique within a population');
    }

    moduleTypes.add(moduleType);

    if (moduleType === 'force') {
      keys(module, ['type', 'x', 'y'], modulePath);

      return { type: moduleType, x: number(module.x, `${modulePath}.x`), y: number(module.y, `${modulePath}.y`) } as const;
    }

    if (moduleType === 'drag') {
      keys(module, ['type', 'value'], modulePath);

      return { type: moduleType, value: number(module.value, `${modulePath}.value`, 0, 60) } as const;
    }

    if (moduleType === 'alpha' || moduleType === 'scale') {
      keys(module, ['type', 'keys'], modulePath);
      const moduleKeys = curve(module.keys, `${modulePath}.keys`);

      for (const key of moduleKeys) {
        number(key.v, `${modulePath}.keys.v`, 0, moduleType === 'alpha' ? 1 : 1e5);
      }

      return { type: moduleType, keys: moduleKeys };
    }

    return fail(`${modulePath}.type`, 'unknown particle module');
  });
};

const particleLayer = (item: Record<string, unknown>, path: string): ParticleEffectLayer => {
  keys(
    item,
    [
      'type',
      'capacity',
      'simulation',
      'space',
      'texture',
      'rate',
      'burst',
      'lifetime',
      'speed',
      'direction',
      'spread',
      'radius',
      'size',
      'tint',
      'additive',
      'modules',
    ],
    path,
  );

  return {
    type: 'particles',
    capacity: integer(item.capacity ?? 4096, `${path}.capacity`, 1, 1048576),
    simulation: selection<'auto' | 'cpu'>(item.simulation ?? 'auto', ['auto', 'cpu'], `${path}.simulation`),
    space: selection<'local' | 'world'>(item.space ?? 'local', ['local', 'world'], `${path}.space`),
    ...(item.texture === undefined ? {} : { texture: id(item.texture, `${path}.texture`) }),
    rate: number(item.rate ?? 0, `${path}.rate`, 0, 1e6),
    burst: integer(item.burst ?? 0, `${path}.burst`, 0, 1048576),
    lifetime: range(item.lifetime ?? 1, `${path}.lifetime`, 1e-4, 3600),
    speed: range(item.speed ?? 0, `${path}.speed`, 0, 1e6),
    direction: number(item.direction ?? 0, `${path}.direction`),
    spread: number(item.spread ?? Math.PI * 2, `${path}.spread`, 0, Math.PI * 2),
    radius: number(item.radius ?? 0, `${path}.radius`, 0, 1e6),
    size: range(item.size ?? 2, `${path}.size`, 0, 1e5),
    tint: tint(item.tint ?? '#ffffff', `${path}.tint`),
    additive: boolean(item.additive ?? false, `${path}.additive`),
    modules: particleModules(item.modules ?? [], `${path}.modules`),
  };
};

/** Bounded data clone; GpuParticleEffectLayerType validates program and emission semantics. */
const gpuParticleLayer = (item: Record<string, unknown>, path: string): GpuParticleEffectLayer => {
  keys(item, ['type', 'capacity', 'texture', 'tint', 'additive', 'program', 'emissions', 'trail', 'outputs', 'adaptation'], path);

  return {
    type: 'gpu-particles',
    capacity: integer(item.capacity ?? 4096, `${path}.capacity`, 1, 1048576),
    ...(item.texture === undefined ? {} : { texture: id(item.texture, `${path}.texture`) }),
    tint: tint(item.tint ?? '#ffffff', `${path}.tint`),
    additive: boolean(item.additive ?? false, `${path}.additive`),
    program: json(effectRecord(item.program, `${path}.program`), `${path}.program`) as GpuParticleEffectLayer['program'],
    emissions: json(list(item.emissions, `${path}.emissions`, 256), `${path}.emissions`) as GpuParticleEffectLayer['emissions'],
    ...(item.trail === undefined
      ? {}
      : { trail: json(effectRecord(item.trail, `${path}.trail`), `${path}.trail`) as NonNullable<GpuParticleEffectLayer['trail']> }),
    ...(item.adaptation === undefined
      ? {}
      : {
          adaptation: json(effectRecord(item.adaptation, `${path}.adaptation`), `${path}.adaptation`) as NonNullable<
            GpuParticleEffectLayer['adaptation']
          >,
        }),
    ...(item.outputs === undefined
      ? {}
      : { outputs: json(list(item.outputs, `${path}.outputs`, 8), `${path}.outputs`) as NonNullable<GpuParticleEffectLayer['outputs']> }),
  };
};

const layer = (value: unknown, path: string): EffectLayerDefinition => {
  const item = effectRecord(value, path);
  const type = item.type;

  if (typeof type === 'string' && /^custom:[A-Za-z][A-Za-z0-9_.-]{0,127}$/.test(type)) {
    keys(item, ['type', 'data'], path);

    return {
      type: type as `custom:${string}`,
      data: json(effectRecord(item.data, `${path}.data`), `${path}.data`) as Record<string, unknown>,
    };
  }

  if (type === 'ring') {
    keys(item, ['type', 'radius', 'thickness', 'tint', 'opacity', 'additive'], path);

    return {
      type,
      radius: number(item.radius ?? 50, `${path}.radius`, 0, 1e6),
      thickness: number(item.thickness ?? 3, `${path}.thickness`, 0, 1e5),
      tint: tint(item.tint ?? '#ffffff', `${path}.tint`),
      opacity: number(item.opacity ?? 1, `${path}.opacity`, 0, 1),
      additive: boolean(item.additive ?? false, `${path}.additive`),
    };
  }

  if (type === 'gpu-particles') {
    return gpuParticleLayer(item, path);
  }

  if (type === 'distortion' || type === 'fluid' || type === 'light') {
    keys(item, ['type', ...fieldLayerKeys[type]], path);

    return json(item, path) as EffectLayerDefinition;
  }

  if (type !== 'particles') {
    return fail(`${path}.type`, 'unknown layer type');
  }

  return particleLayer(item, path);
};

const parameterDeclarations = (value: unknown): Record<string, EffectParameterDefinition> => {
  const declarations = effectRecord(value ?? {}, '$.parameters');
  const parameters: Record<string, EffectParameterDefinition> = {};

  if (Object.keys(declarations).length > 128) {
    fail('$.parameters', 'at most 128 parameters are supported');
  }

  for (const name of Object.keys(declarations).sort()) {
    id(name, `$.parameters.${name}`);
    const path = `$.parameters.${name}`;
    const parameter = effectRecord(declarations[name], path);

    if (parameter.type === 'number') {
      keys(parameter, ['type', 'default', 'min', 'max'], path);
      const min = number(parameter.min ?? -1e9, `${path}.min`);
      const max = number(parameter.max ?? 1e9, `${path}.max`, min);
      parameters[name] = { type: 'number', default: number(parameter.default, `${path}.default`, min, max), min, max };
    } else if (parameter.type === 'boolean') {
      keys(parameter, ['type', 'default'], path);
      parameters[name] = { type: 'boolean', default: boolean(parameter.default, `${path}.default`) };
    } else if (parameter.type === 'color') {
      keys(parameter, ['type', 'default'], path);
      parameters[name] = { type: 'color', default: tint(parameter.default, `${path}.default`) };
    } else {
      fail(`${path}.type`, 'unknown parameter type');
    }
  }

  return parameters;
};

const effectResources = (value: unknown): VisualEffectDocument['resources'] => {
  const resourceData = effectRecord(value ?? {}, '$.resources');
  const resources: Record<string, EffectResource> = {};

  for (const name of Object.keys(resourceData).sort()) {
    id(name, `$.resources.${name}`);
    const path = `$.resources.${name}`;
    const resource = effectRecord(resourceData[name], path);

    if (resource.type === 'external') {
      keys(resource, ['type'], path);
      resources[name] = { type: 'external' };
      continue;
    }

    keys(resource, ['type', 'source'], path);
    const source = resource.source;

    if (
      resource.type !== 'texture' ||
      typeof source !== 'string' ||
      source.length === 0 ||
      source.length > 4096 ||
      /^(?:javascript|data):/i.test(source)
    ) {
      return fail(path, 'expected a texture source path or an external resource');
    }

    resources[name] = { type: 'texture', source };
  }

  return resources;
};

const effectMetadata = (value: unknown): VisualEffectDocument['metadata'] => {
  if (value === undefined) {
    return undefined;
  }

  const metadataData = effectRecord(value, '$.metadata');
  const metadata: Record<string, string> = {};

  for (const name of Object.keys(metadataData).sort()) {
    id(name, `$.metadata.${name}`);
    const text = metadataData[name];

    if (typeof text !== 'string' || text.length > 4096) {
      return fail(`$.metadata.${name}`, 'expected bounded text');
    }

    metadata[name] = text;
  }

  return metadata;
};

const supportedProperties = (type: EffectLayerDefinition['type']): readonly string[] => {
  if (type === 'particles') {
    return ['rate', 'size', 'speed', 'opacity', 'radius', 'tint', 'enabled'];
  }

  if (type === 'ring') {
    return ['radius', 'thickness', 'opacity', 'tint', 'enabled'];
  }

  if (type === 'light') {
    return ['radius', 'opacity', 'tint', 'enabled'];
  }

  if (type === 'gpu-particles') {
    return ['rate', 'speed', 'opacity', 'tint', 'enabled'];
  }

  if (type === 'distortion') {
    return ['radius', 'strength', 'thickness', 'enabled'];
  }

  if (type === 'fluid') {
    return ['radius', 'rate', 'speed', 'enabled'];
  }

  return [...properties];
};

const propertyType = (property: EffectProperty): EffectParameterDefinition['type'] => {
  if (property === 'tint') {
    return 'color';
  }

  return property === 'enabled' ? 'boolean' : 'number';
};

/** Version 1 named the ring stroke `width`, which scene nodes use for their size since version 2. */
const renameRingWidth = (entry: unknown): unknown => {
  const item = entry as Record<string, unknown> | null;
  const ring = item?.layer as Record<string, unknown> | undefined;

  if (ring?.type !== 'ring') {
    return entry;
  }

  const { width, ...stroke } = ring;
  const rename = (values: unknown): unknown =>
    Array.isArray(values)
      ? values.map((value: Record<string, unknown> | null) => (value?.property === 'width' ? { ...value, property: 'thickness' } : value))
      : values;

  return {
    ...item,
    layer: width === undefined ? stroke : { ...stroke, thickness: width },
    ...(item?.bindings === undefined ? {} : { bindings: rename(item.bindings) }),
    ...(item?.tracks === undefined ? {} : { tracks: rename(item.tracks) }),
  };
};

/** Upgrades a version-1 document to version 2 and records `metadata.migratedFrom`. */
const upgrade = (document: Record<string, unknown>): Record<string, unknown> => ({
  ...document,
  version: 2,
  timeline: Array.isArray(document.timeline) ? document.timeline.map(renameRingWidth) : document.timeline,
  metadata: { migratedFrom: '1', ...(document.metadata as object | undefined) },
});

const resourceOf = (
  resources: VisualEffectDocument['resources'],
  name: string | undefined,
  type: EffectResource['type'],
  path: string,
): void => {
  if (name !== undefined && resources[name]?.type !== type) {
    fail(path, `unknown ${type} resource`);
  }
};

/** Checks that every resource a layer names is declared with the kind the layer needs. */
const layerResources = (definition: EffectLayerDefinition, resources: VisualEffectDocument['resources'], path: string): void => {
  if (definition.type === 'particles' || definition.type === 'gpu-particles') {
    resourceOf(resources, definition.texture, 'texture', `${path}.texture`);
  }

  if (definition.type === 'distortion' || definition.type === 'fluid') {
    resourceOf(resources, definition.field, 'external', `${path}.field`);
  }

  if (definition.type === 'gpu-particles') {
    for (const [index, output] of (definition.outputs ?? []).entries()) {
      const outputPath = `${path}.outputs[${index}]`;
      // Outputs are unvalidated author data until the registered runtime checks them.
      const kind: string = output.type;

      if (output.type === 'field') {
        resourceOf(resources, output.field, 'external', `${outputPath}.field`);
      } else if (kind === 'render') {
        resourceOf(resources, output.texture, 'texture', `${outputPath}.texture`);
      } else {
        fail(`${outputPath}.type`, 'expected render or field');
      }
    }
  }
};

/** Shared validated timing, parameters, resources and dependency ordering for explicit dimensions. */
export interface EffectTimelineData<L, P> extends Omit<EffectTimelineEntry, 'layer' | 'position'> {
  readonly layer: L;
  readonly position: P;
}

export interface EffectDocumentData<L, P> extends Omit<VisualEffectDocument, 'version' | 'timeline'> {
  readonly version: 2 | 3;
  readonly dimension?: '3d';
  readonly timeline: ReadonlyArray<EffectTimelineData<L, P>>;
}

export interface EffectDataContract<L, P> {
  readonly version: 2 | 3;
  readonly dimension?: '3d';
  layer(value: unknown, path: string): L;
  position(value: unknown, path: string): P;
  properties(layer: L): readonly string[];
  resources(layer: L, resources: VisualEffectDocument['resources'], path: string): void;
}

/**
 * Validate and copy one document; no renderer or module registration occurs. Version 1 documents are
 * upgraded to version 2 first.
 */
export const normalizeEffectData = <L, P>(value: unknown, contract: EffectDataContract<L, P>): EffectDocumentData<L, P> => {
  let document = effectRecord(value, '$');
  keys(
    document,
    [
      'format',
      'version',
      'id',
      'parameters',
      'timeline',
      'cues',
      'loop',
      'resources',
      'metadata',
      ...(contract.dimension === undefined ? [] : ['dimension']),
    ],
    '$',
  );

  if (contract.version === 2 && document.format === 'exojs.vfx' && document.version === 1) {
    document = upgrade(document);
  }

  if (document.format !== 'exojs.vfx' || document.version !== contract.version || document.dimension !== contract.dimension) {
    fail(
      '$.version',
      contract.version === 2
        ? 'unsupported format or version; expected exojs.vfx version 1 or 2'
        : 'unsupported format or version; expected exojs.vfx version 3 with dimension 3d',
    );
  }

  const parameters = parameterDeclarations(document.parameters);

  const resources = effectResources(document.resources);

  const ids = new Set<string>();
  const timeline = list(document.timeline, '$.timeline').map((raw, index): EffectTimelineData<L, P> => {
    const path = `$.timeline[${index}]`;
    const item = effectRecord(raw, path);
    keys(item, ['id', 'at', 'duration', 'layer', 'renderOrder', 'bindings', 'tracks', 'dependencies', 'position'], path);
    const name = id(item.id, `${path}.id`);

    if (ids.has(name)) {
      fail(`${path}.id`, 'duplicate layer identifier');
    }

    ids.add(name);
    const definition = contract.layer(item.layer, `${path}.layer`);
    const supported = contract.properties(definition);
    const assigned = new Set<string>();
    const bindings = list(item.bindings ?? [], `${path}.bindings`, 128).map((rawBinding, bindingIndex) => {
      const bindingPath = `${path}.bindings[${bindingIndex}]`;
      const binding = effectRecord(rawBinding, bindingPath);
      keys(binding, ['parameter', 'property', 'scale', 'offset'], bindingPath);
      const parameter = id(binding.parameter, `${bindingPath}.parameter`);
      const property = binding.property;
      const declaration = parameters[parameter];

      if (declaration === undefined || typeof property !== 'string' || !supported.includes(property) || assigned.has(property)) {
        return fail(bindingPath, 'unknown parameter/property or duplicate binding');
      }

      assigned.add(property);
      const expected = propertyType(property as EffectProperty);

      if (declaration.type !== expected || (expected !== 'number' && (binding.scale !== undefined || binding.offset !== undefined))) {
        fail(bindingPath, 'parameter and property types do not match');
      }

      return {
        parameter,
        property: property as import('./EffectDefinition').EffectProperty,
        ...(expected === 'number'
          ? { scale: number(binding.scale ?? 1, `${bindingPath}.scale`), offset: number(binding.offset ?? 0, `${bindingPath}.offset`) }
          : {}),
      };
    });
    const animated = new Set<string>();
    const tracks = list(item.tracks ?? [], `${path}.tracks`, 32).map((rawTrack, trackIndex) => {
      const trackPath = `${path}.tracks[${trackIndex}]`;
      const track = effectRecord(rawTrack, trackPath);
      keys(track, ['property', 'keys'], trackPath);
      const property = track.property;

      if (
        typeof property !== 'string' ||
        !supported.includes(property) ||
        property === 'tint' ||
        property === 'enabled' ||
        animated.has(property)
      ) {
        return fail(trackPath, 'unknown, nonnumeric or duplicate animated property');
      }

      animated.add(property);

      return { property: property as import('./EffectDefinition').EffectTrack['property'], keys: curve(track.keys, `${trackPath}.keys`) };
    });

    if (item.duration === 'continuous' && tracks.length > 0) {
      fail(`${path}.tracks`, 'normalized-time tracks require a finite layer duration');
    }

    const position = contract.position(item.position, `${path}.position`);

    contract.resources(definition, resources, `${path}.layer`);

    return {
      id: name,
      at: number(item.at, `${path}.at`, 0, 86400),
      duration: item.duration === 'continuous' ? 'continuous' : number(item.duration, `${path}.duration`, 1e-6, 86400),
      layer: definition,
      renderOrder: number(item.renderOrder ?? 0, `${path}.renderOrder`),
      bindings,
      tracks,
      dependencies: list(item.dependencies ?? [], `${path}.dependencies`, 128).map((dependency, dependencyIndex) =>
        id(dependency, `${path}.dependencies[${dependencyIndex}]`),
      ),
      position,
    };
  });
  const byId = new Map(timeline.map(entry => [entry.id, entry]));
  const visited = new Set<string>();
  const visiting = new Set<string>();
  const ordered: Array<EffectTimelineData<L, P>> = [];

  const visit = (entry: EffectTimelineData<L, P>): void => {
    if (visited.has(entry.id)) {
      return;
    }

    if (visiting.has(entry.id)) {
      fail(`$.timeline.${entry.id}.dependencies`, 'dependency cycle');
    }

    visiting.add(entry.id);

    for (const dependency of entry.dependencies ?? []) {
      const target = byId.get(dependency);

      if (target === undefined || target.at > entry.at) {
        return fail(`$.timeline.${entry.id}.dependencies`, 'dependency must exist and start no later than its consumer');
      }

      visit(target);
    }

    visiting.delete(entry.id);
    visited.add(entry.id);
    ordered.push(entry);
  };

  for (const entry of timeline.sort((a, b) => a.at - b.at)) {
    visit(entry);
  }

  const metadata = effectMetadata(document.metadata);
  const loop = boolean(document.loop ?? false, '$.loop');

  if (loop && (ordered.length === 0 || ordered.some(entry => entry.duration === 'continuous'))) {
    fail('$.loop', 'looping requires a nonempty finite timeline; continuous layers already run until stopped');
  }

  const cycle = loop ? Math.max(...ordered.map(entry => entry.at + (entry.duration as number))) : 86400;
  const cueIds = new Set<string>();
  const cues = list(document.cues ?? [], '$.cues', 256).map((raw, index): EffectCue => {
    const path = `$.cues[${index}]`;
    const item = effectRecord(raw, path);
    keys(item, ['id', 'at'], path);
    const name = id(item.id, `${path}.id`);

    if (cueIds.has(name)) {
      fail(`${path}.id`, 'duplicate cue identifier');
    }

    cueIds.add(name);

    return { id: name, at: number(item.at, `${path}.at`, 0, cycle) };
  });

  return {
    format: 'exojs.vfx',
    version: contract.version,
    ...(contract.dimension === undefined ? {} : { dimension: contract.dimension }),
    id: id(document.id, '$.id'),
    parameters,
    timeline: ordered,
    ...(cues.length === 0 ? {} : { cues: cues.sort((a, b) => a.at - b.at) }),
    loop,
    resources,
    ...(metadata === undefined ? {} : { metadata }),
  };
};

/** Validate and copy a 2D document, preserving the version-1 migration and version-2 format. */
export const normalizeEffectDocument = (value: unknown): VisualEffectDocument =>
  normalizeEffectData(value, {
    version: 2,
    layer,
    position(raw, path) {
      const position = effectRecord(raw ?? { x: 0, y: 0 }, path);
      keys(position, ['x', 'y'], path);

      return { x: number(position.x, `${path}.x`), y: number(position.y, `${path}.y`) };
    },
    properties: definition => supportedProperties(definition.type),
    resources: layerResources,
  }) as VisualEffectDocument;

export {
  boolean as effectBoolean,
  id as effectIdentifier,
  integer as effectInteger,
  json as effectJson,
  keys as effectKeys,
  list as effectList,
  number as effectNumber,
  resourceOf as effectResourceOf,
  selection as effectSelection,
  tint as effectTint,
};
