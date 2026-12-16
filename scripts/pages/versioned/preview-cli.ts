import { readFileSync, writeFileSync } from 'node:fs';

import { createGitHubClient } from '../github-api.ts';
import {
  authorizePreview,
  openPreviewArtifact,
  type PreviewArtifact,
  previewArtifactName,
  type PreviewRequest,
  verifyPreviewRun,
} from './preview.ts';

const client = createGitHubClient(process.env);
const [mode, requestFile, output] = process.argv.slice(2);
const now = new Date().toISOString();

if (mode === 'authorize') {
  const request = await authorizePreview(
    client,
    process.env['PREVIEW_PR'] ?? '',
    process.env['GITHUB_ACTOR'] ?? '',
    process.env['PREVIEW_TRIGGERING_ACTOR'] ?? '',
    Number(process.env['GITHUB_RUN_ID']),
    now,
  );
  writeFileSync(requestFile, JSON.stringify(request));
  writeFileSync(process.env['GITHUB_OUTPUT']!, `sha=${request.sourceSha}\npr=${request.pr}\nrequested_at=${request.requestedAt}\n`, {
    flag: 'a',
  });
} else if (mode === 'verify') {
  const request = JSON.parse(readFileSync(requestFile, 'utf8')) as PreviewRequest;
  const attempt = Number(process.env['GITHUB_RUN_ATTEMPT']);

  if (request.runId !== Number(process.env['GITHUB_RUN_ID'])) {
    throw new Error('Preview request belongs to a different workflow run');
  }

  const api = `/repos/${client.repository}`;
  const result = await client.getJson<{ artifacts: PreviewArtifact[] }>(`${api}/actions/runs/${request.runId}/artifacts?per_page=100`);
  const candidates = result?.artifacts.filter(artifact => artifact.name === previewArtifactName(request, attempt)) ?? [];

  if (candidates.length !== 1) {
    throw new Error('Expected exactly one frozen preview artifact');
  }

  const artifact = candidates[0];
  await verifyPreviewRun(client, request, attempt, artifact, now, process.env['GITHUB_SHA'] ?? '');
  const zip = await client.download(`${api}/actions/artifacts/${artifact.id}/zip`);
  const metadata = openPreviewArtifact(zip, artifact, output, request, now);
  writeFileSync(`${output}-metadata.json`, JSON.stringify(metadata, null, 2));
  console.log(`Verified dry-run only: ${JSON.stringify(metadata)}`);
} else {
  throw new Error('Expected authorize or verify');
}
