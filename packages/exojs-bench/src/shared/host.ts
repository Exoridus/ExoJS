import { arch, cpus, platform, release, totalmem } from 'node:os';

import { probeHost } from './hostProbe';

export interface HostDeclaration {
  readonly os: string;
  readonly cpu: string;
  readonly logicalCpus: number;
  readonly totalMemoryBytes: number;
  readonly nodeVersion: string;
  readonly machine: string;
  readonly driver: string;
  readonly power: string;
  readonly background: string;
}

export const hostStamp = (options?: Partial<HostDeclaration>): HostDeclaration => {
  const hostPlatform = platform();
  const cpu = cpus()[0]?.model ?? 'UNAVAILABLE';
  const probe = probeHost(hostPlatform);

  return {
    os: `${hostPlatform} ${release()}`,
    cpu,
    logicalCpus: cpus().length,
    totalMemoryBytes: totalmem(),
    nodeVersion: process.version,
    // A stable, non-identifying hardware description. Never record a hostname,
    // serial number or local path merely to distinguish machines.
    machine:
      options?.machine === undefined || options.machine === 'UNRECORDED'
        ? `${hostPlatform}/${arch()}: ${cpu}; RAM ${totalmem()} bytes`
        : options.machine,
    driver: options?.driver === undefined || options.driver === 'UNRECORDED' ? probe.driver : options.driver,
    power: options?.power === undefined || options.power === 'UNRECORDED' ? probe.power : options.power,
    // A system probe cannot attest that no competing GPU application was
    // active throughout a benchmark. Missing evidence must remain explicit.
    background: options?.background === undefined || options.background === 'UNRECORDED' ? 'UNVERIFIED' : options.background,
  };
};
