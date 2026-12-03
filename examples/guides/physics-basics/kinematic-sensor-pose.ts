// #region guide:kinematic-sensor-pose
import { Application, Color, Container, Graphics, Keyboard, Scene, SceneAvailability, SystemOrder, Text } from '@codexo/exojs';
import { BoxShape, CircleShape, KinematicSensorBinding, PhysicsBody, PhysicsWorld } from '@codexo/exojs/physics';
import { Skeleton, SkeletonData } from '@codexo/exojs/skeleton';

const rigData = new SkeletonData({
  bones: [
    { name: 'arm', length: 100 },
    { name: 'tip', parent: 'arm', x: 100 },
  ],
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
        fixedDelta: this.app.fixedTimeStep,
        interpolation: true,
        frameAlphaSource: () => this.app.frameAlpha,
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
    const previousTip = new Graphics();
    const status = new Text('Sensor clear', { fontSize: 20 });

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
    previousTip.fillColor = new Color(160, 171, 185);
    previousTip.drawCircle(0, 0, 4);
    sensorNode.addChild(contactFill, sensorOutline);

    const rig = new Skeleton(rigData, { clock: 'fixed' });
    const hand = rig.attach('arm', arm);
    const tip = rig.attach('tip');
    actor.addChild(rig, mount);
    this.root.addChild(target, actor, sensorNode, previousTip);
    rig.animate({ states: { scan: rigData.animation('scan') } });

    // The world owns these bodies; the scene owns the visible nodes. Keep the
    // sensor's body-bound node separate from the mirrored skeletal attachment.
    const actorBody = world.add(
      new PhysicsBody({
        type: 'kinematic',
        position: { x: 180, y: 240 },
        colliders: [{ shape: new CircleShape(14), filter: { category: 4, mask: 0 } }],
      }),
    );
    actorBody.linearVelocityX = 60;
    const actorPresentation = world.bind(actorBody, actor);
    world.attach(target, {
      type: 'static',
      position: { x: 440, y: 220 },
      shape: new CircleShape(28),
      filter: { category: 2, mask: 1 },
    });
    const sensorBody = world.add(
      new PhysicsBody({
        type: 'kinematic',
        colliders: [{ shape: new BoxShape(100, 12), isSensor: true, filter: { category: 1, mask: 2 } }],
      }),
    );
    const sensorPresentation = world.bind(sensorBody, sensorNode);
    const pose = this.track(
      new KinematicSensorBinding({
        body: sensorBody,
        source: {
          sample(start, end) {
            start.set(0, 0).transform(hand.getWorldTransform());
            end.set(0, 0).transform(tip.getWorldTransform());
          },
        },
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

          // Fixed-clock animation has already finalized the bones and sockets.
          // Restore the actor's simulation transform before reading its children.
          actorPresentation.sync();
          pose.sync({ advanceHistory: true });
        },
      },
      { before: [world] },
    );
    this.systems.add(
      {
        fixedUpdate(): void {
          // Physics has moved the actor. Refresh this same step without advancing
          // the previous endpoints that an explicit sweep query would need.
          actorPresentation.sync();
          pose.sync({ advanceHistory: false });
          sensorPresentation.sync();
          previousTip.setPosition(pose.previousEnd.x, pose.previousEnd.y);
        },
      },
      { after: [world] },
    );

    const resync = (): void => {
      actorPresentation.sync();
      pose.sync({ advanceHistory: false });
      pose.resetHistory();
      sensorPresentation.sync();
      previousTip.setPosition(pose.previousEnd.x, pose.previousEnd.y);
    };

    resync();
    world.onSensorEnter.add(() => {
      contactFill.visible = true;
      status.text = 'Sensor touching target';
    });
    world.onSensorExit.add(() => {
      contactFill.visible = false;
      status.text = 'Sensor clear';
    });
    let mirrored = false;
    this.inputs.onStart(Keyboard.M, () => {
      mirrored = !mirrored;
      rig.setScale(mirrored ? -1 : 1, 1);
      resync();
    });
    this.inputs.onStart(Keyboard.T, () => {
      actorBody.setTransform({ x: 180, y: 240 });
      resync();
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
    this.ui.addChild(new Text('Amber outline: sensor. Red fill: contact. Grey dot: previous tip.', { fontSize: 16 }).setPosition(24, 58));
    this.ui.addChild(new Text('Click canvas: M = mirror, T = teleport, P = pause', { fontSize: 16 }).setPosition(24, 400));
  }
}

const app = new Application({
  scenes: { SensorPoseScene },
  canvas: { width: 800, height: 450, mount: document.body, tabIndex: 0 },
  clearColor: new Color(24, 31, 42),
});

await app.start(SensorPoseScene);
// #endregion guide:kinematic-sensor-pose
