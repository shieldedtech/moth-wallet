import { coverageConfigDefaults, defineConfig } from 'vitest/config';

// Set by `yarn test:coverage`, the nightly full run. Pull requests leave seven
// slow files out of their coverage run (scripts/test-coverage-pr.mjs), so only
// the full run can hold the code those files reach to its real coverage.
const FULL_RUN = process.env.MOTH_COVERAGE_FULL === '1';

export default defineConfig({
  test: {
    // Globbed rather than listed: `yarn turbo run test` discovers workspaces
    // automatically, so a hand-maintained list here would leave a new package
    // gated by CI but absent from the coverage number this config publishes.
    projects: ['packages/*'],
    // Coverage is only configurable at the root of a projects setup, so it lives
    // here rather than in the per-package configs. `text` keeps the number in
    // front of whoever ran the suite; `lcov` is what CI archives.
    coverage: {
      provider: 'v8',
      reporter: ['text', 'lcov'],
      reportsDirectory: 'coverage',
      // `all: true` is what makes an untested module report as 0% rather than
      // being absent from the table — without it `tui` looks fine by being
      // invisible. It cannot be switched on yet: the root `brace-expansion`
      // resolution forces 5.0.9, which dropped its default export, onto every
      // minimatch in the tree, so the glob that enumerates untested files throws
      // `brace_expansion_1.default is not a function`. Turn this on once the
      // resolution is scoped per minimatch major.
      all: false,
      include: ['packages/*/src/**', 'packages/extension/{lib,components}/**'],
      // Extends the defaults rather than replacing them: vitest does not merge
      // this key, so a bare list would silently start counting config files,
      // __mocks__ and dotfiles the moment one appeared under an included path.
      exclude: [
        ...coverageConfigDefaults.exclude,
        // The defaults only exclude a root-level `dist/`, and every package
        // here builds into its own.
        '**/dist/**',
        '**/.wxt/**',
        '**/.output/**',
        // Entrypoints and screens are wired-up shells whose behaviour the
        // DWC-E2E tier covers; counting them here would report browser and
        // terminal UI as untested core logic.
        'packages/extension/entrypoints/**',
        'packages/extension/components/screens/**',
        'packages/tui/src/screens/**',
      ],
      // Floors, in line coverage, measured at 6e67f8e and rounded down: from
      // `yarn test:coverage:pr` for pull requests, which leaves out the seven
      // files listed in scripts/test-coverage-pr.mjs, and from the full run for
      // the nightly one. The two differ only in the global floor and in
      // core/src/wallet and core/src/cardano, the directories those files reach;
      // everywhere else the full run measures the same as a pull request, bar
      // one line in core/src/daemon (46.12% against 46.24%, under one floor).
      //
      // Rounding down leaves under one percentage point of slack: in eight
      // directories a single new untested line fails, and offscreen allows 11. Raise a floor when coverage rises; never
      // lower one to let a change through. A directory at 0% has no floor, and
      // a directory with no entry here (a new one included) is held only by the
      // global floor.
      thresholds: {
        lines: FULL_RUN ? 44 : 42,
        'packages/cli/src/*': { lines: 5 },
        'packages/core/src/cardano/**': { lines: FULL_RUN ? 73 : 57 },
        'packages/core/src/contract/**': { lines: 35 },
        'packages/core/src/daemon/**': { lines: 46 },
        'packages/core/src/diagnostics/**': { lines: 65 },
        'packages/core/src/proof/**': { lines: 65 },
        'packages/core/src/storage/**': { lines: 7 },
        'packages/core/src/sync/**': { lines: 69 },
        'packages/core/src/types/**': { lines: 83 },
        'packages/core/src/wallet/**': { lines: FULL_RUN ? 86 : 60 },
        'packages/extension/components/moth/**': { lines: 59 },
        'packages/extension/components/ui/**': { lines: 85 },
        'packages/extension/lib/background/**': { lines: 63 },
        'packages/extension/lib/connector/**': { lines: 98 },
        'packages/extension/lib/i18n/**': { lines: 100 },
        'packages/extension/lib/messaging/**': { lines: 98 },
        'packages/extension/lib/offscreen/**': { lines: 64 },
        'packages/extension/lib/ui/**': { lines: 64 },
        'packages/mock-dapp/src/*': { lines: 5 },
        'packages/tui/src/*': { lines: 7 },
        'packages/tui/src/components/**': { lines: 2 },
        'packages/tui/src/utils/**': { lines: 78 },
      },
    },
  },
});
