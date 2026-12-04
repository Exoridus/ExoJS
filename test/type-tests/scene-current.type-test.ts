import { type Application, Scene, SceneDirector } from '@codexo/exojs';

class Title extends Scene {}

class Level extends Scene<{ level: number }> {
  public score = 0;
}

declare const app: Application;

const director = new SceneDirector(app, { title: Title, level: { scene: Level } });
const scene: Scene | null = director.currentScene;
const score: number | undefined = scene instanceof Level ? scene.score : undefined;

// @ts-expect-error - narrow the current scene with instanceof
director.current(Level);

void score;
