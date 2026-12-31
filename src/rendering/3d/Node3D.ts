import type { Component, ComponentClass, ComponentHostCheck, ComponentToken } from '#core/Component';
import type { ComponentNode, ComponentRoot, ComponentRuntimeBridge, ComponentTreeAnchor } from '#core/ComponentNode';
import { Signal } from '#core/Signal';
import type { Box3 } from '#math/Box3';
import type { Quaternion } from '#math/Quaternion';
import type { Vector3 } from '#math/Vector3';
import { Matrix4 } from '#math/Matrix4';
import { Transform3D } from '#math/Transform3D';

const emptyComponents: ReadonlyArray<Component<ComponentNode>> = Object.freeze([]);
const emptyChildren: readonly Node3D[] = Object.freeze([]);
const ancestors: Node3D[] = [];
let nextWorldVersion = 0;
let nextContentVersion = 0;
let worldChangeVersion = 0;
let contentWasRead = false;

const enum ChangeKind {
  Content = 1,
  Transform = 2,
  Structure = 4,
}

interface DestructionScope {
  readonly root: Node3D;
  valid: boolean;
}

/**
 * Spatial hierarchy node, independent of the compact 2D scene graph.
 * Child links update in constant time. Change propagation visits ancestors, never descendants.
 */
export class Node3D implements ComponentRoot {
  public readonly transformDimension = '3d' as const;
  public readonly transform = new Transform3D(this);
  public name: string | null;

  private _parent: Node3D | null = null;
  private _firstChild: Node3D | null = null;
  private _lastChild: Node3D | null = null;
  private _previousSibling: Node3D | null = null;
  private _nextSibling: Node3D | null = null;
  private _childrenSnapshot: readonly Node3D[] | null = emptyChildren;
  private _contentVersion = ++nextContentVersion;
  private _subtreeVersion = this._contentVersion;
  private _transformVersion = this._contentVersion;
  private _subtreeTransformVersion = this._contentVersion;
  private _structureVersion = 0;
  private _subtreeStructureVersion = 0;
  private _firstChangedChild: Node3D | null = null;
  private _lastChangedChild: Node3D | null = null;
  private _previousChangedSibling: Node3D | null = null;
  private _nextChangedSibling: Node3D | null = null;
  private _structureObservers: Set<(node: Node3D) => void> | null = null;
  private _visible = true;
  private _worldVisible = true;
  private _destroyed = false;
  private _destroying = false;
  private _destructionScope: DestructionScope | null = null;
  private _onDestroy: Signal | null = null;
  private _components: Map<ComponentToken, Component<ComponentNode>> | null = null;
  private _componentRootAnchor: ComponentTreeAnchor | null = null;
  /** Component-bearing nodes in this subtree. Used only by native component-tree integration. */
  public _componentNodes = 0;
  private readonly _worldMatrix = new Matrix4();
  private _localVersion = -1;
  private _parentVersion = -1;
  private _worldVersion = 0;
  private _syncedWorldChangeVersion = -1;
  private _updatedSubtreeVersion = -1;
  private _updatedSubtreeTransformVersion = -1;
  private _updatedWorldVersion = -1;
  private _updatedWorldVisible = true;
  private _worldTraversalSince = -1;

  public constructor(name: string | null = null) {
    this.name = name;
  }

  public get parent(): Node3D | null {
    return this._parent;
  }

  public get children(): readonly Node3D[] {
    if (this._childrenSnapshot === null) {
      const children: Node3D[] = [];

      for (let child = this._firstChild; child !== null; child = child._nextSibling) {
        children.push(child);
      }

      this._childrenSnapshot = Object.freeze(children);
    }

    return this._childrenSnapshot;
  }

  /** Shared tree epoch, suitable for preparing the same root once for multiple camera views. */
  public get contentVersion(): number {
    contentWasRead = true;

    return this._treeRoot()._subtreeVersion;
  }

  /** Own renderable content revision, separate from transforms and descendants. @internal */
  public get _localContentRevision(): number {
    contentWasRead = true;

    return this._contentVersion;
  }

  /** Latest change inside this subtree; independent retained consumers keep their own cursors. @internal */
  public get _subtreeRevision(): number {
    contentWasRead = true;

    return this._subtreeVersion;
  }

  /** Own transform, visibility or parent revision. @internal */
  public get _localTransformRevision(): number {
    contentWasRead = true;

    return this._transformVersion;
  }

