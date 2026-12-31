import { type Application, type SceneNode } from '@codexo/exojs';
import { AudioBus, AudioZone, type Sound, type Spatializable, type Voice } from '@codexo/exojs/audio';
import { Rectangle } from '@codexo/exojs/math';

// #region guide:position-listener
export const positionListener = (application: Application, player: SceneNode) => {
  // Static listener. audio doesn't move
  application.audio.listener.position.set(400, 300);

  // Dynamic listener. audio follows a scene node
  application.audio.listener.target = player;

  // Dynamic listener. audio follows a plain object (useful with views)
  const camera = { x: 0, y: 0 };
  application.audio.listener.target = camera;
};
// #endregion guide:position-listener

// #region guide:play-pickup
export const playPickup = (application: Application, pickup: Sound) => {
  const voice = application.audio.play(pickup, { position: { x: 320, y: 180 } });

  return voice;
};
// #endregion guide:play-pickup

// #region guide:move-source
export const moveSource = (voice: Voice & Spatializable, item: { x: number; y: number }, enemy: SceneNode) => {
  // Move the live source each frame...
  voice.position = { x: item.x, y: item.y };

  // ...or have it track a scene node automatically.
  voice.follow(enemy); // reads the node's global position every frame
  voice.follow(null); // stop tracking, fall back to voice.position
};
// #endregion guide:move-source

// #region guide:set-attenuation
export const setAttenuation = (voice: Voice & Spatializable) => {
  voice.distanceModel = 'inverse';
  voice.refDistance = 80;
  voice.rolloffFactor = 2;
};
// #endregion guide:set-attenuation

// #region guide:enable-hrtf
export const enableHrtf = (application: Application) => {
  application.audio.spatial.panningModel = 'HRTF';
};
// #endregion guide:enable-hrtf

// #region guide:follow-footsteps
export const followFootsteps = (application: Application, footsteps: Sound, npc: SceneNode) => {
  const voice = application.audio.play(footsteps, {
    position: { x: npc.x, y: npc.y },
    panningModel: 'HRTF',
  });

  return voice;
};
// #endregion guide:follow-footsteps

// #region guide:reset-panning
export const resetPanning = (voice: Voice & Spatializable) => {
  voice.panningModel = null;
};
// #endregion guide:reset-panning

// #region guide:aim-alarm
export const aimAlarm = (application: Application, alarmLoop: Sound, turret: SceneNode) => {
  const alarm = application.audio.play(alarmLoop, {
    loop: true,
    position: { x: turret.x, y: turret.y },
    orientation: turret.rotation,
    coneInnerAngle: 30,
    coneOuterAngle: 90,
    coneOuterGain: 0.1,
  });

  return alarm;
};
// #endregion guide:aim-alarm

// #region guide:enable-doppler
export const enableDoppler = (application: Application) => {
  application.audio.spatial.dopplerFactor = 1;
};
// #endregion guide:enable-doppler

// #region guide:set-velocity
export const setVelocity = (voice: Voice & Spatializable) => {
  voice.velocity = { x: 120, y: 0 };
};
// #endregion guide:set-velocity

// #region guide:follow-car
export const followCar = (voice: Voice & Spatializable, car: SceneNode) => {
  voice.follow(car); // no explicit velocity. derived from car's frame-to-frame position
};
// #endregion guide:follow-car

// #region guide:play-waterfall
export const playWaterfall = (application: Application, waterfall: Sound) => {
  const voice = application.audio.play(waterfall, {
    loop: true,
    position: { x: 600, y: 200 },
    distanceModel: 'inverse',
    refDistance: 300,
  });

  return voice;
};
// #endregion guide:play-waterfall

// #region guide:set-elevation
export const setElevation = (application: Application, bell: Sound) => {
  application.audio.listener.elevation = 0;

  // Two equivalent ways to put a source 200 units up.
  const voice = application.audio.play(bell, { position: { x: 400, y: 300 }, elevation: 200 });

  voice.position = { x: 400, y: 300, z: 200 };
};
// #endregion guide:set-elevation

// #region guide:muffle-source
export const muffleSource = (voice: Voice & Spatializable, wallsBetweenSourceAndListener: number) => {
  voice.occlusion = Math.min(wallsBetweenSourceAndListener * 0.5, 1);
};
// #endregion guide:muffle-source

// #region guide:send-reverb
export const sendReverb = (voice: Voice, myConvolver: import('@codexo/exojs/audio').AudioEffect) => {
  const reverb = new AudioBus('reverb');

  reverb.addEffect(myConvolver);

  const send = voice.addSend(reverb, 0.4); // 40 % of the voice also reaches the reverb

  send.level = 0.8; // ramped, not stepped
};
// #endregion guide:send-reverb

// #region guide:create-cave
export const createCave = (application: Application, myConvolver: import('@codexo/exojs/audio').AudioEffect) => {
  const caveBus = new AudioBus('cave-reverb');

  caveBus.addEffect(myConvolver);

  application.audio.zones.add(
    new AudioZone({
      shape: new Rectangle(0, 0, 800, 600),
      bus: caveBus,
      send: 0.6,
      falloff: 120,
    }),
  );

  return caveBus;
};
// #endregion guide:create-cave
