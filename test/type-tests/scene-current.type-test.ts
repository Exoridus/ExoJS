import { type Application, Scene, SceneDirector } from '@codexo/exojs';

class Title extends Scene {
  public title = 'Menu';
}

class Level extends Scene<{ level: number }> {
  public score = 0;
}

class Unregistered extends Scene<{ token: string }> {
  public token = '';
}

class NotScene {}

declare const app: Application;

const director = new SceneDirector(app, { title: Title, level: { scene: Level } });
const title: Title | null = director.current(Title);
const level: Level | null = director.current(Level);
const legacy: Scene | null = director.currentScene;
const score: number | undefined = director.current(Level)?.score;

// @ts-expect-error - no caller-selected unchecked scene cast
director.current<Level>();
// @ts-expect-error - not a registered distinguishable scene type
director.current(Unregistered);
// @ts-expect-error - queries take a constructor, not an instance
director.current(new Level());
// @ts-expect-error - queries only accept native Scene constructors
director.current(NotScene);
// @ts-expect-error - the returned scene keeps its inferred concrete type
const wrong: Title | null = director.current(Level);

const untyped = new SceneDirector(app);
const loose: Unregistered | null = untyped.current(Unregistered);

interface Registry {
  readonly title: typeof Title;
  readonly level: { readonly scene: typeof Level };
}

declare const registered: SceneDirector<Registry>;
const fromInterface: Level | null = registered.current(Level);

void [title, level, legacy, score, wrong, loose, fromInterface];
