/**
 * UASTC algorithms adapted from Basis Universal, Copyright (C) 2019-2026 Binomial LLC.
 * SPDX-License-Identifier: Apache-2.0
 * Changes: native TypeScript target dispatch, checked buffers and reusable block storage.
 */
import { AssetDecodeError } from '#assets/AssetDecodeError';

import { BlockBitWriter, packAstcBlock, packAstcSolid } from './astcPacking';
import { UastcBc1 } from './UastcBc1';
import { UastcBc7 } from './UastcBc7';
import { UastcBlock } from './UastcBlock';
import { UastcEtc } from './UastcEtc';

/** Internal, allocation-free block transcoder. The owning worker schedules bounded batches. */
export class UastcTranscoder {
  private readonly _block = new UastcBlock();
  private readonly _bc7 = new UastcBc7();
  private readonly _bc1 = new UastcBc1();
  private readonly _etc = new UastcEtc();
  private readonly _pixels = new Uint8Array(64);
  private readonly _writer = new BlockBitWriter();

  /**
   * Converts one source block. For RGBA8 (target 13), `rowStride` is the byte
   * distance between the block's four pixel rows, so interior blocks can be
   * written straight into a row-major image.
   */
  public transcodeBlock(
    source: Uint8Array,
    sourceOffset: number,
    target: number,
    destination: Uint8Array,
    destinationOffset: number,
    rowStride = 16,
  ): void {
    if (!Number.isSafeInteger(rowStride) || rowStride < 16) {
      throw new AssetDecodeError({ assetType: 'ktx2', message: 'UASTC output buffer is too small.' });
    }

    let bytes = target === 13 ? rowStride * 3 + 16 : 16;

    if (target === 0 || target === 2) {
      bytes = 8;
    }

    this._validate(source, sourceOffset, destination, destinationOffset, bytes);
    this._block.unpack(source, sourceOffset);

    switch (target) {
      case 2:
      case 3:
        if (this._block.mode !== 8 && (target === 3 || !this._block.bc1Hint0)) {
          this._block.decode(this._pixels, 0);
        }

        this._bc1.transcode(this._block, this._pixels, destination, destinationOffset, target === 3);
        break;
      case 0:
      case 1:
        if (this._block.mode !== 8) {
          this._block.decode(this._pixels, 0);
        }

        this._etc.transcode(this._block, this._pixels, destination, destinationOffset, target === 1);
        break;
      case 6:
        this._bc7.transcode(this._block, destination, destinationOffset);
        break;
      case 13:
        this._block.decode(destination, destinationOffset, false, rowStride);
        break;
      case 10:
        if (this._block.mode === 8) {
          packAstcSolid(destination, destinationOffset, this._block.solid);
        } else {
          this._block.preventBlueContraction();
          packAstcBlock(destination, destinationOffset, this._block, this._writer);
        }

        break;
      default:
        throw new AssetDecodeError({ assetType: 'ktx2', message: `Unsupported native UASTC target ${target}.` });
    }
  }

  /** Raw ASTC interpolation reference; ordinary Basis RGBA32 uses linear interpolation. */
  public decodeBlock(source: Uint8Array, sourceOffset: number, destination: Uint8Array, destinationOffset: number, srgb = false): void {
    this._validate(source, sourceOffset, destination, destinationOffset, 64);
    this._block.unpack(source, sourceOffset);
    this._block.decode(destination, destinationOffset, srgb);
  }

  private _validate(source: Uint8Array, sourceOffset: number, destination: Uint8Array, destinationOffset: number, bytes: number): void {
    if (!Number.isSafeInteger(sourceOffset) || sourceOffset < 0 || sourceOffset > source.length - 16) {
      throw new AssetDecodeError({ assetType: 'ktx2', message: 'Truncated UASTC block.' });
    }

    if (!Number.isSafeInteger(destinationOffset) || destinationOffset < 0 || destinationOffset > destination.length - bytes) {
      throw new AssetDecodeError({ assetType: 'ktx2', message: 'UASTC output buffer is too small.' });
    }
  }
}
