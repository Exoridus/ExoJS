import type { PackageSurface } from './package-surface.ts';

// Match only the integrity-verified published 0.23.1 archives. The comparison
// still checks runtime values, member visibility and signatures after a move.
const coreArchive = '17c671c1a5fb506d54a122c4202a022b95464ac7a3545991fe99957ae7bdf119';
const reactArchive = 'aae98661e8b66a7fe4903e986b052eb94441edb3a65ba46aa950d42dfbd50860';

const domains: Readonly<Record<string, readonly string[]>> = {
  './animation/3d': ['./animation', './rendering/3d', './skeleton/3d'],
  './audio/formats': ['./assets/formats'],
  './debug/physics/2d': ['./debug/physics'],
  './debug/physics/3d': ['./debug/physics'],
  './extensions': ['.'],
  './lighting/3d': ['./rendering/3d'],
  './navigation/2d': ['./navigation'],
  './navigation/3d': ['./navigation'],
  './renderer-sdk': ['./rendering/sdk'],
  './skeleton/formats': ['./assets/formats'],
  './skeleton/spine': ['./spine'],
  './spatial': ['./rendering/3d'],
  './spatial/pbr': ['./rendering/3d'],
  './vfx': ['./vfx/3d', './vfx/lighting'],
  './vfx/formats': ['./assets/formats'],
};

const symbols: Readonly<Record<string, string>> = {
  '.#ConnectivityState': './platform#NetworkHint',
  '.#Effect': '.#ReactiveEffect',
  '.#EffectCallback': '.#ReactiveEffectCallback',
  './animation/3d#SpatialAnimationChannel': './animation#AnimationClipChannel3D',
  './animation/3d#SpatialAnimationClip': './animation#AnimationClip3D',
  './animation/3d#SpatialAnimationClipOptions': './animation#AnimationClipOptions3D',
  './animation/3d#SpatialAnimationControllerOptions': './animation#ModelAnimationControllerOptions3D',
  './animation/3d#SpatialAnimationInterpolation': './animation#AnimationClipInterpolation3D',
  './animation/3d#SpatialAnimationPath': './animation#AnimationClipPath3D',
  './animation/3d#SpatialAnimationTarget': './animation#NodeAnimationTarget3D',
  './animation/3d#SpatialModelAnimationTarget': './animation#ModelAnimationTarget3D',
  './animation/3d#createSpatialAnimationController': './animation#createModelAnimationController3D',
  './assets#Json': './assets#JsonAsset',
  './audio#AudioListener': './audio#VirtualAudioListener',
  './audio#AudioListenerTarget': './audio#VirtualAudioListenerTarget',
  './extensions#AssetEntry': './assets#AnyAssetType',
  './lighting/2d#SunLight': './lighting/2d#DirectionalLight',
  './lighting/2d#SunLightOptions': './lighting/2d#DirectionalLightOptions',
  './lighting/2d#TilemapOccluder': './lighting/2d#TileLayerOccluder',
  './lighting/2d#TilemapOccluderOptions': './lighting/2d#TileLayerOccluderOptions',
  './physics/2d#PhysicsBuildInfo': '.#BuildInfo',
  './physics/2d#physicsBuildInfo': '.#buildInfo',
  './physics/3d#MaterialOptions3D': './physics/3d#ContactMaterialOptions3D',
  './physics/3d#WorldOptions3D': './physics/3d#PhysicsWorldOptions3D',
  './rendering#ViewFollowOptions': './rendering#CameraFollowOptions',
  './rendering#ViewFollowTarget': './rendering#CameraFollowTarget',
  './rendering#ViewShakeOptions': './rendering#CameraShakeOptions',
  './spatial#SpatialCameraOptions': './rendering/3d#CameraOptions3D',
  './spatial#SpatialSpriteOptions': './rendering/3d#SpriteOptions3D',
  './tilemap#ObjectKind': './tilemap#TileMapObjectKind',
  './vfx#DeathModule': './vfx#ParticleDeathModule',
  './vfx#ParticlesBuildInfo': '.#BuildInfo',
  './vfx#Range': './vfx#UniformDistribution',
  './vfx#SpawnModule': './vfx#ParticleSpawnModule',
  './vfx#UpdateModule': './vfx#ParticleUpdateModule',
  './vfx#VectorRange': './vfx#UniformVectorDistribution',
  './vfx#WgslPrimitive': './vfx#ParticleUniformPrimitive',
  './vfx#WgslTextureBinding': './vfx#ParticleTextureBinding',
  './vfx#WgslUniformField': './vfx#ParticleUniformField',
  './vfx#particlesBuildInfo': '.#buildInfo',
};

