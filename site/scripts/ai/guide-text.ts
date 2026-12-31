import { getRunnableExamples } from '../../src/lib/examples-catalog';
import { extractSnippetRegion } from '../../src/lib/source-snippets';

const attribute = (tag: string, key: string, fallback?: string): string => {
  const value = new RegExp(`\\b${key}="([^"]+)"`).exec(tag)?.[1] ?? fallback;

  if (!value) {
    throw new Error(`Expected "${key}" on ${tag}`);
  }

  return value;
};

export const guideText = (mdx: string, relativeLink: (url: string) => string): string => {
  const body = mdx.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '');
  const chunks = body.split(/(^ {0,3}(?:`{3,}|~{3,}).*$)/m);
  let fence: string | undefined;

  return chunks
    .map((chunk, index) => {
      if (index % 2 !== 0) {
        const marker = /^\s*(`+|~+)/.exec(chunk)?.[1];

        if (!fence) {
          fence = marker;
        } else if (marker && marker[0] === fence[0] && marker.length >= fence.length && chunk.trim() === marker) {
          fence = undefined;
        }

        return chunk;
      }

      if (fence) {
        return chunk;
      }

      return chunk
        .replace(/^import .+;[ \t]*$/gm, '')
        .replace(/<OrbitLesson\s*\/>/g, 'Compare radii 166 and 0 at 45 degrees per second. Both turns take eight seconds.')
        .replace(/<ShadowDiagram\s*\/>/g, 'A 100-unit wall at distance 80 projects a 500-unit shadow at distance 400.')
        .replace(
          /<PredictionLesson\s*\/>/g,
          'After Ack 1 the client has one pending step. With the gate closed the server is at 4 and the client at 3. With it open they are at 5 and 4.',
        )
        .replace(/<SourceSnippet\b[^>]*?\/>/g, tag => {
          const source = attribute(tag, 'source');

          if (!/^(?:examples|packages|site\/src\/snippets)\/[\w./-]+$/.test(source) || source.split('/').includes('..')) {
            throw new Error(`Invalid public snippet path: ${source}`);
          }

          const marker = '`'.repeat(3);

          return `\n\n${marker}${attribute(tag, 'language', 'ts')}\n${extractSnippetRegion(source, attribute(tag, 'region'))}\n${marker}\n\n`;
        })
        .replace(/<ExamplePreview\b[^>]*?\/>/g, tag => {
          const chapter = attribute(tag, 'chapter');
          const slug = attribute(tag, 'slug');
          const examples = getRunnableExamples();
          const match =
            examples.find(example => example.path === `${chapter}/${slug}.js`) ??
            examples.find(example => example.chapter === chapter && example.slug === slug);
          const location = match
            ? `playground/examples/${match.path.replace(/\.js$/, '')}/`
            : `playground/?version=current&example=${chapter}/${slug}`;

          return `[Open in Playground](${relativeLink(location)})`;
        })
        .replace(/<NextStep\b[^>]*>([\s\S]*?)<\/NextStep>/g, (tag, content: string) => {
          const href = attribute(tag, 'href');
          const url = href.startsWith('/ExoJS/') ? relativeLink(href.slice('/ExoJS/'.length)) : href;

          return `[${content.trim()}](${url})`;
        })
        .replace(/<(?:TryIt|NextStep|GuideLab|GuideDiagram|ParityMatrix)\b[^>]*?\/>|<\/?Callout\b[^>]*>|<a id="[^"]+"><\/a>/g, '')
        .replace(/\]\(\/ExoJS\/([^\s)]+)\)/g, (_, url: string) => `](${relativeLink(url)})`);
    })
    .join('')
    .trim();
};
