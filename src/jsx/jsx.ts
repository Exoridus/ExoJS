import { bindWith, prepareBindingSource } from '#core/bindProperty';
import type { Color } from '#core/Color';
import { Component } from '#core/Component';
import { logger } from '#core/Logger';
import { isObservable, type ReadonlyObservable, sampleObservable } from '#core/Observable';
import { observeSource, untrack } from '#core/reactivity';
import { Signal } from '#core/Signal';
import { requireSynchronousHook } from '#core/syncHooks';
import type { ObservableVector } from '#math/ObservableVector';
import { Container } from '#rendering/Container';
import { Drawable } from '#rendering/Drawable';
import { RenderNode } from '#rendering/RenderNode';
import type { BlendModes } from '#rendering/types';

import { jsxConstruct } from './jsxConstruct';
import { JsxFragment } from './JsxFragment';
import { jsxFunctionProps } from './jsxFunctionProps';
import type { JsxChildren, JsxNodeClass, JsxVectorInput } from './types';

type Props = Readonly<Record<string, unknown>>;

interface AdaptedClass {
  [jsxConstruct](props: Props): RenderNode;
}

/**
 * The open {@link jsxTransaction}: every node JSX constructed inside it, every
 * caller-owned child JSX attached inside it, so a failure can tell the two
 * apart, and every component JSX attached, with its node.
 */
interface Transaction {
  readonly constructed: RenderNode[];
  readonly attached: RenderNode[];
  readonly components: Array<readonly [node: RenderNode, component: Component]>;
}

/** A factory result and the nodes built by JSX during that factory. @internal */
export interface JsxCapture<T> {
  readonly value: T;
  readonly constructed: readonly RenderNode[];
  /** Releases only JSX-owned resources, preserving attached caller-owned resources. */
  dispose(): void;
}

let transaction: Transaction | null = null;

type PropSetter<N> = (node: N, value: never) => void;

/** Fragments an element already took the children of; placing one again would silently add nothing. */
const consumedFragments = new WeakSet<JsxFragment>();

/**
 * The scene-graph properties every element accepts, each assigned through the
 * node's own property or setter. Only these keys are assigned; every other prop
 * goes to the constructor.
 */
const nodeSetters: Readonly<Record<string, PropSetter<RenderNode>>> = {
  name: (node, value: string | null) => (node.name = value),
  x: (node, value: number) => (node.x = value),
  y: (node, value: number) => (node.y = value),
  rotation: (node, value: number) => (node.rotation = value),
  scale: (node, value: JsxVectorInput) => setVector(node.scale, value),
  origin: (node, value: JsxVectorInput) => setVector(node.origin, value),
  shearX: (node, value: number) => (node.shearX = value),
  shearY: (node, value: number) => (node.shearY = value),
  skewX: (node, value: number) => (node.shearX = value),
  skewY: (node, value: number) => (node.shearY = value),
  visible: (node, value: boolean) => (node.visible = value),
  modulate: (node, value: Color) => (node.modulate = value),
  alpha: (node, value: number) => (node.alpha = value),
  groupOpacity: (node, value: number) => (node.groupOpacity = value),
  zIndex: (node, value: number) => (node.zIndex = value),
  interactive: (node, value: boolean) => (node.interactive = value),
  draggable: (node, value: boolean) => (node.draggable = value),
  cursor: (node, value: string | null) => (node.cursor = value),
  focusable: (node, value: boolean) => (node.focusable = value),
  tabIndex: (node, value: number) => (node.tabIndex = value),
  hitArea: (node, value: RenderNode['hitArea']) => (node.hitArea = value),
  filters: (node, value: RenderNode['filters']) => (node.filters = value),
  mask: (node, value: RenderNode['mask']) => (node.mask = value),
  cullable: (node, value: boolean) => (node.cullable = value),
  cullArea: (node, value: RenderNode['cullArea']) => (node.cullArea = value),
  clip: (node, value: boolean) => (node.clip = value),
  clipShape: (node, value: RenderNode['clipShape']) => (node.clipShape = value),
  preserveDrawOrder: (node, value: boolean) => (node.preserveDrawOrder = value),
  cacheAsTexture: (node, value: boolean) => (node.cacheAsTexture = value),
  cacheResolution: (node, value: RenderNode['cacheResolution']) => (node.cacheResolution = value),
};

