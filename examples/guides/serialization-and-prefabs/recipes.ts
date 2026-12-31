import { Prefab, type Scene, type SceneNode, type SerializedScene } from '@codexo/exojs';
import { WebStorageStore } from '@codexo/exojs/assets';

// #region guide:restore-layout
export const restoreLayout = (scene: Scene) => {
  // Capture the current layout as plain JSON.
  const data = scene.serialize();
  const json = JSON.stringify(data);

  // ...later, after satisfying the serializers' readiness requirements, restore it.
  scene.deserialize(JSON.parse(json));
};
// #endregion guide:restore-layout

// #region guide:copy-coins
export const copyCoins = (coin: SceneNode) => {
  const prefab = Prefab.from(coin);

  return Array.from({ length: 10 }, (_, i) => {
    const instance = prefab.instantiate();
    instance.setPosition(i * 32, 0);

    return instance;
  });
};
// #endregion guide:copy-coins

// #region guide:save-and-restore
export const saveAndRestore = async (scene: Scene) => {
  const store = new WebStorageStore(localStorage, { prefix: 'mygame:' });

  await store.set('slot-1', scene.serialize()); // serialize + persist

  const data = await store.get<SerializedScene>('slot-1'); // fetch

  if (data) {
    scene.deserialize(data);
  } // restore
};
// #endregion guide:save-and-restore

// #region guide:allow-trusted-video
export const allowTrustedVideo = (scene: Scene, document: SerializedScene) => {
  scene.deserialize(document, { allowVideoSource: source => source.protocol === 'https:' && source.hostname === 'cdn.example.com' });
};
// #endregion guide:allow-trusted-video
