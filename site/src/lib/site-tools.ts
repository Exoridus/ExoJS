export interface SiteTool {
  readonly href: string;
  readonly title: string;
  readonly text: string;
  readonly icon: 'library' | 'wave' | 'window';
}

/** The standalone tools under `tools/`, in the order the menus list them. */
export const siteTools = (baseUrl: string): readonly SiteTool[] => [
  {
    href: `${baseUrl}tools/asset-browser/`,
    title: 'Asset Browser',
    text: 'Find sprites, sounds and models of the example library, with the code to load them.',
    icon: 'library',
  },
  {
    href: `${baseUrl}tools/widget-lab/`,
    title: 'Widget Lab',
    text: 'Every widget of the native UI in every state, live in the engine.',
    icon: 'window',
  },
  {
    href: `${baseUrl}tools/music-studio/`,
    title: 'Music Studio',
    text: 'Arrange loops and instruments, listen to them and export the result.',
    icon: 'wave',
  },
];
