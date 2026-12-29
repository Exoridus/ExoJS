import { file, glob } from 'astro/loaders';
import { z } from 'astro/zod';
import { defineCollection } from 'astro:content';

import { apiSymbolSchema } from './lib/api-schema';

// Guide ordering, grouping, and learning metadata live in
// src/lib/guide-structure.ts (the single source of truth, reconciled with these
// files by test/site/guide-structure.test.ts). Frontmatter only carries the
// prose that belongs next to the content: a title and a one-line description.
const guide = defineCollection({
  loader: glob({ base: './src/content/guide', pattern: '**/*.{md,mdx}' }),
  schema: z.object({
    title: z.string().min(1),
    description: z.string().min(1),
  }),
});

// The generator and the collection validate each slug against the same schema.
const api = defineCollection({
  loader: file(process.env.EXOJS_BUILD_API ?? './.api-cache/api.json'),
  schema: apiSymbolSchema,
});

const blog = defineCollection({
  loader: glob({ base: './src/content/blog', pattern: '**/*.mdx' }),
  schema: z.object({
    title: z.string().min(1),
    description: z.string().min(1),
    date: z.iso.date(),
    topic: z.string().min(1),
    kind: z.enum(['Release', 'Engineering', 'Showcase']).default('Release'),
    release: z
      .string()
      .regex(/^v\d+\.\d+\.\d+$/)
      .optional(),
    interaction: z.string().min(1),
    cover: z.string().regex(/^[a-z0-9-]+\.(webp|svg)$/),
  }),
});

export const collections = { guide, api, blog };
