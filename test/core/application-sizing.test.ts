/**
 * `ApplicationSizing` on its own: the three geometry axes and the commit
 * predicate, without a backend to push them into.
 */
import { ApplicationSizing, type ApplicationSizingHooks } from '#core/application/ApplicationSizing';
import { logger } from '#core/Logger';
import { CanvasSizing, type CanvasSizingContext, type CanvasSizingMetrics } from '#core/sizing/CanvasSizing';
import type { PlatformAdapter } from '#platform/PlatformAdapter';

class RecordingSizing extends CanvasSizing {
  public context: CanvasSizingContext | null = null;
  public detachCount = 0;

  public override attach(context: CanvasSizingContext): void {
    this.context = context;
  }

  public override detach(): void {
    this.detachCount++;
  }

  /** Commit `metrics` the way a live policy would - through the context it was attached with. */
  public commit(metrics: CanvasSizingMetrics): void {
    this.context?.apply(metrics);
  }
}

/** A policy that is neither absent nor manual: it decides about the display itself. */
class FixedResolutionCanvasSizingStub extends CanvasSizing {
  public override attach(): void {}
}

const fullMetrics = (size: number): CanvasSizingMetrics => ({
  cssWidth: size,
  cssHeight: size,
  logicalWidth: size,
  logicalHeight: size,
  renderWidth: size,
  renderHeight: size,
});

interface Fixture {
  readonly sizing: ApplicationSizing;
  readonly element: HTMLCanvasElement;
  readonly commits: Array<[number, number]>;
  readonly ratioChanges: { count: number };
}

const createSizing = (options: { pixelRatio?: number | undefined; hasPolicy?: boolean } = {}): Fixture => {
  const element = document.createElement('canvas');
  const commits: Array<[number, number]> = [];
  const ratioChanges = { count: 0 };
  const hooks: ApplicationSizingHooks = {
    onCommit: (width, height) => {
      commits.push([width, height]);
    },
    onPixelRatioChange: () => {
      ratioChanges.count++;
    },
  };

  const sizing = new ApplicationSizing(element, element, {
    baseWidth: 800,
    baseHeight: 600,
    // Present but undefined asks for the auto ratio.
    pixelRatio: 'pixelRatio' in options ? options.pixelRatio : 1,
    hasPolicy: options.hasPolicy ?? false,
    hooks,
  });

  return { sizing, element, commits, ratioChanges };
};

/** Let an automatic change finish settling. */
const settle = (): void => {
  vi.advanceTimersByTime(250);
};

