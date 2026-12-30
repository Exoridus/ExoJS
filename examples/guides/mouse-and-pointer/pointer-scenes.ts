import { Scene } from '@codexo/exojs';
import { Pointer } from '@codexo/exojs/input';
import { Sprite } from '@codexo/exojs/rendering';

interface PointerPosition {
  x: number;
  y: number;
}

class PointerStateScene extends Scene {
  private isPointing = false;
  private pointers = new Map<number, PointerPosition>();
  private sprite!: Sprite;

  private bindPointerState(): void {
    // #region guide:pointer-active
    this.inputs.onActive(Pointer.Active, () => {
      this.isPointing = true;
    });
    this.inputs.onStop(Pointer.Active, () => {
      this.isPointing = false;
    });
    // #endregion guide:pointer-active
  }

  // #region guide:multi-touch
  override init(): void {
    const input = this.app.input;

    const start = (p: Pointer): void => {
      this.pointers.set(p.id, { x: p.x, y: p.y });
    };

    const move = (p: Pointer): void => {
      const point = this.pointers.get(p.id);

      if (point) {
        point.x = p.x;
        point.y = p.y;
      }
    };

    const end = (p: Pointer): void => {
      this.pointers.delete(p.id);
    };

    input.onPointerDown.add(start);
    input.onPointerMove.add(move);
    input.onPointerUp.add(end);
    input.onPointerCancel.add(end);
    this.track({
      destroy: () => {
        input.onPointerDown.remove(start);
        input.onPointerMove.remove(move);
        input.onPointerUp.remove(end);
        input.onPointerCancel.remove(end);
        this.pointers.clear();
      },
    });
  }
  // #endregion guide:multi-touch

  private buildDraggable(): void {
    // #region guide:draggable-sprite
    this.sprite = new Sprite(this.loader.get('image/hero.png'));
    this.sprite.setAnchor(0.5);
    this.sprite.setPosition(400, 300);

    this.sprite.interactive = true; // respond to pointer events
    this.sprite.draggable = true; // enable drag behavior
    // #endregion guide:draggable-sprite
  }
}

// #region guide:pointer-slots
class TouchScene extends Scene {
  private touchX = 0;

  override init(): void {
    // Slot 1 (second finger)
    this.inputs.onActive(Pointer.Slot1X, value => {
      this.touchX = value * this.app.width;
    });
  }
}
// #endregion guide:pointer-slots

export { PointerStateScene, TouchScene };
