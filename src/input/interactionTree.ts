import { Container } from '#rendering/Container';
import type { RenderNode } from '#rendering/RenderNode';

import type { FocusController } from './FocusController';
import type { InteractionEvent } from './InteractionEvent';
import { createScopeToken, type ScopeToken } from './ScopeToken';

/** Dispatches through ancestors until propagation stops, without creating unused node signals. @internal */
export const bubbleInteractionEvent = (event: InteractionEvent): void => {
  let current: RenderNode | null = event.target;

  while (current !== null) {
    event.currentTarget = current;
    current._peekInteractionSignal(event.type)?.dispatch(event);

    if (event.propagationStopped) {
      break;
    }

    current = current.parent;
  }
};

/**
 * Whether `node` is `root` itself or sits anywhere beneath it. Walks up from
 * `node` rather than down from `root`: the chain up is bounded by the scene's
 * depth, while a downward walk would visit the whole subtree. @internal
 */
export const isDescendantOrSelf = (node: RenderNode, root: RenderNode): boolean => {
  let current: RenderNode | null = node;

  while (current !== null) {
    if (current === root) {
      return true;
    }

    current = current.parent;
  }

  return false;
};

type ScopeStack = Array<{ token: ScopeToken; root: RenderNode }>;

/** Release a single pointer and focus registration together. @internal */
export const popInteractionScope = (stack: ScopeStack, focus: FocusController, token: ScopeToken): void => {
  const index = stack.findIndex(entry => entry.token === token);

  if (index !== -1) {
    stack.splice(index, 1);
    focus.popScope(token);
  }
};

/** Blur handlers can throw after both stacks have installed the token. @internal */
export const pushInteractionScope = (stack: ScopeStack, focus: FocusController, root: RenderNode): ScopeToken => {
  const token = createScopeToken();
  stack.push({ token, root });

  try {
    focus.pushScope(token, root);
  } catch (error) {
    popInteractionScope(stack, focus, token);

    throw error;
  }

  return token;
};

/** Removes subtree-local scopes without changing scopes in another tree. @internal */
export const removeScopesInSubtree = (stack: ScopeStack, root: RenderNode, focus: FocusController): void => {
  for (let index = stack.length - 1; index >= 0; index--) {
    const entry = stack[index];

    if (entry !== undefined && isDescendantOrSelf(entry.root, root)) {
      stack.splice(index, 1);
      focus.popScope(entry.token);
    }
  }
};

/** Iterative pre-order traversal avoids recursive stack growth on deep trees. @internal */
export const iterateInteractionSubtree = function* (root: RenderNode): Generator<RenderNode> {
  const stack: RenderNode[] = [root];

  while (stack.length > 0) {
    const node = stack.pop()!;

    yield node;

    if (node instanceof Container) {
      // Push in reverse to preserve child insertion order.
      for (let index = node.children.length - 1; index >= 0; index--) {
        const child = node.children[index];

        if (child !== undefined) {
          stack.push(child);
        }
      }
    }
  }
};
