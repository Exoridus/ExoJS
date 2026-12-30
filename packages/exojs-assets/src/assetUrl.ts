export const assetUrl = (path: string): string => new URL(path, new URL(/* @vite-ignore */ '../media/', import.meta.url)).href;
