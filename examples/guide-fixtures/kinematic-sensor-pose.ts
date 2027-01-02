// #region guide:kinematic-sensor-pose
import { Application, Color, Scene, SceneAvailability, SystemOrder } from '@codexo/exojs';
import { Keyboard } from '@codexo/exojs/input';
import { BoxShape, CircleShape, PhysicsBody, PhysicsBodyComponent, PhysicsWorld } from '@codexo/exojs/physics/2d';
import { Container, Graphics, Text } from '@codexo/exojs/rendering';
import { Skeleton, SkeletonData } from '@codexo/exojs/skeleton';

const rigData = new SkeletonData({
  bones: [{ name: 'arm', length: 100 }],
  animations: {
    scan: {
      duration: 2,
      loop: true,
      tracks: {
        'arm/rotation': [
          [0, -40],
          [1, 40, 'sineInOut'],
          [2, -40, 'sineInOut'],
        ],
      },
    },
  },
});

class SensorPoseScene extends Scene {
  override init(): void {
    const world = this.systems.add(
      new PhysicsWorld({
        interpolation: true,
      }),
      { order: SystemOrder.Physics },
    );
    const actor = new Container();
    const arm = new Graphics();
    const mount = new Graphics();
    const target = new Graphics();
    const sensorNode = new Container();
    const sensorOutline = new Graphics();
    const contactFill = new Graphics();
    const status = new Text('Sensor clear', { fontSize: 30 });

    arm.fillColor = new Color(232, 217, 176);
    arm.drawRectangle(0, -4, 100, 8);
    mount.fillColor = new Color(220, 225, 231);
    mount.drawCircle(0, 0, 14);
    target.fillColor = new Color(83, 153, 199);
    target.drawCircle(0, 0, 28);
    sensorOutline.lineColor = new Color(247, 185, 84);
    sensorOutline.lineWidth = 2;
    sensorOutline.drawRectangle(-50, -6, 100, 12);
    contactFill.fillColor = new Color(245, 85, 75, 0.45);
    contactFill.drawRectangle(-50, -6, 100, 12);
    contactFill.visible = false;
    sensorNode.addChild(contactFill, sensorOutline);

    // #region guide:kinematic-sensor-pose-detail
    const rig = new Skeleton(rigData, { clock: 'fixed' });
    rig.attach('arm', arm);
    const socket = rig.attach('arm', sensorNode, { x: 50, inheritScale: false });
    actor.addChild(rig, mount);
    this.root.addChild(target, actor);
    rig.animate({ states: { scan: rigData.animation('scan') } });
    // #endregion guide:kinematic-sensor-pose-detail

    const actorBody = world.add(
      new PhysicsBody({
        type: 'kinematic',
        position: { x: 180, y: 240 },
        colliders: [{ shape: new CircleShape(14), filter: { category: 4, mask: 0 } }],
      }),
    );
    actorBody.linearVelocityX = 60;
    world.bind(actorBody, actor);
    world.attach(target, {
      type: 'static',
      position: { x: 440, y: 220 },
      shape: new CircleShape(28),
      filter: { category: 2, mask: 1 },
    });
    socket.addComponent(
      new PhysicsBodyComponent({
        authority: 'node',
        type: 'kinematic',
        colliders: [{ shape: new BoxShape(100, 12), isSensor: true, filter: { category: 1, mask: 2 } }],
      }),
    );

    this.systems.add(
      {
        fixedUpdate(): void {
          if (actorBody.x >= 520) {
            actorBody.linearVelocityX = -60;
          } else if (actorBody.x <= 180) {
            actorBody.linearVelocityX = 60;
          }
        },
      },
      { before: [world] },
    );

    world.onSensorEnter.add(() => {
      contactFill.visible = true;
      status.text = 'Sensor touching target';
    });
    world.onSensorExit.add(() => {
      contactFill.visible = false;
      status.text = 'Sensor clear';
    });
    let mirrored = false;

    const mirror = () => {
      mirrored = !mirrored;
      rig.setScale(mirrored ? -1 : 1, 1);
    };

    this.inputs.onStart(Keyboard.M, mirror);
    this.track(this.app.input.onPointerTap.subscribe(mirror));
    this.inputs.onStart(Keyboard.T, () => {
      actorBody.setTransform({ x: 180, y: 240 });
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
    this.ui.addChild(status.setPosition(24, 24));
    this.ui.addChild(new Text('Amber outline: sensor. Red fill: contact.', { fontSize: 26 }).setPosition(24, 68));
    this.ui.addChild(new Text('Tap / M: mirror    T: reset    P: pause', { fontSize: 26 }).setPosition(24, 400));
  }
}

const app = new Application({
  scenes: { SensorPoseScene },
  canvas: { width: 800, height: 450, mount: document.body, tabIndex: 0 },
  clearColor: new Color(24, 31, 42),
});

await app.start(SensorPoseScene);
// #endregion guide:kinematic-sensor-pose
