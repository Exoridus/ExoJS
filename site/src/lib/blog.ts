import { getCollection } from 'astro:content';

import { siteBuild } from './site-build-info';

// Only the continuously updated channel owns the publication archive. Frozen
// Stable builds send readers through the matching index. Local builds stand alone.
export const blogRedirect = import.meta.env.PROD && siteBuild.basePath === '/ExoJS/' && siteBuild.channel === 'stable';

export const blogRoot = `${siteBuild.basePath}blog/`;

export const posts = async () => (await getCollection('blog')).sort((a, b) => b.data.date.localeCompare(a.data.date));
