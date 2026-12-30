# ExoJS brand assets

Served from `/ExoJS/brand/`. Every file with the wordmark or the mark is drawn from `site/src/brand/letterforms.json`; do not edit them by hand.

| File                       | Use                                                                          |
| -------------------------- | ---------------------------------------------------------------------------- |
| `wordmark.svg`             | The wordmark in the colour of the text around it (`currentColor`).           |
| `wordmark-ExoJS.svg`       | The wordmark for dark grounds, for places that cannot set a colour.          |
| `wordmark-ExoJS-mono.svg`  | The same as `wordmark.svg`. The project README links to this name.           |
| `mark.svg`                 | The mark, the first letter of the wordmark, in the colour of the text.       |
| `icon.svg`                 | Ink on amber, with the margin app icons need.                                |
| `icon-dusk.svg`            | Amber on the ground of the evening, where amber would be too loud.           |
| `icon-mono.svg`            | White on black, for a single colour.                                         |
| `companion/`               | The figure beside notes in the Guide.                                        |

`site/public/` holds the icons a browser or a phone asks for: `favicon.svg`, `favicon.ico` (16, 32 and 48 pixels), `favicon-96x96.png`, `apple-touch-icon.png`, `icon-192.png` and `icon-512.png`. `site/src/layouts/AppShell.astro` and `site/public/site.webmanifest` refer to them.

The mark stands on whole units, so the favicon stays sharp at 16, 32 and 48 pixels. Leave one unit, the width of a stroke, free around it. Do not turn, stretch or outline the wordmark or the mark.

For a README shown on both GitHub and npm, use the light lettering on dark backgrounds and the mono file on light backgrounds. Keep the original aspect ratio. `companion-hero.webp` is the transparent waving companion. Link to the shared files at the same revision so a release and a development checkout can display different generations of the artwork.

After a change to the letterforms:

```sh
pnpm --filter @codexo/exojs-examples brand:build
pnpm --filter @codexo/exojs-examples brand:icons
```

The standing letters of the homepage come from the same file. `site/scripts/home/README.md` says how.
