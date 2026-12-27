import { type Application, type Scene } from '@codexo/exojs';
import { type AssetLoadHandle, type AssetRef, type LoadingQueue } from '@codexo/exojs/assets';
import { Sound } from '@codexo/exojs/audio';
import { type Texture } from '@codexo/exojs/rendering';

declare const app: Application;
declare const scene: Scene;
declare const texture: Texture;
const sound = new Sound('theme.ogg');

declare const ref: AssetRef<number>;
export const nativeHandles: [AssetLoadHandle<Texture>, AssetLoadHandle<Sound>, AssetLoadHandle<number>] = [texture, sound, ref];
export const legacy: AssetLoadHandle<string> = { loaded: Promise.resolve('ready') };
export const legacyQueue: LoadingQueue<string> = app.assets.load(legacy);
export const heterogeneous: LoadingQueue<readonly [Texture, Sound, number, string]> = scene.assets.load([texture, sound, ref, legacy]);
// @ts-expect-error - a value ref resolves to its value.
export const wrong: AssetLoadHandle<AssetRef<number>> = ref;

export const single: LoadingQueue<Sound> = app.assets.load(sound);
export const tuple: LoadingQueue<readonly [Texture, Sound]> = app.assets.load([texture, sound]);
export const record: LoadingQueue<{ readonly texture: Texture; readonly sound: Sound }> = app.assets.load({ texture, sound });
export const sceneGroup: LoadingQueue<readonly [Texture, Sound]> = scene.assets.load([texture, sound]);

// @ts-expect-error - every item must be an asset.
app.assets.load([texture, 42]);
