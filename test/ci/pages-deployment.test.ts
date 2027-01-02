import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import { planCi } from '../../scripts/ci/lanes.ts';

/**
 * Locks the build-once/deploy-once contract for GitHub Pages.
 *
 * Each channel is built and validated exactly once: by the `site` job in
 * `ci.yml` for a push to main (Stable) or next (Next), or by a Release for a
 * stable tag. The tree goes up as `site-<channel>-<sha>-<attempt>` with its
 * `site-build.json`. `deploy-pages.yml` is the one publisher: it re-decides
 * both channels from GitHub metadata, verifies the chosen bytes with scripts
 * from the trusted default branch, composes Stable at the root and Next under
 * `next/`, and deploys that one tree.
 *
 * The defect this prevents: the Pages workflow used to check the sources out
 * and rebuild the library and the site itself, so what went live was a second,
 * unvalidated build. A build that CI never gated could reach production, and a
 * green CI run was no evidence about the deployed bytes.
 */

const repoRoot = resolve(import.meta.dirname!, '../..');
const readWorkflow = (name: string) =>
  readFileSync(resolve(repoRoot, '.github/workflows', name), 'utf8').replace(/@([a-f0-9]{40}) # (v[0-9.]+)/g, '@$2');

const ci = readWorkflow('ci.yml');
const release = readWorkflow('release.yml');
const deployPages = readWorkflow('deploy-pages.yml');

const CANDIDATE_UPLOAD = '${{ steps.candidate.outputs.name }}';

/** Everything between `<job>:` and the next top-level job key. */
const jobBlock = (workflow: string, job: string) => {
  const start = workflow.indexOf(`\n  ${job}:\n`);
  expect(start, `job '${job}' not found`).toBeGreaterThan(-1);
  const rest = workflow.slice(start + 1);
  const next = rest.search(/\n {2}[a-z][\w-]*:\n/);

  return next === -1 ? rest : rest.slice(0, next);
};

/** The script bodies of every `run:` step, single-line and block form. */
const runScripts = (workflow: string): string[] =>
  [...workflow.matchAll(/^( *)(?:- )?run: ?(?:[|>]-?\n((?:\1 {2,}.*\n?)+)|(.*))$/gm)].map(match => (match[2] ?? match[3] ?? '').trim());

describe('site candidate production (ci.yml)', () => {
  const site = jobBlock(ci, 'site');
  const smokePlans = [false, true].map(
    fullQualification =>
      planCi({ eventName: 'pull_request', changedFiles: ['examples/basics/sprite.ts'], refName: 'feature', fullQualification }).smokeMatrix,
  );

  it('builds the channel the branch publishes, from the one channel table', () => {
    expect(site).toContain('node scripts/pages/site-channel.ts >> "$GITHUB_OUTPUT"');
    expect(site).toContain(
      "SITE_REF: ${{ github.event_name == 'pull_request' && github.base_ref || github.event.merge_group.base_ref || github.ref_name }}",
    );
    expect(site).toContain('EXOJS_SITE_CHANNEL: ${{ steps.channel.outputs.channel }}');
    expect(site).toContain('EXOJS_SITE_BASE: ${{ steps.channel.outputs.base }}');
  });

  it('uploads the built tree as a channel candidate, kept 90 days for a push', () => {
    expect(site).toContain('actions/upload-artifact@v7');
    expect(site).toContain(`name: ${CANDIDATE_UPLOAD}`);
    expect(site).toContain('if [ "${{ needs.plan.outputs.produceGallery }}" != true ]; then prefix=ci-site; fi');
    expect(site).toContain('path: site/dist/');
    expect(site).toContain("retention-days: ${{ github.event_name == 'push' && 90 || 1 }}");
    expect(site).toContain(`candidate: ${CANDIDATE_UPLOAD}`);
  });

  it('reserves the four interactive batches for manual diagnostics while keeping both renderer and animation checks on PRs', () => {
    const animation = readWorkflow('animation-qualification.yml');
    expect(jobBlock(animation, 'gallery')).toContain("if: github.event_name == 'workflow_dispatch'");
    const checks = jobBlock(animation, 'captures');
    expect(checks).toContain('if: ${{ !cancelled() }}');
    expect(checks).toContain('--animation-only');
    expect(checks).toContain('--backend both --expected-head "$CANDIDATE_SHA"');
    expect(checks).toContain('test "${{ needs.gallery.result }}" = success');
  });

  it('fails the build rather than publishing an empty site artifact', () => {
    expect(site).toContain('if-no-files-found: error');
  });

  it('uploads only after the site gate, the build and the candidate verification have passed', () => {
    const gateIndex = site.indexOf('pnpm gates site');
    const buildIndex = site.indexOf('pnpm site:build');
    const captureIndex = site.indexOf('uses: ./.github/actions/gallery');
    expect(site).toContain("if: needs.plan.outputs.produceGallery == 'true'");
    expect(site).toContain("if: needs.plan.outputs.smoke == 'true' && needs.plan.outputs.produceGallery == 'false'");
    expect(site).toContain('scripts/capture-gallery.ts --built-site dist --recipe smoke');
    expect(site).not.toContain('--recipe gallery');
    const producer = readFileSync(resolve(repoRoot, '.github/actions/gallery/action.yml'), 'utf8');
    expect(producer).toContain('--built-site site/dist --recipe gallery --cache');
    expect(producer).toContain('actions/cache/restore@');
    expect(producer).toContain('actions/cache/save@');
    expect(producer).toContain('gallery-v1-${{ inputs.channel }}-');
    const verifyIndex = site.indexOf('node scripts/pages/channel-artifact.ts verify --dir site/dist');
    const uploadIndex = site.indexOf('actions/upload-artifact@v7\n        with:\n          name: ${{ steps.candidate.outputs.name }}');
    expect(gateIndex).toBeGreaterThan(-1);
    expect(buildIndex).toBeGreaterThan(gateIndex);
    expect(captureIndex).toBeGreaterThan(buildIndex);
    expect(verifyIndex).toBeGreaterThan(captureIndex);
    expect(uploadIndex).toBeGreaterThan(verifyIndex);
  });

  it('runs every planned smoke partition independently against exactly that candidate', () => {
    const smoke = jobBlock(ci, 'smoke');
    expect(smoke).toContain('name: smoke (${{ matrix.id }})');
    expect(smoke).toContain('fail-fast: false');
    expect(smoke).toContain('include: ${{ fromJSON(needs.plan.outputs.smokeMatrix) }}');
    expect(smoke).toContain('browser: chromium');
    expect(smoke.match(/actions\/download-artifact@/g)).toHaveLength(1);
    expect(smoke).toContain('name: ${{ needs.site.outputs.candidate }}');
    expect(smoke).toContain('path: site/dist');
    const scripts = runScripts(smoke);
    expect(scripts[0]).toContain('channel-artifact.ts verify --dir site/dist --channel "$CHANNEL" --sha "$GITHUB_SHA"');
    expect(scripts[1]).toContain('node site/scripts/verify-gallery.ts');
    expect(scripts[2]).toBe('${{ matrix.run }}');
    expect(scripts[3]).toContain('cmp "$out/still/poster.png" "$out/clip/poster.png"');
    expect(smoke).toContain("EXOJS_REQUIRE_GALLERY_CAPTURES: ${{ needs.plan.outputs.produceGallery == 'true' && '1' || 'smoke' }}");
    expect(smoke).toContain('EXOJS_CHANGED_EXAMPLES: ${{ needs.plan.outputs.changedExamples }}');
    expect(smoke).not.toContain('continue-on-error:');

    for (const [index, entries] of smokePlans.entries()) {
      expect(entries.filter(entry => entry.suite === 'examples')).toHaveLength(index === 0 ? 1 : 3);
      expect(entries.filter(entry => entry.suite === 'playground').map(entry => entry.run)).toEqual([
        'pnpm test:playground:e2e --suite shell',
        'pnpm test:playground:e2e --suite rendering',
        'pnpm test:playground:e2e --suite lifecycle',
        'pnpm test:playground:e2e --suite assets',
      ]);
    }
  });

  it('keeps distinct reports from both smoke runners, including their failures', () => {
    const smoke = jobBlock(ci, 'smoke');
    const uploads = smoke.split(/(?=^ {6}- )/m).filter(step => step.includes('actions/upload-artifact@'));
    expect(uploads).toHaveLength(2);
    expect(uploads[0]).toContain("if: ${{ matrix.suite == 'examples' && !cancelled() }}");
    expect(uploads[0]).toContain('name: smoke-${{ matrix.id }}');
    expect(uploads[0]).toContain('.workspace/reports/example-smoke.md');
    expect(uploads[0]).toContain('.workspace/reports/example-smoke-artifacts');
    expect(uploads[1]).toContain("if: ${{ matrix.suite == 'playground' && !cancelled() }}");
    expect(uploads[1]).toContain('name: smoke-${{ matrix.id }}');
    expect(uploads[1]).toContain('.workspace/reports/playground-e2e');

    for (const entries of smokePlans) {
      expect(new Set(entries.map(entry => `smoke-${entry.id}`)).size).toBe(entries.length);
    }
  });
});

describe('the required smoke verdict', () => {
  const verdict = jobBlock(ci, 'verdict');

  const verdictResult = (
    smoke: string | undefined,
    required = true,
    results: Record<string, string> = {},
    plan: Record<string, string> = {},
  ) => {
    const needs: Record<string, { result: string }> = Object.fromEntries(
      ['plan', 'gates', 'test', 'skip-budget', 'coverage', 'build', 'prototype-labs', 'import-map', 'verify', 'site'].map(job => [
        job,
        { result: 'success' },
      ]),
    );

    if (smoke !== undefined) {
      needs['smoke'] = { result: smoke };
    }

    for (const [job, result] of Object.entries(results)) {
      needs[job] = { result };
    }

    return spawnSync(process.execPath, ['scripts/ci/verdict.ts'], {
      cwd: repoRoot,
      env: {
        ...process.env,
        NEEDS: JSON.stringify(needs),
        PLAN: JSON.stringify({
          hasTest: 'true',
          skipBudget: 'true',
          unitCoverage: 'true',
          build: 'true',
          prototypeLabs: 'false',
          hasVerify: 'true',
          site: 'true',
          smoke: String(required),
          ...plan,
        }),
      },
      encoding: 'utf8',
      timeout: 10_000,
    });
  };

  it('waits for the smoke matrix aggregate even after a failed or cancelled job', () => {
    expect(verdict).toContain('if: always()');
    expect(verdict).toMatch(/needs: \[[^\]\n]*\bsmoke\b[^\]\n]*\]/);
    expect(verdictResult('success').status).toBe(0);
  });

  it.each(['failure', 'cancelled', 'skipped'])('rejects a required smoke aggregate that is %s', result => {
    const actual = verdictResult(result);
    expect(actual.status).toBe(1);
    expect(actual.stdout).toMatch(new RegExp(`FAIL smoke\\s+${result}`));
  });

  it('rejects a missing or malformed plan flag even when the corresponding job was skipped', () => {
    expect(verdictResult('skipped', false, {}, { smoke: '' }).status).toBe(1);
    expect(verdictResult('skipped', false, {}, { smoke: 'no' }).status).toBe(1);
  });

  it('rejects a missing smoke aggregate', () => {
    const actual = verdictResult(undefined);
    expect(actual.status).toBe(1);
    expect(actual.stdout).toMatch(/FAIL smoke\s+missing from needs/);
  });

  it('allows smoke to be skipped only when the plan did not require it', () => {
    expect(verdictResult('skipped', false).status).toBe(0);
  });

  it.each(['failure', 'cancelled', 'skipped'])('rejects a selected prototype lab job that is %s', result => {
    expect(verdict).toMatch(/needs: \[[^\]\n]*\bprototype-labs\b[^\]\n]*\]/);
    const actual = verdictResult('success', true, { 'prototype-labs': result }, { prototypeLabs: 'true' });
    expect(actual.status).toBe(1);
    expect(actual.stdout).toContain(`FAIL prototype-labs ${result}`);
  });

  it('allows the prototype labs to be skipped when the plan did not select them', () => {
    expect(verdictResult('success', true, { 'prototype-labs': 'skipped' }).status).toBe(0);
  });

  it('rejects a merged coverage that failed, or was skipped although the plan collected it', () => {
    expect(verdictResult('success', true, { coverage: 'failure' }, { unitCoverage: 'true' }).status).toBe(1);
    expect(verdictResult('success', true, { coverage: 'skipped' }, { unitCoverage: 'true' }).status).toBe(1);
    expect(verdictResult('success', true, { coverage: 'skipped' }, { unitCoverage: 'false' }).status).toBe(0);
  });
});

