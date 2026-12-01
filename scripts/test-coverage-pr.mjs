#!/usr/bin/env node
// Coverage for pull requests: the whole suite under V8 instrumentation except
// the files whose cost under instrumentation is out of all proportion to the
// coverage they add. Every one of them still runs, uninstrumented, in the
// `Typecheck and test` job on every pull request; only their coverage is
// measured nightly instead (`yarn test:coverage`, nightly-coverage.yml).
//
// Measured on CI at 6e67f8e: these seven files took about 1,170 s of the
// coverage run's 1,202 s of test time (summed per file across workers), and the
// job about 12 minutes. Locally, the run without them takes about a seventh of
// the time. What PRs then do not measure: about 200 lines in `core/src/wallet`
// (manager.ts, keystore.ts) and `core/src/cardano` (accounts.ts), which drop
// from 86% and 73% to 61% and 57%, and one line in core/src/daemon. The
// nightly full run holds the wallet and cardano directories to their full-run
// floors (vitest.config.ts).
//
// Add a file here only when it pays a deliberately expensive cost (a real
// scrypt derivation, a spawned process) and say which.

import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';

// Paths inside their package. vitest matches an exclude against each project's
// own root, so a path from the repository root would match nothing.
const NIGHTLY_ONLY = {
  // Spawns the built CLI once per command: slow with or without coverage,
  // and its child processes are not instrumented, so it adds no coverage.
  cli: ['tests/unit/command-smoke.test.ts'],
  // Each derives real scrypt (N=2^18) keystores, which V8 coverage slows by
  // six to fifteen times.
  core: [
    'tests/unit/wallet/manager.test.ts',
    'tests/unit/cardano/accounts.test.ts',
    'tests/unit/wallet/keystore.test.ts',
    'tests/unit/wallet/backup-kind.test.ts',
    'tests/unit/wallet/network-birthdays.test.ts',
    'tests/unit/wallet/export-phrase.test.ts',
  ],
};

// A renamed file would otherwise drop out of this list silently and bring its
// cost back; a path another package shares would exclude that package's file too.
const packages = readdirSync('packages');
for (const [pkg, paths] of Object.entries(NIGHTLY_ONLY)) {
  for (const path of paths) {
    if (!existsSync(`packages/${pkg}/${path}`)) throw new Error(`test-coverage-pr: packages/${pkg}/${path} does not exist`);
    const shared = packages.filter((other) => other !== pkg && existsSync(`packages/${other}/${path}`));
    if (shared.length) throw new Error(`test-coverage-pr: ${path} also exists in ${shared.join(', ')}`);
  }
}

const excludes = Object.values(NIGHTLY_ONLY).flat().flatMap((path) => ['--exclude', `**/${path}`]);
const args = ['run', '--coverage', '--testTimeout=180000', ...excludes, ...process.argv.slice(2)];
const result = spawnSync('vitest', args, { stdio: 'inherit', shell: false });
// `vitest` is found on PATH, which `yarn` sets up; run directly, it may not be.
if (result.error) console.error(`test-coverage-pr: could not run vitest: ${result.error.message}`);
process.exit(result.status ?? 1);
