import { CliError } from './CliError.js';
import { readCliVersion } from './cliVersion.js';
import { ASSETS_CONTENT_USAGE, runAssetsContent } from './commands/assetsContent.js';
import { ASSETS_USAGE, runAssetsPack } from './commands/assetsPack.js';
import {
  ASSETS_INIT_USAGE,
  ASSETS_PROJECT_TYPES_USAGE,
  ASSETS_PROJECT_USAGE,
  runAssetsInit,
  runProjectAssets,
} from './commands/assetsProject.js';
import { ASSETS_KEYGEN_USAGE, runAssetsKeygen } from './commands/assetsSecurity.js';
import { ASSETS_TYPES_USAGE, runAssetsTypes } from './commands/assetsTypes.js';
import { CREATE_USAGE, runCreate } from './commands/create.js';
import { DOCTOR_USAGE, runDoctor } from './commands/doctor.js';
import { runServe, SERVE_USAGE } from './commands/serve.js';

export const USAGE = `Usage: exo <command> [options]

Commands:
  serve [dir]            Serve a built app with the right content types and the
                         cross-origin isolation headers
  create [name]          Scaffold a new app
  doctor [dir]           Check an installed project's environment
  assets init [dir]      Initialize asset configuration and generated definitions
  assets types          Generate/check/watch path types and typed import declarations
  assets analyze        Cook and compare source, storage and estimated GPU usage
  assets pack           Discover, cook and incrementally package configured ExoPacks
  assets list|inspect   Inspect logical assets and their actual stored formats
  assets verify         Verify index authentication and all payloads
  assets extract|unpack Extract actual cooked bytes into a new directory
  assets diff|compact   Compare content versions or reclaim unused pack space
  assets reconstruct    Rebuild a target using verified unchanged base blocks
  assets keygen         Create a fresh content key and durable nonce ledger

Options:
  -h, --help             Show this help, or a command's help after the command
  -v, --version          Print the version of this tool`;

const COMMAND_USAGE = new Map<string, string>([
  ['serve', SERVE_USAGE],
  ['create', CREATE_USAGE],
  ['doctor', DOCTOR_USAGE],
  ['assets', `${ASSETS_PROJECT_USAGE}\n\n${ASSETS_PROJECT_TYPES_USAGE}\n\n${ASSETS_CONTENT_USAGE}`],
]);

const SUBCOMMAND_USAGE = new Map<string, string>([
  ['assets analyze', 'Usage: exo assets analyze [--config <file>] [--target <name>] [--formats <module>] [--json]'],
  ['assets pack', `${ASSETS_PROJECT_USAGE}\n\n${ASSETS_USAGE}`],
  ['assets types', `${ASSETS_PROJECT_TYPES_USAGE}\n\n${ASSETS_TYPES_USAGE}`],
  ['assets init', ASSETS_INIT_USAGE],
  ['assets keygen', ASSETS_KEYGEN_USAGE],
  ...['list', 'inspect', 'verify', 'extract', 'unpack', 'diff', 'compact', 'reconstruct'].map(
    command => [`assets ${command}`, ASSETS_CONTENT_USAGE] as const,
  ),
]);

const wantsHelp = (argv: readonly string[]): boolean => argv.includes('--help') || argv.includes('-h');

const ASSETS_HINT = 'Use `exo assets init`, `exo assets types`, `exo assets pack`, or `exo assets --help`.';

const runAssets = (argv: readonly string[]): number | Promise<number> => {
  const subcommand = argv[0];

  if (subcommand === undefined) {
    throw new CliError('assets needs a subcommand', { hint: ASSETS_HINT });
  }

  if (subcommand === 'analyze') {
    return runProjectAssets('analyze', argv.slice(1));
  }

  if (subcommand === 'pack') {
    return argv[1] !== undefined && !argv[1].startsWith('-') ? runAssetsPack(argv.slice(1)) : runProjectAssets('pack', argv.slice(1));
  }

  if (subcommand === 'types') {
    return argv[1] !== undefined && !argv[1].startsWith('-') ? runAssetsTypes(argv.slice(1)) : runProjectAssets('types', argv.slice(1));
  }

  if (subcommand === 'init') {
    return runAssetsInit(argv.slice(1));
  }

  if (subcommand === 'keygen') {
    return runAssetsKeygen(argv.slice(1));
  }

  if (['list', 'inspect', 'verify', 'extract', 'unpack', 'diff', 'compact', 'reconstruct'].includes(subcommand)) {
    return runAssetsContent(subcommand, argv.slice(1));
  }

  throw new CliError(`unknown assets subcommand "${subcommand}"`, { hint: ASSETS_HINT });
};

/**
 * Run one `exo` invocation.
 *
 * `argv` excludes the executable and script path. Failures the caller can act on
 * are reported as a message on stderr and a non-zero result; anything else is
 * rethrown, because it is a defect in the tool rather than a usage error.
 *
 * @returns The process exit code.
 */
export const runCli = async (argv: readonly string[]): Promise<number> => {
  const [command, ...rest] = argv;

  if (command === undefined || (command.startsWith('-') && wantsHelp(argv))) {
    console.log(USAGE);

    return command === undefined ? 1 : 0;
  }

  if (command === '--version' || command === '-v') {
    console.log(readCliVersion());

    return 0;
  }

  const usage = SUBCOMMAND_USAGE.get(`${command} ${rest[0] ?? ''}`) ?? COMMAND_USAGE.get(command);

  if (usage !== undefined && wantsHelp(rest)) {
    console.log(usage);

    return 0;
  }

  try {
    switch (command) {
      case 'serve':
        return await runServe(rest);
      case 'create':
        return await runCreate(rest);
      case 'doctor':
        return runDoctor(rest);
      case 'assets':
        return await runAssets(rest);
      default:
        throw new CliError(`unknown command "${command}"`, { hint: 'Run `exo --help` to see the commands this tool accepts.' });
    }
  } catch (error: unknown) {
    if (!(error instanceof CliError)) {
      throw error;
    }

    console.error(`exo: ${error.message}`);

    if (error.hint !== undefined) {
      console.error(error.hint);
    }

    return error.exitCode;
  }
};