/** The properties a {@link Drawable} element accepts in addition to {@link nodeSetters}. */
const drawableSetters: Readonly<Record<string, PropSetter<Drawable>>> = {
  tint: (node, value: Color) => (node.tint = value),
  blendMode: (node, value: BlendModes) => (node.blendMode = value),
  anchor: (node, value: JsxVectorInput) => setVector(node.anchor, value),
  pixelSnapMode: (node, value: Drawable['pixelSnapMode']) => (node.pixelSnapMode = value),
};

const setterFor = (key: string, drawable: boolean): PropSetter<RenderNode> | undefined => {
  if (Object.hasOwn(nodeSetters, key)) {
    return nodeSetters[key];
  }

  return drawable && Object.hasOwn(drawableSetters, key) ? (drawableSetters[key] as PropSetter<RenderNode>) : undefined;
};

/** `onClick`, `onPointerDown`: `on` followed by an uppercase letter. */
const isSignalKey = (key: string): boolean => key.length > 2 && key.startsWith('on') && key.charCodeAt(2) >= 65 && key.charCodeAt(2) <= 90;

const describe = (value: unknown): string => {
  if (value instanceof RenderNode) {
    return value.name === null ? value.constructor.name : `${value.constructor.name} "${value.name}"`;
  }

  return typeof value === 'string' ? `the string "${value}"` : `${typeof value} ${String(value)}`;
};

const tagOf = (type: { readonly name: string }): string => `<${type.name || 'anonymous'}>`;

const logTeardownError = (what: string, error: unknown): void => {
  logger.error(`JSX: destroying ${what} threw: ${String(error)}`);
};

const detachComponent = (node: RenderNode, component: Component, what: string): void => {
  try {
    node.removeComponent(component);
  } catch (error) {
    logTeardownError(what, error);
  }
};

/** Detaches the components and children an element attached, then destroys the node the element constructed. */
const release = (node: RenderNode, attached: readonly RenderNode[], components: readonly Component[]): void => {
  for (const component of [...components].reverse()) {
    detachComponent(node, component, 'a failed element');
  }

  for (const child of attached) {
    if (child.parent === node) {
      try {
        (node as Container).removeChild(child);
      } catch (error) {
        logTeardownError('a failed element', error);
      }
    }
  }

  try {
    node.destroy();
  } catch (error) {
    logTeardownError('a failed element', error);
  }
};

const collect = (children: unknown, out: RenderNode[]): void => {
  if (children === null || children === undefined || typeof children === 'boolean') {
    return;
  }

  if (Array.isArray(children)) {
    for (const child of children) {
      collect(child, out);
    }

    return;
  }

  if (!(children instanceof RenderNode)) {
    throw new TypeError(
      `JSX: ${describe(children)} is not a valid child. Pass scene nodes, arrays of them, or null, undefined or a boolean.`,
    );
  }

  if (children.destroyed) {
    throw new TypeError(`JSX: ${describe(children)} has been destroyed and cannot be a child.`);
  }

  if (children.parent !== null) {
    throw new TypeError(`JSX: ${describe(children)} already has a parent. Remove it from its parent before passing it to an element.`);
  }

  if (children instanceof JsxFragment) {
    if (consumedFragments.has(children)) {
      throw new TypeError(
        'JSX: this fragment was already placed in an element, which took its children. Build a new fragment for each place.',
      );
    }

    consumedFragments.add(children);
    out.push(...children.children);
  } else {
    out.push(children);
  }
};

const setVector = (vector: ObservableVector, value: JsxVectorInput): void => {
  if (typeof value === 'number') {
    vector.set(value, value);
  } else {
    vector.set(value.x, value.y);
  }
};

/** Text properties whose observable numbers JSX converts with `String`; see {@link JsxTextKey}. */
const textKeys: ReadonlySet<string> = new Set(['text', 'label']);

const noop = (): void => undefined;