describe('ApplicationSizing', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  test('construction sizes the surface without reporting a commit', () => {
    const { sizing, element, commits } = createSizing();

    expect(element.width).toBe(800);
    expect(element.height).toBe(600);
    expect(sizing.width).toBe(800);
    expect(sizing.height).toBe(600);
    // Nothing is listening yet - the render target the sink resizes does not exist
    // at construction time.
    expect(commits).toEqual([]);
  });

  test('with no policy the canvas owns its CSS box; with one it does not', () => {
    expect(createSizing({ hasPolicy: false }).element.style.width).toBe('800px');
    expect(createSizing({ hasPolicy: true }).element.style.width).toBe('');
  });

  test('the backing store is the render resolution times the pixel ratio', () => {
    const { element } = createSizing({ pixelRatio: 2 });

    expect(element.width).toBe(1600);
    expect(element.height).toBe(1200);
  });

  test('a policy commit moves all three axes and is reported once', () => {
    const { sizing, element, commits } = createSizing({ hasPolicy: true });
    const policy = new RecordingSizing();

    sizing.policy = policy;
    commits.length = 0;

    policy.commit({ cssWidth: 400, cssHeight: 300, logicalWidth: 200, logicalHeight: 150, renderWidth: 400, renderHeight: 300 });
    settle();

    expect(sizing.width).toBe(200);
    expect(sizing.height).toBe(150);
    expect(element.width).toBe(400);
    expect(element.style.width).toBe('400px');
    expect(commits).toEqual([[200, 150]]);
  });

  test('a commit that changes nothing is not reported again', () => {
    const { sizing, commits } = createSizing({ hasPolicy: true });
    const policy = new RecordingSizing();

    sizing.policy = policy;
    policy.commit(fullMetrics(500));
    settle();
    commits.length = 0;

    policy.commit(fullMetrics(500));
    settle();

    expect(commits).toEqual([]);
  });

  test('a collapsed host is ignored outright rather than committed as a zero geometry', () => {
    const { sizing, commits } = createSizing({ hasPolicy: true });
    const policy = new RecordingSizing();

    sizing.policy = policy;
    policy.commit(fullMetrics(500));
    settle();
    commits.length = 0;

    policy.commit({ cssWidth: 0, cssHeight: 0, logicalWidth: 0, logicalHeight: 0, renderWidth: 0, renderHeight: 0 });
    settle();

    expect(sizing.width).toBe(500);
    expect(commits).toEqual([]);
  });

  test('a collapsed display box alone is enough to refuse the whole commit', () => {
    const { sizing, commits } = createSizing({ hasPolicy: true });
    const policy = new RecordingSizing();

    sizing.policy = policy;
    policy.commit(fullMetrics(500));
    commits.length = 0;

    policy.commit({ cssWidth: 0, cssHeight: 0, logicalWidth: 500, logicalHeight: 500, renderWidth: 500, renderHeight: 500 });

    expect(commits).toEqual([]);
  });

  test('swapping policies detaches the outgoing one and clears the box it wrote', () => {
    const { sizing, element } = createSizing({ hasPolicy: true });
    const first = new RecordingSizing();
    const second = new RecordingSizing();

    sizing.policy = first;
    first.commit(fullMetrics(500));

    expect(element.style.width).toBe('500px');

    sizing.policy = second;

    expect(first.detachCount).toBe(1);
    expect(element.style.width).toBe('');
    expect(sizing.policy).toBe(second);
  });

  test('attaching the first policy over the base commit reports nothing when nothing moved', () => {
    const { sizing, element, commits } = createSizing({ hasPolicy: false });

    sizing.attachPolicy(null);

    expect(commits).toEqual([]);
    expect(element.style.width).toBe('800px');
  });

  test('attaching a real first policy reports only what that policy commits', () => {
    const { sizing, commits } = createSizing({ hasPolicy: true });
    const policy = new RecordingSizing();

    sizing.attachPolicy(policy);

    expect(commits).toEqual([]);

    policy.commit(fullMetrics(500));
    settle();

    expect(commits).toEqual([[500, 500]]);
  });

  test('re-assigning the active policy detaches and re-attaches it, so it re-reads its host', () => {
    const { sizing } = createSizing({ hasPolicy: true });
    const policy = new RecordingSizing();

    sizing.policy = policy;
    sizing.policy = policy;

    expect(policy.detachCount).toBe(1);
  });

  test('rebase moves the base resolution and re-derives from it', () => {
    const { sizing, element, commits } = createSizing();

    commits.length = 0;
    sizing.rebase(1024, 768);

    expect(sizing.baseWidth).toBe(1024);
    expect(sizing.width).toBe(1024);
    expect(element.width).toBe(1024);
    expect(commits).toEqual([[1024, 768]]);
  });

  test('backing-store coordinates scale into the logical view', () => {
    const { sizing } = createSizing({ pixelRatio: 2 });

    expect(sizing.toLogical(1600, 1200)).toEqual({ x: 800, y: 600 });
    expect(sizing.toLogical(800, 600)).toEqual({ x: 400, y: 300 });
  });

  test('teardown gives up the observation and keeps the geometry on screen', () => {
    const { sizing, element } = createSizing({ hasPolicy: true });
    const policy = new RecordingSizing();

    sizing.policy = policy;
    policy.commit(fullMetrics(500));
    settle();

    sizing.detachPolicy();

    expect(policy.detachCount).toBe(1);
    expect(sizing.policy).toBeNull();
    expect(element.style.width).toBe('500px');
    expect(element.width).toBe(500);
  });
});

