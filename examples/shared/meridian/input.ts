// Keyboard, mouse, touch and gamepad state for one player.
import type { Application } from '@codexo/exojs';

const typing = (e: Event): boolean => /^(INPUT|SELECT|TEXTAREA)$/.test((e.target as Element | null)?.tagName ?? '');

export interface InputHandlers {
  press(code: string): void;
  drag(dx: number, dy: number): void;
  pan(dy: number): void;
  zoom(delta: number): void;
  orbit(): boolean;
}

export class Input {
  readonly keys = new Set<string>();
  private pad: boolean[] = [];
  private readonly handlers: InputHandlers;
  readonly pointer: Application['input'];
  private readonly listening = new AbortController();
  private readonly unsubscribe: () => void;
  /** A lock has ended and waits for a click. */
  lost = false;
  /** This page never got a lock, so clicks strike and the right button turns. */
  denied = false;
  analog = false;

  /**
   * handlers: { press(code), drag(dx, dy), pan(dy), zoom(delta), orbit() }. orbit tells whether the left button turns the view as well, instead of striking.
   * pointer: the engine's input system, for the pointer lock. A left click locks the mouse in the following view.
   */
  constructor(canvas: HTMLCanvasElement, handlers: InputHandlers, pointer: Application['input']) {
    this.handlers = handlers;
    this.pointer = pointer;
    const on = <E extends Event>(t: EventTarget, n: string, f: (event: E) => void, o: AddEventListenerOptions | boolean = {}) =>
      t.addEventListener(n, f as (event: Event) => void, {
        ...(typeof o === 'boolean' ? { capture: o } : o),
        signal: this.listening.signal,
      });
    const look: { id: number | null; button: number; x: number; y: number } = { id: null, button: 0, x: 0, y: 0 };
    let held = 0,
      turned = false;
    on<KeyboardEvent>(window, 'keydown', e => {
      if (typing(e) || e.ctrlKey || e.metaKey) {
        return;
      }

      if (['Space', 'Tab', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'AltLeft'].includes(e.code)) {
        e.preventDefault();
      }

      if (!e.repeat) {
        this.keys.add(e.code);
        handlers.press(e.code);
      }
    });
    on<KeyboardEvent>(window, 'keyup', e => this.keys.delete(e.code));
    on(window, 'blur', () => {
      this.keys.clear();
      stop();
      this.release();
    });

    const onLock = (locked: boolean): void => {
      this.lost = !locked;

      if (locked) {
        this.denied = false;
      } else {
        this.keys.clear();
      }
    };

    pointer.onPointerLockChange.add(onLock);
    this.unsubscribe = () => pointer.onPointerLockChange.remove(onLock);
    // A browser also refuses for a moment after Escape, which says nothing about the page.
    on(document, 'pointerlockerror', () => {
      if (!this.lost) {
        this.denied = true;
      }
    });

    const stop = () => {
      if (look.id !== null && canvas.hasPointerCapture?.(look.id)) {
        canvas.releasePointerCapture(look.id);
      }

      look.id = null;
      held = 0;
      canvas.style.cursor = '';
    };

    const start = (e: PointerEvent, button: number): void => {
      Object.assign(look, { id: e.pointerId, button, x: e.clientX, y: e.clientY });
      turned = button === 2;
      canvas.setPointerCapture?.(e.pointerId);
      canvas.style.cursor = 'grabbing';
    };

    // A second button pressed or released while another one is down arrives as a move, so every event is read from its button bits.
    const read = (e: PointerEvent): void => {
      // A locked mouse has no position, only movement.
      if (pointer.pointerLocked) {
        const pressed = e.buttons & ~held;
        held = e.buttons;

        if (pressed & 1) {
          handlers.press('Mouse0');
        }

        if (e.type === 'pointermove' && (e.movementX || e.movementY)) {
          handlers.drag(e.movementX, e.movementY);
        }

        return;
      }

      if (look.id !== null && e.pointerId !== look.id) {
        return;
      }

      const now = e.buttons,
        pressed = now & ~held;
      held = now;

      if (pressed) {
        (document.activeElement as HTMLElement | null)?.blur?.();
      }

      if (look.id === null) {
        if (pressed & 2) {
          start(e, 2);
        } else if (pressed & 4) {
          start(e, 4);
        } else if (pressed & 1) {
          if (e.pointerType === 'touch' || handlers.orbit()) {
            start(e, 1);
          } else if (e.pointerType === 'mouse' && 'requestPointerLock' in canvas) {
            pointer.lockPointer();

            if (this.denied) {
              handlers.press('Mouse0');
            }
          } else {
            handlers.press('Mouse0');
          }
        }
      } else if (!(now & look.button)) {
        return stop();
      } else if (pressed & 1 && !handlers.orbit()) {
        handlers.press('Mouse0');
      }

      if (look.id === null) {
        return;
      }

      const dx = e.clientX - look.x,
        dy = e.clientY - look.y;
      look.x = e.clientX;
      look.y = e.clientY;

      if (dx || dy) {
        if (look.button === 4 || e.shiftKey) {
          handlers.pan(dy);
        } else {
          handlers.drag(dx, dy);
        }
      }
    };

    // The engine listens on the canvas first and stops most events there, so they are taken on their way down.
    for (const n of ['pointerdown', 'pointermove', 'pointerup']) {
      on<PointerEvent>(
        window,
        n,
        e => {
          if (e.target === canvas || e.pointerId === look.id) {
            read(e);
          }
        },
        true,
      );
    }

    for (const n of ['pointercancel', 'lostpointercapture']) {
      on<PointerEvent>(
        window,
        n,
        e => {
          if (e.pointerId === look.id) {
            stop();
          }
        },
        true,
      );
    }

    // The menu opens on release, which may happen over a panel or outside the picture.
    on(
      window,
      'contextmenu',
      e => {
        if (e.target === canvas || turned) {
          e.preventDefault();
        }

        turned = false;
      },
      true,
    );
    on<MouseEvent>(
      window,
      'mousedown',
      e => {
        if (e.button === 1 && e.target === canvas) {
          e.preventDefault();
        }
      },
      true,
    );
    on<WheelEvent>(
      window,
      'wheel',
      e => {
        if (e.target !== canvas) {
          return;
        }

        e.preventDefault();
        handlers.zoom(e.deltaY * (e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? 400 : 1));
      },
      { passive: false, capture: true },
    );
  }

