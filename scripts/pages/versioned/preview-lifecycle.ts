import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { createGitHubClient } from '../github-api.ts';
import { readSiteBuildManifest } from '../site-manifest.ts';
import { openPreviewArtifact, type PreviewArtifact, previewArtifactName, type PreviewRequest } from './preview.ts';
import { maintainer, type PreviewPull, previewQualification, trustedPull } from './preview-qualification.ts';
import {
  affectsPreview,
  expirePreview,
  observePreview,
  parsePreviewCommand,
  type PreviewLedger,
  previewMode,
  type PreviewState,
  publishPreview,
} from './preview-state.ts';
import { PreviewBucket, stagePreview } from './preview-storage.ts';

interface EventData {
  inputs?: { operation?: string; pr?: string };
  issue?: { number: number; pull_request?: object };
  comment?: { body: string };
  pull_request?: { number: number };
  workflow_run?: { pull_requests?: Array<{ number: number }> };
}

interface Ticket {
  request: PreviewRequest;
  qualifiedRun: number;
  qualifiedAttempt: number;
}

const env = process.env;
const client = createGitHubClient(env);
const api = `/repos/${client.repository}`;
const scratch = env['RUNNER_TEMP']!;
const now = new Date().toISOString();
const attempt = Number(env['GITHUB_RUN_ATTEMPT']);
const runId = Number(env['GITHUB_RUN_ID']);
const actor = env['GITHUB_ACTOR'] ?? '';
const trigger = env['GITHUB_TRIGGERING_ACTOR'] ?? '';
const eventName = env['GITHUB_EVENT_NAME'];
const event = JSON.parse(readFileSync(env['GITHUB_EVENT_PATH']!, 'utf8')) as EventData;
const origin = new URL(env['PREVIEW_ORIGIN'] ?? '');

if (origin.protocol !== 'https:' || origin.href !== `${origin.origin}/` || origin.hostname === 'exoridus.github.io') {
  throw new Error('Preview publication requires a dedicated HTTPS origin');
}

const bucket = new PreviewBucket(env['PREVIEW_R2_ENDPOINT'] ?? '', env['PREVIEW_R2_BUCKET'] ?? '', scratch);
let ledger: PreviewLedger;

const pull = async (pr: string): Promise<PreviewPull> => {
  if (!/^[1-9]\d*$/.test(pr) || !Number.isSafeInteger(Number(pr))) {
    throw new Error('Invalid preview PR number');
  }

  const result = await client.getJson<PreviewPull>(`${api}/pulls/${pr}`);

  if (!result || result.number !== Number(pr)) {
    throw new Error('Unknown preview PR');
  }

  return result;
};

const status = (pr: string, entry: PreviewState | undefined): void => {
  const url = `${origin.origin}/ExoJS/pr/${pr}/`;
  const deployed = entry?.deployment;
  const lines = [
    '<!-- exojs-preview-status -->',
    `**Preview #${pr}** · ${entry?.activation === 'active' ? entry.state : (entry?.activation ?? 'inactive')}`,
    '',
    deployed
      ? `[Open preview](${url}) · deployed [${deployed.sourceSha.slice(0, 12)}](https://github.com/${client.repository}/commit/${deployed.sourceSha}) · ${Math.round(deployed.bytes / 1e6)} MB logical`
      : 'No preview is deployed.',
    ...(entry ? [`Head \`${entry.head.slice(0, 12)}\` · expires ${entry.expiresAt}`] : []),
  ];
  const body = lines.join('\n');
  writeFileSync(env['GITHUB_STEP_SUMMARY']!, `${body}\n\n`, { flag: 'a' });

  const comments = execFileSync(
    'gh',
    [
      'api',
      '--paginate',
      `${api.slice(1)}/issues/${pr}/comments?per_page=100`,
      '--jq',
      '.[] | select(.user.login == "github-actions[bot]" and (.body | startswith("<!-- exojs-preview-status -->"))) | .id',
    ],
    { encoding: 'utf8' },
  )
    .trim()
    .split('\n')
    .filter(Boolean);
  const comment = comments.at(-1);

  if (comment && !/^[1-9]\d*$/.test(comment)) {
    throw new Error('Invalid status comment identity');
  }

  execFileSync(
    'gh',
    [
      'api',
      '--method',
      comment ? 'PATCH' : 'POST',
      comment ? `${api.slice(1)}/issues/comments/${comment}` : `${api.slice(1)}/issues/${pr}/comments`,
      '--input',
      '-',
    ],
    { input: JSON.stringify({ body }), stdio: ['pipe', 'ignore', 'inherit'] },
  );
};

