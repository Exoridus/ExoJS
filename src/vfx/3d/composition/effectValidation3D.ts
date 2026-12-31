import type { Vector3Like } from '#math/Vector3';

import type { EffectProperty, EffectResource } from '#vfx/composition/effectDefinition';
import type {
  EffectLayerDefinition3D,
  LightEffectLayer3D,
  ParticleEffectEmission3D,
  ParticleEffectLayer3D,
  VisualEffectDocument3D,
} from './effectDefinition3D';
import { EffectFormatError } from '#vfx/composition/EffectFormatError';
import {
  effectBoolean,
  effectIdentifier,
  effectInteger,
  effectJson,
  effectKeys,
  effectList,
  effectNumber,
  effectRecord,
  effectResourceOf,
  effectSelection,
  effectTint,
  normalizeEffectData,
} from '#vfx/composition/effectValidation';

const vector = (value: unknown, path: string): Vector3Like => {
  const item = effectRecord(value, path);
  effectKeys(item, ['x', 'y', 'z'], path);

  return {
    x: effectNumber(item.x, `${path}.x`),
    y: effectNumber(item.y, `${path}.y`),
    z: effectNumber(item.z, `${path}.z`),
  };
};

const optionalResource = (value: unknown, path: string): string | undefined =>
  value === undefined ? undefined : effectIdentifier(value, path);

const emission = (value: unknown, path: string): ParticleEffectEmission3D => {
  const item = effectRecord(value, path);
  effectKeys(item, ['at', 'count', 'position', 'velocity', 'seed', 'lifetime', 'size', 'tint', 'opacity', 'emitterId'], path);

  return {
    at: effectNumber(item.at, `${path}.at`, 0, 86400),
    count: effectInteger(item.count, `${path}.count`, 0, 1048576),
    ...(item.position === undefined ? {} : { position: vector(item.position, `${path}.position`) }),
    ...(item.velocity === undefined ? {} : { velocity: vector(item.velocity, `${path}.velocity`) }),
    ...(item.seed === undefined ? {} : { seed: effectInteger(item.seed, `${path}.seed`, 0, 0xffffffff) }),
    ...(item.lifetime === undefined ? {} : { lifetime: effectNumber(item.lifetime, `${path}.lifetime`, 1e-4, 3600) }),
    ...(item.size === undefined ? {} : { size: effectNumber(item.size, `${path}.size`, 0, 1e5) }),
    ...(item.tint === undefined ? {} : { tint: effectTint(item.tint, `${path}.tint`) }),
    ...(item.opacity === undefined ? {} : { opacity: effectNumber(item.opacity, `${path}.opacity`, 0, 1) }),
    ...(item.emitterId === undefined ? {} : { emitterId: effectInteger(item.emitterId, `${path}.emitterId`, 0, 0xffffffff) }),
  };
};

const subEmission = (value: unknown, path: string): NonNullable<ParticleEffectLayer3D['subEmission']> => {
  const item = effectRecord(value, path);
  effectKeys(
    item,
    ['trigger', 'count', 'maxDepth', 'lifetime', 'size', 'speed', 'inheritVelocity', 'inheritColor', 'color', 'opacity', 'interval'],
    path,
  );
  const trigger = effectSelection(item.trigger, ['death', 'collision', 'periodic'] as const, `${path}.trigger`);

  return {
    trigger,
    count: effectInteger(item.count, `${path}.count`, 0, 64),
    ...(item.maxDepth === undefined ? {} : { maxDepth: effectInteger(item.maxDepth, `${path}.maxDepth`, 0, 4) }),
    ...(item.lifetime === undefined ? {} : { lifetime: effectNumber(item.lifetime, `${path}.lifetime`, 1e-4, 3600) }),
    ...(item.size === undefined ? {} : { size: effectNumber(item.size, `${path}.size`, 0, 1e5) }),
    ...(item.speed === undefined ? {} : { speed: effectNumber(item.speed, `${path}.speed`, 0, 1e6) }),
    ...(item.inheritVelocity === undefined
      ? {}
      : { inheritVelocity: effectNumber(item.inheritVelocity, `${path}.inheritVelocity`, 0, 1e6) }),
    ...(item.inheritColor === undefined ? {} : { inheritColor: effectBoolean(item.inheritColor, `${path}.inheritColor`) }),
    ...(item.color === undefined ? {} : { color: effectInteger(item.color, `${path}.color`, 0, 0xffffff) }),
    ...(item.opacity === undefined ? {} : { opacity: effectNumber(item.opacity, `${path}.opacity`, 0, 1) }),
    ...(item.interval === undefined ? {} : { interval: effectNumber(item.interval, `${path}.interval`, 1e-4, 3600) }),
  };
};

