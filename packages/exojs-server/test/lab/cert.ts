import { execFileSync } from 'node:child_process';
import { X509Certificate } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const certificate = () => {
  const tmp = mkdtempSync(join(tmpdir(), 'exo-server-'));
  const cert = join(tmp, 'cert.pem'),
    key = join(tmp, 'key.pem');

  try {
    execFileSync(
      'openssl',
      [
        'req',
        '-x509',
        '-newkey',
        'ec',
        '-pkeyopt',
        'ec_paramgen_curve:prime256v1',
        '-nodes',
        '-days',
        '7',
        '-keyout',
        key,
        '-out',
        cert,
        '-subj',
        '/CN=localhost',
        '-addext',
        'subjectAltName=IP:127.0.0.1,DNS:localhost',
      ],
      { stdio: 'pipe' },
    );
    const pem = readFileSync(cert);

    return { pem, key: readFileSync(key), hash: [...Buffer.from(new X509Certificate(pem).fingerprint256.replaceAll(':', ''), 'hex')] };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
};