  /** Own child-list or parent revision. @internal */
  public get _localStructureRevision(): number {
    contentWasRead = true;

    return this._structureVersion;
  }

  /** Latest local or descendant transform/visibility change. @internal */
  public get _subtreeTransformRevision(): number {
    contentWasRead = true;

    return this._subtreeTransformVersion;
  }

  /** Latest hierarchy mutation inside this subtree. @internal */
  public get _subtreeStructureRevision(): number {
    contentWasRead = true;

    return this._subtreeStructureVersion;
  }

  /** Cached state for internal preorder consumers whose parent has already been synchronized. @internal */
  public get _worldMatrixRevision(): number {
    return this._worldVersion;
  }

  /** Cached visibility for internal preorder consumers. @internal */
  public get _worldVisibility(): boolean {
    return this._worldVisible;
  }

  public get destroyed(): boolean {
    return this._destroyed || this._destroying;
  }

  /** Fired once after node and descendant teardown. The signal is allocated only when observed. */
  public get onDestroy(): Signal {
    if (this._onDestroy === null && this._destroyed) {
      throw new Error('A destroyed spatial node cannot acquire new lifecycle observers.');
    }

    this._onDestroy ??= new Signal();

    return this._onDestroy;
  }

  public get position(): Vector3 {
    return this.transform.position;
  }

  public get rotation(): Quaternion {
    return this.transform.rotation;
  }

  public get scale(): Vector3 {
    return this.transform.scale;
  }

  public get visible(): boolean {
    return this._visible;
  }

  public set visible(value: boolean) {
    this._assertAlive();

    if (this._visible !== value) {
      this._visible = value;
      this._changed(ChangeKind.Transform);
    }
  }

  public get worldVisible(): boolean {
    this.getWorldMatrix();

    return this._worldVisible;
  }

  public setPosition(x: number, y: number, z: number): this {
    this.transform.setPosition(x, y, z);

    return this;
  }

  public setScale(x: number, y = x, z = x): this {
    this.transform.setScale(x, y, z);

    return this;
  }

  public setRotationEuler(yaw: number, pitch = 0, roll = 0): this {
    this.transform.setRotationEuler(yaw, pitch, roll);

    return this;
  }

  /** Notify consumers that subclass geometry, material or other prepared content changed. */
  public markChanged(): void {
    // Repeated edits between two reads carry the already propagated version.
    if (contentWasRead || this._contentVersion !== nextContentVersion) {
      this._changed(ChangeKind.Content);
    }
  }

  /** Node-owned TRS changes do not invalidate subclass appearance. @internal */
  public _markTransformChanged(): void {
    this._changed(ChangeKind.Transform);
  }

  /** Subscribe only while retaining topology; detached descendants are not kept by a global journal. @internal */
  public _observeStructure(observer: (node: Node3D) => void): () => void {
    this._cancelDestructionScope();
    (this._structureObservers ??= new Set()).add(observer);

    return () => {
      this._structureObservers?.delete(observer);

      if (this._structureObservers?.size === 0) {
        this._structureObservers = null;
      }
    };
  }

  /** Negative cursors select ordinary child order; other cursors select only changed branches. @internal */
  public _firstChildSince(version: number): Node3D | null {
    const child = version < 0 ? this._firstChild : this._firstChangedChild;

    return child !== null && (version < 0 || child._subtreeVersion > version) ? child : null;
  }

  /** Fully changed child lists use their original order, keeping dense writes sequential. @internal */
  public _childTraversalSince(version: number): number {
    return this._lastChangedChild !== null && this._lastChangedChild._subtreeVersion > version ? -1 : version;
  }

  /** Companion to _firstChildSince(), with no snapshot allocation. @internal */
  public _nextSiblingSince(version: number): Node3D | null {
    const sibling = version < 0 ? this._nextSibling : this._nextChangedSibling;

    return sibling !== null && (version < 0 || sibling._subtreeVersion > version) ? sibling : null;
  }