const sheet = (value: unknown, path: string): NonNullable<ParticleEffectLayer3D['sheet']> => {
  const item = effectRecord(value, path);
  effectKeys(item, ['columns', 'rows', 'fps'], path);

  return {
    columns: effectInteger(item.columns, `${path}.columns`, 1, 4096),
    rows: effectInteger(item.rows, `${path}.rows`, 1, 4096),
    fps: effectNumber(item.fps, `${path}.fps`, 0, 1000),
  };
};

type LayerOptions = Omit<ParticleEffectLayer3D, 'type'>;

const namedEvents = (value: unknown, path: string): Readonly<Record<string, number>> => {
  const events: Record<string, number> = {};
  const eventData = effectRecord(value ?? {}, path);

  if (Object.keys(eventData).length > 64) {
    throw new EffectFormatError(path, 'at most 64 named inputs are supported');
  }

  for (const name of Object.keys(eventData).sort()) {
    effectIdentifier(name, `${path}.${name}`);
    events[name] = effectInteger(eventData[name], `${path}.${name}`, 0, 1048576);
  }

  return events;
};

const layerResources = (item: Record<string, unknown>, path: string): LayerOptions => {
  const resources: { texture?: string; shape?: string; morph?: string; geometry?: string; colliders?: string } = {};

  for (const name of ['texture', 'shape', 'morph', 'geometry', 'colliders'] as const) {
    const resource = optionalResource(item[name], `${path}.${name}`);

    if (resource !== undefined) {
      resources[name] = resource;
    }
  }

  return resources;
};

const layerPhysics = (item: Record<string, unknown>, path: string, capacity: number): LayerOptions => ({
  ...(item.subEmission === undefined ? {} : { subEmission: subEmission(item.subEmission, `${path}.subEmission`) }),
  collisionRadius: effectNumber(item.collisionRadius ?? 0, `${path}.collisionRadius`, 0, 1e6),
  ...(item.eventCapacity === undefined ? {} : { eventCapacity: effectInteger(item.eventCapacity, `${path}.eventCapacity`, 0, capacity) }),
  ...(item.maxEmittersPerStep === undefined
    ? {}
    : { maxEmittersPerStep: effectInteger(item.maxEmittersPerStep, `${path}.maxEmittersPerStep`, 1, 4096) }),
  velocity: vector(item.velocity ?? { x: 0, y: 0, z: 0 }, `${path}.velocity`),
  acceleration: vector(item.acceleration ?? { x: 0, y: 0, z: 0 }, `${path}.acceleration`),
  drag: effectNumber(item.drag ?? 0, `${path}.drag`, 0, 60),
  angularVelocity: effectNumber(item.angularVelocity ?? 0, `${path}.angularVelocity`),
  radius: effectNumber(item.radius ?? 0, `${path}.radius`, 0, 1e6),
  spread: effectNumber(item.spread ?? 0, `${path}.spread`, 0, 1e6),
});

const layerAppearance = (item: Record<string, unknown>, path: string): LayerOptions => ({
  ...(item.sheet === undefined ? {} : { sheet: sheet(item.sheet, `${path}.sheet`) }),
  size: effectNumber(item.size ?? 0.1, `${path}.size`, 0, 1e5),
  tint: effectTint(item.tint ?? '#ffffff', `${path}.tint`),
  opacity: effectNumber(item.opacity ?? 1, `${path}.opacity`, 0, 1),
  nearFade: effectNumber(item.nearFade ?? 0, `${path}.nearFade`, 0, 1e6),
  emissive: effectNumber(item.emissive ?? 0, `${path}.emissive`, 0, 65504),
  stretch: effectNumber(item.stretch ?? 0.03, `${path}.stretch`, 0, 1e6),
  lit: effectBoolean(item.lit ?? false, `${path}.lit`),
  fadeIn: effectNumber(item.fadeIn ?? 0, `${path}.fadeIn`, 0, 1),
  fadeOut: effectNumber(item.fadeOut ?? 0.2, `${path}.fadeOut`, 0, 1),
});

const layerPresentation = (item: Record<string, unknown>, path: string): LayerOptions => {
  const transparency = effectSelection(item.transparency ?? 'additive', ['additive', 'weighted'] as const, `${path}.transparency`);
  const softDistance = effectNumber(item.softDistance ?? 0, `${path}.softDistance`, 0, 1e6);

  if (softDistance > 0 && transparency !== 'weighted') {
    throw new EffectFormatError(`${path}.softDistance`, 'soft particles require weighted transparency');
  }

  return {
    ...layerAppearance(item, path),
    transparency,
    softDistance,
    billboard: effectSelection(
      item.billboard ?? 'spherical',
      ['spherical', 'cylindrical', 'fixed', 'velocity', 'stretched'] as const,
      `${path}.billboard`,
    ),
  };
};

