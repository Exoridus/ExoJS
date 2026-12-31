// Side-effect-free public API for @codexo/exojs/aseprite.
// No registration is performed on import.

export type {
  AsepriteArrayData,
  AsepriteData,
  AsepriteDirection,
  AsepriteFrameData,
  AsepriteFrameTag,
  AsepriteHashData,
  AsepriteLayer,
  AsepriteMeta,
  AsepritePoint,
  AsepriteRect,
  AsepriteSize,
  AsepriteSlice,
  AsepriteSliceFrame,
  AsepriteSliceKey,
} from './AsepriteData';
export { isAsepriteArrayData } from './AsepriteData';
export { asepriteExtension } from './asepriteExtension';
export type { AsepriteSchema } from './AsepriteSheet';
export { AsepriteAssetType, AsepriteSheet, asepriteType } from './AsepriteSheet';
export { AsepriteFormatError } from './asepriteType';

// ── Module augmentation - typed load calls ────────────────────────────────────
import type { AsepriteSheet } from './AsepriteSheet';

declare module '#assets/AssetDefinitions' {
  interface AssetDefinitions {
    asepriteSheet: {
      resource: AsepriteSheet;
      config: { source: string };
      // `asepriteType` keeps the default leaf, so its catalog handle is an
      // `AssetRef<AsepriteSheet>` rather than the sheet itself.
      isValue: true;
    };
  }
}