  /** Reparent with local transforms unchanged. Every argument is validated before any mutation. */
  public addChild(...children: Node3D[]): this {
    this._assertAlive();

    for (const child of children) {
      this._validateChild(child);
    }

    for (const child of children) {
      if (child._parent === this) {
        continue;
      }

      this._cancelDestructionScope();
      child._cancelDestructionScope();

      const source = child._parent;
      const runtime = child._componentNodes > 0 ? child._componentRuntime(false) : null;
      const preserved = runtime !== null && runtime === this._componentRuntime(false) ? runtime : null;
      source?._detachChild(child, preserved);

      // Departure hooks may supersede this move or destroy either participant.
      if (child._parent !== null || child.destroyed) {
        continue;
      }

      this._assertAlive();

      this._validateChild(child);

      child._parent = this;
      child._previousSibling = this._lastChild;

      if (this._lastChild === null) {
        this._firstChild = child;
      } else {
        this._lastChild._nextSibling = child;
      }

      this._lastChild = child;
      this._childrenSnapshot = null;
      this._adjustComponentNodes(child._componentNodes);
      child._parentVersion = -1;
      child._changed(ChangeKind.Transform | ChangeKind.Structure, child);
      this._structureVersion = child._structureVersion;

      if (child._componentNodes > 0) {
        this._componentRuntime(true)?.attachSubtree(child);
      }
    }

    return this;
  }

  private _validateChild(child: Node3D): void {
    if (!(child instanceof Node3D)) {
      throw new TypeError('Node3D accepts only spatial nodes. Use an explicit render-texture bridge for 2D content.');
    }

    child._assertAlive();

    if (child._componentRootAnchor !== null) {
      throw new Error('Detach a scene component root before parenting it.');
    }

    if (child === this) {
      throw new Error('A spatial hierarchy cannot contain a cycle.');
    }

    // A leaf cannot contain its proposed parent, including during deep construction.
    if (child._firstChild === null) {
      return;
    }

    for (let ancestor = this._parent; ancestor !== null; ancestor = ancestor._parent) {
      if (ancestor === child) {
        throw new Error('A spatial hierarchy cannot contain a cycle.');
      }
    }
  }

  public removeChild(...children: Node3D[]): this {
    for (const child of children) {
      this._detachChild(child, null);
    }

    return this;
  }

  private _detachChild(child: Node3D, keep: ComponentRuntimeBridge | null): void {
    if (child._parent !== this) {
      return;
    }

    if (!child._destroying) {
      this._cancelDestructionScope();
      child._cancelDestructionScope();
    }

    const runtime = child._componentNodes > 0 ? this._componentRuntime(false) : null;
    this._adjustComponentNodes(-child._componentNodes);

    if (child._previousSibling === null) {
      this._firstChild = child._nextSibling;
    } else {
      child._previousSibling._nextSibling = child._nextSibling;
    }

    if (child._nextSibling === null) {
      this._lastChild = child._previousSibling;
    } else {
      child._nextSibling._previousSibling = child._previousSibling;
    }

    child._previousSibling = null;
    child._nextSibling = null;
    this._unlinkChangedChild(child);
    child._parent = null;
    this._childrenSnapshot = this._firstChild === null ? emptyChildren : null;
    this._changed(ChangeKind.Structure, child);
    child._parentVersion = -1;
    child._changed(ChangeKind.Transform | ChangeKind.Structure, child);

    if (runtime !== keep) {
      runtime?.detachSubtree(child);
    }
  }

  public removeFromParent(): this {
    this._parent?.removeChild(this);

    return this;
  }

  /** Frozen snapshot of this node's components, in attachment order. */
  public get components(): ReadonlyArray<Component<ComponentNode>> {
    return this._components === null ? emptyComponents : Object.freeze([...this._components.values()]);
  }

  /**
   * Attach a component for this node type. Components are caller-created and
   * node-owned after attachment; node destruction destroys them before resource
   * and renderer lifecycle observers run. A default Component accepts 2D hosts;
   * spatial components declare Component<Node3D> or a more specific spatial class.
   */
  public addComponent<C extends Component<ComponentNode>>(component: C & ComponentHostCheck<this, C>): C {
    this._assertAlive();

    if (component.destroyed) {
      throw new Error('A destroyed component cannot be attached again.');
    }

    if (component.attached) {
      if (component.node === this) {
        return component;
      }

      throw new Error('A component belongs to one node; remove it from its current node first.');
    }

    const type = component.constructor as ComponentToken;

    if (this._components?.has(type) === true) {
      throw new Error(`Node3D already has a ${component.constructor.name}; remove it before replacing it.`);
    }

    if (this._components === null) {
      this._components = new Map();
      this._adjustComponentNodes(1);
    }

    this._components.set(type, component);
    component._attachTo(this, () => this._releaseComponent(type));

    if (this._componentOf(type) === component) {
      this._componentRuntime(true)?.join(component);
    }

    return component;
  }

