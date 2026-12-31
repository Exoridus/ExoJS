import { NineSliceSprite, PixelSnapMode, RepeatingSprite, type Sprite, type Texture } from '@codexo/exojs/rendering';
import { type TileLayerNode, type TileMap, TileMapNode, type TileMapView } from '@codexo/exojs/tilemap';

// #region guide:snap-nodes
export const snapNodes = (sprite: Sprite, panel: NineSliceSprite, mapNode: TileMapNode) => {
  sprite.pixelSnapMode = PixelSnapMode.Position; // snap the rendered origin
  panel.pixelSnapMode = PixelSnapMode.Geometry; // panel is a NineSliceSprite. also snap its slice edges
  mapNode.pixelSnapMode = PixelSnapMode.Geometry; // mapNode is a TileMapNode (or TileMapView). cascades to chunks
};
// #endregion guide:snap-nodes

// #region guide:create-panel
export const createPanel = (uiTexture: Texture) => {
  const panel = new NineSliceSprite(uiTexture, { slices: 12, width: 240, height: 96 });
  panel.pixelSnapMode = PixelSnapMode.Geometry; // slice edges land on whole device pixels

  const backdrop = new RepeatingSprite(uiTexture, { width: 640, height: 360 });
  backdrop.pixelSnapMode = PixelSnapMode.Geometry; // repeat boundaries stay seam-free

  return { panel, backdrop };
};
// #endregion guide:create-panel

// #region guide:snap-map
export const snapMap = (map: TileMap, mapView: TileMapView, groundLayer: TileLayerNode) => {
  const mapNode = new TileMapNode(map);
  mapNode.pixelSnapMode = PixelSnapMode.Geometry; // forwarded to every TileLayerNode and chunk

  mapView.pixelSnapMode = PixelSnapMode.Geometry; // same property on a composed view (bands)
  groundLayer.pixelSnapMode = PixelSnapMode.Position; // or per individual layer node
};
// #endregion guide:snap-map