const isBinding = (value: unknown): value is ReadonlyObservable<unknown> | (() => unknown) =>
  isObservable(value) || typeof value === 'function';

const isFunctionData = (type: JsxNodeClass, key: string): boolean =>
  (type as unknown as { readonly [jsxFunctionProps]?: readonly string[] })[jsxFunctionProps]?.includes(key) === true;

const toOption = (key: string, value: unknown): unknown => (textKeys.has(key) && typeof value === 'number' ? String(value) : value);

/**
 * Whether instances of `type` have a property setter named `key`. Only such a
 * construction prop is bound; an observable for any other option is an
 * argument the constructor receives as it is.
 */
const hasSetter = (type: JsxNodeClass, key: string): boolean => {
  let prototype = type.prototype as object | null;

  for (; prototype !== null && prototype !== Object.prototype; prototype = Object.getPrototypeOf(prototype) as object | null) {
    const descriptor = Object.getOwnPropertyDescriptor(prototype, key);

    if (descriptor !== undefined) {
      return descriptor.set !== undefined;
    }
  }

  return false;
};

const applyProp = (node: RenderNode, key: string, value: unknown, drawable: boolean, type: JsxNodeClass): void => {
  const setter = setterFor(key, drawable);

  if (setter !== undefined) {
    if (isBinding(value)) {
      bindWith(node, prepareBindingSource(value), current => setter(node, current as never), undefined, key);
    } else {
      setter(node, value as never);
    }
  } else if (typeof value === 'function' && isSignalKey(key)) {
    const signal = (node as unknown as Readonly<Record<string, unknown>>)[key];

    if (!(signal instanceof Signal)) {
      throw new TypeError(`JSX: ${tagOf(type)} has no signal named "${key}".`);
    }

    (signal as Signal<unknown[]>).add(value as (...args: unknown[]) => void);
  }
};

/** Assigns the node properties and adds the signal handlers among `props`, after construction. */
const applyProps = (node: RenderNode, props: Props, drawable: boolean, type: JsxNodeClass): void => {
  for (const key in props) {
    if (Object.hasOwn(props, key) && props[key] !== undefined) {
      applyProp(node, key, props[key], drawable, type);
    }
  }
};

const attachChildren = (node: RenderNode, children: readonly RenderNode[], attached: RenderNode[], type: JsxNodeClass): void => {
  if (children.length === 0) {
    return;
  }

  if (!(node instanceof Container)) {
    throw new TypeError(`JSX: ${tagOf(type)} is not a Container and cannot have children.`);
  }

  for (const child of children) {
    if (child.parent === node) {
      throw new TypeError(`JSX: ${describe(child)} appears more than once among the children of ${tagOf(type)}.`);
    }

    node.addChild(child);
    attached.push(child);
    transaction?.attached.push(child);
  }
};

const componentsOf = (value: unknown, type: JsxNodeClass): readonly Component[] => {
  if (value === undefined) {
    return [];
  }

  if (!Array.isArray(value)) {
    throw new TypeError(`JSX: the components prop of ${tagOf(type)} must be an array of components, not ${describe(value)}.`);
  }

  for (const component of value) {
    if (!(component instanceof Component)) {
      throw new TypeError(`JSX: ${describe(component)} in the components prop of ${tagOf(type)} is not a component.`);
    }
  }

  return value as readonly Component[];
};

const attachComponents = (node: RenderNode, components: readonly Component[], added: Component[]): void => {
  for (const component of components) {
    node.addComponent(component);
    added.push(component);
    transaction?.components.push([node, component]);
  }
};

const isConstructionKey = (props: Props, key: string): boolean =>
  Object.hasOwn(props, key) && key !== 'children' && key !== 'components' && key !== 'ref';

const releasePrepared = (stops: ReadonlyArray<() => void>): void => {
  for (const stop of stops) {
    try {
      stop();
    } catch (error) {
      logTeardownError('a constructor binding observation', error);
    }
  }
};

