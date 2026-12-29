// @vitest-environment node
import { expect, it } from 'vitest';

import { isSameCaptureExample, isSameCaptureSource } from '../../site/scripts/gallery-capture-source';

it('recognizes the exact authored TypeScript entry of a catalog example in the project workspace', () => {
  expect(isSameCaptureExample('tweens-animation/action-character.js', 'tweens-animation/action-character.ts')).toBe(true);
  expect(isSameCaptureExample('tweens-animation/action-character.js', 'tweens-animation/action-character.js')).toBe(true);
});

it.each([
  undefined,
  'tweens-animation/mech-titan.ts',
  'another/action-character.ts',
  'tweens-animation/action-character.tsx',
  'tweens-animation/action-character.ts?version=current',
  '../tweens-animation/action-character.ts',
])('rejects unrelated or ambiguous preview entry metadata: %s', previewPath => {
  expect(isSameCaptureExample('tweens-animation/action-character.js', previewPath)).toBe(false);
});

it('accepts import formatting applied by the served example snapshot', () => {
  const authored =
    "import {\n  Sprite,\n  Texture,\n} from '@codexo/exojs/rendering';\nconst sprite: Sprite = new Sprite(Texture.WHITE);\n";
  const served = "import { Sprite, Texture } from '@codexo/exojs/rendering';\nconst sprite: Sprite = new Sprite(Texture.WHITE);\n";
  expect(isSameCaptureSource(authored, served)).toBe(true);
});

it('rejects executable changes, including whitespace inside a string', () => {
  expect(isSameCaptureSource('const label = "Hello world";', 'const label = "Helloworld";')).toBe(false);
  expect(isSameCaptureSource('const speed = 10;', 'const speed = 20;')).toBe(false);
});

it('normalizes trailing import commas after TypeScript erases type-only bindings', () => {
  const authored = "import {\n  Scene,\n  type Seconds,\n} from '@codexo/exojs';\nconst time: Seconds = 1;\nnew Scene();\n";
  const served = "import { Scene, type Seconds } from '@codexo/exojs';\nconst time: Seconds = 1;\nnew Scene();\n";
  expect(isSameCaptureSource(authored, served)).toBe(true);
});
