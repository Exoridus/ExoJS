import { createPrivateKey, createPublicKey, randomBytes, webcrypto } from 'node:crypto';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';

import { type AssetPackBuildOptions, type AssetPackVerificationOptions, FileNonceSequence } from '@codexo/exojs-build';

import { flag, type OptionKind, parseArgs, type ParsedArgs, text } from '../args.js';
import { CliError } from '../CliError.js';

export const ASSET_SECURITY_OPTIONS: ReadonlyArray<readonly [string, OptionKind]> = [
  ['key-file', 'value'],
  ['key-id', 'value'],
  ['nonce-dir', 'value'],
  ['sign-key-file', 'value'],
  ['sign-key-id', 'value'],
  ['trust-key-file', 'value'],
  ['trust-key-id', 'value'],
  ['require-signature', 'boolean'],
];

const boundedRead = async (path: string): Promise<Buffer<ArrayBuffer>> => {
  const metadata = await stat(path);

  if (metadata.size > 1024 * 1024) {
    throw new CliError('A key file exceeds the 1 MiB input limit.');
  }

  return readFile(path);
};

/** Read secrets from files, never command-line values, public config or reports. */
export const assetSecurity = async (
  args: ParsedArgs,
  building = false,
): Promise<{ readonly build: AssetPackBuildOptions; readonly verification: AssetPackVerificationOptions }> => {
  const keyFile = text(args, 'key-file', '');
  const keyId = text(args, 'key-id', '');
  const signingFile = text(args, 'sign-key-file', '');
  const signingId = text(args, 'sign-key-id', '');
  const trustFile = text(args, 'trust-key-file', '');
  const trustId = text(args, 'trust-key-id', '');
  const trustedKeys = new Map<string, webcrypto.CryptoKey>();
  let encryption: AssetPackBuildOptions['encryption'];
  let signing: AssetPackBuildOptions['signing'];
  let keyProvider: AssetPackVerificationOptions['keyProvider'];

  if ((keyFile === '') !== (keyId === '') || (signingFile === '') !== (signingId === '') || (trustFile === '') !== (trustId === '')) {
    throw new CliError('Every key file needs its matching --key-id, --sign-key-id, or --trust-key-id.');
  }

  try {
    if (keyFile !== '') {
      const bytes = await boundedRead(resolve(keyFile));

      if (bytes.length !== 32) {
        throw new CliError('An ExoPack encryption key file must contain exactly 32 raw bytes.');
      }

      const key = await webcrypto.subtle.importKey('raw', bytes, 'AES-GCM', false, ['decrypt']);

      keyProvider = id => {
        if (id !== keyId) {
          throw new Error(`No decryption key is configured for key id "${id}".`);
        }

        return Promise.resolve(key);
      };

      if (building) {
        const nonceDirectory = text(args, 'nonce-dir', '');

        if (nonceDirectory === '') {
          throw new CliError(
            'Encrypted builds require --nonce-dir pointing to the existing shared ledger created with `exo assets keygen`.',
          );
        }

        encryption = { keyId, key: bytes, nonces: new FileNonceSequence(resolve(nonceDirectory), bytes) };
      }
    }

    if (signingFile !== '') {
      const privateKey = createPrivateKey(await boundedRead(resolve(signingFile)));
      const key = await webcrypto.subtle.importKey('pkcs8', privateKey.export({ type: 'pkcs8', format: 'der' }), 'Ed25519', false, [
        'sign',
      ]);

      signing = { keyId: signingId, key };
      trustedKeys.set(
        signingId,
        await webcrypto.subtle.importKey('spki', createPublicKey(privateKey).export({ type: 'spki', format: 'der' }), 'Ed25519', false, [
          'verify',
        ]),
      );
    }

    if (trustFile !== '') {
      const publicKey = createPublicKey(await boundedRead(resolve(trustFile)));

      trustedKeys.set(
        trustId,
        await webcrypto.subtle.importKey('spki', publicKey.export({ type: 'spki', format: 'der' }), 'Ed25519', false, ['verify']),
      );
    }
  } catch (error: unknown) {
    if (error instanceof CliError) {
      throw error;
    }

    throw new CliError(
      'Cannot read the configured key file or its algorithm is unsupported. AES keys are 32 raw bytes; signature keys use Ed25519 PEM.',
      { cause: error },
    );
  }

  const verification: AssetPackVerificationOptions = {
    ...(trustedKeys.size === 0 ? {} : { trustedKeys }),
    ...(keyProvider === undefined ? {} : { keyProvider }),
    ...(flag(args, 'require-signature') ? { requireSignature: true } : {}),
  };

  return {
    build: { ...(encryption === undefined ? {} : { encryption }), ...(signing === undefined ? {} : { signing }), verification },
    verification,
  };
};

export const ASSETS_KEYGEN_USAGE = `Usage: exo assets keygen <new-key-file> --nonce-dir <new-shared-directory> [--json]

Create a fresh AES-256 key and initialize its durable nonce ledger. Existing
keys are never overwritten. Every build machine using this key must share the
same trusted ledger; never reset, restore or clone old ledger state. If ledger
state is lost, generate a new key. Keep both outside source control.`;

export const runAssetsKeygen = async (argv: readonly string[]): Promise<number> => {
  const args = parseArgs(
    argv,
    new Map([
      ['nonce-dir', 'value'],
      ['json', 'boolean'],
    ]),
  );
  const keyPath = args.positionals[0];
  const directory = text(args, 'nonce-dir', '');

  if (keyPath === undefined || args.positionals.length !== 1 || directory === '') {
    throw new CliError('keygen requires one new key file and --nonce-dir <directory>.');
  }

  const path = resolve(keyPath);
  const nonceDirectory = resolve(directory);
  const key = randomBytes(32);
  const nonces = new FileNonceSequence(nonceDirectory, key);

  try {
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    await writeFile(path, key, { flag: 'wx', mode: 0o600 });
    await nonces.initialize();
  } catch (error: unknown) {
    throw new CliError(
      'Could not create the new key and nonce ledger. Existing files were not reset; use a new key path if initialization was interrupted.',
      { cause: error },
    );
  } finally {
    key.fill(0);
  }

  console.log(
    flag(args, 'json')
      ? JSON.stringify({ keyFile: path, nonceDirectory })
      : `Created key ${path} and nonce ledger ${nonceDirectory}. Keep them private and preserve the ledger across builds.`,
  );

  return 0;
};