const construct = (type: JsxNodeClass, props: Props): RenderNode => {
  const { children, ref } = props;
  const nodes: RenderNode[] = [];
  const drawable = type.prototype instanceof Drawable;
  const options: Record<string, unknown> = {};
  const bound: Array<{
    readonly key: string;
    readonly source: ReadonlyObservable<unknown>;
    readonly applied: { readonly value: unknown; readonly version: number };
  }> = [];
  const prepared: Array<() => void> = [];
  let assigns = false;

  // The compiler passes a literal key separately; one arriving in the props came through a spread and would reach the constructor.
  if (Object.hasOwn(props, 'key')) {
    throw new TypeError(
      `JSX: ${tagOf(type)} received a "key" prop. It is reserved and never passed to a constructor; keyed native ranges use ForEach.keyBy.`,
    );
  }

  // Children and components are attached only after construction, so a failure up to here leaves them untouched.
  const components = componentsOf(props.components, type);
  collect(children, nodes);

  let node: RenderNode | null = null;
  const attached: RenderNode[] = [];
  const added: Component[] = [];

  try {
    for (const key in props) {
      if (isConstructionKey(props, key)) {
        const value = props[key];

        if (setterFor(key, drawable) !== undefined || (typeof value === 'function' && isSignalKey(key))) {
          assigns = true;
        } else if (isBinding(value) && hasSetter(type, key) && (typeof value !== 'function' || !isFunctionData(type, key))) {
          const source = prepareBindingSource(value);

          // Keep the dependency edges alive from the initial sample through constructor side effects.
          prepared.push(observeSource(source, noop));
          const applied = untrack(() => sampleObservable(source));

          requireSynchronousHook(applied.value, `JSX ${key} binding`, 'Return a synchronous value from a binding reader.');
          options[key] = toOption(key, applied.value);
          bound.push({ key, source, applied });
        } else {
          options[key] = value;
        }
      }
    }

    node = jsxConstruct in type ? (type as unknown as AdaptedClass)[jsxConstruct](options) : new type(options as never);

    if (!(node instanceof RenderNode) || (node.transformDimension as string) !== '2d') {
      throw new TypeError(`JSX: ${tagOf(type)} must construct a scene node.`);
    }

    for (const { key, source, applied } of bound) {
      const record = node as unknown as Record<string, unknown>;

      bindWith(
        node,
        source,
        current => {
          record[key] = toOption(key, current);
        },
        applied,
        key,
      );
    }

    if (assigns) {
      applyProps(node, props, drawable, type);
    }

    attachChildren(node, nodes, attached, type);
    attachComponents(node, components, added);

    if (ref !== undefined) {
      requireSynchronousHook(
        (ref as (instance: RenderNode) => unknown)(node),
        'JSX ref callback',
        'Start asynchronous work separately from synchronous JSX construction.',
      );
    }
  } catch (error) {
    if (node instanceof RenderNode) {
      release(node, attached, added);
    }

    throw error;
  } finally {
    releasePrepared(prepared);
  }

  transaction?.constructed.push(node);

  return node;
};

const call = (fn: (props: Props) => unknown, props: Props): RenderNode => {
  const result = untrack(() => fn(props));

  requireSynchronousHook(result, 'JSX component', 'A native JSX component must return its node synchronously.');

  if (!(result instanceof RenderNode) || (result.transformDimension as string) !== '2d') {
    throw new TypeError(`JSX: ${tagOf(fn)} returned ${describe(result)}; an element function must return a scene node.`);
  }

  return result;
};

/**
 * Builds one element: constructs a scene-node class, or calls an element
 * function, with the props the compiler collected. Emitted by the automatic
 * JSX transform; application code writes JSX instead of calling this.
 *
 * A class element is constructed from its props (see {@link jsxConstruct}),
 * then receives its node properties, signal handlers, children and the
 * components of its `components` prop in that order, and finally its `ref`.
 * A bindable value prop accepts a tracked synchronous reader or observable
 * handle. It receives the initial value and later changed values at native
 * demand, until the node is destroyed. A construction option is bindable only
 * when the class has a matching property setter; its constructor receives the
 * current value. Options without a matching setter reach the constructor
 * unchanged. Events, refs and factories have their own callback roles, and
 * {@link jsxFunctionProps} classifies literal function-valued data explicitly.
 * An element owns only the instance it
 * constructs. When a step after construction throws, the element detaches the
 * components it attached from its `components` prop and the children it
 * attached as JSX children, then destroys its own instance; those components
 * and children are never destroyed, whether the children were built with JSX
 * or with `new`. Destroying the instance destroys whatever else is attached
 * to it at that moment, such as a node a `ref` or a {@link jsxConstruct}
 * adapter added with `addChild`, or a component a `ref` added with
 * `addComponent`. Use {@link jsxTransaction} to destroy every node of a
 * failed tree.
 */