const retention = (key: string, fallback: number, valid: (days: number) => boolean): number => {
  const days = Number(env[key] || fallback);

  if (!Number.isInteger(days) || !valid(days)) {
    throw new Error(`Invalid ${key}`);
  }

  return days;
};

const output = (ticket: Ticket): void => {
  const { request } = ticket;
  writeFileSync(
    env['GITHUB_OUTPUT']!,
    `ticket=${JSON.stringify(ticket)}\npr=${request.pr}\nsha=${request.sourceSha}\nci_run=${ticket.qualifiedRun}\n`,
    { flag: 'a' },
  );
};

const changed = async (pr: string): Promise<boolean> => {
  let page = 1;

  for (;;) {
    const files = await client.getJson<Array<{ filename: string }>>(`${api}/pulls/${pr}/files?per_page=100&page=${page++}`);

    if (!files) {
      return false;
    }

    if (affectsPreview(files.map(file => file.filename))) {
      return true;
    }

    if (files.length !== 100) {
      return false;
    }
  }
};

const prepare = async (): Promise<void> => {
  const manual = eventName === 'workflow_dispatch';
  const comment = eventName === 'issue_comment';
  const command = manual ? event.inputs?.operation : comment ? parsePreviewCommand(event.comment?.body ?? '') : undefined;

  const mode = previewMode(env['PREVIEW_MODE'] || undefined);
  const manualPr = manual ? event.inputs?.pr : comment ? String(event.issue?.number) : undefined;

  if ((manual || comment) && command !== 'cleanup' && !manualPr) {
    throw new Error('Preview operation requires a PR number');
  }

  if (command === 'status') {
    await pull(manualPr!);
    status(manualPr!, ledger[manualPr!]);

    return;
  }

  if (command === 'delete') {
    const pr = await pull(manualPr!);
    ledger[manualPr!] = {
      activation: 'deleted',
      head: pr.head.sha,
      observedAt: now,
      expiresAt: now,
      state: 'stale',
    };
    bucket.save(ledger);
    bucket.collect(ledger);
    status(manualPr!, ledger[manualPr!]);

    return;
  }

  const inactivity = retention('PREVIEW_INACTIVITY_DAYS', 14, days => days >= 1 && days <= 90);
  const mergedDays = retention('PREVIEW_POST_MERGE_DAYS', 3, days => [0, 1, 3, 7].includes(days));
  const cleanup = command === 'cleanup' || eventName === 'schedule';
  const targets = manualPr
    ? [manualPr]
    : event.pull_request
      ? [String(event.pull_request.number)]
      : event.workflow_run
        ? (event.workflow_run.pull_requests ?? []).map(pr => String(pr.number))
        : cleanup
          ? Object.keys(ledger).filter(pr => ledger[pr].activation === 'active')
          : [];
  let ticket: Ticket | undefined;
  const notices: string[] = [];

  for (const pr of new Set(targets)) {
    const before = ledger[pr];
    const target = await pull(pr);

    if (target.state === 'closed') {
      if (before) {
        ledger[pr] = expirePreview(before, now, target.merged_at, mergedDays, true);
      }
    } else if (trustedPull(client, target)) {
      const current = before?.activation === 'active' ? expirePreview(before, now, null, mergedDays, false) : before;

      if (current) {
        ledger[pr] = current;
      }

      const explicitlyActivated = command === 'activate';
      const automatic = !before && mode === 'maintainers' && (await maintainer(client, actor)) && (await changed(pr));

      if (mode === 'disabled' || (current?.activation !== 'active' && !explicitlyActivated && !automatic)) {
        if (command === 'refresh') {
          throw new Error('Activate this preview before refreshing it');
        }
      } else {
        const renewed = command === 'refresh' || explicitlyActivated;
        const next = {
          ...observePreview(renewed ? undefined : current, target.head.sha, now, inactivity),
          deployment: current?.deployment,
        };

        if (next.deployment?.sourceSha === next.head && command !== 'refresh') {
          next.state = 'current';
        }

        ledger[pr] = next;
        const building = next.state === 'building' && Date.parse(now) - Date.parse(next.buildingAt ?? '') < 60 * 60_000;

        if (!ticket && !building && command !== 'cleanup' && (next.deployment?.sourceSha !== next.head || command === 'refresh')) {
          const qualification = await previewQualification(client, target);

          if (typeof qualification === 'string') {
            next.state = qualification;
          } else {
            next.state = 'building';
            next.attempt = runId;
            next.buildingAt = now;
            ticket = {
              request: { pr: target.number, sourceSha: next.head, repository: client.repository, actor, runId, requestedAt: now },
              qualifiedRun: qualification.id,
              qualifiedAttempt: qualification.run_attempt,
            };
          }
        }
      }
    } else if (command) {
      throw new Error('Preview requires a trusted same-repository PR targeting main or next');
    }

    if (command || (ledger[pr] && JSON.stringify(ledger[pr]) !== JSON.stringify(before))) {
      notices.push(pr);
    }
  }

  if (targets.length) {
    bucket.save(ledger);
  }

  if (cleanup || notices.some(pr => ledger[pr]?.activation === 'expired')) {
    const reclaimed = bucket.collect(ledger);
    writeFileSync(env['GITHUB_STEP_SUMMARY']!, `Reclaimed ${reclaimed} preview bytes.\n\n`, { flag: 'a' });
  }

  for (const pr of notices) {
    status(pr, ledger[pr]);
  }

  if (ticket) {
    output(ticket);
  }
};

