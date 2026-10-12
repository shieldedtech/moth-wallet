import {availableParallelism} from 'node:os';
import {defineConfig} from 'vitest/config';

// Two projects with different isolation needs, so neither pays for the other's.
// Both inherit the options below.
export default defineConfig({
  test: {
    // Integration tests can spin up a daemon subprocess + run real
    // proof generation; default vitest 5s is far too short.
    testTimeout: 300_000,
    hookTimeout: 60_000,
    projects: [
      {
        extends: true,
        test: {
          name: 'unit',
          include: ['tests/unit/**/*.test.ts'],
          // The unit suites give every child process a throwaway HOME and
          // MOTH_HOME, so their files run alongside every other project's.
          // The help sweep spawns one CLI process per command, each spending
          // ~1.7s importing the SDK, so several at once is where the time goes.
          // This bounds only the concurrent tests inside one file (between 2 and
          // 8, by core count); other projects' files still run alongside them.
          maxConcurrency: Math.max(2, Math.min(8, availableParallelism())),
        },
      },
      {
        extends: true,
        test: {
          name: 'integration',
          include: ['tests/integration/**/*.test.ts'],
          // These run against a live devnet and share the wallet manifest at
          // ~/.moth/wallets/*. Parallel files would race the `wallet generate`
          // writes and clobber each other (last writer wins), so they run one
          // file at a time until every suite owns an isolated home.
          fileParallelism: false,
        },
      },
    ],
  },
});
