import { type Application } from '@codexo/exojs';
import { type Pointer } from '@codexo/exojs/input';
import { Circle, Polygon, Vector } from '@codexo/exojs/math';
import { type Container, type Sprite, type View } from '@codexo/exojs/rendering';

// #region guide:bind-building-placement
export const bindBuildingPlacement = (application: Application, crosshair: Sprite, placeBuilding: (x: number, y: number) => void) => {
  application.input.onPointerMove.add(pointer => {
    crosshair.position.set(pointer.x, pointer.y);
  });

  application.input.onPointerTap.add(pointer => {
    placeBuilding(pointer.x, pointer.y);
  });
};
// #endregion guide:bind-building-placement

// #region guide:bind-map-gestures
export const bindMapGestures = (
  application: Application,
  camera: View,
  map: Container,
  showContextMenu: (x: number, y: number) => void,
) => {
  application.input.onPinch.add((scale, centerX, centerY) => {
    const before = camera.screenToWorld(centerX, centerY, application.width, application.height);
    camera.setZoom(Math.max(0.25, Math.min(4, camera.zoomLevel * scale)));
    const after = camera.screenToWorld(centerX, centerY, application.width, application.height);
    camera.setCenter(camera.center.x + before.x - after.x, camera.center.y + before.y - after.y);
  });

  application.input.onRotate.add(angleDelta => {
    // Gestures use clockwise radians; SceneNode uses counterclockwise degrees.
    map.rotate((-angleDelta * 180) / Math.PI);
  });

  application.input.onLongPress.add(pointer => {
    // pointer held without significant movement for >= 500 ms
    showContextMenu(pointer.x, pointer.y);
  });
};
// #endregion guide:bind-map-gestures

// #region guide:read-world-point
export const readWorldPoint = (pointer: Pointer, view: View) => {
  const world = view.screenToWorld(pointer.x, pointer.y);

  // world.x, world.y are now in scene world space
  return world;
};
// #endregion guide:read-world-point

// #region guide:set-hit-areas
export const setHitAreas = (knob: Sprite, panel: Sprite) => {
  // A round knob: the bounds corners stop responding.
  knob.interactive = true;
  knob.hitArea = new Circle(32, 32, 32);

  // A concave L-shape - containment is an even-odd ray cast, so the notch
  // between the two arms is a miss, not a hit.
  panel.interactive = true;
  panel.hitArea = new Polygon([
    new Vector(0, 0),
    new Vector(60, 0),
    new Vector(60, 60),
    new Vector(120, 60),
    new Vector(120, 120),
    new Vector(0, 120),
  ]);
};
// #endregion guide:set-hit-areas
