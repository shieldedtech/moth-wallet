# proof-server (vendored)

A copy of `proof-server/` from [midnight-ledger](https://github.com/midnightntwrk/midnight-ledger) at tag `ledger-9.1.0.2` (ledger 9, which preprod runs), Apache-2.0, © Midnight Foundation.

It is vendored because the crate's request handlers are `pub(crate)` and its server binds to every interface. The mobile app needs it on loopback only. Changes from upstream:

- `src/lib.rs`: binds `127.0.0.1` instead of `0.0.0.0`, and exposes `configure` so Moth can call the endpoints in-process, without a socket.
- `src/lib.rs`: replaces `Cors::permissive()` with an origin allowlist that `server` takes as an argument (`ENGINE_ORIGIN`, `moth://engine`, for the app). A request whose `Origin` is not on the list is refused with 400 before any handler runs; requests with no `Origin` are served. Upstream's permissive CORS let any page in the DApp browser that could reach loopback read and call the prover.
- `src/main.rs`: an `--allow-origin` flag (env `MIDNIGHT_PROOF_SERVER_ALLOW_ORIGINS`) feeds that list; it defaults to `moth://engine`.
- `Cargo.toml`: the ledger crates come from the `ledger-9.1.0.2` git tag instead of workspace paths, `midnight-zkir` 3 (from crates.io) is pinned to `=3.2.1`, and the dev-dependencies are removed. A `[patch.crates-io]` points `midnight-base-crypto`, `midnight-serialize` and `midnight-transient-crypto` at the same tag, so zkir 3 shares the ledger's types; without it the build fails. Cargo applies patches only at the root crate, so `../native/Cargo.toml` and `../../android/native/Cargo.toml` repeat it. All of them must name the same tag.

The other source files are unchanged from the tag. When moving to a new ledger release, copy `proof-server/` from that tag and reapply these changes.
