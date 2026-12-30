import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { guideText } from './guide-text';

describe('AI Guide text', () => {
  const local = (url: string): string => `./${url.replace(/^en\//, '')}`;

  it('resolves catalog categories to their real example routes', () => {
    assert.equal(
      guideText('<ExamplePreview chapter="sprites-cameras" slug="orbital-survey" />', local),
      '[Open in Playground](./playground/examples/showcase/orbital-survey/)',
    );
  });

  it('preserves the outcomes of interactive lessons in plain text', () => {
    const text = guideText('<OrbitLesson /> <ShadowDiagram /> <PredictionLesson />', local);
    assert.match(text, /eight seconds.*500-unit shadow.*one pending step/);
    assert.ok(!text.includes('<'));
  });

  it('uses the public source region and defaults to a TypeScript fence', () => {
    const source = '<SourceSnippet source="packages/create-exo-app/templates/minimal/src/main.ts" region="minimal-main" />';
    const text = guideText(source, local);

    assert.ok(text.includes('```ts\nimport { Application, Color }'));
    assert.ok(text.includes('await app.start(MainScene);'));
    assert.ok(!text.includes('#region guide:'));
  });

  it('rewrites documentation links while preserving fenced literals', () => {
    const text = guideText(
      '<NextStep href="/ExoJS/en/guide/setup/">Read the setup guide.</NextStep>\n\n```md\n[Example](/ExoJS/en/guide/setup/)\n```',
      local,
    );

    assert.equal(text, '[Read the setup guide.](./guide/setup/)\n\n```md\n[Example](/ExoJS/en/guide/setup/)\n```');
  });
});
