import type { InputBinding } from '@codexo/exojs/input';
import type { Container } from '@codexo/exojs/rendering';

declare const binding: InputBinding;
declare const container: Container;

for (const child of container) {
  void child;
}

using ownedBinding = binding;
void ownedBinding.active;
