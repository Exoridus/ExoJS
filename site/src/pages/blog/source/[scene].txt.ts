import { readFileSync } from 'node:fs';

import type { APIRoute } from 'astro';

import { blogRedirect } from '../../../lib/blog';

export const getStaticPaths = () => (blogRedirect ? [] : ['fox', 'pulse', 'orbit', 'flare', 'sweep'].map(scene => ({ params: { scene } })));

export const GET: APIRoute = ({ params }) => {
  const name = params.scene!;
  const source = readFileSync(name === 'sweep' ? 'src/lib/blog-audio.ts' : `historical/${name}.${name === 'pulse' ? 'tsx' : 'ts'}`, 'utf8');

  return new Response(source, { headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
};
