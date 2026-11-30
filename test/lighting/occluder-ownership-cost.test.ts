import { ForwardLighting, OccluderComponent, type OccluderSource } from '@codexo/exojs/lighting';

import { Container } from '#rendering/Container';

describe('occluder ownership release cost', () => {
  test.each(['component', 'explicit'] as const)('%s release does not scan unrelated component owners', kind => {
    const lighting = new ForwardLighting();
    const components: OccluderComponent[] = [];

    for (let i = 0; i < 128; i++) {
      const source = { collect: (): void => {} };
      const component = new Container().addComponent(new OccluderComponent(source));

      components.push(component);
      lighting._adoptOccluder(component);

      if (kind === 'explicit') {
        lighting.occludeFrom(source);
      }
    }

    // Count ownership visits, independently of the ordered source array's removal cost.
    const owners = (lighting as unknown as { _occluderComponents: Map<OccluderComponent, OccluderSource> })._occluderComponents;
    const values = owners.values.bind(owners);
    let visits = 0;
    const iteratorSpy = vi.spyOn(owners, 'values').mockImplementation(() => {
      const iterator = values();
      const next = iterator.next.bind(iterator);

      iterator.next = () => {
        const result = next();

        if (!result.done) {
          visits++;
        }

        return result;
      };

      return iterator;
    });

    try {
      for (const component of components) {
        if (kind === 'component') {
          lighting._releaseOccluder(component);
        } else {
          expect(lighting.stopOccluding(component.source)).toBe(true);
        }
      }

      expect(lighting.occluders).toHaveLength(kind === 'component' ? 0 : components.length);
      expect(visits).toBeLessThanOrEqual(components.length);
    } finally {
      iteratorSpy.mockRestore();
      lighting.destroy();

      for (const component of components) {
        component.node.destroy();
      }
    }
  });
});
