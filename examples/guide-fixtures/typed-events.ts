// #region guide:typed-events
import { Application, Color, Scene, SceneAvailability } from '@codexo/exojs';
import { type AnimationController, type AnimationPlayback } from '@codexo/exojs/animation';
import { Keyboard } from '@codexo/exojs/input';
import { Graphics, Text } from '@codexo/exojs/rendering';
import { Skeleton, SkeletonData, type SkeletonDefinition } from '@codexo/exojs/skeleton';

type TrainingEvent =
  | { name: 'hit-open' | 'hit-close'; time: number; data: { attackId: string; window: number; damageScale: number } }
  | { name: 'chain' | 'recover'; time: number; data: { attackId: string } }
  | { name: 'footstep'; time: number; data: { foot: 'front' | 'back' } }
  | { name: 'recover'; time: number; data?: undefined };

interface TrainingParameters {
  speed: number;
}

type TrainingAction = 'idle' | 'walk' | 'attack';

const definition: SkeletonDefinition<TrainingEvent> = {
  bones: [{ name: 'body' }, { name: 'arm', parent: 'body', length: 90 }, { name: 'hand', parent: 'arm', x: 90 }],
  animations: {
    idle: {
      duration: 1,
      loop: true,
      tracks: {
        'arm/rotation': [
          [0, -25],
          [0.5, -35, 'sineInOut'],
          [1, -25],
        ],
      },
      events: [{ name: 'recover', time: 0 }],
    },
    walk: {
      duration: 1,
      loop: true,
      tracks: {
        'body/y': [
          [0, 0],
          [0.5, -8, 'sineInOut'],
          [1, 0],
        ],
      },
      events: [
        { name: 'footstep', time: 0.25, data: { foot: 'front' } },
        { name: 'footstep', time: 0.75, data: { foot: 'back' } },
      ],
    },
    attack: {
      duration: 0.8,
      tracks: {
        'arm/rotation': [
          [0, -35],
          [0.2, 45, 'quadOut'],
          [0.5, 65],
          [0.8, -25],
        ],
      },
      events: [
        { name: 'hit-open', time: 0.2, data: { attackId: 'practice', window: 0, damageScale: 1.5 } },
        { name: 'hit-close', time: 0.4, data: { attackId: 'practice', window: 0, damageScale: 1.5 } },
        { name: 'chain', time: 0.5, data: { attackId: 'practice' } },
        { name: 'recover', time: 0.7, data: { attackId: 'practice' } },
      ],
    },
  },
};
const data = new SkeletonData(definition);

class TypedEventsScene extends Scene {
  private animator!: AnimationController<TrainingParameters, TrainingAction, TrainingEvent>;
  private attackPlayback: AnimationPlayback | null = null;

  override init(): void {
    const rig = new Skeleton(data, { clock: 'fixed' }).setPosition(384, 220);
    const body = new Graphics();
    const arm = new Graphics();
    const hitWindow = new Graphics();
    const status = new Text('Tap or press Space to attack', { fontSize: 30 });

    body.fillColor = new Color(88, 158, 180);
    body.drawRectangle(-18, -45, 36, 90);
    arm.fillColor = new Color(230, 215, 164);
    arm.drawRectangle(0, -6, 90, 12);
    hitWindow.fillColor = new Color(248, 110, 82);
    hitWindow.drawRectangle(-12, -12, 24, 24);
    hitWindow.visible = false;
    rig.attach('body', body);
    rig.attach('arm', arm);
    rig.attach('hand', hitWindow);
    this.root.addChild(rig);
    this.ui.addChild(status.setPosition(24, 24));
    this.ui.addChild(new Text('Tap / Space: attack    Esc: cancel', { fontSize: 26 }).setPosition(24, 346));
    this.ui.addChild(new Text('W: walk    I: idle    P: pause', { fontSize: 26 }).setPosition(24, 386));

    this.animator = rig.animate<TrainingParameters, TrainingAction, TrainingEvent>({
      clock: 'fixed',
      parameters: { speed: 1 },
      states: {
        idle: data.animation('idle'),
        walk: { clip: data.animation('walk'), speed: p => p.speed },
        attack: { clip: data.animation('attack'), next: 'idle', priority: 1 },
      },
      initial: 'idle',
      fade: 0.075,
    });
    // #region guide:typed-events-detail
    this.animator.onEvent.add((event, state) => {
      if (event.name === 'hit-open' && state === 'attack' && this.animator.state() === state) {
        if (event.data.attackId !== 'practice') {
          return;
        }

        hitWindow.visible = true;
        status.text = `Window ${event.data.window}: damage scale ${event.data.damageScale}`;
      } else if (event.name === 'hit-close') {
        hitWindow.visible = false;
        status.text = 'Hit window closed';
      } else if (event.name === 'footstep') {
        status.text = `Footstep: ${event.data.foot}`;
      } else if (event.name === 'recover') {
        status.text = event.data === undefined ? 'Ready' : `Recovered: ${event.data.attackId}`;
      }
    });
    // #endregion guide:typed-events-detail
    this.animator.onStateExit.add(state => {
      // Cancellation suppresses later markers, so exit also closes the window.
      if (state === 'attack') {
        hitWindow.visible = false;
        status.text = 'Hit window closed';
      }
    });

    const attack = () => {
      this.attackPlayback = this.animator.play('attack');
    };

    this.inputs.onStart(Keyboard.Space, attack);
    this.track(this.app.input.onPointerTap.subscribe(attack));
    this.inputs.onStart(Keyboard.Escape, () => {
      this.attackPlayback?.cancel();
    });
    this.inputs.onStart(Keyboard.W, () => {
      this.animator.play('walk');
    });
    this.inputs.onStart(Keyboard.I, () => {
      this.animator.play('idle');
    });
    this.inputs.onStart(
      Keyboard.P,
      () => {
        if (this.paused) {
          this.app.scenes.resume();
        } else {
          this.app.scenes.pause();
        }
      },
      { when: SceneAvailability.Always },
    );
  }
}

const app = new Application({
  scenes: { TypedEventsScene },
  canvas: { width: 768, height: 432, mount: document.body, tabIndex: 0 },
  clearColor: new Color(24, 31, 42),
});

await app.start(TypedEventsScene);
// #endregion guide:typed-events