const members: Readonly<Record<string, string>> = {
  './math#Transform2D.origin': 'pivot',
  './math#Transform3D.origin': 'pivot',
  './vfx#ParticleSystem.liveCount': 'slotUpperBound',
  './vfx#ParticleRenderOutput.liveCount': 'slotUpperBound',
  './network#NetworkConnection.latest': 'supportsLatestDelivery',
  './network#MemoryConnection.latest': 'supportsLatestDelivery',
  './network#WebSocketConnection.latest': 'supportsLatestDelivery',
  './lighting/2d#SunLight.height': 'elevationSlope',
  './lighting/2d#SunLightOptions.height': 'elevationSlope',
  './physics/2d#PhysicsWorld.rayCast': 'castRay',
  './physics/2d#PhysicsWorld.rayCastAll': 'castRayAll',
  './physics/3d#PhysicsWorld3D.raycast': 'castRay',
  './physics/3d#PhysicsWorld3D.raycastAll': 'castRayAll',
  './physics/2d#PhysicsWorld.shapeCast': 'castShape',
  './physics/2d#PhysicsWorld.shapeCastAll': 'castShapeAll',
  './math#DynamicAabbTree.rayCast': 'queryRayCandidates',
  './physics/2d#PhysicsWorld.subStepCount': 'substeps',
  './physics/2d#PhysicsWorldOptions.subStepCount': 'substeps',
  './audio/music#BeatDetector.gridStability': 'confidence',
  '.#InteractionScope.release': 'destroy',
  '.#InteractionObservation.release': 'destroy',
  './animation/3d#SkeletonPose3D.worldMatrices': 'worldSkinningMatrices',
  './navigation/2d#NavigationAgentComponent.pathfinder': 'routes',
};

const sceneMembers: Readonly<Record<string, string>> = {
  _origin: '_pivot',
  _updateOrigin: '_updatePivot',
  _skewX: '_shearX',
  _skewY: '_shearY',
  origin: 'pivot',
  setOrigin: 'setPivot',
  skewX: 'shearX',
  skewY: 'shearY',
  setSkew: 'setShear',
};

const reactSymbols: Readonly<Record<string, string>> = {
  '.#Scene': '.#SceneDeclaration',
  '.#SceneProps': '.#SceneDeclarationProps',
};

export const packageMigration024 = (archive: string | undefined, previous: PackageSurface, current: PackageSurface) => {
  const react = archive === reactArchive && current.name === '@codexo/exojs-react';

  if (!react && !(archive === coreArchive && current.name === '@codexo/exojs')) {
    return;
  }

  const destination = (path: string): string | undefined => {
    const [entry, name] = path.split('#');
    const renamed = (react ? reactSymbols : symbols)[path];
    const options = renamed ? [renamed] : (domains[entry] ?? []).map(domain => `${domain}#${name}`);
    const matches = options.filter(target => {
      const conditions = current.exports[target.split('#')[0]];
      const next = current.symbols[target];

      return next && (!next.internal || previous.symbols[path].internal) && conditions?.includes('types') && conditions.includes('import');
    });

    return matches.length === 1 ? matches[0] : undefined;
  };

  const member = (path: string, key: string): string | undefined => {
    if (react) {
      return undefined;
    }

    if (Object.hasOwn(previous.symbols[path].members, '_origin') || path === './jsx#JsxNodeProps' || path === './jsx#JsxElementProps') {
      if (Object.hasOwn(sceneMembers, key)) {
        return sceneMembers[key];
      }
    }

    return members[`${path}.${key}`];
  };

  const retired = (path: string, key: string): string | undefined => {
    if (react || path !== './navigation/2d#NavigationAgentOptions' || key !== 'pathfinder') {
      return undefined;
    }

    const domain = current.symbols['./navigation#NavigationDomain'];
    const query = current.symbols['./navigation#RouteQuery'];
    const options = current.symbols['./navigation#NavigationDomainOptions'];
    const agent = current.symbols['./navigation#NavigationAgentComponent'];

    return domain?.value &&
      !domain.internal &&
      !query?.internal &&
      agent?.value &&
      !agent.internal &&
      !options?.internal &&
      options?.members.query?.startsWith('readonly optional RouteQuery<') &&
      domain.constructs.some(signature => signature.includes('options?: NavigationDomainOptions<')) &&
      domain.members.createAgent?.startsWith('(') &&
      domain.members.createAgent.includes('=> NavigationAgentComponent<') &&
      query?.members.findPathBetween?.startsWith('readonly (')
      ? 'Bind a RouteQuery to NavigationDomain and call createAgent().'
      : undefined;
  };

  return { destination, member, retired };
};