const finish = async (): Promise<void> => {
  const ticket = JSON.parse(env['PREVIEW_TICKET'] ?? 'null') as Ticket | null;

  if (!ticket || ticket.request.runId !== runId || ticket.request.repository !== client.repository) {
    throw new Error('Invalid preview ticket');
  }

  const { request } = ticket;
  const pr = String(request.pr);
  const state = ledger[pr];

  if (state?.attempt !== runId) {
    return;
  }

  try {
    if (env['PREVIEW_BUILD_RESULT'] !== 'success') {
      throw new Error('Preview build failed');
    }

    const result = await client.getJson<{ artifacts: PreviewArtifact[] }>(`${api}/actions/runs/${runId}/artifacts?per_page=100`);
    const artifacts = result?.artifacts.filter(artifact => artifact.name === previewArtifactName(request, attempt));

    if (artifacts?.length !== 1) {
      throw new Error('Expected exactly one artifact from the isolated preview build');
    }

    const artifact = artifacts[0];
    const dir = join(scratch, 'preview-tree');
    const zip = await client.download(`${api}/actions/artifacts/${artifact.id}/zip`);
    const verified = openPreviewArtifact(zip, artifact, dir, request, now);
    const { totalBytes, packageVersion } = readSiteBuildManifest(dir);
    const staged = join(scratch, 'preview-objects');
    const applicationHash = stagePreview(dir, staged);
    bucket.upload(staged);

    const current = await pull(pr);
    const qualification = await previewQualification(client, current);

    if (
      typeof qualification === 'string' ||
      qualification.id !== ticket.qualifiedRun ||
      qualification.run_attempt !== ticket.qualifiedAttempt
    ) {
      throw new Error('Preview qualification changed during the build');
    }

    const { status: _status, expiresAt: _expiresAt, ...metadata } = verified;
    ledger[pr] = publishPreview(
      state,
      {
        ...metadata,
        applicationHash,
        packageVersion,
        qualifiedRun: ticket.qualifiedRun,
        qualifiedAttempt: ticket.qualifiedAttempt,
        deployedAt: new Date().toISOString(),
        bytes: totalBytes,
      },
      current.head.sha,
      runId,
    );
    bucket.save(ledger);
  } catch (error) {
    ledger[pr] = { ...state, state: 'failed', attempt: undefined, buildingAt: undefined };
    bucket.save(ledger);
    status(pr, ledger[pr]);

    throw error;
  }

  status(pr, ledger[pr]);
  const reclaimed = bucket.collect(ledger);
  writeFileSync(env['GITHUB_STEP_SUMMARY']!, `Reclaimed ${reclaimed} preview bytes.\n`, { flag: 'a' });
};

const operation = process.argv[2] === 'prepare' ? prepare : process.argv[2] === 'finish' ? finish : undefined;

if (!operation) {
  throw new Error('Expected preview prepare or finish');
}

if (
  operation === prepare &&
  eventName === 'issue_comment' &&
  (!event.issue?.pull_request || !parsePreviewCommand(event.comment?.body ?? ''))
) {
  process.exit(0);
}

if (
  (eventName === 'workflow_dispatch' || eventName === 'issue_comment') &&
  (!(await maintainer(client, actor)) || !(await maintainer(client, trigger)))
) {
  throw new Error('Preview operations require a maintainer or administrator');
}

await bucket.exclusive(async () => {
  ledger = bucket.load();
  await operation();
});
