import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

const root = resolve(import.meta.dirname, '../..');
const workflow = readFileSync(resolve(root, '.github/workflows/ci.yml'), 'utf8');
const release = readFileSync(resolve(root, '.github/workflows/release.yml'), 'utf8');
const setup = readFileSync(resolve(root, '.github/actions/setup/action.yml'), 'utf8');
const job = (name: string): string => workflow.split(`\n  ${name}:\n`)[1]!.split(/\n {2}[\w-]+:\n/)[0]!;

describe('CI artifact and environment contract', () => {
  it('creates an identity manifest before uploading dist and verifies it immediately after download', () => {
    expect(job('build')).toContain('build-artifact.ts create');
    expect(setup).toContain('actions/download-artifact@');
    expect(job('build').indexOf('build-artifact.ts create')).toBeLessThan(job('build').indexOf('name: dist'));
    expect(job('build')).toContain('packages/exojs-assets/media/');
    expect(setup.indexOf('build-artifact.ts verify')).toBeGreaterThan(setup.indexOf('actions/download-artifact@'));
    expect(setup).toContain("if: inputs.dist == 'true'");
  });

  it('pins release downloads and qualifies draft evidence after approval but before tagging', () => {
    const prepare = release.split('\n  prepare:\n')[1]!.split('\n  publish:\n')[0]!;
    expect(release).not.toContain('ci_run:');
    expect(prepare).not.toMatch(/contents: write|id-token: write|environment: release|pnpm build/);
    expect(prepare.match(/trust.ts release/g)).toHaveLength(1);
    expect(prepare.match(/pnpm release prepare/g)).toHaveLength(1);
    expect(prepare).toContain('pnpm release preflight');
    expect(prepare).toContain('pnpm release verify-bundle');
    expect(prepare).toContain('bundle_id: ${{ steps.bundle.outputs.artifact-id }}');
    expect(prepare).not.toContain('release-packages');
    expect(release).toContain('artifact-ids: ${{ needs.prepare.outputs.bundle_id }}');
    expect(release).toContain("github.ref == 'refs/heads/main' && inputs.publish && inputs.independent_package != ''");
    expect(job('build')).toContain('node scripts/ci/trust.ts build');
    expect(job('build').match(/if: steps.previous.outputs.reports != 'true'/g)).toHaveLength(2);
    expect(job('build').match(/if: steps.previous.outputs.sha == ''/g)).toHaveLength(2);

    const publish = release.split('\n  publish:\n')[1]!.split('\n  publish-independent:\n')[0]!;
    expect(publish).toContain('environment: release');
    const approval = publish.indexOf('github-release.sh approval');
    const benchmark = publish.indexOf('pnpm release qualify');
    const verification = publish.indexOf('pnpm release verify-publication');
    expect(approval).toBeGreaterThan(-1);
    expect(approval).toBeLessThan(benchmark);
    expect(benchmark).toBeLessThan(verification);
    expect(verification).toBeLessThan(publish.indexOf('github-release.sh tag'));
    expect(publish.indexOf('github-release.sh preflight-assets')).toBeLessThan(publish.indexOf('github-release.sh tag'));
    expect(publish.indexOf('github-release.sh preflight-assets')).toBeGreaterThan(verification);
    expect(publish.lastIndexOf('github-release.sh preflight-assets')).toBeGreaterThan(publish.indexOf('github-release.sh tag'));
    expect(publish.lastIndexOf('github-release.sh preflight-assets')).toBeLessThan(publish.indexOf('pnpm release publish --execute'));
  });

  it('runs the same dependency-free skip checker without installing or building packages', () => {
    for (const id of ['build', 'skip-budget']) {
      expect(job(id)).toContain('node scripts/check-skipped-tests.ts --planned');
      expect(job(id)).toContain('EXOJS_JUNIT_REPORTS: ${{ needs.plan.outputs.junitReports }}');
    }

    expect(job('plan')).toContain('junitReports: ${{ steps.plan.outputs.junitReports }}');
    expect(job('build')).toContain("if: needs.plan.outputs.skipBudget == 'false'");
    expect(job('build')).toContain('--outputFile.junit=./test-results/production-stripping.junit.xml');
    expect(job('build')).toContain('--outputFile.junit=./test-results/build.junit.xml');
    expect(job('skip-budget')).not.toContain('./.github/actions/setup');
    expect(job('skip-budget')).not.toContain('pnpm');
    const checker = readFileSync(resolve(root, 'scripts/check-skipped-tests.ts'), 'utf8');
    expect([...checker.matchAll(/from ['"]([^'"]+)['"]/g)].every(match => match[1]!.startsWith('node:'))).toBe(true);
  });

  it('builds tooling once per candidate and keeps smoke consumers on the transferred site', () => {
    const scripts = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')).scripts;
    expect(scripts.build).toMatch(/^pnpm build:tooling && /);
    expect(scripts['build:all']).toMatch(/^pnpm build && /);

    for (const name of ['animation-qualification', 'native-basis-rendering', 'native-exopack', 'reactive-ui-qualification']) {
      const source = readFileSync(resolve(root, '.github/workflows', `${name}.yml`), 'utf8');
      const setups = source.split('uses: ./.github/actions/setup').slice(1);
      expect(setups.length).toBeGreaterThan(0);

      for (const step of setups) {
        expect(step.split('\n      - ')[0]).toContain("tooling: 'false'");
        expect(step).toMatch(/\bpnpm build(?::all)?\s/);
      }
    }

    expect(job('smoke')).toContain("tooling: 'false'");
    expect(job('smoke')).toContain('channel-artifact.ts verify');
    expect(job('smoke')).toContain('ffprobe -v error -count_frames');
    expect(job('smoke')).toContain("jq -e '.streams");
    expect(job('smoke')).toContain('.nb_read_frames == "45"');
  });

  it('pins remote actions to commits and limits PR write permission to the uploader job', () => {
    for (const text of [workflow, setup]) {
      for (const match of text.matchAll(/uses: ([^\s]+)/g)) {
        if (!match[1]!.startsWith('./')) {
          expect(match[1]).toMatch(/@[a-f0-9]{40}$/);
        }
      }
    }

    expect(workflow.split('\njobs:')[0]).toContain('pull-requests: read');
    expect(job('test')).toContain('pull-requests: write');
  });

  it('keys browser binaries by browser revision owner, OS and architecture while installing host dependencies', () => {
    const key = setup.split('\n').find(line => line.includes('key: playwright-'))!;
    expect(key).toContain('runner.os');
    expect(key).toContain('runner.arch');
    expect(key).toContain('inputs.browser');
    expect(key).toContain('steps.playwright-version.outputs.version');
    expect(key).not.toContain('pnpm-lock');
    expect(setup).toContain('scripts/ci/install-ubuntu-deps.sh "$APT_PACKAGES" "$BROWSER"');
    expect(setup).toContain('playwright install "$BROWSER"');
    const nativeSetup = readFileSync(resolve(root, 'scripts/ci/install-ubuntu-deps.sh'), 'utf8');
    expect(nativeSetup).toContain('playwright install-deps --dry-run "$browser"');
    expect(nativeSetup).toContain('pnpm exec playwright install-deps "$browser"');
    expect(nativeSetup).toContain('[ "${EXOJS_RUNNER_ENVIRONMENT:-}" = github-hosted ]');
    expect(nativeSetup).toContain('[ "$(dpkg --print-architecture)" = amd64 ]');
    expect(nativeSetup).toContain('https://archive.ubuntu.com/ubuntu/');
    expect(nativeSetup).toContain('Dir::Etc::sourcelist "$sources";');
    expect(nativeSetup).toContain('trap \'sudo rm -f -- "$config" "$sources"\' EXIT');
    expect(nativeSetup).not.toMatch(/--allow-unauthenticated|Trusted: yes|AllowInsecureRepositories/i);
  });
});
