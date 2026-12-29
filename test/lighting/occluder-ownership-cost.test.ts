import { ForwardLighting, OccluderComponent, type OccluderSource } from '@codexo/exojs/lighting/2d';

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

const source = (): OccluderSource => ({ collect: (): void => {} });

describe('occluder registration order and ownership edges', () => {
  test('keeps registration order across interleaved release and re-registration', () => {
    const lighting = new ForwardLighting();
    const [a, b, c, d, e] = [source(), source(), source(), source(), source()];

    for (const entry of [a, b, c, d]) {
      lighting.occludeFrom(entry);
    }

    lighting.stopOccluding(b);
    lighting.occludeFrom(e);
    lighting.occludeFrom(b);
    lighting.occludeFrom(e);
    lighting.stopOccluding(a);

    expect(lighting.occluders).toEqual([c, d, e, b]);
    lighting.destroy();
  });

  test('releasing thousands of component sources leaves no stale entry', () => {
    const lighting = new ForwardLighting();
    const components = Array.from({ length: 4096 }, () => new Container().addComponent(new OccluderComponent(source())));

    for (const component of components) {
      lighting._adoptOccluder(component);
    }

    const kept = components[2048]!;

    for (const component of components) {
      if (component !== kept) {
        lighting._releaseOccluder(component);
      }
    }

    expect(lighting.occluders).toEqual([kept.source]);
    lighting.destroy();

    for (const component of components) {
      component.node.destroy();
    }
  });

  test('clearOccluders while components are active tolerates their later release and re-adoption', () => {
    const lighting = new ForwardLighting();
    const component = new Container().addComponent(new OccluderComponent(source()));
    lighting._adoptOccluder(component);

    lighting.clearOccluders();
    expect(() => lighting._releaseOccluder(component)).not.toThrow();
    expect(lighting.occluders).toEqual([]);

    lighting._adoptOccluder(component);
    expect(lighting.occluders).toEqual([component.source]);
    lighting.destroy();
    component.node.destroy();
  });

  test("a component moving away from a system keeps that system's explicit claim", () => {
    const first = new ForwardLighting();
    const second = new ForwardLighting();
    const shared = source();
    const component = new Container().addComponent(new OccluderComponent(shared));
    first.occludeFrom(shared);
    first._adoptOccluder(component);

    first._releaseOccluder(component);
    second._adoptOccluder(component);

    expect(first.occluders).toEqual([shared]);
    expect(second.occluders).toEqual([shared]);
    expect(first.stopOccluding(shared)).toBe(true);
    expect(first.occluders).toEqual([]);
    expect(second.occluders).toEqual([shared]);
    first.destroy();
    second.destroy();
    component.node.destroy();
  });

  test('explicit registrations on different systems are independent', () => {
    const first = new ForwardLighting();
    const second = new ForwardLighting();
    const shared = source();
    first.occludeFrom(shared);
    second.occludeFrom(shared);

    expect(first.stopOccluding(shared)).toBe(true);
    expect(first.occluders).toEqual([]);
    expect(second.occluders).toEqual([shared]);
    expect(first.stopOccluding(shared)).toBe(false);
    first.destroy();
    second.destroy();
  });
});
