# Quality metrics

The repository keeps the raw reports in GitHub Actions artifacts and publishes
the two public-facing metrics separately:

- **Coverage:** the `Coverage` job in `ci.yml` measures every pull request and
  push to `main` with `yarn test:coverage:pr` and fails below the floors in
  `vitest.config.ts`. That run leaves out seven slow files, listed in
  `scripts/test-coverage-pr.mjs`; `nightly-coverage.yml` runs the full suite
  (`yarn test:coverage`) against its own floors. Both upload
  `coverage/lcov.info` to Codecov, under the flags `unittests` and
  `unittests-full`. Private repositories authenticate with the repository secret
  `CODECOV_TOKEN`; public repositories use Codecov's tokenless GitHub Actions
  path. Codecov supplies the percentage badge and historical coverage view.
- **OpenSSF Scorecard:** `scorecard.yml` publishes the signed SARIF result to
  the Scorecard API and uploads the same result to GitHub code scanning. The
  Scorecard badge reports a score from 0 to 10, not a percentage.

## One-time maintainer setup

1. Install the Codecov GitHub App for `shieldedtech/moth-wallet`.
2. For a private repository, create the repository's Codecov upload token and
   store it as the Actions secret `CODECOV_TOKEN`. This is not required once a
   repository is public and tokenless uploads are enabled for the organization.
3. Run the coverage workflow on `main` and confirm that the Codecov report and
   badge resolve.
4. Run `OpenSSF Scorecard` once from Actions and confirm the published result at
   the Scorecard viewer URL in the README.

The Scorecard workflow uses GitHub's OIDC token for result publication. No
long-lived cloud or signing secret is stored in the repository.

The coverage floors apply to whole-suite runs. A run filtered to some files
(`yarn test:coverage:pr <path>`) fails them, since it measures only part of
the code.