  destroy(): void {
    this.release();
    this.unsubscribe();
    this.listening.abort();
  }

  /** Gives the cursor back. */
  release(): void {
    if (this.pointer.pointerLocked) {
      this.pointer.unlockPointer();
    }
  }

  down(...codes: string[]): boolean {
    return codes.some(c => this.keys.has(c));
  }

  /** Stick on the ground plane: x to the right, y forward. */
  poll() {
    let x = +this.down('KeyD', 'ArrowRight') - +this.down('KeyA', 'ArrowLeft'),
      y = +this.down('KeyW', 'ArrowUp') - +this.down('KeyS', 'ArrowDown');
    const l = Math.hypot(x, y);

    if (l > 1) {
      x /= l;
      y /= l;
    }

    const pad = [...(navigator.getGamepads?.() ?? [])].find(Boolean);
    this.analog = false;

    if (pad) {
      const dead = (v: number): number => (Math.abs(v) < 0.16 ? 0 : v),
        px = dead(pad.axes[0]),
        py = -dead(pad.axes[1]);

      if (px || py) {
        x = px;
        y = py;
        this.analog = true;
      }

      if (dead(pad.axes[2]) || dead(pad.axes[3])) {
        this.handlers.drag(dead(pad.axes[2]) * 14, dead(pad.axes[3]) * 10);
      }

      ['Space', 'KeyC', 'KeyJ', 'KeyF', 'KeyQ', null, null, null, 'Tab', null, null, null, 'KeyE'].forEach((c, i) => {
        const now = !!pad.buttons[i]?.pressed;

        if (c && now && !this.pad[i]) {
          this.handlers.press(c);
        }

        this.pad[i] = now;
      });
    }

    return {
      x,
      y,
      amount: Math.min(1, Math.hypot(x, y)),
      sprint: this.down('ShiftLeft', 'ShiftRight') || !!pad?.buttons[7]?.pressed,
      guard: this.down('KeyK') || !!pad?.buttons[6]?.pressed,
    };
  }
}
