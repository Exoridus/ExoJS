/**
 * The registry action list of a coordinated release, as a dry run.
 *
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export interface PlannedPackage {
  readonly name: string;
  readonly version: string;
}

export interface RegistryPlanInput {
  readonly releaseVersion: string;
  readonly distTag: string;
  readonly core: PlannedPackage;
  /** The lockstep packages after Core, in publish order. */
  readonly lockstep: readonly PlannedPackage[];
}

export type RegistryAction =
  | { readonly kind: 'publish'; readonly name: string; readonly version: string; readonly command: string }
  | { readonly kind: 'verify'; readonly targets: readonly string[]; readonly commands: readonly string[] };

export interface RegistryPlan {
  readonly releaseVersion: string;
  readonly distTag: string;
  readonly actions: readonly RegistryAction[];
}

/** A plan that would touch the registry in a way a release must never do. */
export class RegistryPlanError extends Error {
  public override readonly name = 'RegistryPlanError';
}

const FIRST_SUPPORTED_LINE = '0.20';
const EXACT_VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

const lineOf = (version: string): string => version.split('.').slice(0, 2).join('.');

const compareLines = (a: string, b: string): number => {
  const [aMajor = 0, aMinor = 0] = a.split('.').map(Number);
  const [bMajor = 0, bMinor = 0] = b.split('.').map(Number);

  return aMajor - bMajor || aMinor - bMinor;
};

const assertExact = (label: string, version: string): void => {
  if (!EXACT_VERSION.test(version)) {
    throw new RegistryPlanError(`${label}: "${version}" is not one exact version; ranges, wildcards and tags are refused`);
  }
};

const publishAction = (pkg: PlannedPackage, distTag: string): RegistryAction => ({
  kind: 'publish',
  name: pkg.name,
  version: pkg.version,
  command: `npm publish <${pkg.name}@${pkg.version} tarball> --tag ${distTag} --access public --provenance`,
});

const verifyAction = (packages: readonly PlannedPackage[]): RegistryAction => ({
  kind: 'verify',
  targets: packages.map(pkg => `${pkg.name}@${pkg.version}`),
  commands: [
    ...packages.map(pkg => `npm view ${pkg.name}@${pkg.version} version`),
    `install ${packages.map(pkg => `${pkg.name}@${pkg.version}`).join(' ')} from the registry into a fresh project and run the external consumer checks against it`,
  ],
});

/**
 * Builds the ordered plan for one exact version of each lockstep package.
 */
export const buildRegistryPlan = (input: RegistryPlanInput): RegistryPlan => {
  assertExact('release', input.releaseVersion);

  if (compareLines(lineOf(input.releaseVersion), FIRST_SUPPORTED_LINE) < 0) {
    throw new RegistryPlanError(
      `release ${input.releaseVersion} is before the ${FIRST_SUPPORTED_LINE} line; earlier releases are historical and get no registry action`,
    );
  }

  const seen = new Set<string>();

  for (const pkg of [input.core, ...input.lockstep]) {
    assertExact(pkg.name, pkg.version);

    if (seen.has(pkg.name)) {
      throw new RegistryPlanError(`${pkg.name} appears twice in the plan`);
    }

    seen.add(pkg.name);
  }

  for (const pkg of [input.core, ...input.lockstep]) {
    if (pkg.version !== input.releaseVersion) {
      throw new RegistryPlanError(`${pkg.name}@${pkg.version} is not on the release version ${input.releaseVersion}`);
    }
  }

  const actions: RegistryAction[] = [
    publishAction(input.core, input.distTag),
    verifyAction([input.core]),
    ...input.lockstep.map(pkg => publishAction(pkg, input.distTag)),
    ...(input.lockstep.length > 0 ? [verifyAction(input.lockstep)] : []),
  ];

  return { releaseVersion: input.releaseVersion, distTag: input.distTag, actions };
};

/** Human-readable rendering of a plan, one numbered action per block. */
export const renderRegistryPlan = (plan: RegistryPlan): string => {
  const lines = [
    `Registry plan for v${plan.releaseVersion} (DRY RUN - nothing here has been or will be executed)`,
    `dist-tag: ${plan.distTag}`,
    '',
  ];

  plan.actions.forEach((action, index) => {
    const step = `${index + 1}.`;

    if (action.kind === 'verify') {
      lines.push(`${step} verify ${action.targets.join(', ')}`, ...action.commands.map(command => `     ${command}`));
    } else {
      lines.push(`${step} ${action.kind} ${action.name}@${action.version}`, `     ${action.command}`);
    }
  });

  return `${lines.join('\n')}\n`;
};

/** Writes `registry-plan.json` and `registry-plan.txt` into `outDir` and returns their paths. */
export const writeRegistryPlan = (plan: RegistryPlan, outDir: string): { json: string; text: string } => {
  mkdirSync(outDir, { recursive: true });
  const json = join(outDir, 'registry-plan.json');
  const text = join(outDir, 'registry-plan.txt');
  writeFileSync(json, `${JSON.stringify(plan, null, 2)}\n`, 'utf8');
  writeFileSync(text, renderRegistryPlan(plan), 'utf8');

  return { json, text };
};