describe('site candidate production at a release (release.yml)', () => {
  it('builds Stable and uploads it under the tagged commit for the publisher', () => {
    const prepare = jobBlock(release, 'prepare');
    expect(prepare).toContain("if: steps.production.outputs.site != 'true'");
    expect(prepare).toContain('pnpm site:build');
    expect(prepare).toContain('node site/scripts/verify-gallery.ts gallery');
    expect(prepare).toContain('EXOJS_SITE_CHANNEL: stable');
    expect(prepare).toContain('uses: ./.github/actions/gallery');
    expect(prepare).toContain("EXOJS_REQUIRE_GALLERY_CAPTURES: '1'");
    expect(prepare).toContain("--suite shell --only 'gallery discovery'");
    expect(prepare).toContain('node scripts/pages/channel-artifact.ts verify --dir site/dist --channel stable --sha "$GITHUB_SHA"');
    expect(prepare).toContain('name: site-stable-${{ github.sha }}-${{ github.run_attempt }}');
    expect(prepare).toContain('path: site/dist/');
    expect(prepare).toContain('retention-days: 90');
  });
});

describe('Pages publisher (deploy-pages.yml)', () => {
  const compose = jobBlock(deployPages, 'compose');
  const deploy = jobBlock(deployPages, 'deploy');
  const installReader = 'pnpm --filter @codexo/exojs install --frozen-lockfile --ignore-scripts';

  it('builds no source code of its own', () => {
    for (const forbidden of ['./.github/actions/setup', 'npm install', 'npx ', 'actions/download-artifact']) {
      expect(deployPages, `deploy-pages.yml must not use '${forbidden}'`).not.toContain(forbidden);
    }

    expect(compose).toContain('run_install: false');
    expect(runScripts(deployPages).filter(script => script.startsWith('pnpm '))).toEqual([installReader]);
    expect(compose).toContain(
      `- name: Install the archive reader dependencies\n        if: steps.select.outputs.deploy == 'true' && vars.VERSIONED_PAGES_ENABLED == 'true'\n        run: ${installReader}`,
    );
  });

  it('runs only its own scripts from the trusted default-branch checkout, never a downloaded file', () => {
    expect(compose).toContain('ref: ${{ github.event.repository.default_branch }}');
    expect(compose).toContain('persist-credentials: false');
    expect(compose).toContain("fetch-depth: ${{ vars.VERSIONED_PAGES_ENABLED == 'true' && '0' || '1' }}");
    expect(compose).toContain('/scripts/pages/');
    expect(deployPages.match(/actions\/checkout@/g)).toHaveLength(1);

    const scripts = runScripts(compose);
    expect(runScripts(deploy)).toEqual([]);
    const verification = jobBlock(deployPages, 'verify');
    expect(verification).toContain('permissions: {}');
    expect(verification).toContain('needs: [compose, deploy]');
    expect(verification).not.toContain('uses:');
    const checks = runScripts(verification);
    expect(checks).toHaveLength(1);
    expect(checks[0]).toContain("node --input-type=module <<'JS'");
    expect(checks[0]).toContain("from 'node:crypto'");
    expect(checks[0]).toContain("digest('hex') === digest");
    expect(checks[0]).not.toMatch(/\$\{\{|eval\(|import\(|child_process|execFile/);
    expect(scripts.length).toBeGreaterThan(0);

    for (const script of scripts.filter(script => script !== installReader)) {
      expect(script, 'every publisher step runs a trusted script with node').toMatch(
        /^node scripts\/pages\/(?:[a-z-]+|versioned\/compose-deployment)\.ts\b/,
      );
      // Event text must never be interpolated into a shell script.
      expect(script).not.toContain('${{');
    }
  });

  it('is woken by a finished CI or Release run and has no other trigger', () => {
    const triggers = deployPages.slice(deployPages.indexOf('\non:\n'), deployPages.indexOf('\npermissions:'));
    expect(triggers).toContain("workflows: ['Release', 'CI']");
    expect(triggers).toContain('types: [completed]');

    for (const other of ['workflow_dispatch', 'pull_request', 'push:', 'schedule']) {
      expect(triggers).not.toContain(other);
    }
  });

  it('acts only on a successful same-repository push run, and re-decides from metadata', () => {
    for (const condition of [
      "github.event.workflow_run.conclusion == 'success'",
      "github.event.workflow_run.event == 'push'",
      'github.event.workflow_run.repository.full_name == github.repository',
      'github.event.workflow_run.head_repository.full_name == github.repository',
    ]) {
      expect(compose).toContain(condition);
    }

    expect(compose).toContain('TRIGGER_RUN_ID: ${{ github.event.workflow_run.id }}');
    expect(compose).toContain('node scripts/pages/select-channels.ts');
    expect(compose).toContain('node scripts/pages/compose-site.ts');
  });

  it('serializes the whole site without cancelling a running deployment', () => {
    expect(deployPages).toContain('concurrency:\n  group: pages-combined\n  cancel-in-progress: false');
  });

  it('grants each job only what it needs', () => {
    expect(deployPages).toContain('\npermissions: {}\n');
    expect(compose).toContain(
      'permissions:\n      contents: read\n      # Listing runs and reading artifacts of other workflow runs.\n      actions: read\n    outputs:',
    );
    expect(compose).not.toMatch(/pages: write|id-token: write/);
    expect(deploy).toContain('permissions:\n      pages: write\n      id-token: write\n    environment:');
    expect(deploy).not.toMatch(/contents:|actions:/);
  });

  it('uploads exactly one Pages artifact and keeps it with the deployed pairing', () => {
    expect(deployPages.match(/actions\/upload-pages-artifact@v5/g)).toHaveLength(1);
    expect(deployPages.match(/actions\/deploy-pages@v5/g)).toHaveLength(1);
    expect(compose).toContain('retention-days: 90');
    expect(compose).toContain('name: pages-channels-${{ github.run_id }}');
    expect(deploy).toContain("if: needs.compose.outputs.deploy == 'true'");
    expect(deploy).toContain('name: github-pages');
  });
});
