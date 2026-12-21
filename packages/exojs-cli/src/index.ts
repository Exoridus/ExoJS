// @codexo/exojs-cli - side-effect-free entry. The executable is `./exo.ts`.

export { flag, integer, type OptionKind, type OptionSpec, parseArgs, type ParsedArgs, text } from './args.js';
export { type BrowserTarget, type BrowserTargetReport, evaluateBrowserTargets } from './browserTargets.js';
export { runCli, USAGE } from './cli.js';
export { CliError, type CliErrorOptions } from './CliError.js';
export { readCliVersion } from './cliVersion.js';
export { ASSETS_CONTENT_USAGE, runAssetsContent } from './commands/assetsContent.js';
export { ASSETS_USAGE, runAssetsPack } from './commands/assetsPack.js';
export {
  ASSETS_INIT_USAGE,
  ASSETS_PROJECT_TYPES_USAGE,
  ASSETS_PROJECT_USAGE,
  runAssetsInit,
  runProjectAssets,
} from './commands/assetsProject.js';
export { ASSETS_KEYGEN_USAGE, runAssetsKeygen } from './commands/assetsSecurity.js';
export {
  ASSETS_TYPES_USAGE,
  type AssetsTypesRunOptions,
  type AssetTypesWatcher,
  type AssetTypesWatchOptions,
  generateAssetTypesModule,
  loadAssetFormats,
  runAssetsTypes,
  watchAssetTypes,
} from './commands/assetsTypes.js';
export { CREATE_USAGE, runCreate } from './commands/create.js';
export { DOCTOR_USAGE, runDoctor } from './commands/doctor.js';
export { runServe, SERVE_USAGE } from './commands/serve.js';
export { contentTypeFor, DEFAULT_CONTENT_TYPE } from './contentTypes.js';
export { startStaticServer, type StaticServer, type StaticServerOptions } from './staticServer.js';