  /** Lookup is by exact component class, as on ordinary 2D nodes. */
  public getComponent<C extends Component<ComponentNode>>(type: ComponentClass<C>): C | null {
    return (this._components?.get(type) as C | undefined) ?? null;
  }

  public hasComponent(type: ComponentToken): boolean {
    return this._components?.has(type) === true;
  }

  /** Detach without destroying, so the component may be reused on another compatible node. */
  public removeComponent<C extends Component<ComponentNode>>(target: ComponentClass<C> | C): C | null {
    const slots = this._components;
    const component = typeof target === 'function' ? (slots?.get(target) as C | undefined) : target;

    if (component === undefined || slots?.get(component.constructor as ComponentToken) !== component) {
      return null;
    }

    const errors: unknown[] = [];

    try {
      component._runtime?.leave(component);
    } catch (error) {
      errors.push(error);
    }

    this._releaseComponent(component.constructor as ComponentToken);

    try {
      component._detachFromNode();
    } catch (error) {
      errors.push(error);
    }

    if (errors.length > 0) {
      throw errors[0];
    }

    return component;
  }

  /** Native component-runtime hook; scene attachment is explicit through Scene.attachComponentRoot(). */
  public _componentRuntime(create: boolean): ComponentRuntimeBridge | null {
    return this._treeRoot()._componentRootAnchor?.componentRuntime(create) ?? null;
  }

  /** Native component-runtime hook. */
  public _componentOf(type: ComponentToken): Component<ComponentNode> | undefined {
    return this._components?.get(type);
  }

  /** Snapshot membership before lifecycle callbacks may mutate the tree. Empty branches are skipped. */
  public _forEachComponent(visit: (component: Component<ComponentNode>) => void): void {
    if (this._componentNodes === 0) {
      return;
    }

    const components: Array<Component<ComponentNode>> = [];

    if (this._components !== null) {
      components.push(...this._components.values());
    }

    let node = this._firstChild;

    while (node !== null) {
      if (node._components !== null) {
        components.push(...node._components.values());
      }

      node = node._nextInSubtree(this, node._componentNodes > 0);
    }

    for (const component of components) {
      visit(component);
    }
  }

  /** Native component-tree ownership hook. */
  public _componentAnchor(): ComponentTreeAnchor | null {
    return this._componentRootAnchor;
  }

  /** Native component-tree ownership hook. Applications use Scene.attachComponentRoot()/detachComponentRoot(). */
  public _setComponentAnchor(anchor: ComponentTreeAnchor | null): void {
    this._componentRootAnchor = anchor;
  }

  private _adjustComponentNodes(delta: number): void {
    if (delta === 0) {
      return;
    }

    this._componentNodes += delta;

    for (let node = this._parent; node !== null; node = node._parent) {
      node._componentNodes += delta;
    }
  }

  private _releaseComponent(type: ComponentToken): void {
    if (this._components === null || !this._components.delete(type) || this._components.size > 0) {
      return;
    }

    this._components = null;
    this._adjustComponentNodes(-1);
  }

  /** The returned cached matrix must not be mutated. Use transform.getWorldMatrix(out) for a copy. */
  public getWorldMatrix(): Matrix4 {
    this._syncWorldPath();

    return this._worldMatrix;
  }

  /** Synchronize ancestors once, without changing any descendant or consuming a retained cursor. @internal */
  public _syncWorldPath(): number {
    contentWasRead = true;

    // Teardown hooks can read transforms until the node's own resources are released.
    if (this._destroyed) {
      throw new Error('The spatial node has been destroyed.');
    }

    if (this._syncedWorldChangeVersion === worldChangeVersion) {
      return 0;
    }

    let node: Node3D | null = this._parent;
    let count = 1;
    ancestors[0] = this;

    while (node !== null && node._syncedWorldChangeVersion !== worldChangeVersion) {
      ancestors[count++] = node;
      node = node._parent;
    }

    let updated = 0;

    try {
      while (count > 0) {
        node = ancestors[--count]!;
        updated += node._syncWorld() ? 1 : 0;
      }
    } finally {
      // Avoid retaining detached trees through reusable scratch storage.
      ancestors.length = 0;
    }

    return updated;
  }

  public getWorldVersion(): number {
    this.getWorldMatrix();

    return this._worldVersion;
  }

  /** Prepare a hierarchy once, before rendering it through one or several views. */
  public updateWorldTransforms(): this {
    this.getWorldMatrix();
    Node3D._updateWorldSubtree(this);

    return this;
  }

