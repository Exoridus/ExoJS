import { readFileSync } from 'node:fs';

import type { APIRoute } from 'astro';

const versions = { fox: '0.22.0', pulse: '0.21.0', orbit: '0.20.0', flare: '0.19.0', sweep: null };
export const getStaticPaths = () => Object.entries(versions).map(([scene, version]) => ({ params: { scene }, props: { version } }));

export const GET: APIRoute = ({ params, props }) => {
  const name = params.scene!;
  const version = props.version as string | null;
  const source = readFileSync(name === 'sweep' ? 'src/lib/blog-audio.ts' : `historical/${name}.${name === 'pulse' ? 'tsx' : 'ts'}`, 'utf8');
  const notes = [
    `// Vite + TypeScript. Install @codexo/exojs@${version ?? ''}. Use automatic JSX for .tsx.`,
    '// Call await stage(mount, controller.signal) from a user gesture.',
    '// Call action(index) on the returned object and controller.abort() on exit.',
  ];

  if (name === 'fox' || name === 'orbit') {
    notes.push(`// Save ../${name === 'fox' ? 'fox.glb' : 'gem.png'} under public/blog/.`);
  }

  if (name === 'fox') {
    notes.push('// Pass true as the third stage argument for the Afterglow shot.');
  }

  const body = version ? `${notes.join('\n')}\n${source.replaceAll(/exojs-0\d\d/g, '@codexo/exojs')}` : source;

  return new Response(body, { headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
};
