import { NetworkAuthority, type NetworkObject, type NetworkSchema, NetworkServer } from '@codexo/exojs/network';

import { authority, distance, mission, type Reef } from './game.ts';

export type Device = { kind: 'door'; isOpen: boolean } | { kind: 'breaker'; powered: boolean };
export const schema: NetworkSchema<Device, 'toggle'> = {
  version: 1,
  maxBytes: 32,
  capacity: 8,
  state: {
    encode: device => (device.kind === 'door' ? [0, device.isOpen] : [1, device.powered]),
    decode(data) {
      if (!Array.isArray(data) || data.length !== 2 || (data[0] !== 0 && data[0] !== 1) || typeof data[1] !== 'boolean') {
        throw new Error('Bad device');
      }

      return data[0] === 0 ? { kind: 'door', isOpen: data[1] } : { kind: 'breaker', powered: data[1] };
    },
  },
  action: {
    encode: intent => intent,
    decode(data) {
      if (data !== 'toggle') {
        throw new Error('Unknown action');
      }

      return data;
    },
  },
};

export const station = (epoch: number) => {
  let world: Reef = { divers: [], charge: 0, pairs: 0 };
  const objects = new NetworkAuthority<Device, 'toggle'>(schema, {
    epoch,
    decide(player, { state }: NetworkObject<Device>) {
      const pilot = world.divers.find(p => p.id === player);

      if (!pilot || distance(pilot.position, [500, 250]) > 320) {
        return;
      }

      if (state.kind === 'door') {
        const power = objects.get(breaker)?.state;

        if (power?.kind === 'breaker' && power.powered) {
          return { kind: 'door', isOpen: !state.isOpen };
        }
      } else {
        const gate = objects.get(door)?.state;

        if (gate?.kind === 'door' && !gate.isOpen) {
          return { kind: 'breaker', powered: !state.powered };
        }
      }

      return;
    },
  });
  const door = objects.spawn({ kind: 'door', isOpen: false });
  const breaker = objects.spawn({ kind: 'breaker', powered: true });
  const server = new NetworkServer(mission, { replication: objects });

  return {
    server,
    advance(ms: number) {
      server.advance(ms, (tick, players) => {
        world = authority(world, tick, players);

        return world;
      });
    },
  };
};