describe('ApplicationSizing settlement of automatic changes', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  /** A policy attached over a 500x500 initial commit, with the record of commits cleared. */
  const attached = (options: { pixelRatio?: number | undefined } = {}): Fixture & { policy: RecordingSizing } => {
    const fixture = createSizing({ hasPolicy: true, ...options });
    const policy = new RecordingSizing();

    policy.attach = (context: CanvasSizingContext): void => {
      policy.context = context;
      context.apply(fullMetrics(500));
    };

    fixture.sizing.attachPolicy(policy);
    fixture.commits.length = 0;

    return { ...fixture, policy };
  };

  test('a commit made while the policy attaches takes effect at once', () => {
    const { element, sizing } = attached();

    expect(element.width).toBe(500);
    expect(sizing.width).toBe(500);
  });

  test('the first automatic change moves the CSS box at once and the backing store after 100 ms', () => {
    const { element, sizing, commits, policy } = attached();

    policy.commit(fullMetrics(600));

    expect(element.style.width).toBe('600px');
    expect(element.width).toBe(500);
    expect(sizing.width).toBe(500);

    vi.advanceTimersByTime(99);
    expect(element.width).toBe(500);

    vi.advanceTimersByTime(1);
    expect(element.width).toBe(600);
    expect(sizing.width).toBe(600);
    expect(commits).toEqual([[600, 600]]);
  });

  test('every further change restarts a quiet period 50 ms longer, up to 250 ms, and only the latest target commits', () => {
    const { element, commits, policy } = attached();

    policy.commit(fullMetrics(510)); // quiet 100
    vi.advanceTimersByTime(90);
    policy.commit(fullMetrics(520)); // quiet 150
    vi.advanceTimersByTime(140);
    policy.commit(fullMetrics(530)); // quiet 200
    vi.advanceTimersByTime(190);
    policy.commit(fullMetrics(540)); // quiet 250
    vi.advanceTimersByTime(240);
    policy.commit(fullMetrics(550)); // still 250

    expect(element.width).toBe(500);

    vi.advanceTimersByTime(249);
    expect(element.width).toBe(500);

    vi.advanceTimersByTime(1);
    expect(element.width).toBe(550);
    expect(commits).toEqual([[550, 550]]);
  });

  test('the quiet period starts over at 100 ms after a commit', () => {
    const { element, policy } = attached();

    policy.commit(fullMetrics(510));
    vi.advanceTimersByTime(50);
    policy.commit(fullMetrics(520));
    vi.advanceTimersByTime(150);
    expect(element.width).toBe(520);

    policy.commit(fullMetrics(530));
    vi.advanceTimersByTime(100);
    expect(element.width).toBe(530);
  });

  test('a repeated identical target neither restarts nor lengthens the quiet period', () => {
    const { element, policy } = attached();

    policy.commit(fullMetrics(600));
    vi.advanceTimersByTime(60);
    policy.commit(fullMetrics(600));
    vi.advanceTimersByTime(40);

    expect(element.width).toBe(600);
  });

  test('a change reverted before it settled is dropped and nothing is reallocated', () => {
    const { element, commits, policy } = attached();

    policy.commit(fullMetrics(600));
    vi.advanceTimersByTime(50);
    policy.commit(fullMetrics(500));

    expect(element.style.width).toBe('500px');

    vi.advanceTimersByTime(500);
    expect(element.width).toBe(500);
    // The CSS box moved back, which is reported; the logical view never moved.
    expect(commits.every(([width]) => width === 500)).toBe(true);
  });

  test('a change of the CSS box alone commits at once', () => {
    const { element, commits, policy } = attached();

    policy.commit({ ...fullMetrics(500), cssWidth: 800, cssHeight: 800 });

    expect(element.style.width).toBe('800px');
    expect(commits).toEqual([[500, 500]]);
  });

  test('an explicit rebase while a change is settling commits at once and drops the pending one', () => {
    const { element, sizing, policy } = attached();

    policy.commit(fullMetrics(600));
    sizing.rebase(1024, 768);

    // The policy re-attaches and commits its initial geometry at once.
    expect(element.width).toBe(500);

    vi.advanceTimersByTime(500);
    expect(element.width).toBe(500);
  });

  test('replacing the policy or tearing down drops a change still settling', () => {
    const replaced = attached();

    replaced.policy.commit(fullMetrics(600));
    replaced.sizing.policy = null;
    vi.advanceTimersByTime(500);
    expect(replaced.element.width).toBe(800);

    const destroyed = attached();

    destroyed.policy.commit(fullMetrics(600));
    destroyed.sizing.detachPolicy();
    destroyed.sizing.destroy();
    vi.advanceTimersByTime(500);
    expect(destroyed.element.width).toBe(500);
    expect(destroyed.commits).toEqual([]);
  });

  test('the first geometry after a collapsed host commits at once', () => {
    const { element, policy } = attached();

    policy.commit({ cssWidth: 0, cssHeight: 0, logicalWidth: 0, logicalHeight: 0, renderWidth: 0, renderHeight: 0 });
    policy.commit(fullMetrics(600));

    expect(element.width).toBe(600);

    policy.commit(fullMetrics(700));
    expect(element.width).toBe(600);
  });

  test('a host with no layout when the policy attached takes its first real size at once', () => {
    const { sizing, element } = createSizing({ hasPolicy: true });
    const policy = new RecordingSizing();

    policy.attach = (context: CanvasSizingContext): void => {
      policy.context = context;
      context.apply(fullMetrics(0));
    };

    sizing.attachPolicy(policy);
    policy.commit(fullMetrics(600));

    expect(element.width).toBe(600);
  });

  test('a late ratio event and a stale policy cannot restart timers after disposal', () => {
    const { sizing, element, policy, ratioChanges } = attached({ pixelRatio: undefined });
    let notify!: (ratio: number) => void;
    sizing.watchPixelRatio({
      onPixelRatioChange: (listener: (ratio: number) => void) => {
        notify = listener;

        return () => undefined;
      },
    } as PlatformAdapter);
    sizing.destroy();
    sizing.detachPolicy();
    notify(1.75);
    policy.commit(fullMetrics(750));
    sizing.policy = new RecordingSizing();
    expect(sizing.policy).toBeNull();
    expect(ratioChanges.count).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
    expect(element.width).toBe(500);
  });

  test('a host pixel-ratio change is reported at once and reaches the backing store once it settles', () => {
    const { sizing, element, ratioChanges, policy } = attached({ pixelRatio: undefined });
    let notify: ((ratio: number) => void) | null = null;

    sizing.watchPixelRatio({
      onPixelRatioChange: (listener: (ratio: number) => void) => {
        notify = listener;

        return () => {};
      },
    } as unknown as PlatformAdapter);

    const before = sizing.pixelRatio;

    notify!(before === 2 ? 1 : 2);

    const after = sizing.pixelRatio;

    expect(ratioChanges.count).toBe(1);
    expect(policy.context!.pixelRatio).toBe(after);
    expect(element.width).toBe(500 * before);

    vi.advanceTimersByTime(100);
    expect(element.width).toBe(500 * after);
  });

  test('a pixel-ratio change while a change is settling commits that change at the new ratio', () => {
    const { sizing, element, policy } = attached({ pixelRatio: undefined });
    let notify: ((ratio: number) => void) | null = null;

    sizing.watchPixelRatio({
      onPixelRatioChange: (listener: (ratio: number) => void) => {
        notify = listener;

        return () => {};
      },
    } as unknown as PlatformAdapter);

    policy.commit(fullMetrics(600));
    vi.advanceTimersByTime(50);
    notify!(2);
    vi.advanceTimersByTime(250);

    expect(element.width).toBe(1200);
    expect(sizing.width).toBe(600);
  });

  test('a context from an earlier attach can no longer commit', () => {
    const { sizing, element, policy } = attached();
    const stale = policy.context!;

    sizing.policy = new RecordingSizing();
    stale.apply(fullMetrics(300));
    vi.advanceTimersByTime(500);

    expect(element.width).toBe(800);
  });

  test('display scale enlarges the backing store at most to the auto ratio ceiling', () => {
    const { element, policy } = attached({ pixelRatio: undefined });

    document.body.append(element);
    Object.defineProperty(element, 'offsetWidth', { configurable: true, value: 500 });
    Object.defineProperty(element, 'offsetHeight', { configurable: true, value: 500 });
    element.getBoundingClientRect = (): DOMRect => ({ width: 4000, height: 4000 }) as DOMRect;

    // jsdom reports a device pixel ratio of 1, so the ceiling of 2 allows twice the layout size.
    expect(policy.context!.measureDisplayScale()).toEqual({ x: 2, y: 2 });

    element.getBoundingClientRect = (): DOMRect => ({ width: 250, height: 250 }) as DOMRect;
    expect(policy.context!.measureDisplayScale()).toEqual({ x: 0.5, y: 0.5 });
    element.remove();
  });

  test('display scale is not compensated under an explicit pixel ratio', () => {
    const { policy } = attached({ pixelRatio: 2 });

    expect(policy.context!.measureDisplayScale()).toEqual({ x: 1, y: 1 });
  });
});

