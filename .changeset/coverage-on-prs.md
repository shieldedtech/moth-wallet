---
---

ci: measure coverage on every pull request against per-directory floors, and move the full coverage run to a nightly workflow with floors of its own. Tooling only; nothing is released.

- Pull requests run `yarn test:coverage:pr`, which leaves out seven files whose real scrypt derivations or spawned CLI make up almost all of the instrumented run's test time, summed per file. They still run, uninstrumented, in `Typecheck and test`. The step no longer continues on error, so a change that drops a floored directory below its floor fails.
- Floors in `vitest.config.ts` are the measured line coverage at 6e67f8e, rounded down: the pruned run's for pull requests, the full run's for the nightly one, which differ in `core/src/wallet`, `core/src/cardano` and the total.
- `nightly-coverage.yml` runs the full coverage suite and publishes it under its own Codecov flag.
