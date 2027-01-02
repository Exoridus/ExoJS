import type { ReactNode } from 'react';

/** Symbols of the interface: one stroke with square ends and sharp corners, like the letters of the wordmark. */
const SHAPES = {
  back: <path d="M16.5 10h-13m5.5-6-6 6 6 6" />,
  check: <path d="m3.5 10.5 4.5 4.5 8.5-10" />,
  code: <path d="m6.5 5-5 5 5 5m7-10 5 5-5 5" />,
  close: <path d="m4.5 4.5 11 11m0-11-11 11" />,
  copy: <path d="M7.5 7.5h9v9h-9zM12.5 4.5v-1h-9v9h1" />,
  down: <path d="m4.5 7.5 5.5 5.5 5.5-5.5" />,
  files: <path d="M6.5 6.5V2.5h7l3 3v8h-3M3.5 6.5h7l3 3v8h-10z" />,
  library: <path d="M3 3.5h3.5v13H3zM6.5 3.5H10v13H6.5zM11.8 4.5l3.3-.9 2.9 12.5-3.3.9z" />,
  list: <path d="M7.5 5H17M7.5 10H17M7.5 15H17M3 5h1.5M3 10h1.5M3 15h1.5" />,
  menu: <path d="M3 5.5h14M3 10h14M3 14.5h14" />,
  moon: <path d="M13.6 2.4A8 8 0 1 0 17.6 13.2 7 7 0 0 1 13.6 2.4Z" fill="currentColor" stroke="none" />,
  play: <path d="M6 3.5v13l10.5-6.5z" fill="currentColor" />,
  reset: <path d="M4 4v4.5h4.5M4.6 8.3a6.3 6.3 0 1 1-.7 3.7" />,
  search: <path d="M13.5 13.5 18 18M15 8.75a6.25 6.25 0 1 1-12.5 0 6.25 6.25 0 0 1 12.5 0Z" />,
  sun: (
    <>
      <circle cx="10" cy="10" r="3.4" fill="currentColor" stroke="none" />
      <path d="M10 1.8v2.4m0 11.6v2.4M1.8 10h2.4m11.6 0h2.4M4.2 4.2l1.7 1.7m8.2 8.2 1.7 1.7m0-11.6-1.7 1.7m-8.2 8.2-1.7 1.7" />
    </>
  ),
  wave: <path d="M2.5 8.5v3M6 5.5v9M9.5 2.5v15M13 6.5v7M16.5 8.5v3" />,
  window: <path d="M2.5 3.5h15v13h-15zM2.5 7.5h15" />,
} satisfies Record<string, ReactNode>;

export type GlyphName = keyof typeof SHAPES;

export const Glyph = ({ name, size = 18 }: { name: GlyphName; size?: number }): JSX.Element => (
  <svg
    viewBox="0 0 20 20"
    width={size}
    height={size}
    aria-hidden="true"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.7"
    strokeLinecap="square"
    strokeLinejoin="miter"
  >
    {SHAPES[name]}
  </svg>
);