  private static _updateWorldSubtree(root: Node3D): void {
    let node: Node3D = root;

    for (;;) {
      if (node !== root) {
        node._syncWorld();
      }

      const full = node._updatedWorldVersion !== node._worldVersion || node._updatedWorldVisible !== node._worldVisible;
      node._worldTraversalSince = full ? -1 : node._childTraversalSince(node._updatedSubtreeVersion);
      const child =
        full || node._updatedSubtreeTransformVersion !== node._subtreeTransformVersion
          ? node._firstChildSince(node._worldTraversalSince)
          : null;

      if (child !== null) {
        node = child;

        continue;
      }

      for (;;) {
        node._updatedSubtreeVersion = node._subtreeVersion;
        node._updatedSubtreeTransformVersion = node._subtreeTransformVersion;
        node._updatedWorldVersion = node._worldVersion;
        node._updatedWorldVisible = node._worldVisible;

        if (node === root) {
          return;
        }

        const parent: Node3D = node._parent!;
        const sibling = node._nextSiblingSince(parent._worldTraversalSince);

        if (sibling !== null) {
          node = sibling;

          break;
        }

        node = parent;
      }
    }
  }

  /** Depth-first preorder traversal. Structural mutation from the callback is rejected. */
  public traverse(visit: (node: Node3D) => void): void {
    const root = this._treeRoot();
    const structure = root._subtreeStructureVersion;
    contentWasRead = true;
    visit(this);

    if (root._subtreeStructureVersion !== structure) {
      throw new Error('Do not change spatial hierarchy structure during traverse().');
    }

    let node: Node3D | null = this._firstChild;

    while (node !== null) {
      contentWasRead = true;
      visit(node);

      if (root._subtreeStructureVersion !== structure) {
        throw new Error('Do not change spatial hierarchy structure during traverse().');
      }

      node = node._nextInSubtree(this);
    }
  }

  /** Own content bounds. A grouping node has no geometry; renderable subclasses override this. */
  public getWorldBounds(out: Box3): Box3 {
    return out.makeEmpty();
  }

  /**
   * Destroy descendants and components, detach, then notify lifecycle observers.
   * Completes teardown after hook failures. Overrides call super.destroy() before releasing
   * owned resources and release those resources in finally.
   */
  public destroy(): void {
    if (this._destroyed || this._destroying) {
      return;
    }

    this._destroying = true;
    const scope = this._destructionScope ?? { root: this, valid: true };
    this._destructionScope = scope;

    if (scope.root === this) {
      this._changed(ChangeKind.Content | ChangeKind.Transform);
    }

    const nodes: Node3D[] = [];
    const errors: unknown[] = [];
    let node = this._firstChild;

    while (node !== null) {
      nodes.push(node);
      node._destructionScope = scope;

      if (node._structureObservers !== null) {
        scope.valid = false;
      }

      node = node._nextInSubtree(this);
    }

    for (let index = nodes.length - 1; index >= 0; index--) {
      node = nodes[index]!;

      try {
        node.destroy();
      } catch (error) {
        errors.push(error);
        node.removeFromParent();
      }
    }

    if (this._components !== null) {
      for (const component of [...this._components.values()]) {
        try {
          component.destroy();
        } catch (error) {
          errors.push(error);
        }
      }
    }

    try {
      this.removeFromParent();
    } catch (error) {
      errors.push(error);
    }

    this._destroyed = true;
    this.markChanged();

    try {
      this._onDestroy?.dispatchIsolated(error => errors.push(error));
    } catch (error) {
      errors.push(error);
    } finally {
      this._onDestroy?.destroy();
      this._onDestroy = null;
      this._structureObservers = null;
      this._destroying = false;
      this._destructionScope = null;

      if (scope.root === this) {
        for (const descendant of nodes) {
          if (descendant._destructionScope === scope) {
            descendant._destructionScope = null;
          }
        }
      }
    }

    if (errors.length > 0) {
      throw errors[0];
    }
  }

  private _assertAlive(): void {
    if (this._destroyed || this._destroying) {
      throw new Error('The spatial node has been destroyed.');
    }
  }

