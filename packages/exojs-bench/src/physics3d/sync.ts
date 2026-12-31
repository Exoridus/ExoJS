import { PhysicsBinding3D } from '@codexo/exojs/physics/3d';
import { Node3D } from '@codexo/exojs/rendering/3d';

import type { Factory } from './contract';
import { native } from './exojs';

export const create: Factory = async (gravity, profile) => {
  const bindings: PhysicsBinding3D[] = [];
  const nodes: Node3D[] = [];
  const factory = native(body => {
    const node = new Node3D();
    nodes.push(node);
    bindings.push(new PhysicsBinding3D(body, node));
  });
  const world = await factory(gravity, profile);

  return {
    ...world,
    sync() {
      for (const binding of bindings) {
        binding.sync(0.5);
      }
    },
    syncError() {
      let peak = 0;

      for (const binding of bindings) {
        const { body, node } = binding;
        peak = Math.max(peak, Math.abs(node.position.x - 0.5 * (body.position.x + body.previousPosition.x)));
      }

      return peak;
    },
    destroy() {
      for (const binding of bindings) {
        binding.destroy();
      }

      for (const node of nodes) {
        node.destroy();
      }

      world.destroy();
    },
  };
};