describe('ApplicationSizing development check for an uncompensated display', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    document.body.replaceChildren();
  });

  /** A canvas in the document that is shown at `scale` times the size it renders. */
  const shownScaled = (element: HTMLCanvasElement, scale: number): void => {
    document.body.append(element);
    Object.defineProperty(element, 'offsetWidth', { configurable: true, value: element.width });
    Object.defineProperty(element, 'offsetHeight', { configurable: true, value: element.height });
    Object.defineProperty(element, 'clientWidth', { configurable: true, value: element.width });
    Object.defineProperty(element, 'clientHeight', { configurable: true, value: element.height });
    element.getBoundingClientRect = (): DOMRect => ({ width: element.width * scale, height: element.height * scale }) as DOMRect;
  };

  const createAutoSizing = (policy: CanvasSizing | null): Fixture => {
    const element = document.createElement('canvas');
    const commits: Array<[number, number]> = [];
    const sizing = new ApplicationSizing(element, element, {
      baseWidth: 800,
      baseHeight: 600,
      pixelRatio: undefined,
      hasPolicy: policy !== null,
      hooks: { onCommit: () => {}, onPixelRatioChange: () => {} },
    });

    shownScaled(element, 0.5);
    sizing.attachPolicy(policy);

    return { sizing, element, commits, ratioChanges: { count: 0 } };
  };

  test('warns once when a canvas without a policy is persistently shown at another size', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    const { sizing } = createAutoSizing(null);

    vi.advanceTimersByTime(2000);
    expect(warn).not.toHaveBeenCalled();

    vi.advanceTimersByTime(2000);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]![0])).toMatch(/resamples every frame/);

    vi.advanceTimersByTime(20_000);
    expect(warn).toHaveBeenCalledTimes(1);
    sizing.destroy();
  });

  test('stays quiet for intended scaling, a fixed density and a policy that decides for itself', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    const pixelated = createAutoSizing(null);

    pixelated.element.style.imageRendering = 'pixelated';

    const fixed = createAutoSizing(new FixedResolutionCanvasSizingStub());
    const explicit = createSizing({ pixelRatio: 1 });

    shownScaled(explicit.element, 0.5);
    explicit.sizing.attachPolicy(null);

    vi.advanceTimersByTime(10_000);
    expect(warn).not.toHaveBeenCalled();

    for (const fixture of [pixelated, fixed, explicit]) {
      fixture.sizing.destroy();
    }
  });
});