  /** The parent must already be synchronized. Returns whether the matrix was recomputed. @internal */
  public _syncWorld(): boolean {
    const parentVersion = this._parent?._worldVersion ?? 0;
    const localVersion = this.transform.revision;
    const changed = this._localVersion !== localVersion || this._parentVersion !== parentVersion;

    if (changed) {
      const local = this.transform.getLocalMatrix();

      if (this._parent === null) {
        this._worldMatrix.copy(local);
      } else {
        this._worldMatrix.multiplyMatrices(this._parent._worldMatrix, local);
      }

      this._localVersion = localVersion;
      this._parentVersion = parentVersion;
      this._worldVersion = ++nextWorldVersion;
    }

    this._worldVisible = this._visible && !this.destroyed && (this._parent?._worldVisible ?? true);
    this._syncedWorldChangeVersion = worldChangeVersion;

    return changed;
  }

  /** @internal Tree identity for consumers that share content epochs. */
  public _treeRoot(): Node3D {
    let node = this._parent;

    if (node === null) {
      return this;
    }

    while (node._parent !== null) {
      node = node._parent;
    }

    return node;
  }

  private _changed(kind: ChangeKind, structuralNode?: Node3D): void {
    if (contentWasRead) {
      nextContentVersion++;
      contentWasRead = false;
    }

    const version = nextContentVersion;
    const scope = this._destructionScope;
    const destroyingBranch = kind === ChangeKind.Structure && scope?.valid === true && scope.root !== this && scope.root._destroying;

    if ((kind & ChangeKind.Content) !== 0) {
      this._contentVersion = version;
    }

    if ((kind & ChangeKind.Transform) !== 0) {
      this._transformVersion = version;
      worldChangeVersion++;
    }

    if ((kind & ChangeKind.Structure) !== 0) {
      this._structureVersion = version;
    }

    Node3D._propagateChange(this, version, kind, structuralNode, destroyingBranch);
  }

  private static _propagateChange(
    changed: Node3D,
    version: number,
    kind: ChangeKind,
    structuralNode: Node3D | undefined,
    destroyingBranch: boolean,
  ): void {
    let node: Node3D | null = changed;

    while (node !== null) {
      const current = node._subtreeVersion === version;

      if (
        structuralNode === undefined &&
        current &&
        ((kind & ChangeKind.Transform) === 0 || node._subtreeTransformVersion === version) &&
        ((kind & ChangeKind.Structure) === 0 || node._subtreeStructureVersion === version)
      ) {
        break;
      }

      node._subtreeVersion = version;

      if ((kind & ChangeKind.Transform) !== 0) {
        node._subtreeTransformVersion = version;
      }

      if ((kind & ChangeKind.Structure) !== 0) {
        node._subtreeStructureVersion = version;

        if (structuralNode !== undefined && node._structureObservers !== null) {
          for (const observer of node._structureObservers) {
            observer(structuralNode);
          }
        }
      }

      // The outer destruction already invalidated this branch. A structural
      // reentrant edit or an independently observed descendant disables batching.
      if (destroyingBranch) {
        break;
      }

      const parent: Node3D | null = node._parent;

      if ((!current || structuralNode === node) && parent !== null && parent._firstChangedChild !== node) {
        parent._unlinkChangedChild(node);
        node._nextChangedSibling = parent._firstChangedChild;

        if (parent._firstChangedChild !== null) {
          parent._firstChangedChild._previousChangedSibling = node;
        } else {
          parent._lastChangedChild = node;
        }

        parent._firstChangedChild = node;
      }

      node = parent;
    }
  }

  private _cancelDestructionScope(): void {
    if (this._destructionScope !== null) {
      this._destructionScope.valid = false;
    }
  }

  private _unlinkChangedChild(child: Node3D): void {
    if (child._previousChangedSibling !== null) {
      child._previousChangedSibling._nextChangedSibling = child._nextChangedSibling;
    } else if (this._firstChangedChild === child) {
      this._firstChangedChild = child._nextChangedSibling;
    }

    if (child._nextChangedSibling !== null) {
      child._nextChangedSibling._previousChangedSibling = child._previousChangedSibling;
    } else if (this._lastChangedChild === child) {
      this._lastChangedChild = child._previousChangedSibling;
    }

    child._previousChangedSibling = child._nextChangedSibling = null;
  }

  private _nextInSubtree(boundary: Node3D, descend = true): Node3D | null {
    if (descend && this._firstChild !== null) {
      return this._firstChild;
    }

    if (this === boundary) {
      return null;
    }

    if (this._nextSibling !== null) {
      return this._nextSibling;
    }

    let node: Node3D = this._parent!;

    while (node !== boundary) {
      if (node._nextSibling !== null) {
        return node._nextSibling;
      }

      node = node._parent!;
    }

    return null;
  }
}
