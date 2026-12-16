---
name: exojs-assets
description: Load, share, preload, and dispose ExoJS assets or build and deploy a standalone application.
---

# ExoJS assets and production builds

Read the [version and resource map](references/resources.md) and check the package lockfile before choosing asset or build APIs.

- Use `scene.assets.load` for required scene-owned content and await it in `load()`. Use the application's asset owner when the resource must survive scene changes. Path-backed visuals can load on demand; await readiness when simulation or layout depends on dimensions or data.
- Prefer typed descriptors and catalog entries when paths alone are ambiguous. Subscribe to failures at the owning boundary and distinguish a placeholder from a ready resource. Keep borrowed textures alive until their last consumer. Release the owning scope or explicitly destroy manually owned resources.
- Use the matching typed formats or adapter for external content. Check the public CLI and build package entries before advising on cooking or packaging commands. An unlisted package or subpath needs evidence from the installed version.
- Build a matching starter with `npm run build` and serve its `dist/` over HTTP. Test the production preview, confirming the loader base, case-sensitive paths, asset MIME types and response bodies. Use a release's Full ZIP vendor files with import maps if a bundler is unsuitable.

Use the lazy-sprite example to observe ownership and readiness. Read the deployment guide before setting a non-root base path.
