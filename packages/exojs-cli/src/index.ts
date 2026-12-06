// @codexo/exojs-cli - side-effect-free entry. The executable is `./exo.ts`.

export { flag, integer, type OptionKind, type OptionSpec, parseArgs, type ParsedArgs, text } from './args.js';
export { type AssetTypesInput, type AssetTypesProblem, type AssetTypesResult, AUDIO_EXTENSIONS, generateAssetTypes } from './assetTypes.js';
export { type BrowserTarget, type BrowserTargetReport, evaluateBrowserTargets } from './browserTargets.js';
export { runCli, USAGE } from './cli.js';
export { CliError, type CliErrorOptions } from './CliError.js';
export { readCliVersion } from './cliVersion.js';
export { ASSETS_USAGE, runAssetsPack } from './commands/assetsPack.js';
export {
  ASSETS_TYPES_USAGE,
  type AssetTypesWatcher,
  type AssetTypesWatchOptions,
  generateAssetTypesModule,
  listAssetFiles,
  runAssetsTypes,
  watchAssetTypes,
} from './commands/assetsTypes.js';
export { CREATE_USAGE, runCreate } from './commands/create.js';
export { DOCTOR_USAGE, runDoctor } from './commands/doctor.js';
export { runServe, SERVE_USAGE } from './commands/serve.js';
export { contentTypeFor, DEFAULT_CONTENT_TYPE } from './contentTypes.js';
export { startStaticServer, type StaticServer, type StaticServerOptions } from './staticServer.js';
