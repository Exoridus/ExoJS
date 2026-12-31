// Type contract for `@codexo/exojs-react`'s public hook/component props: the
// canvas-ownership `Omit` on `ExoApplicationOptions`/`ExoCanvasProps`
// (`element`/`mount`/`ref`/`width`/`height` are hook-managed, not
// caller-supplied), the zero-arg `Scene`-subclass constructor
// `SceneDeclarationProps.component`/`useScene` require, the class witness `useActiveScene`
// narrows by, and the `Signal`-or-nullish
// shape `useSignal` accepts. Compiled by this package's own `tsconfig.test.json`
// via `pnpm --filter @codexo/exojs-react typecheck`, against the package
// sources rather than its built declarations.

import { Scene, type Signal } from '@codexo/exojs';
import {
  type ExoApplicationOptions,
  type ExoCanvasProps,
  type SceneDeclarationProps,
  type ScenesProps,
  useActiveScene,
  useExoApp,
  type UseExoApplicationResult,
  useScene,
  useSignal,
} from '@codexo/exojs-react';

class GameScene extends Scene {}
class NotAScene {}
class SceneNeedingArgs extends Scene {
  public constructor(public readonly level: number) {
    super();
  }
}

// ── ExoApplicationOptions: canvas.element/mount are hook-managed, not caller-supplied ──
const validAppOptions: ExoApplicationOptions = { canvas: { width: 800, height: 600 } };
void validAppOptions;
// @ts-expect-error - `canvas.element` is bound internally by the hook's own canvasRef.
const withElement: ExoApplicationOptions = { canvas: { element: undefined as unknown as HTMLCanvasElement } };
void withElement;
// @ts-expect-error - `canvas.mount` has no meaning once the hook owns the canvas element.
const withMount: ExoApplicationOptions = { canvas: { mount: '#app' } };
void withMount;

declare const appResult: UseExoApplicationResult;
const app: UseExoApplicationResult['app'] = appResult.app;
void app;

// useExoApp() (unlike the context it wraps) never returns null - it throws
// outside an <ExoCanvas> tree instead.
const strictApp = useExoApp();
void strictApp;

// ── ExoCanvasProps: canvasProps forbids ref/width/height (engine-managed) ──
const validCanvasProps: ExoCanvasProps = { canvasProps: { className: 'game-canvas' } };
void validCanvasProps;
// @ts-expect-error - width is derived from the Application, not settable on the DOM canvas directly.
const canvasPropsWithWidth: ExoCanvasProps = { canvasProps: { width: 800 } };
void canvasPropsWithWidth;
// @ts-expect-error - ref is owned by useExoApplication's canvasRef.
const canvasPropsWithRef: ExoCanvasProps = { canvasProps: { ref: undefined as unknown as never } };
void canvasPropsWithRef;

// ── SceneDeclarationProps.component / useScene: a zero-arg Scene subclass constructor ──
const sceneDeclaration: SceneDeclarationProps = { name: 'game', component: GameScene };
void sceneDeclaration;
// @ts-expect-error - component must extend Scene.
const nonSceneDeclaration: SceneDeclarationProps = { name: 'bad', component: NotAScene };
void nonSceneDeclaration;
// @ts-expect-error - component must be a zero-argument constructor.
const argfulSceneDeclaration: SceneDeclarationProps = { name: 'bad', component: SceneNeedingArgs };
void argfulSceneDeclaration;

useScene(GameScene);
// @ts-expect-error - useScene's SceneClass must extend Scene.
useScene(NotAScene);
// @ts-expect-error - useScene's SceneClass must be zero-argument.
useScene(SceneNeedingArgs);

const scenesDeclaration: ScenesProps = { active: 'game' };
void scenesDeclaration;
// @ts-expect-error - `active` selects a scene by name and must be a string.
const badScenesDeclaration: ScenesProps = { active: 1 };
void badScenesDeclaration;

// ── useActiveScene: unnarrowed, or narrowed by a runtime class witness ──
class OtherScene extends Scene {
  public readonly other = true;
}
abstract class BaseLevelScene extends Scene {}

const anyActive: Scene | null = useActiveScene();
void anyActive;
// @ts-expect-error - without a class witness the result is only a Scene.
const assertedActive: OtherScene | null = useActiveScene();
void assertedActive;
// @ts-expect-error - there is no free result type argument; narrowing needs the class witness.
useActiveScene<OtherScene>();

const narrowedActive: GameScene | null = useActiveScene(GameScene);
void narrowedActive;
const abstractNarrowed: BaseLevelScene | null = useActiveScene(BaseLevelScene);
void abstractNarrowed;
const argfulNarrowed: SceneNeedingArgs | null = useActiveScene(SceneNeedingArgs);
void argfulNarrowed;
// @ts-expect-error - the result is narrowed to the witness class, not another scene type.
const mismatchedActive: OtherScene | null = useActiveScene(GameScene);
void mismatchedActive;
// @ts-expect-error - the witness must be a Scene class.
useActiveScene(NotAScene);

// ── useSignal: accepts a Signal, or null/undefined before one exists ──
declare const signal: Signal<[]>;
useSignal(signal, () => 1);
useSignal(null, () => 1);
useSignal(undefined, () => 1);
// @ts-expect-error - a plain object is not a Signal.
useSignal({ notASignal: true }, () => 1);

export { app };
