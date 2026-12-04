import type { AudioEffect, AudioEffectDefinition } from './AudioEffect';
import type { BaseVoice } from './BaseVoice';
import type { Playable, PlayOptions } from './Playable';

/** Capture one accepted playback request before deferral or async setup. @internal */
export const snapshotPlayOptions = <T extends PlayOptions>(source: Playable, options: T): T => {
  if (options._effectDefinitions !== undefined) {
    return options;
  }

  const resolved = source._snapshotOptions?.(options) ?? { ...options };
  const effects = options.effects ?? source.effects ?? [];

  return {
    ...options,
    ...resolved,
    ...(options.position !== undefined && {
      position: { x: options.position.x, y: options.position.y, ...('z' in options.position && { z: options.position.z }) },
    }),
    ...(options.velocity !== undefined && {
      velocity: { x: options.velocity.x, y: options.velocity.y, ...('z' in options.velocity && { z: options.velocity.z }) },
    }),
    ...(options.sends !== undefined && { sends: options.sends.map(send => ({ ...send })) }),
    effects: [...effects],
    _effectDefinitions: snapshotEffects(effects),
  };
};

/** Copy the order and parameter values without allocating runtime nodes. @internal */
export const snapshotEffects = (effects: readonly AudioEffect[]): readonly AudioEffectDefinition[] =>
  effects.map(effect => {
    if (effect.destroyed) {
      throw new Error('A destroyed AudioEffect cannot be used as a playback definition.');
    }

    const definition = effect.snapshot();

    return {
      instantiate: (): AudioEffect => {
        const instance = definition.instantiate();

        if (instance === effect) {
          throw new Error('AudioEffectDefinition.instantiate must return a fresh runtime, not its definition.');
        }

        return instance;
      },
    };
  });

/** Install owned runtime instances; a partial build never escapes as playback. @internal */
export const installVoiceEffects = (voice: BaseVoice, options: PlayOptions): void => {
  try {
    voice._installEffects(options._effectDefinitions ?? []);
  } catch (error) {
    voice._cancelImmediately();

    throw error;
  }
};
