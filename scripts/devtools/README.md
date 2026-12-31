# ExoJS Inspector

A local development extension for one registered ExoJS spatial world. The game opts in, owns every object and keeps rendering during captures. This prototype lives beside the networking lab. It adds no Core imports, exported entry points, install hooks or runtime dependencies to a game.

## Try it

From a bootstrapped ExoJS checkout, run `node --import tsx scripts/devtools/build.ts --serve`. The output is under `.workspace/devtools/`. To build without serving, omit `--serve`. Keep the server running for the steps below.

- **Chrome or Chromium**. Open `chrome://extensions`, enable Developer mode, select **Load unpacked** and choose the generated `chrome` directory.
- **Firefox**. Open `about:debugging#/runtime/this-firefox`, choose **Load Temporary Add-on** and select `firefox/manifest.json`. Temporary installation lasts until removal or browser restart. Allow the local site if Firefox prompts.
- Navigate to [Breakwater](http://127.0.0.1:8177/) after installing. Open DevTools and select **ExoJS** in the tab strip or overflow menu. Reopen DevTools after reloading the extension. On navigation or a missing connection, load the game and use **Reconnect**.
- The [embedded mode](http://127.0.0.1:8177/?panel) exercises the same UI and page adapter without the browser relay. Use one inspector at a time. Add `backend=webgpu` for an explicit WebGPU request or `reduced` for smaller render targets. WebGL2 is the default. The optional `timing` flag requests device timestamps if supported.

## Debug a frame

1. **Pick** the amber craft or its cockpit. The tree opens to the mesh and the breadcrumb retains the path. Try `Wake 638` or `#14` in the search field. Enter reveals a result and Escape clears the filter. A narrow panel has a **Tree** toggle.
2. Follow the geometry link to other borrowers. The sample tracks the source buffers and the two spatial render targets. The geometry belongs to the scene and the targets belong to their views. A source size cannot establish residency on its own.
3. **Capture frame**, then **Run sonar** in the game and capture again. Check the additional view and its draws. Select **Frame** and choose the view to inspect opaque, shadow and transparent work. A separate clear or composite can contribute more draws. **Pause sonar** removes that work. **Resources** shows the idle texture still owned by the view. **Release target** destroys the secondary view. Verify the backend estimate falls.
4. Choose **Manta** or **Kestrel** and open **Network**. Both clients run against an authoritative ExoJS server using independent in-memory links. Steer with WASD and the arrows. Choose **Mobile**, then **Request boost**. The client predicts extra thrust. The existing mission authority accepts the input sequence and limits speed. Follow the acknowledged input, replay length and correction. Switch between predicted, delayed interpolated and latest server presentation. Reconnect starts a fresh session.
5. The inspector retains 60 live samples and the two latest frame captures. **Export JSON** saves just the captures, including pass counters by submission index, target dimensions, peer counters and correction evidence. No resource labels, scene names, packet contents, URLs or pixels are exported. Export before hiding the panel or navigating.

## Integration and limits

See `demo.ts` for integration. Construct `SpatialInspector` only in development, pass the active view, canvas, outline and initial node, and register it with `inspect(observer, authorize)`. Forward pick input only while inspecting. Call `probe.render(view, context)` at each view submission and `probe.finish` after drawing, once per frame. Finish reads the engine counters in the same turn after the synchronous backend flush. Call `invalidate()` after structural, naming, material, geometry or peer changes. Dispose the bridge on scene destruction. Never register the demo's optional Lab in production.

- **Access**. A static content script is limited to HTTP localhost and 127.0.0.1. The extension panel addresses the inspected tab's top frame through the Chrome MV3 worker or the Firefox event page. No arbitrary evaluation, scripting, debugger, storage, network interception or remote services. The same-window, exact-origin handshake transfers a private port. The application authorizes attachment. All scripts already running in the page share its trust boundary and can impersonate a local inspector. Use a dedicated, trusted development origin. There is no remote authentication or gameplay authority in this bridge.
- **Bounds**. One connection per page. Poll every 260 ms while shown. On hide, port closure or lease expiry, detach the probe, remove highlighting and discard samples. The bridge sends the hierarchy on attachment or invalidation, then selected object and frame summaries. Limits are 4,096 indexed nodes, 100 shown rows per page, 16 submitted views, 48 characters per label, 600,000 UTF-16 code units per response and two peers. A plus sign marks a partial tree when the node or encoded size limit is reached. The game can keep running under the chosen simulation profile when the panel closes.
- **Attribution**. The demo uses full-viewport orthographic views and standard indexed meshes. A projected world box marks the selected mesh. Source triangles precede culling and batching. Counts and CPU submission times refer to whole views. Only the engine's complete, asynchronous samples supply GPU time, with a separate source frame. WebGL2 measures a GL stream, WebGPU measures render passes. Both may be unavailable. No global interception, individual GPU draw timing, hardware VRAM or shader-source capture. Target figures assume the fixture's single-sample RGBA8 base level. Backend and spatial estimates have separate scopes.
- **Network Lab**. The existing step protocol is ordered. FaultLink bounds outgoing messages by 128 packets and 64 KiB, preserves FIFO, applies latency, jitter, serialization delay and a retry penalty for loss. A separate latest-only probe can actually drop, duplicate and reorder. Profiles in `protocol.ts` restart the two links and deterministic random streams. For identical input and time steps use the automated checks. The panel's live controls change presentation without turning off reconciliation. No WebSocket interception, remote traffic, voice data or WAN emulation.

## Checks

Run from the repository root. Browser checks need Playwright Chromium and exercise the embedded panel. Add `--extension` to test capture, reload, reconnect and detach through the unpacked Chromium service worker and content script. The harness supplies the inspected tab ID and visibility event in a disposable profile. Check the native DevTools tab separately. Set `EXOJS_CHROMIUM` to an installed executable if necessary. The optional `EXOJS_SINGLE_PROCESS=1` is for constrained, isolated headless test hosts only.

```sh
node --import tsx scripts/devtools/build.ts
pnpm exec tsc -p scripts/devtools
node --conditions=@codexo/exojs-source --import tsx --test scripts/devtools/checks.ts
node --import tsx scripts/devtools/browser-check.ts --extension
node --import tsx scripts/devtools/browser-check.ts --webgpu
```

For a local CPU comparison, open `?measure&off`, `?measure`, and `?measure&panel` sequentially, then reverse the order. The first omits the observer, the second leaves it unattached, and the third samples it. After 20 warm-up frames and 90 measured frames inspect the status element's `data-result` attribute. This measures engine CPU through flush and the backend resource estimate. It excludes post-frame serialization and DevTools UI work. The panel separately reports the prior snapshot assembly and send time. Browser clocks may round short durations to zero.