export const jsx = (type: unknown, props: Props): RenderNode => {
  if (typeof type !== 'function') {
    throw new TypeError(`JSX: ${describe(type)} is not an element type. Use a scene-node class or a function returning a node.`);
  }

  if (type === RenderNode || type.prototype instanceof RenderNode) {
    return construct(type as JsxNodeClass, props);
  }

  return call(type as (props: Props) => unknown, props);
};

/** The automatic transform's entry for elements with several static children; identical to {@link jsx}. */
export const jsxs = jsx;

/**
 * Groups children without adding a level to the hierarchy: `<>...</>`. See
 * {@link JsxFragment} for what a fragment becomes outside an element.
 */
export const Fragment = (props: { readonly children?: JsxChildren }): RenderNode => construct(JsxFragment, props);

/** Destroys a failed transaction's nodes after detaching every component and caller-owned child JSX attached to them. */
const abort = ({ constructed, attached, components }: Transaction): void => {
  const owned = new Set(constructed);

  for (const [node, component] of [...components].reverse()) {
    detachComponent(node, component, 'a failed tree');
  }

  for (const child of attached) {
    const parent = child.parent;

    if (!owned.has(child) && parent !== null && owned.has(parent)) {
      try {
        parent.removeChild(child);
      } catch (error) {
        logTeardownError('a failed tree', error);
      }
    }
  }

  // Reverse construction order reaches parents before their children; a destroyed container already took its subtree.
  for (const node of [...constructed].reverse()) {
    if (!node.destroyed) {
      try {
        node.destroy();
      } catch (error) {
        logTeardownError('a failed tree', error);
      }
    }
  }
};

/** Captures the existing transaction's ownership records for structural factories. @internal */
export const captureJsx = <T>(build: () => T): JsxCapture<T> => {
  const outer = transaction;
  const current: Transaction = { constructed: [], attached: [], components: [] };

  transaction = current;

  try {
    const result = build();

    requireSynchronousHook(result, 'JSX transaction', 'Build the native node tree synchronously.');

    if (outer !== null) {
      for (const node of current.constructed) {
        outer.constructed.push(node);
      }

      for (const node of current.attached) {
        outer.attached.push(node);
      }

      for (const entry of current.components) {
        outer.components.push(entry);
      }
    }

    return { value: result, constructed: current.constructed, dispose: () => abort(current) };
  } catch (error) {
    abort(current);

    throw error;
  } finally {
    transaction = outer;
  }
};

/**
 * Runs `build` and returns its result. When `build` throws, every node JSX
 * constructed during the call is destroyed before the error propagates.
 * Without a transaction, a failing element destroys only its own instance, and
 * children built for it stay alive.
 *
 * The transaction knows only what JSX did. A node passed as a JSX child that
 * JSX did not construct in this transaction is detached first and never
 * destroyed, and so is every component JSX attached from a `components`
 * prop. Everything else attached to a constructed node when `build`
 * throws is destroyed with it, as destroying a container destroys its
 * subtree, whoever created it: a node a `ref`, an element function or a
 * {@link jsxConstruct} adapter attached with `addChild` is not detached.
 * Attach such caller-owned nodes after the transaction returns, or detach
 * them yourself before rethrowing. Nodes created with `new` and never
 * attached to a constructed node are not touched.
 *
 * Use it where a failed tree must not keep resources, handlers or bindings
 * alive. Transactions nest: an inner transaction that completes hands its
 * nodes to the enclosing one. Construction must be synchronous; nodes built
 * after `build` returns are not covered.
 */
export const jsxTransaction = <T>(build: () => T): T => captureJsx(build).value;
