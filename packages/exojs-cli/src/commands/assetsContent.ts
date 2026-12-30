import { resolve } from 'node:path';

import {
  type AssetPackVerificationOptions,
  compactAssetPack,
  diffAssetPacks,
  extractAssetPack,
  inspectAssetPack,
  reconstructAssetPack,
  verifyAssetPack,
} from '@codexo/exojs-build';

import { flag, parseArgs, type ParsedArgs, text } from '../args.js';
import { CliError } from '../CliError.js';
import { ASSET_SECURITY_OPTIONS, assetSecurity } from './assetsSecurity.js';

export const ASSETS_CONTENT_USAGE = `Usage: exo assets list <pack> [--json]
       exo assets inspect <pack> [--json]
       exo assets verify <pack> [--json]
       exo assets extract <pack> <logical-key> --out <new-directory> [--json]
       exo assets unpack <pack> --out <new-directory> [--json]
       exo assets diff <old-pack> <new-pack> [--json]
       exo assets compact <pack> --out <new-pack> [--json]
       exo assets reconstruct <base-pack> <target-pack> --out <new-pack> [--json]

Extraction writes actual cooked bytes and suffixes, never promises original
source reconstruction. Inspect/list validate the header and index; verify also
reads and authenticates all payloads. Compaction preserves encrypted blocks.
Signed packs require a trusted --trust-key-file <Ed25519-public.pem> with
--trust-key-id <id>. Encrypted reads require --key-file <raw32> --key-id <id>.
Use --require-signature to reject unsigned content. Secrets are never accepted
as command-line values. Compaction of signed content needs --sign-key-file and
--sign-key-id because changing the physical layout changes authenticated metadata.`;

const displayPack = async (
  command: string,
  input: string,
  args: ParsedArgs,
  verification: AssetPackVerificationOptions,
): Promise<number> => {
  const inspected = await inspectAssetPack(input, verification);

  if (flag(args, 'json')) {
    console.log(JSON.stringify(command === 'list' ? inspected.manifest.entries : inspected));

    return 0;
  }

  if (command === 'inspect') {
    console.log(JSON.stringify({ header: inspected.header, ...inspected.summary }, null, 2));
  }

  for (const entry of inspected.manifest.entries) {
    console.log(`${entry.key}\t${entry.type}\t${entry.format}\t${entry.size} decoded bytes`);
  }

  return 0;
};

const printContentResult = (result: unknown, json: boolean): void => {
  console.log(JSON.stringify(result, undefined, json ? undefined : 2));
};

export const runAssetsContent = async (command: string, argv: readonly string[]): Promise<number> => {
  const args = parseArgs(argv, new Map([['out', 'value'], ['json', 'boolean'], ...ASSET_SECURITY_OPTIONS]));
  const count = ['diff', 'reconstruct', 'extract'].includes(command) ? 2 : 1;
  const inputArg = args.positionals[0];

  if (args.positionals.length !== count || inputArg === undefined) {
    throw new CliError(`assets ${command} requires ${count} positional argument(s).`, { hint: ASSETS_CONTENT_USAGE });
  }

  const input = resolve(inputArg);
  const other = args.positionals[1] ?? '';
  const destination = text(args, 'out', '');

  if (['extract', 'unpack', 'compact', 'reconstruct'].includes(command) && destination === '') {
    throw new CliError(`assets ${command} requires --out <new destination>.`);
  }

  try {
    const security = await assetSecurity(args);
    let result: unknown;

    switch (command) {
      case 'inspect':
      case 'list':
        return await displayPack(command, input, args, security.verification);
      case 'verify':
        result = await verifyAssetPack(input, security.verification);
        break;
      case 'extract':
      case 'unpack':
        result = await extractAssetPack(input, resolve(destination), {
          ...security.verification,
          ...(command === 'extract' ? { keys: [other] } : {}),
        });
        break;
      case 'diff':
        result = await diffAssetPacks(input, resolve(other), security.verification);
        break;
      case 'compact': {
        const compacted = await compactAssetPack(input, resolve(destination), {
          ...security.verification,
          ...(security.build.signing === undefined ? {} : { signing: security.build.signing }),
        });
        const { manifest: _manifest, ...summary } = compacted;

        result = summary;
        break;
      }
      case 'reconstruct':
        result = await reconstructAssetPack(input, resolve(other), resolve(destination), security.verification);
        break;
      default:
        throw new CliError(`Unknown content command "${command}".`);
    }

    printContentResult(result, flag(args, 'json'));

    return 0;
  } catch (error: unknown) {
    throw error instanceof CliError ? error : new CliError(error instanceof Error ? error.message : String(error), { cause: error });
  }
};
