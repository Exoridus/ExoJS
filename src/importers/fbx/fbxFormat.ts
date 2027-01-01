import type { AssetFormat } from '#assets/formats/contract';

/** Stable format identity shared by the runtime FBX AssetType and build tooling. */
export const fbxFormat: AssetFormat = {
  id: 'spatial-fbx',
  extensions: ['fbx'],
};