/** Validates plain bounded layer data before allocating a native population. */
export const normalizeParticleLayer3D = (value: unknown, path: string): ParticleEffectLayer3D => {
  const item = effectRecord(value, path);
  effectKeys(
    item,
    [
      'type',
      'capacity',
      'execution',
      'space',
      'texture',
      'shape',
      'morph',
      'geometry',
      'rate',
      'burst',
      'lifetime',
      'size',
      'tint',
      'opacity',
      'velocity',
      'acceleration',
      'drag',
      'transparency',
      'billboard',
      'softDistance',
      'nearFade',
      'emissive',
      'stretch',
      'emissions',
      'events',
      'colliders',
      'collisionRadius',
      'subEmission',
      'eventCapacity',
      'maxEmittersPerStep',
      'lit',
      'fadeIn',
      'fadeOut',
      'angularVelocity',
      'radius',
      'spread',
      'sheet',
    ],
    path,
  );

  if (item.type !== 'particles3d') {
    throw new EffectFormatError(`${path}.type`, 'expected particles3d');
  }

  const capacity = effectInteger(item.capacity ?? 4096, `${path}.capacity`, 1, 1048576);

  return {
    type: 'particles3d',
    capacity,
    execution: effectSelection(item.execution ?? 'auto', ['auto', 'cpu', 'gpu'] as const, `${path}.execution`),
    space: effectSelection(item.space ?? 'local', ['local', 'world'] as const, `${path}.space`),
    ...layerResources(item, path),
    ...layerPhysics(item, path, capacity),
    ...layerPresentation(item, path),
    rate: effectNumber(item.rate ?? 0, `${path}.rate`, 0, 1e6),
    burst: effectInteger(item.burst ?? 0, `${path}.burst`, 0, 1048576),
    lifetime: effectNumber(item.lifetime ?? 2, `${path}.lifetime`, 1e-4, 3600),
    emissions: effectList(item.emissions ?? [], `${path}.emissions`, 256)
      .map((raw, index) => emission(raw, `${path}.emissions[${index}]`))
      .sort((left, right) => left.at - right.at),
    events: namedEvents(item.events, `${path}.events`),
  };
};

const layer = (value: unknown, path: string): EffectLayerDefinition3D => {
  const item = effectRecord(value, path);

  if (item.type === 'light3d') {
    // Every definition must register LightEffectLayerType3D, whose validate() checks this data.
    return effectJson(item, path) as LightEffectLayer3D;
  }

  if (typeof item.type === 'string' && /^custom:[A-Za-z][A-Za-z0-9_.-]{0,127}$/.test(item.type)) {
    effectKeys(item, ['type', 'data'], path);

    return {
      type: item.type as `custom:${string}`,
      data: effectJson(effectRecord(item.data, `${path}.data`), `${path}.data`) as Record<string, unknown>,
    };
  }

  return normalizeParticleLayer3D(item, path);
};

const resources = (definition: EffectLayerDefinition3D, available: Readonly<Record<string, EffectResource>>, path: string): void => {
  if (definition.type === 'particles3d') {
    effectResourceOf(available, definition.texture, 'texture', `${path}.texture`);

    for (const name of ['shape', 'morph', 'geometry', 'colliders'] as const) {
      effectResourceOf(available, definition[name], 'external', `${path}.${name}`);
    }
  }

  if (definition.type === 'light3d') {
    effectResourceOf(available, definition.environment, 'external', `${path}.environment`);
  }
};

const layerProperties: Readonly<Record<string, readonly EffectProperty[]>> = {
  particles3d: ['rate', 'size', 'speed', 'opacity', 'radius', 'tint', 'enabled'],
  light3d: ['radius', 'opacity', 'tint', 'enabled'],
};
const customLayerProperties: readonly EffectProperty[] = [
  'rate',
  'size',
  'speed',
  'opacity',
  'radius',
  'strength',
  'thickness',
  'tint',
  'enabled',
];

/** Strictly spatial documents use the same validated timeline and loader resource contracts as 2D effects. */
export const normalizeEffectDocument3D = (value: unknown): VisualEffectDocument3D => {
  const document = normalizeEffectData(value, {
    version: 3,
    dimension: '3d',
    layer,
    position: (raw, path) => vector(raw ?? { x: 0, y: 0, z: 0 }, path),
    properties: definition => layerProperties[definition.type] ?? customLayerProperties,
    resources,
  });

  for (const entry of document.timeline) {
    if (entry.renderOrder !== 0) {
      throw new EffectFormatError(`timeline.${entry.id}.renderOrder`, 'spatial layers use native depth and transparency ordering');
    }
  }

  return { ...document, version: 3, dimension: '3d', timeline: document.timeline.map(({ renderOrder: _renderOrder, ...entry }) => entry) };
};
