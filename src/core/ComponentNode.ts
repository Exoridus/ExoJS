import type { Scene } from '#core/scene/Scene';

import type { Component, ComponentClass, ComponentToken } from './Component';
import type { Signal } from './Signal';

/** Dimension-neutral node contract used by the shared component runtime. */
export interface ComponentNode {
  readonly name: string | null;
  readonly destroyed: boolean;
  removeComponent<C extends Component<ComponentNode>>(target: ComponentClass<C> | C): C | null;
}

/** Narrow runtime contract for native node implementations; no separate scheduler is created. */
export interface ComponentRuntimeBridge {
  readonly scene: Scene;
  join(component: Component<ComponentNode>): void;
  leave(component: Component<ComponentNode>): void;
  attachSubtree(root: ComponentNodeRuntime): void;
  detachSubtree(root: ComponentNodeRuntime): void;
}

/** Component-runtime hooks implemented by native node types. */
export interface ComponentNodeRuntime extends ComponentNode {
  _componentRuntime(create: boolean): ComponentRuntimeBridge | null;
  _componentOf(type: ComponentToken): Component<ComponentNode> | undefined;
  _forEachComponent(visit: (component: Component<ComponentNode>) => void): void;
}

/** Resolves the shared runtime of one scene-owned component tree. */
export interface ComponentTreeAnchor {
  componentRuntime(create: boolean): ComponentRuntimeBridge | null;
}

/** A caller-owned component tree explicitly attached to a Scene. */
export interface ComponentRoot extends ComponentNodeRuntime {
  readonly parent: ComponentNode | null;
  readonly onDestroy: Signal;
  readonly _componentNodes: number;
  _componentAnchor(): ComponentTreeAnchor | null;
  _setComponentAnchor(anchor: ComponentTreeAnchor | null): void;
}
