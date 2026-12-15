import { detachedNodeDirtyIndex, DirtyChannel, NodeDirtyIndex } from '#core/nodeDirtyIndex';
import { SceneNode } from '#core/SceneNode';
import { Container } from '#rendering/Container';

const forceGc = async (): Promise<void> => {
  const gc = (globalThis as { gc?: () => void }).gc;

  if (gc === undefined) {
    throw new Error('The node retention tests require --expose-gc.');
  }

  for (let attempt = 0; attempt < 3; attempt++) {
    await new Promise(resolve => setTimeout(resolve, 0));
    gc();
  }
};

const destroyAfterMoves = (): WeakRef<Container> => {
  const node = new Container();

  for (let generation = 0; generation < 7; generation++) {
    detachedNodeDirtyIndex.mark(node, DirtyChannel.Transform);
    detachedNodeDirtyIndex.advance();
  }

  detachedNodeDirtyIndex.mark(node, DirtyChannel.Content);
  const reference = new WeakRef(node);
  node.destroy();

  return reference;
};

const releaseAfterMoves = (index: NodeDirtyIndex): WeakRef<SceneNode> => {
  const node = new SceneNode();

  index.mark(node, DirtyChannel.Content);
  index.advance();
  index.mark(node, DirtyChannel.Transform);
  index.advance();
  index.mark(node, DirtyChannel.Tint);
  const reference = new WeakRef(node);
  index.release(node);
  node.destroy();

  return reference;
};

describe('dirty-index migration lifetime', () => {
  afterEach(() => {
    detachedNodeDirtyIndex.reset();
  });

  test('destroying a repeatedly moved node releases every generation without another frame', async () => {
    const reference = destroyAfterMoves();

    await forceGc();

    expect(reference.deref()).toBeUndefined();
  });

  test('releasing a migrating node lets it collect while its index stays alive', async () => {
    const index = new NodeDirtyIndex();
    const reference = releaseAfterMoves(index);

    await forceGc();

    expect(reference.deref()).toBeUndefined();
    expect(index.sequence).toBe(3);
    expect(index.hasMarksSince(0, DirtyChannel.Content | DirtyChannel.Transform | DirtyChannel.Tint)).toBe(false);
  });

  test('migration preserves unread channel history for independent consumers', () => {
    const index = new NodeDirtyIndex();
    const node = new SceneNode();
    const neighbour = new SceneNode();
    const oldest = index.sequence;
    index.mark(node, DirtyChannel.Content);
    const afterContent = index.sequence;
    index.advance();
    index.mark(neighbour, DirtyChannel.Transform);
    index.mark(node, DirtyChannel.Tint);
    const afterTint = index.sequence;
    index.advance();
    index.mark(node, DirtyChannel.Transform);
    const allChannels = DirtyChannel.Content | DirtyChannel.Tint | DirtyChannel.Transform;

    const read = (sequence: number): Array<[SceneNode, number]> => {
      const observed: Array<[SceneNode, number]> = [];

      expect(
        index.readSince(sequence, allChannels, (changed, channels) => {
          observed.push([changed, channels]);

          return true;
        }),
      ).toBe(true);

      return observed;
    };

    expect(read(oldest)).toEqual([
      [neighbour, DirtyChannel.Transform],
      [node, allChannels],
    ]);
    expect(read(afterContent)).toEqual([
      [neighbour, DirtyChannel.Transform],
      [node, DirtyChannel.Tint | DirtyChannel.Transform],
    ]);
    expect(read(afterTint)).toEqual([[node, DirtyChannel.Transform]]);

    index.release(node);

    expect(read(oldest)).toEqual([[neighbour, DirtyChannel.Transform]]);
    index.release(neighbour);
    node.destroy();
    neighbour.destroy();
  });
});
