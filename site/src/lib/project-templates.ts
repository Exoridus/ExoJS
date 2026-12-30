import { createProject } from './project-files';
import { projectEngine } from './project-source';
import type { PlaygroundProject } from './project-types';

const MAIN = `import { Application, CappedResolutionCanvasSizing, Color } from '@codexo/exojs';
import { MainScene } from './scenes/MainScene';

const app = new Application({
  scenes: { MainScene },
  canvas: { width: 800, height: 600, mount: 'body', sizing: new CappedResolutionCanvasSizing() },
  clearColor: new Color(18, 23, 31),
});

await app.start(MainScene);
`;
const SCENE = `import { Color, Scene, type Seconds } from '@codexo/exojs';
import { Graphics } from '@codexo/exojs/rendering';

export class MainScene extends Scene {
  private readonly box = new Graphics();

  public override init(): void {
    this.box.fillColor = new Color(166, 235, 103);
    this.box.drawRectangle(-48, -48, 96, 96);
    this.box.setPosition(400, 300);
    this.root.addChild(this.box);
  }

  public override update(delta: Seconds): void {
    this.box.rotate(delta * 45);
  }
}
`;
const TSX_SCENE = `import { Container, Graphics } from '@codexo/exojs/rendering';
import { Color, Scene, type Seconds } from '@codexo/exojs';
import { Counter } from '../widgets/Counter';

export class MainScene extends Scene {
  private shape!: Container;

  public override init(): void {
    this.root.addChild(
      <Container x={400} y={220} ref={node => { this.shape = node; }}>
        <Graphics ref={shape => {
          shape.fillColor = new Color(166, 235, 103);
          shape.drawRectangle(-48, -48, 96, 96);
        }} />
      </Container>,
    );
    this.ui.addChild(<Counter />);
  }

  public override update(delta: Seconds): void {
    this.shape.rotate(delta * 45);
  }
}
`;
const COUNTER = `import { Button, Label, Stack } from '@codexo/exojs';
import type { JSX } from '@codexo/exojs/jsx';

// Native nodes are constructed once. Callbacks update the existing instance.
export const Counter = (): JSX.Element => {
  let count = 0;
  let label!: Label;
  return (
    <Stack x={280} y={380} spacing={12}>
      <Label text="Native ExoJS TSX" style={{ fontSize: 24 }} />
      <Label text="Count: 0" ref={node => { label = node; }} />
      <Button label="Add one" onClick={() => { label.text = 'Count: ' + (++count); }} />
    </Stack>
  );
};
`;

const CURRENT_COUNTER = `import { Button, Label, Stack } from '@codexo/exojs/ui';
import { live, Observable } from '@codexo/exojs';
import type { JSX } from '@codexo/exojs/jsx';

// Native nodes are constructed once. Observable props update them in place.
export const Counter = (): JSX.Element => {
  const count = new Observable(0);

  return (
    <Stack x={280} y={380} spacing={12}>
      <Label text="Native ExoJS TSX" style={{ fontSize: 24 }} />
      <Label text={live\`Count: \${count}\`} />
      <Stack direction="row" spacing={8}>
        <Button label="Add one" onClick={() => count.value++} />
        <Button label="Reset" visible={count.map(value => value !== 0)} onClick={() => (count.value = 0)} />
      </Stack>
    </Stack>
  );
};
`;

export const createTemplateProject = (template: string, versionId: string): PlaygroundProject => {
  const tsx = template === 'tsx';
  const blank = template === 'blank';
  const plainName = blank ? 'Untitled project' : 'Rotating shapes';
  const plainSource = blank
    ? "import { Scene } from '@codexo/exojs';\n\nexport class MainScene extends Scene {\n  public override init(): void {\n    // Add your scene nodes here.\n  }\n}\n"
    : SCENE;

  // Published snapshots through 0.22 still expose drawing classes on the root.
  const scene = tsx ? TSX_SCENE : plainSource;
  const project = createProject({
    name: tsx ? 'Native TSX studio' : plainName,
    engine: projectEngine(versionId),
    entryPath: 'src/main.ts',
    files: {
      'src/main.ts': { kind: 'text', content: MAIN },
      [tsx ? 'src/scenes/MainScene.tsx' : 'src/scenes/MainScene.ts']: {
        kind: 'text',
        content: versionId === 'current' ? scene : scene.replace('@codexo/exojs/rendering', '@codexo/exojs'),
      },
      ...(tsx
        ? { 'src/widgets/Counter.tsx': { kind: 'text' as const, content: versionId === 'current' ? CURRENT_COUNTER : COUNTER } }
        : {}),
    },
    folders: ['public/assets'],
  });

  return { ...project, preferences: { autoRun: true, layout: 'split', order: 'editor-first' } };
};
