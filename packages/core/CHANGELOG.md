# @shieldedtech/moth-wallet

## 0.18.0

### Minor Changes

- 55bc732: Cardano reads and submissions now go to Demeter's Blockfrost-compatible API by default, replacing blockfrost.io. A blockfrost.io project id no longer works with the default endpoint: create a Blockfrost port at demeter.run and store its API key in the same setting. Moth recognises a blockfrost.io project id and stops with that instruction instead of sending it to another provider. Errors and settings labels now say "Cardano API", which stays true whichever provider the URL points at. The extension gains a Cardano API URL field under Settings → Cardano, stored per Cardano network, for pointing at another Blockfrost-compatible provider. The Cardano API URL must use https; plain http is accepted only for localhost and 127.0.0.1.
- eab6076: The TUI's DUST screen shows where the DUST capacity comes from.

  When some of a wallet's DUST capacity is generated to it from elsewhere, such as
  cNIGHT registered on Cardano, the DUST screen lists the total and one row per
  source, worded as the extension's DUST screen is. DUST from outside the wallet
  is one "Other sources" row, which points at the Cardano screen when this
  account's own Cardano stake key generates to the wallet.

  In core, `dustGenerationSources` and `walletGeneratingNight` give every surface
  the same per-source split of a `DustGeneration`, and
  `IndexerClient.stakeKeyGeneratesTo` answers whether a Cardano stake key is
  registered to a given DUST address.

  `formatDustBalance` no longer drops the leading zeros of a fraction: 0.05 DUST
  read as 0.5.

### Patch Changes

- 4f979a3: Show a submitted transaction in the activity feed straight away, and its failure when it is rejected.

  The feed only re-read itself when sync applied something, so a pending or rejected
  transaction stayed out of view until an unrelated one landed. It now re-reads when
  either is recorded, keeps the amount and recipient on the row, and dates it, for
  transactions a dApp submits as well. Home always shows Recent activity with "See
  all", and a failed read of the feed is retried. Deregistering from DUST generation
  now shows "proving" while its proof is made.

  A fee estimate no longer leaves a failed row in the feed: a rejection is shown only
  for a transaction the wallet actually submitted.

  A DUST registration or deregistration the node refuses now shows as failed too, and a
  batch send reads as a send of its transfers while it is pending or after it fails.
  Core gains `buildDustRegistration` and `buildDustDeregistration`, which build and prove
  without submitting.

## 0.17.0

### Minor Changes

- dd24760: Tell the wallet's own DUST generation apart from DUST generated to it from elsewhere.

  A DUST address can receive generation from NIGHT the wallet does not hold:
  cNIGHT registered on Cardano, or another wallet naming it as receiver. The
  summary counted any generating DUST coin as the wallet's own registration, so a
  wallet holding only unregistered NIGHT, with DUST arriving from Cardano, reported
  itself as registered.

  In core, `DustGeneration.registered` is now true only when NIGHT held by this
  wallet is registered. `DustGeneration` gains `walletLimit`, the share of `limit`
  the wallet's own registered NIGHT backs, and `externalLimit`, the share
  generated to it from elsewhere. The two always add up to `limit`. While the
  records of a fresh registration are still arriving, `externalLimit` is
  understated by that registration's cap.

  `moth balance` shows the DUST capacity split by source, and its JSON output
  gains `balances.dustGeneration`.

### Patch Changes

- 536e7e6: Fix the DUST "Full in…" estimate when some of the wallet's DUST is already at its cap. Capacity that is full generates nothing more, so the estimate now counts only the capacity still filling. A wallet with full DUST from one source and newly registered NIGHT was told a much shorter wait than the new NIGHT needs.

## 0.16.2

### Patch Changes

- 2bd9970: Contract transactions sent back to back no longer fail with "could not balance dust". Each one holds the wallet's DUST until the dust view has synced it, so a verifier-key batch inserted one or two keys and stopped, and a deploy started right after a batch failed the same way. Balancing a contract transaction now waits for the wallet's DUST to change, and balances again as soon as it does, for up to two minutes. If the DUST has not come back by then, it fails with an error that says so, and nothing is submitted. A real shortfall, with nothing in flight, still fails at once.

  `insert-vks-batch` reports each key and carries on past one that failed before its transaction was submitted. It stops after three such failures in a row. It also stops when a key's transaction was submitted but its outcome is unknown, because the next key would sign with the same authority counter: once it settles, rerun with `--skip-existing`. The batch's timeout (`--timeout`, two minutes by default) now applies to each key: it bounds the DUST wait, the submission and the wait for the indexer. A key that runs out of time before submitting is never submitted, and its DUST is released. `moth daemon maintenance insert-vks-batch` tells the daemon how long it will wait, and the daemon starts no key that could not finish in that time. `moth daemon maintenance insert-vks-batch` exits with status 2 when a key failed, as the in-process command does, and the daemon logs each failed key's error.
- b85205b: When a daemon request fails, the daemon's log now records the error's original stack as well as its message. A deploy that fails after retries wraps the SDK's error, and the cause, such as node-fetch's "Premature close", was only in that stack, which never reached the client or the log.
- 900a106: Deploying a ledger-9 contract from a project that has no midnight-js of its own no longer fails with "expected instance of ContractMaintenanceAuthority". Moth already handled the two copies of the runtime this mixes for ledger-8 contracts (onchain-runtime-v3), and now also handles ledger 9 (onchain-runtime-v4), including a runtime installed under the project's compact-runtime.

  When midnight-js is added to a contract project after the daemon or the TUI has already run a contract operation from it, the next operation now says to restart the daemon or the TUI, instead of failing with "Cannot find module '@midnight-ntwrk/midnight-js/contracts'". Node keeps treating a package it once looked for as missing until the process restarts.

## 0.16.1

### Patch Changes

- 456580d: Record proof-pool diagnostics in the timings log. The log showed only stage changes, so a proof that hung after "tx: proving" left nothing to go on without opening the offscreen console. Each proof job's start, every key and parameter lookup with how long it took, its finish, and a timeout naming what it was waiting on now appear in the debug page under a new `proof` source. A crashed proof worker is logged against its job, and a dApp call's key appears by circuit only, never with its contract address. The core `TimingSource` type gains `'proof'`.
- 045f39d: Update `ws` to 8.23.0. 8.21.0 answered every ping with a pong without limit, so a hostile indexer endpoint could exhaust the wallet's memory.

## 0.16.0

### Minor Changes

- bc2bf29: The dApp approval screen tells a contract deploy from a contract call.

  It used to count every contract action under "Contract calls", so deploying a
  contract looked the same as calling one. It now shows a row for each kind
  present: contract deploys, contract calls and contract maintenance updates. The
  new labels stay in English in de/fr/es until someone reviews the translations.

  In core, `TransactionSummary` gains `contractCalls`, `contractDeploys` and
  `maintenanceUpdates`; `contractActions` is still their total. Each action's
  kind is read from the field only that kind has, so actions built with any copy
  or version of the ledger package are counted. `summarizeTransaction` now throws
  on an action of a kind it does not know, instead of counting it.
- 8343510: Choose which shielded coin a wallet spends first: `startWalletSync(..., { coinSelection })` takes `smallest-first` (the SDK's default, unchanged), `largest-first` or `best-fit` (the smallest coin that covers the payment on its own; in a swap, where the SDK does not pass the amount owed, it spends largest first). Spending the smallest coin first splits it on every payment smaller than it, so a wallet making many small payments ends up holding coins too small to pay with on their own; the other two rules spend from coins that can.

### Patch Changes

- 254db48: Find a Cardano DUST registration in seconds instead of minutes on mainnet.

  Every registration on the network sits at the same validator address with the
  same auth NFT, so finding this wallet's one means reading all of them: over
  4,000 on mainnet. Lucid's Blockfrost provider fetched them one page at a time
  and then slept 500 ms for every ten while converting them, which added about
  six and a half minutes to every `cardano status`, `register`, `deregister`,
  `update` and cNIGHT `send`, and grew with every new registration.

  The registrations are now read straight from Blockfrost, eight pages at a
  time, with a short back-off if Blockfrost rate-limits the scan. A mainnet
  lookup is about 50 requests and no deliberate waiting.
- b07688c: Cardano screen: on a visit with no kept status, show the account address at once, then ADA and cNIGHT balances from a quick read of the wallet's own UTXOs, then the DUST registration. The account list, derivation and status reads each give up after 2 minutes with a retry instead of a spinner that never stops, and a finished read no longer replaces a screen the user has moved on to. Renaming a Cardano account no longer re-reads the chain.

  Registering cNIGHT now confirms with the receiving account's label and DUST address, matching the picker, which also lists DUST addresses rather than shielded ones and does not offer an account that has no DUST address yet.
- b74d708: A synced wallet no longer re-reads the chain's DUST spends on every sync pass.

  The DUST projections sync runs a pass every 5 seconds. Each pass re-checks the
  wallet's coins for spends, and its first lookup started at block zero. The
  lookup sends only a short nullifier prefix, for anonymity, so every pass
  downloaded about 1 in 256 of every DUST spend ever made. A mainnet wallet left
  open used about 15 GB a day.

  The first lookup now starts at the block the previous pass checked every coin
  through. Spends up to that block are already in the wallet, and coins a pass
  finds are newer than it. Measured against the same wallet, traffic fell from
  about 10 MB a minute to about 50 KB a minute.
- 9aa8ab9: A new wallet keeps its pre-seed when one check of the reference fails to reach
  the indexer.

  Before using the bundled reference, the wallet re-reads the event its cursor
  was witnessed at, to be sure the indexer has not renumbered its events since.
  That read was a single websocket attempt, and a dropped connection or a quiet
  socket refused the reference, so the wallet scanned the chain from genesis. On
  CI the iOS app's first socket to the preview indexer failed this way on most
  fresh installs, while the same read from a desktop returned the witnessed event
  every time; the genesis scan then outran the UI tests' sync timeouts.

  The read is now retried twice, after 2 s and 5 s, when it errors or returns
  nothing. An event that comes back is compared at once, so a renumbered stream is
  still refused on the first read, and a reference whose check never completes is
  still refused.
- 2afe306: A send whose proof stalls or fails no longer leaves the wallet unable to send.

  In the extension, a local (WASM) proof that stalled kept the send on
  "Generating proof" indefinitely, and every later send and fee estimate queued
  behind it. Each proof job now fails after 5 minutes without a result, and a key
  or parameter lookup after 2 minutes, with an error naming what it was waiting
  on; the stalled worker is terminated and the queue moves on. Each job logs its
  lookups and duration under `[moth proof]`.

  Building a transaction books the coins it spends, the fee's DUST included, and
  a transaction that was never proved was never submitted, so nothing released
  them: they were saved with the sync cache, survived a reload, and the next send
  waited on "Waiting for previous transaction" for a transaction that would never
  confirm. When signing or proving fails, the wallet now reverts the transaction
  and releases its coins. This covers transfers, swaps, dApp and contract
  transactions, and DUST registration and deregistration.
- 3c0ef70: Keep every entry the timings log records in a burst. Each record read the stored list, appended and wrote it back, so records in flight at once overwrote each other: a transaction's proof jobs starting together showed only the last. Records now run one at a time in call order, each stamped with the time it was made.

## 0.15.0

### Minor Changes

- 8fcbeaa: The bundled moth-ft token issuer, and the receive-unshielded test fixture, now come in two builds:
  the compactc 0.31.1 one they had (a ledger-8 contract) and a compactc 0.36.0 one (a ledger-9 contract).
  midnight-js 5 refuses to deploy a ledger-8 contract after the v9 fork, and attaches to a deployed
  contract only through the build whose verifier keys it holds, so moth picks one per operation.

  - `deployFungibleToken` deploys the build for the era of the network's latest block, the reading
    midnight-js checks a deploy against. Token deploys from the CLI and TUI keep working after the fork.
  - `mintFungibleToken` reads the contract's state and mints through the build whose verifier keys it
    holds: the ledger-8 build for a token deployed before the fork, on either side of it, and the
    ledger-9 build for one deployed after. An address that holds neither build's keys is refused with a
    message saying so.
  - A ledger-9 build's circuits are ZKIR v3, so minting through it needs a prover that reads them, such
    as proof server 9.0.0 or later.
  - The package now ships moth-ft (both builds, about 16.7 MB packed). It shipped only `dist` before,
    so `deployFungibleToken` and `mintFungibleToken` found no artifact outside this repository.
  - Core depends on `@midnight-ntwrk/compact-runtime` 0.21.0, shared with midnight-js, and on 0.16.0
    under the alias `compact-runtime-ledger8`, the name midnight-js gives its own ledger-8 copy. The
    ledger-8 modules import the alias, so each build resolves its own runtime in any install.
  - `FUNGIBLE_TOKEN_ARTIFACT_DIR` is removed. `bundledContractBuild(name, era)`,
    `bundledContractForDeploy(name, network)` and `bundledContractForAddress(name, address, network)`
    give a bundled contract's build directory, and the build an operation should take.
- e38ea20: Register cNIGHT on Cardano for DUST generation, from all four surfaces.

  DUST can be generated from NIGHT held on Midnight or from cNIGHT held on
  Cardano. moth only did the first. The second needs a Cardano transaction that
  maps a Cardano stake key to a Midnight DUST address, so it needed Cardano
  keys, the `cnight_generates_dust` Plutus validator and a chain provider — none
  of which the wallet had.

  Core gains a `@shieldedtech/moth-wallet/cardano` subpath with register,
  deregister and change-receiver, reachable as `moth cardano …`, `moth daemon
  cardano …`, the TUI's `a` screen and a Cardano screen in the extension.

  Cardano keys come from the account's existing recovery phrase via CIP-1852, so
  there is no Cardano account to create and nothing new to back up — every surface
  now says so where the address is shown, because "where do I create one?" is the
  first thing the absence of a create button suggests.

  The Cardano address is shown before anything is configured, since funding it is
  the first step and derivation needs no Blockfrost key. The extension reaches
  Cardano from the home screen rather than only from Settings, and truncates
  addresses with a copy button rather than laying a 103-character bech32 string
  into a label/value row.

  Multiple Cardano accounts, in the extension. "Add account" takes the next
  CIP-1852 index of the wallet's own phrase — its own address, its own stake key
  and so its own independent DUST registration, with nothing new to back up.
  Indices come from a persisted high-water mark, never recomputed from the list,
  so removing an account cannot hand its address and registration to the next one
  created. "Import" adds a Cardano-only account from a separate phrase, encrypted
  under the wallet passphrase; that phrase is NOT covered by the moth recovery
  phrase, which the import screen says before asking for it. Accounts imported from a raw hex seed have no
  Cardano address at all — BIP-39's phrase-to-seed step is one-way, and CIP-1852
  starts from the entropy — and every surface says so by name rather than failing
  at derivation.

  The Cardano network is derived from the Midnight network — mainnet/Mainnet,
  preprod/Preprod, preview/Preview — and cannot be chosen separately. devnet,
  qanet and undeployed have no counterpart and refuse rather than falling back to
  a testnet. Letting the two be picked independently had exactly one outcome in
  practice: cNIGHT registered on Cardano Preview against a Midnight preprod
  wallet, valid on Cardano, invisible to Midnight, and silent for the twelve
  hours you spend waiting for DUST that cannot arrive.

  cNIGHT amounts are STARs, six decimal places, as NIGHT is on Midnight. Cardano
  carries no protocol-level decimals and the asset publishes no registry entry,
  so nothing on chain states the scale and a block explorer shows the raw
  integer. Both the display and the send inputs now apply it: `--cnight 10` used
  to move ten STARs — a hundred-thousandth of what was asked for — and succeed.

  Reads and submission go through Blockfrost, which needs a project id — one per
  network, since a project id is issued for a single network and answers 403 on
  the others. Every
  surface can set one: `moth config set blockfrost-project-id`, the TUI's Network
  screen under Cardano, the extension's Cardano settings, or
  `MOTH_BLOCKFROST_PROJECT_ID`. The CLI, TUI and daemon share one store, so
  setting it once covers all three; the extension keeps its own. Without a project
  id, address derivation still works and everything else refuses with that reason.

  The ID is masked wherever it is shown back — `config get`, `config set` output,
  and the TUI's input field — because it is a credential and those all end up in
  terminal scrollback or CI logs.

  Sending ADA and cNIGHT, on every surface: `moth cardano send`, `moth daemon
  cardano send`, the TUI's `s` flow and a Send screen in the extension. The
  destination is checked against the session's own network id before anything is
  built — a well-formed mainnet address entered on a testnet is the mistake that
  actually loses funds, and the builder would otherwise accept it. Sending cNIGHT
  from a registered account warns first, because the cNIGHT that leaves stops
  generating DUST and the rest is rotated.

  Cardano account management reached the CLI and TUI too: `moth cardano account
  list|add|import|use|remove`, a `--account` flag on every `moth cardano` command,
  and an accounts view on the TUI's Cardano screen with a two-step masked import.

  DUST on the Cardano side is finality-bound: Midnight will not act on a
  registration until Cardano finalises it, about 12 hours (k=2160 blocks at ~20s).
  Native NIGHT registration takes minutes, so the two flows feel very different
  and the wallet used to claim the fast one for both. The Cardano screen now
  counts down from the registration transaction's own block time — read from the
  chain, so it survives a reinstall and is right for a registration made from the
  dApp or the CLI — and says what the wait is for.

  Registering also offers your Midnight accounts as DUST receivers instead of only
  taking 66 hex characters by hand. The DUST address is read out of each account,
  so locked accounts are offered too — the account holding the cNIGHT is usually
  not the one being paid.

  The extension can show its DUST address again: Receive gained a DUST tab and the
  DUST screen shows the address with a copy button. Neither had it, while the TUI
  showed it on the keys screen all along. It is not a "receive" address — nothing
  can send you DUST — but it is what you hand to another wallet or a Cardano
  registration to point generation at yourself.

  Also fixes `moth dust status`, which passed the wallet's Midnight address to an
  indexer query keyed by Cardano *reward* address and so reported "not registered"
  for every wallet, registered or not.

  moth registers against the `cnight_generates_dust` deployment the Midnight
  bridge actually reads on Preprod and Preview: script hash 7e69087d…, the contract the node repo ships
  as `mapping_validator.plutus`. It previously used the compilation in the dApp's
  `contracts-new-aiken/plutus.json` (5027bb76…), which is newer, compiles
  cleanly, and is not deployed. Registrations against it confirmed on Cardano and
  generated nothing — the bridge has never acknowledged one, and there is no
  error anywhere to read. 51 registrations live at the deployed address; moth's
  three transactions are the only ones that have ever touched the other.

  `scripts/sync-cnight-blueprint.mjs` now pins that hash and refuses to emit
  bytes that do not match it, reads either a `.plutus` envelope or an Aiken
  blueprint, and takes `--verify-on-chain` to confirm the derived address holds
  real registrations. The hash is pinned in the tests too, as a literal. The
  check that was there before compared the compiled bytes to a hash generated
  from the same file: self-consistent by construction, and green throughout.

  The registration datum records the 33 bytes `DustAddress.serialize()` returns —
  a 0x73 type tag then the payload — matching every live registration and the
  deployed validator's own `length_of_bytearray(dust_address) <= 33`. The other
  plausible receiver, the 32-byte shielded coin public key, encodes just as
  cleanly and is a different key: Cardano accepts it and the bridge matches
  nothing.

  Registrations written against the coin public key still exist on chain, so the
  datum is read back with a range rather than a fixed length. Pinning the reader
  would not reject such a registration, it would hide it: the datum stops
  decoding, the wallet reports "not registered", and registering again mints a
  second auth NFT onto a stake key that already has one, which the validator
  rejects. A registration that cannot generate DUST is labelled as such in all
  four surfaces, with `update` offered to repoint it.

  The extension also reported a wallet's own registration as belonging to someone
  else. It compared the datum against the session's shielded coin public key,
  which the datum has not held since the receiver became a DUST address — same
  length, different key, so the comparison failed silently rather than loudly.
  It now resolves the wallet's own DUST address through the same path the
  registration writes it. The CLI, TUI and daemon derived this through
  `dustAddressBytes` and were unaffected.

  Changing the DUST address no longer adds a zero withdrawal. The validator
  authorises a key-based stake credential by signature; the withdrawal route is
  for script credentials, and its redeemer is an output reference rather than the
  unit value, so including one aborted the transaction.

  The extension's Cardano provider now implements CIP-30 in full: `getExtensions`,
  `getUtxos(amount, paginate)` with amount filtering, `getCollateral({ amount })`
  reading `cbor<Coin>`, pagination on `getUsedAddresses`, and `enable(extensions)`.
  Errors reach dApps in the shapes the spec fixes — numeric `APIError` codes,
  `PaginateError { maxSize }`, and the per-method decline codes — where previously
  every CIP-30 failure arrived as `[object Object]` with its detail dropped.
- cabe681: Use what `@midnight-ntwrk/dapp-connector-api` 4.1.0 added: the
  `InsufficientFunds` error code and `Signature.scheme`. The extension now
  advertises `apiVersion` 4.1.0.

  A connector request the wallet cannot fund now rejects with
  `InsufficientFunds` instead of `InternalError`. That covers
  `balanceSealedTransaction`, `balanceUnsealedTransaction`, `makeTransfer` and
  `makeIntent`, whether the shortfall is a shielded or unshielded token or the
  DUST fee. The connector recognises the wallet SDK's error by its tag
  (`Wallet.InsufficientFunds`), which survives the trip out of the offscreen
  worker where the error's class does not. A malformed request is still
  `InvalidRequest`, and every other failure keeps the code it had.

  The reason now names the token and the shortfall, as
  `Insufficient funds [tokenType=…, amount=…]`, which it was meant to do already
  and did not. The SDK's promise methods reject with Effect's `FiberFailure`,
  whose only own field is its name. The SDK error, with its `_tag`, `tokenType`
  and `amount`, sits behind a symbol, so the fields were dropped at the first hop
  and the dApp received the bare message. The worker's error codec now hands on
  the typed failure inside a `FiberFailure`. A defect has none, and stays
  wrapped. The extension's own screens see the same errors with the
  `(FiberFailure) ` prefix gone from their names. Their messages are unchanged.

  `signData` results carry `scheme: 'schnorr_bip340'`. In core, `SignedMessage`
  gains a `scheme` field, read off the ledger's signature tag, and core exports
  the `SignatureScheme` type. The signature and key are unchanged: a 64-byte r‖s
  signature and a 32-byte x-only verifying key, the formats 4.1.0 specifies for
  that scheme. moth signs only with schnorr. An ECDSA signature would be named
  `ecdsa_secp256k1_sha256`.
- c59cb7e: Honour `payFees: false` on the dApp connector.

  `makeTransfer`, `makeIntent`, `balanceSealedTransaction` and
  `balanceUnsealedTransaction` used to reject `payFees: false` with
  `InvalidRequest`. With it, the wallet now builds or balances without adding
  DUST, leaving the network fee to another party. This lets a dApp or a
  counterparty sponsor fees. Leaving the option out, or passing `true`, still
  means the wallet pays. A non-boolean `payFees` is rejected.

  This applies to the extension's dApp connector only. The daemon, CLI and TUI
  have no connector, so their transactions still always pay their own fees.

  In core, `buildTransferTransaction`, `buildSwapIntent` and
  `balanceTransaction` each take a trailing `options` object, which is passed
  on to the matching facade call. `buildTransferTransaction` takes
  `{ ttl, payFees }`; this replaces its old trailing `ttlOverride` argument.
  `buildSwapIntent` takes `{ payFees }`. `balanceTransaction` takes
  `{ tokenKindsToBalance }`, and core now exports the `TokenKindsToBalance`
  type. The balancing calls have no fee flag, so the extension asks for
  shielded and unshielded tokens only when a dApp passes `payFees: false`. If
  `dust` is left out and the transaction needs nothing else, the SDK throws "No
  balancing transaction was created". In that case a sealed transaction is
  returned unchanged and an unsealed one is only bound.

  A transaction built this way cannot be submitted until someone adds the fee.
  Pass it to `balanceSealedTransaction` with fees enabled, from this wallet or
  another one.

  The approval screen now says whether this wallet pays the network fee. When
  it does not, the DUST shortfall is left off the "You pay" rows, because the
  wallet will not cover it. The new copy stays in English in de/fr/es until
  someone reviews the translations.

  `makeIntent` now returns a sealed transaction (signed, proven and bound)
  instead of the unproven output of `initSwap`. The connector API completes a
  swap with `balanceSealedTransaction`, and Lace-compatible services reject the
  unproven form with "expected header tag
  'midnight:transaction[v9](signature[v1],proof,pedersen-schnorr[v1]):'". In
  core, `buildSwapIntent` now returns a `FinalizedTransaction`. Because the
  intent is now proven, `makeIntent` needs the configured prover.
- 773443b: The daemon's `submitTransaction` answers `PROTOCOL_VERSION_MISMATCH` instead of `INVALID_PARAMS`
  when the hex is a transaction built for the other side of the ledger fork, or when the wallets
  cross the fork before it is submitted. Hex that no ledger reads still gets `INVALID_PARAMS`.
  `RpcErrorCode` gains the new member, and the CLI renders it as `INVALID_INPUT` with a "Protocol
  version mismatch" prefix.
- 5ce169b: From the v9 fork on, the DUST wallet syncs from the indexer's DUST projections
  instead of replaying every DUST ledger event, so its sync scales with the
  wallet's own activity rather than the chain's length.

  Below the fork nothing changes: ledger-v8 has no projections path, so the wallet
  replays events as before, and at the fork it hands its state over to the
  projections side. After the fork, each sync pass runs every 5 seconds rather
  than following a live subscription, and a restart resumes from the block height
  the saved state reached.

  Pre-seeding no longer records a cursor witness for a DUST reference the
  projections sync wrote. Its offset is a block height rather than an event id,
  so an indexer renumbering cannot misplace it.
- 58b2553: Add `local`, midnight-node's local-env (`ws://localhost:9933`), as a network of its own. It is no
  longer folded into `undeployed`: local-env's network id reaches its addresses (`mn_addr_local1…`),
  so serving it as `undeployed` derived the wrong prefix and read every unshielded balance as zero.
  Stored `local` selections, wallets, birthdays and endpoint overrides now stay on `local`.

  - `--network local` now targets 9933. Scripts that used it as an alias for the 9944 dev stack must
    switch to `--network undeployed`.
  - Wallets that 0.13.0–0.14.1 already rewrote to `undeployed` stay there: select Local again, or
    recreate the wallet.
- d07668a: Settings → Network shows where the account's wallets stand on the protocol version line, as the
  wallet SDK reports it: the version transactions are built for, the ledger it puts the wallet on
  (ledger-v8 below the v9 fork, ledger-v9 from it) and whether the three wallets have settled on it
  or are still crossing a fork. Core exposes it as `protocolStatus(facade)`.
- 1fb2591: Rebuild only the shielded part of a wallet's sync state.

  A stale shielded view could only be repaired by clearing every part of the sync
  cache, which also forces DUST to resync, by far the slowest part. That is the case,
  for example, when an indexer renumbering leaves the stored shielded cursor pointing
  at a different event ("values inserted non-linearly into zswap commitment tree"),
  which retrying replays forever.

  - Core adds `clearShieldedSyncCache`, which evicts the shielded state and keeps
    unshielded, DUST and history.
  - The extension's Settings adds "Rebuild shielded coins", next to "Clear cache and
    resync". It spends nothing, so it needs no confirmation, and it waits while a
    transaction is in flight, as the DUST rebuild does.
  - The TUI's wallets screen adds `s` (rebuild shielded) next to `c` (clear cache).
- 353b8c5: Replace, renounce, and read a contract's maintenance authority.

  `packages/core/src/contract/maintenance.ts` claimed to cover "replace maintenance
  authority" in its header and only ever inserted verifier keys. Nothing in moth
  could change who holds the authority, which mattered more than it looked: nothing
  in moth could *show* it either, so the most consequential fact about a deployed
  contract — who can rewrite its circuits — was invisible from the CLI.

  What a deploy leaves behind is worth stating plainly. `deployContract` samples a
  fresh signing key per deployment and stores it in the private-state provider under
  the contract's address, so every contract moth deploys starts under a 1-of-1
  authority whose key nobody chose and nothing published. Losing
  `~/.moth/level-db/...` freezes that contract's circuit set permanently; copying it
  hands over the ability to replace `contribute`, `reveal`, or any other circuit,
  silently.

  Three commands:

  - `moth maintenance show-authority` — committee, threshold, counter, and whether
    the authority is renounced. No wallet and no keys, because it is the check a
    consumer runs before trusting an instance.
  - `moth maintenance replace-authority` — install a committee with a threshold
    above one. Takes the committee as inline JSON or `@file.json` (a bare array, or
    an object with `committee` and `threshold`, so a project's published parameters
    can be passed straight in), and the current authority's signing keys as
    repeatable `--signer` values, each `index:key` or `@file.json`.
  - `moth maintenance renounce-authority` — install an authority nothing can
    satisfy, freezing the circuit set. Irreversible, and the confirmation says so.

  The SDK's `submitReplaceAuthorityTx` cannot do this: it swaps one signing key for
  one other, and midnight-js 5 still carries the TODO. So `replaceAuthority` builds
  the ledger-9 `MaintenanceUpdate` itself, signs it with a threshold of the current
  authority, and submits it as an intent carrying nothing else, sealed with
  `LedgerTransaction.seal` as midnight-js 5 requires.

  Keys are written `schnorr:<hex>` or `ecdsa:<hex>`; bare hex is read as schnorr,
  the kind midnight-js samples. `show-authority` prints them in that form, and every
  comparison uses it, since ledger 9 keys are objects that do not compare as text.

  Every refusal happens before anything is signed or submitted: a threshold above
  the committee size (named as the renounce configuration rather than rejected
  blankly), a duplicate committee key, an empty committee without `renounce`, a
  signer whose key is not the one on chain at the index it claims, and too few
  signers for the current threshold, and a malformed key.

  Two operational consequences, both surfaced in command output rather than left to
  be discovered. Insert every verifier key *before* handing a contract to a
  committee: `insert-vk` signs with one locally stored key and a committee-held
  contract will refuse it. And after a successful replacement the local signing key
  is dropped unless it alone still suffices, so `insert-vk` fails at the keyboard
  instead of at the chain.

  Not done: the daemon and TUI surfaces, and committee-signed verifier key inserts.
- b66d004: Report each shielded coin with the fields needed to spend it.

  A Compact circuit that takes a coin needs its nonce, type, value and Merkle index
  (a `QualifiedShieldedCoinInfo`). Only the wallet has these: the dApp connector API
  has no coin enumeration, and the indexer's Zswap state is filtered to one contract,
  so it cannot give a global Merkle index. Sync kept only each coin's value and type.

  - Core keeps the nonce, Merkle index and commitment on every shielded coin
    (`ShieldedCoinInfo`), and `shieldedCoinRows` lists them in the field names a
    circuit takes. The nullifier is never included.
  - The extension adds the connector method `getShieldedCoins`, outside the standard
    API like `deriveAppSecret`. It returns `{synced, coins}`, so an empty list can be
    told apart from one sync has not filled yet. It needs a connected dApp and asks
    the user every time, as `deriveAppSecret` does: the list shows the site every
    shielded coin, nonces included, where `getShieldedBalances` shows only totals.
  - `moth balance --coins` lists the same coins, as text or JSON.
  - The TUI dashboard shows each shielded coin's Merkle index and nonce prefix.

  Coins booked by a transaction still in flight are not listed as available:
  wallet-sdk 2.0 already leaves them out of `availableCoins`.
- fa2a009: Upgrade to `@midnightntwrk/wallet-sdk` 2.0.0, which brings `@midnightntwrk/ledger-v9` 1.0.0, and to
  `@midnight-ntwrk/midnight-js` 5.0.0. The SDK runs ledger-v8 below the chain's v9 fork and ledger-v9 from it, and its
  wallets follow a live chain across the boundary, so moth reaches networks on either side with one
  build.

  - Wallets start from per-role seeds: `WalletKeys` is now `{shielded, unshielded, dust}` seeds
    rather than ledger key objects, and the wallet holds the keys it derives from them for as long
    as it runs. Transaction-building methods no longer take key material.
  - Transactions travel as version-stamped handles (`FinalizedTransaction`). Hex payloads on the
    daemon socket and dApp-supplied transactions are read with the ledger the facade is acting at,
    through the SDK's `WalletFacade.adoptTransaction`; `transactionHashOf` and
    `activeProtocolVersion` read hashes and versions off the handles.
  - Proving routes by protocol version: one proof server serves both sides, and the in-process
    prover, including the extension's in-worker one, is registered per ledger version. Each backend
    refuses a transaction built by the other ledger version with `ProvingEpochMismatchError`.
  - ledger-v8 now comes from `@midnightntwrk/ledger-v8` 8.1.3, the copy the SDK and midnight-js 5 both use, and the
    in-process prover from `@midnightntwrk/zkir-v2` 2.2.0, the one the SDK proves with. The `@midnight-ntwrk` copies
    are gone from the install: a second copy of a WASM ledger refuses the first one's objects.
  - The client-side dedup of re-sent boundary events (`sync/sdk-dedup.ts`) is removed; the fix
    landed upstream in both wallet variants.
  - DUST fee balancing keeps largest-first coin selection and moth's own balancing loop on both
    sides of the fork, through `DustWallet` rebuilt with `CustomForkingDustWallet` over the SDK's
    `dustVariantConfigurations`, so each variant is valued against the same rates. SDK 2.0.0-rc.1
    fixed the unbounded loop upstream; moth's stays because it reports each pass to the fee log.
  - A DUST fee is no longer dated at a block whose DUST events the wallet has not applied, which the
    node rejected with `Custom error: 170`. When neither the newest block nor the wallet's own is safe
    to date it at, balancing re-reads the newest block every second and fails with `SyncWalletError`
    after two minutes.
  - A wallet restored from a cache written below the v9 fork is started by the facade with both
    ledger versions' keys, derived from the seeds, so it resumes on whichever side its cache was
    written.
  - Contract deploy, call and maintenance run on midnight-js 5 and work on both sides of the v9 fork. An
    artifact's compact-runtime version picks its ledger. One compiled by compactc 0.31 (runtime 0.16) is a
    ledger-8 contract: it deploys and takes maintenance updates
    before the fork, and stays callable after it. One compiled by compactc 0.36.0 (runtime 0.21) is a ledger-9
    contract, which runs from the fork on; the proof server (9.0.0 or later) and the in-process prover both
    prove its ZKIR v3 circuits. Artifacts compiled for any other runtime are refused.
  - A contract project that has its own midnight-js runs the whole operation on that copy, so it must be on
    midnight-js 5 and have the node-zk-config, indexer, level private state and http-client proof provider
    packages. A project still on midnight-js 4 is refused with a message saying so.
  - Contract artifacts are checked against `compiler/contract-manifest.json` when they carry one, as compactc
    0.36 writes it.
  - The intent the wallet adds while balancing a contract transaction lives for one hour, the lifetime
    midnight-js gives the transaction itself, where it was 30 minutes.
  - `createProofProvider(config, zkConfigProvider)` takes the contract's `ZKConfigProvider` rather than a key
    material provider, and returns a midnight-js 5 proof provider that serves both ledger eras.
  - Message signing returns the schnorr hex value of ledger-v9's tagged signature, so the wire
    format is unchanged for connectors.
  - Browser bundles now carry both ledgers' WASM, as every SDK 2.0 consumer does.
  - The wait for the first facade emission no longer reaches for its own subscription: the 2.0
    facade replays state synchronously on subscribe, which turned that into a startup crash.
  - The SDK's unshielded subscription now reads `protocolVersion` off the indexer's progress frame,
    so unshielded sync needs an indexer that exposes it (midnight-indexer 4.4.0-rc.2 / `25da0487`
    or later). Against an older indexer the unshielded wallet never connects.
  - The unshielded wallet no longer takes the indexer's word that it is synced: it checks the
    indexer's tip against the node's finalized head, and its sync completes only once that check does
    not block. Against an indexer that is behind the node, or on another network, unshielded sync
    stays incomplete, and so do the NIGHT and DUST operations that wait for it.
  - After a send or a DUST registration on a quiet wallet, unshielded sync reports complete within
    seconds, where it could stay incomplete for up to about five minutes, waiting for the indexer's
    next progress message. The NIGHT and DUST operations that wait for it no longer stall.
  - A UTXO booked for a transaction that was never submitted is released once its TTL passes, and a
    resync no longer re-admits a booked UTXO as available, which could double the NIGHT balance.
  - Shielded coins booked for a transaction that is never submitted or never included are released
    during sync, once the lesser of its TTL and 14 days has passed. A send or balance that fails
    part-way releases the coins it had already booked.
  - Each transaction in flight is one SDK lifecycle record, from balancing to the chain's verdict,
    saved with the wallet under the same cache key; the pending list an earlier build saved is read
    back as records. A record that ends rejected or orphaned releases its coins, as before.
  - A transaction the chain applies only in part releases only the coins of its failed segments;
    what its guaranteed and successful segments spent stays spent. Reverting a transaction releases
    only the DUST it spent, and pending DUST is saved with the wallet, so a restored wallet can still
    release it.
  - Stopping a wallet whose node never answered now completes: the SDK's submission service
    abandons its unfinished connection on close, and nothing it started keeps retrying. The
    5-second bound on teardown, and its "Sync stop timed out" message, are gone.
  - A call to the node after an idle gap, such as a send, no longer waits a second and logs
    `WebSocket is not connected` before it is served.
  - A wallet restored from cache reports the protocol version its state records, rather than its
    variant's lower bound, so the protocol version shown in Settings and stamped on the transactions
    it builds is right from the first state after a restart.
  - Cached wallet state and transaction history are written in the SDK's versioned formats. A
    pre-seeded snapshot, which carries no format version, still restores as the legacy format.
    Fields a newer build wrote are kept on the next save. DUST snapshots and the lifecycle records
    are written in new format versions that earlier builds refuse, so after a rollback the DUST
    wallet resyncs from genesis and the records of transactions in flight are dropped.
- ab76749: Prove compactc 0.36 (ledger-9) contract circuits in process, with `@midnightntwrk/zkir-v3` 3.2.0.

  compactc 0.36 emits circuits as ZKIR v3 only, which zkir-v2 cannot read. The local (WASM) prover
  now hands each circuit to the zkir that reads it, picked by the header of the circuit's IR:
  `midnight:ir-source[v3-generic]:` goes to zkir-v3, and anything else to zkir-v2 as before. The
  circuit decides, not the transaction: a compactc 0.31 contract called after the v9 fork puts
  ZKIR v2 circuits in a ledger-9 transaction, and those stay on zkir-v2.

  - Contract deploy, call and maintenance run with the in-process prover for ledger-9 contracts
    too, so they no longer need a proof server.
  - In-process contract proofs resolve the key locations midnight-js 5 gives a contract's
    circuits, `contract:<address>/<circuit>?vk=<hash>`, through midnight-js's verifier-key join,
    as its proof-server client does.
  - The extension's dApp connector (`getProvingProvider`) proves a dApp's ZKIR v3 circuits in WASM
    mode. Its proof workers load zkir-v3 only when they are handed a ZKIR v3 circuit. The page no
    longer asks a dApp for the keys of the ledger's own circuits (`midnight/...`), which a
    midnight-js 5 dApp's key provider refuses; the wallet supplies those itself.
  - With a proof server, `createProvingProvider` (and so the dApp connector) proves a midnight-js 5
    dApp's contract circuits: midnight-js's proof-server client asks for a `contract:` location's
    keys by its bare circuit id, which is now answered from the keys served for that location.
  - The wallet's own circuits (zswap and dust) are ZKIR v2 for both ledger versions, and stay on
    zkir-v2.
  - In the browser, the wallet proves a ledger-v8 transaction with ledger-v8's key material
    (circuit generation 9) and a ledger-v9 one with ledger-v9's (generation 10). Both used
    generation 10, so a DUST fee proved locally before the fork would have been rejected.
  - `WasmProvingProviderFactory` takes the circuit's ZKIR version as a second argument, and
    `zkirVersionOf` and `ZkirVersion` are exported. `ProofProviderKit` also carries midnight-js's
    `ZKConfigRegistry` and `parseContractKeyLocation`.
  - zkir-v3's WASM adds 4.06 MB to the unpacked extension, 1.12 MB zipped.

### Patch Changes

- 5ed095d: The activity feed now tracks what a wallet spends. A transaction whose only
  trace in the wallet is the DUST that paid its fee (a contract call, typically)
  reads "Network fee paid"; it used to read "DUST registration" with DUST gained
  whenever the change UTXO's initial value exceeded the spent one's, which is
  most of the time, since that comparison misses the DUST generated in between.
  DUST rows show no amount: neither that difference nor the indexer's reported
  fee is a real figure. DUST that only arrives — generation starting, or
  restarting at a protocol upgrade — is no longer listed. Activity entries gain
  `paidFee`. The iOS app titles DUST rows the same way and drops its fee line.
- b3ca358: Show what a CIP-30 request signs before asking (#205).

  `signTx` and `submitTx` approvals now decode the dApp's transaction against this account's own UTXOs: what leaves the wallet, each output with its ADA and assets, the fee, the net change, inputs supplied by others, certificates, reward withdrawals, minting, and which of this account's keys would sign. `signData` shows the message, as text when it is printable UTF-8 and as hex otherwise. A transaction that cannot be decoded is refused without prompting. Core gains `describeTx` and `describeSignDataPayload` in `cardano/cip30`.
- 451cf52: cNIGHT registration on Cardano mainnet now goes to the contract the Midnight
  bridge watches.

  `cnight_generates_dust` compiles the cNIGHT policy in, so mainnet has its own
  script: hash 73e4aea3…, address
  `addr1w9e7ft4rrdd4rkdseguxr9hudfxyytm5ckh2qy0yhz7lfeg9lvhq7`. moth attached
  the testnet script (7e69087d…) on every network, so a mainnet `register`
  locked its NFT at `addr1w9lxjzranravtp574s2wz00md7vz9rzpucu252je68u9a8qe6r9ud`,
  an address the bridge does not read: Cardano confirmed it and no DUST was
  ever generated. `status`, `update` and `deregister` looked at the same wrong
  address.

  Each Cardano network now selects its own deployment, both pinned from
  midnight-reserve-contracts' `deployed-scripts`. Preprod and Preview are
  unchanged. `scripts/sync-cnight-blueprint.mjs` takes `--deployment
  mainnet|testnet` and pins each hash separately.
- 6eeba08: Keep the DUST capacity steady while a submitted transaction lands.

  The capacity was read off the dust sub-wallet's available coins. Submitting a
  transaction moves the coin it spends out of that list at once, so the meter
  fell to "of 0 · not registered yet"; when the spend landed, the old coin's
  remainder kept its full cap while it decayed next to the fresh coin for the
  change UTXO, so the meter doubled; and the dust and unshielded sub-wallets
  apply the same transaction at different moments, so it settled only after
  both had caught up.

  The capacity is now derived from the registered NIGHT UTXOs, counting the
  inputs booked by an in-flight transaction the way the NIGHT balance already
  does, and dust coins whose backing NIGHT was spent no longer count toward it.
  The arithmetic lives in `sync/dust-generation.ts`, which is unit-tested
  without WASM.
- 8b3cc3b: Check a new wallet's DUST history with the query indexer 4.4 accepts, so it can be
  pre-seeded again instead of syncing DUST from genesis.

  Indexer 4.4 replaced the `dustGenerations(dustAddress, startIndex, endIndex)`
  subscription with `dustGenerations(dustAddress, blockHash, dtimeCutoffHeight)`, and
  serves it only at a recent block. Every check on such an indexer was rejected, so
  every new wallet without a usable birthday synced DUST from genesis.

  The check now subscribes at the tip and counts only the owned entries whose index is
  below the generation tree's size at the reference height. The tree only appends, so
  those are exactly the entries that existed then. An indexer that refuses that form
  (4.3) is asked with the index range as before.
- 9e6c972: Stop the first DUST sync after the ledger-v9 hand-over taking a minute per DUST
  spend the wallet has ever made.

  A projections pass follows each coin's spend chain one lookup at a time, and the
  SDK started every lookup at block zero: on mainnet that is about 22 MB and a
  minute each. The pass applies nothing until it ends, so a wallet with a spending
  history sat at "Syncing DUST…" with no progress for as long as the whole walk
  took, and started over if it was interrupted.

  Each lookup after the first now starts at the block the previous one matched,
  since a coin cannot be spent before the block that created it. The walk covers
  the chain roughly once instead of once per spend.
- 891e7f3: Hold the DUST balance steady while a fee is in flight, tell the truth about
  when DUST fills, and log the fee a send actually pays.

  Paying a fee moves the whole DUST coin out of the ledger's spendable set until
  the transaction lands, and the change only arrives with the chain event, so the
  displayed balance fell by the size of the coin rather than the size of the fee:
  12,959.88 to 9,354.74 and back on a preprod send. With largest-coin-first
  selection that is the largest drop available. Booked coins now count toward the
  balance, as booked NIGHT inputs already did.

  The fill-time estimate came from the SDK's `maxCapReachedAt`, which is the
  coin's creation time plus the whole time-to-cap however full the coin already
  is. Every spend gives the change coin a fresh creation time, so a wallet at 39%
  was told "full in about 7 days" after each send. The meter's estimate now comes
  from the meter: the fraction of the climb still ahead, at the rate the whole
  registered balance generates. That wallet reads about 4 days. Reading the
  slowest individual coin instead would not have helped, because every send
  leaves a fresh change UTXO whose own coin starts low, pinning the estimate near
  the full climb for any wallet in use.

  The TUI shows a countdown per coin, where the remaining climb over that coin's
  rate is the right answer, so `DustCoinInfo` now carries the coin's rate and the
  shared `secondsUntilFull` replaces `maxCapReachedAt` there.

  `startWalletSync` takes an `onDustFeePass` callback carrying each pass of the
  DUST fee-balancing loop, and the extension logs it alongside the quote the
  confirm screen shows. The preview and the real spend share the SDK's balancing
  recipe, so both appear, which is what makes a quote that disagrees with the
  spend visible without querying the chain.
- db1b886: Show real DUST progress while a projections sync pass is running.

  A projections pass applies nothing to the wallet until it ends, so until its
  first pass of a session landed the DUST wallet reported no total. The UI drew
  that as DUST 0% beside an overall 99%, for a minute on every start and for the
  whole spend walk after the ledger-v9 hand-over.

  The pass now reports how far it has got, in blocks: the height the saved state
  was synced to, then the block each nullifier lookup starts from. That figure is
  shown until the wallet reports a total of its own, and it feeds the overall
  percentage, so a wallet reopened near the tip reads 99% rather than 0% and a
  walk in progress climbs as it goes.
- 5aff21e: `MOTH_HOME` now applies to everything moth writes to disk.

  It moved the keystore and the daemon socket but not the sync cache, daemon API
  keys, the daemon audit log, contract private state (`level-db`), the CLI's
  `timings.json` or the TUI's `moth.log`, which each built `~/.moth` themselves. A process that sets `MOTH_HOME` to isolate itself
  was still sharing those with every other instance on the account, and deleting
  a wallet looked for its socket under the wrong root.

  **If you already set `MOTH_HOME`:** those now resolve under it. Existing API
  keys, audit log, sync cache, contract private state, timings and TUI log stay in
  `~/.moth` and are not migrated. Move them across, or reissue API keys, after upgrading.
  Without `MOTH_HOME` nothing changes.
- fd3366a: Run local (WASM) proofs in parallel, and show that proving is happening.

  **Why a transfer took two to three minutes to prove.** The ledger asks for every
  proof in a transaction at once — measured: all of `Transaction.prove`'s
  `provider.prove` calls start within 2 ms of each other — but the extension ran
  them through zkir's in-thread prover on the single wallet-worker thread, where
  they can only execute one after another. Each zswap proof is ~25 s of
  single-threaded WASM (measured on a Ryzen 9 8945HS: one output proof 25.7 s,
  two 46.8 s), so a plain transfer's spend, output(s), signature and dust proofs
  summed to the ~160 s users saw, against ~10 s for a proof server. The key
  material download is not the cost: ~9 MB in 4.5 s, once per worker lifetime.

  **Fix.** Core's `proof/provider.ts` gains `setWasmProvingProviderFactory`, the
  seam through which a host with threads to spare supplies its own local prover.
  The extension installs a pool of proof workers (`lib/offscreen/proof-pool.ts`,
  `proof-worker.ts`): each requested proof runs on its own worker, so a
  transaction's proofs overlap and finish in about the time of the slowest one.
  Key material stays in the wallet worker — one fetch and one in-memory copy of
  the ~30 MB of prover keys and params, however many proof workers ask for it.
  Workers spawn on demand up to `min(4, cores − 1)` and are retired after 30 s
  idle so their WASM heaps do not outlive the transaction. Node hosts (CLI, TUI,
  daemon) keep the default; under `wxt dev` the inline host keeps the in-thread
  prover, since its cross-origin dev server cannot load the worker.

  **Showing that it is working.** A proof that runs for minutes behind a frozen
  "Generating proof" line is indistinguishable from a hung wallet. The send and
  DUST pending screens now carry a note for local proving — where it runs, that a
  few minutes is normal, that details never leave the browser — with the moth
  beating its wings and a clock counting up beside it, and their hero line no
  longer promises "under a minute" when the prover is WASM. Home gains the same
  note as a banner for work with no screen of its own: a dApp's transaction after
  its approval closes, or a send whose screen was left. To make that possible the
  background now keeps the stage in progress with its start time, replays it to
  each newly-connected panel, and clears it when the last op ends (the offscreen
  host only ever reported stage starts). The `txStage` port event carries `since`
  and may now be `null`.
- b57f3e9: Release coins booked by a failed transaction after a restart, not only within a
  session.

  Sending or balancing a transaction books its input coins as pending. The wallet
  SDK releases them once the indexer reports the transaction failed, partly failed
  (a contract call whose fallible part rolled back, so only the fee was paid) or
  expired. It kept that list in memory, while the booked coins were saved with the
  sync cache. A session that stopped before the result landed, such as a one-shot
  CLI command, an extension lock or a daemon restart, left those coins pending for
  good. A shielded balance showed short, and an unshielded coin couldn't be spent
  until the cache was cleared and resynced.

  The list of watched transactions is now saved with the rest of the sync cache.
  On restart it goes back to the SDK, which re-checks each transaction and
  releases what failed. `clearSyncCache` removes it too.
- e3f8a35: Preprod now uses `indexer.preprod.shielded.tools` as its default indexer.
  `indexer.preprod.midnight.network` was decommissioned on 2026-10-09 and answers
  every request with HTTP 410, so the extension, CLI and TUI could not sync
  preprod on their default settings. Wallets with custom endpoints keep them.

  `moth preseed build` no longer hangs when it starts from nothing. The reference
  wallet it syncs tried to pre-seed itself from the reference it was in the middle
  of building, waited on that build forever, and the command exited 0 having
  built nothing. Refreshing an existing reference was not affected.
- 7519c11: fix: point the hosted network endpoints at `*.shielded.tools`

  The built-in mainnet, preprod, qanet and devnet presets now use `rpc.<network>.shielded.tools` and
  `indexer.<network>.shielded.tools`. This repairs mainnet: its old indexer, `indexer.mainnet.midnight.network`, has been
  retired and answers 410, so the mainnet preset could not sync. qanet and devnet's new hosts resolve to private addresses, so reaching them needs
  the VPN. The preview preset stays on `*.midnight.network` until its `shielded.tools` hosts have DNS records. Wallets
  with custom endpoints keep them.

  The extension adds a `https://*.shielded.tools/*` host permission alongside `https://*.midnight.network/*`, so a node
  auth header set in Settings is still attached now that the nodes have moved. Because the update adds a host permission,
  Chrome may disable the extension on update until the user accepts it.
- 842b48b: A wallet syncing from scratch now starts its DUST at the ledger-v9 fork instead
  of replaying the ledger-v8 DUST history (the SDK's `skipLedgerV8DustHistory`).
  On preprod a funded wallet's first sync drops from 29 minutes to under 4, and
  ends in the same state: the same balances, DUST UTXO, registration and
  generation. Networks restarted DUST at that fork, so no earlier DUST survives
  it. A wallet restored from its recovery phrase no longer lists the DUST side of
  transactions from before the fork, which is mostly the fee rows of old contract
  calls; its shielded and unshielded history is unchanged. Wallets that already
  have a synced state are unaffected.
- 844ee29: Surface what the network actually said when a submission fails, instead of the
  wallet SDK's placeholder.

  Every submission failure reached Moth as the constant string `Transaction
  submission error`. The wallet SDK reports a node's verdict through two nested
  Effect `Data.TaggedError`s whose own messages are fixed
  (`wallet-sdk-capabilities/submission` wraps `wallet-sdk-node-client`, which
  wraps the polkadot RPC error), so the only member of the chain that says
  anything — the node's `1010: Invalid Transaction: Custom error: 170`, or the
  relay's `Could not connect within specified time range (5s)` — sat two `cause`
  levels below the message every surface renders.

  Three consequences, all of them from the same one-line habit of reading
  `error.message`:

  - A user was told only that submission failed. The extension's failure screen
    then blamed proving in its footnote, which is the one stage that had
    demonstrably succeeded.
  - `isAlreadyImported` never saw a 1013, so a resubmission of bytes the pool
    already held was reported as a failure rather than as the success it is.
  - `isTransient` never saw a dropped connection, so a transaction the relay
    never delivered was treated as the node's final answer and the one retry
    that would have landed it was skipped. `isTransient` also did not recognise
    the SDK's own wording for a relay that never came up at all (`Could not
    connect within specified time range (5s)`), which is now matched.
  - `isDustSpendProofRejection` never saw a `Custom error: 170`, which made the
    wedged-dust-ledger detector (`sync/dust-ledger-health.ts`, backing
    `docs/upstream-issues/dust-ledger-wedge-invalid-dust-spend-proof.md`)
    unreachable on the path it is wired into — the streak it needs could never
    advance past zero, however many times a chain wedged.

  `types/errors.ts` gains `errorChainMessages` / `errorChainMessage`, which walk
  `cause` and Effect's `failure` and return the chain's distinct messages, and
  `TransactionSubmissionError`, which restates a failed submission with that
  chain as its message and keeps the original on `cause`. Every classifier on
  the submission path now matches against the chain, and the tests that cover
  them reject with the SDK's real nesting rather than a flat `Error` — the shape
  that let all four cases pass while none of them worked.

  No change to how any transaction is built, signed, proven or submitted.
- 78300a1: Show the network's reason for a refused submission again.

  A send the node refused reached the failure screen, the CLI and the daemon as
  the bare "Transaction submission error", with no reason. The wallet SDK runs its
  submission with `Effect.runPromise`, which rejects with a FiberFailure: its
  message is the SDK's placeholder, and the error it wraps — whose `cause` chain
  ends in the node's verdict, such as `1010: Invalid Transaction` — sits behind a
  symbol key with no `cause` property. The cause walk that every reason, retry
  decision and the wedged-dust-ledger detector depend on stopped at that wrapper.

  The walk now opens a FiberFailure through Effect's own API and continues from
  the wrapped failure or defect, so the message carries the network's words and a
  dropped connection is told apart from a rejection again.
- f12e1dd: Stop resending a transaction whose coins the wallet SDK has already released.

  When the first send of a transaction provably never reached a block, the SDK
  gives its coins and DUST back to the wallet. The submit retry still treated
  some of those failures as transient — a node that accepts the connection but
  does not answer RPC — and resent the same bytes five seconds later. A resend
  that landed put a spend in flight while the wallet offered its coins to other
  transactions, which then failed as double spends.

  Such a failure is now reported at once, using the SDK's own classification;
  sending again builds a fresh transaction. Resending is unchanged when the
  outcome is uncertain, as with a socket that dropped mid-send, because the SDK
  keeps the coins booked in that case.
- 3f70d37: Keep the sync percentage steady when a wallet update leaves out a sub-wallet.

  An update from the wallet SDK can say nothing about one sub-wallet's progress:
  the progress is absent, the balance read fails first, or it reads 0 of 0 while
  connected. The last reading was carried forward only after the overall
  percentage had been taken, so that update showed 99% (or 0%) and the time
  estimate jumped with it. A DUST update reading 0 of 0 while connected also left
  DUST marked synced for the rest of the session.

  The last reading is now carried forward before the percentage is taken, and a
  carried reading no longer counts as the sub-wallet finishing. A sub-wallet that
  really finished stays marked finished.
- 3f70d37: Make the overall sync percentage move with each sub-wallet, and stop it showing
  99% before a sync has started.

  The percentage is now the average of the sub-wallets still syncing, so it climbs
  as shielded, unshielded and DUST each make progress; a sub-wallet that finished
  with nothing to sync, such as an empty unshielded side, is left out. It used to
  be the slowest sub-wallet alone, so a pre-seeded new wallet read 0% until DUST
  finished and then 100%. The time estimate still comes from the slowest
  sub-wallet.

  Before the sub-wallets connect, each reads 0 of 0, and 0 of 0 was counted as
  complete: a new wallet showed 99% with 0s remaining for its first seconds, then
  fell to 0%, and because the 99% became the starting point for the time
  estimate, no estimate appeared for the rest of the sync. A sub-wallet reading
  0 of 0 now counts as complete only once it reports itself complete.
- 8f1356e: Sync progress is logged each time the whole percentage changes, as intended.

  The comparison ran against the value it had just overwritten, so it was always
  false: progress lines appeared only for the first three updates, every 50th,
  and on completion.
- fd3366a: Unlock decrypts the keystore once, and a sync you are watching no longer gets
  auto-locked out from under you.

  **One KDF per password entry.** The extension's offscreen key-holder needs both
  the unlocked key bundle and a serializable seed (to rebuild the bundle after
  Chrome recreates the offscreen document), and got them with `unlock()` followed
  by `exportSeedHex()` — two full keystore decrypts, each a scrypt derivation at
  `N = 2^18` in pure JS, so several seconds of every unlock were spent deriving
  the same key twice. Core gains `WalletManager.unlockWithSeedHex`, which returns
  the seed beside a seed-free `UnlockedWallet` from a single decrypt; the
  extension uses it. `unlock()` is unchanged and stays seed-free for every other
  caller (D-KM-3; the spec's "Concretely" list records the exception).

  **A watched sync defers the lock — bounded.** The inactivity clock only advances
  on the user's own input, so a panel left open to watch a long first sync counted
  as idle and the 15-minute auto-lock fired mid-sync — stopping the engine (its
  final cache write survives, so no progress is lost) and greeting the user with a
  password prompt and a cold restart. `enforceAutoLock` now defers the lock while
  a panel is open on an engine that is running, has not yet reported itself
  synced, and has reported progress within the last 3 minutes — for at most 30
  minutes from the first deferral of that sync. It is a deferral, not activity:
  the inactivity clock is never reset, so the lock lands on the next tick after
  the sync completes, stalls, or hits the cap. With the panel closed the idle
  teardown stops the engine within seconds, so an unattended wallet is never
  held open by this. The Settings description says so; the README's stale "no
  inactivity auto-lock" note is corrected.
- 25570f0: Move to `@midnightntwrk/wallet-sdk` 2.0.1 and `@midnight-ntwrk/midnight-js` 5.0.1, with
  `@midnightntwrk/ledger-v9` 1.0.2, `@midnightntwrk/onchain-runtime-v4` 4.0.2,
  `@midnight-ntwrk/compact-js` 3.0.2 and `@midnightntwrk/zkir-v3` 3.2.1. `@midnightntwrk/ledger-v8`
  stays at 8.1.3 and `@midnightntwrk/zkir-v2` at 2.2.0, the versions both libraries still build on.

  - A failed submission keeps the transaction's coins and DUST booked unless the failure proves no
    block holds it, so a finality timeout after inclusion no longer offers spent coins until sync
    catches up.
  - Proving through a proof server keeps at most 10 requests waiting there and resends on a full
    queue (HTTP 429) and on 502, 503 and 504, so a transaction with many proofs no longer fails
    with `Job Queue full`.
  - A shielded wallet on a chain with no shielded outputs yet reports synced.
  - A DUST wallet on projections sync keeps syncing when a pass returns a coin it already applied,
    and a DUST snapshot holding values the wallet cannot use is refused rather than restored.

## 0.14.1

### Patch Changes

- 0f0afa3: Stop the dedup filter from punching holes in a replay, and say what a non-linear
  insert actually means.

  `partitionByAppliedIndex` filtered the whole batch by predicate, dropping every
  event with `id <= appliedIndex` wherever it sat. For an ascending batch that is
  the intended boundary-duplicate filter. For an out-of-order one it removes an
  already-applied event from the *middle* and hands the SDK a replay with a gap —
  and the ledger tree then rejects the insert:

  ```
  values inserted non-linearly into dust generation tree;
  expected to insert index 337423, but received 337429.
  ```

  Note the direction: the SDK bug this wrapper exists to work around re-sends a
  boundary event, so the tree receives an index *lower* than it expects. This is
  the mirror image — an index *higher* than expected, because events the tree
  needed never arrived. The workaround for one could produce the other, and only
  for the part whose cursor and tree had drifted apart, which is why a single
  sub-wallet would stall while the others finished.

  The filter now drops only a leading contiguous run of already-applied events.
  When an already-applied id appears after a fresh one the batch is not the
  ascending stream the filter assumes, so nothing is dropped and the SDK's own
  (more conservative) handling decides. The existing test named "drops only the
  already-applied prefix" described this behaviour already; the implementation now
  matches it.

  Non-linear insert failures are also no longer bare WASM strings surfacing four
  layers down with no mention of sync state. They now carry the cursor and batch
  that produced them and say that retrying cannot help — the same batch replays
  from the same cursor forever — and that the fix is to clear that part's cache:

  ```
  appliedIndex=1291234, replayed 2 event(s) 1291235..1291240,
  0 dropped as already applied. Clear this wallet part's sync cache and resync.
  ```

  The original error is preserved as `cause`. Unrelated errors pass through
  untouched.

## 0.14.0

### Minor Changes

- 55a878c: Add a `proveTransaction` daemon verb, and honour `MOTH_HOME`.

  `proveTransaction` builds, balances, proves and signs a transfer, then returns
  the finalized transaction as hex instead of submitting it. Programmatic clients
  that need to hold a proof and submit it later had no verb for the prove half;
  `submitTransaction` already covered the other. The returned hex binds fee-side
  DUST UTXOs by nullifier, so the wallet must stay quiet until submission — the
  L3 modal says so, and `--max-spend` applies as it does to `transferTokens`.

  `MOTH_HOME` now overrides the `~/.moth` root for both the filesystem storage
  adapter and the daemon socket path, so several isolated instances can run from
  one account. A relative value is rejected rather than resolved against the
  working directory, which would otherwise put a wallet and its socket under
  different roots.

### Patch Changes

- 3b39fb6: Report the real error when a contract artifact fails to load.

  `loadContractArtifact` wrapped its whole `managed/contract/` branch in a
  `try`/`catch` that discarded the error, so a module that existed but failed to
  load was reported as `No contract module found in <path>`. The common cause is a
  compact runtime version mismatch, whose own message names both versions and
  points straight at the fix. Only a missing `contract/` directory now falls
  through to the remaining strategies.
- 3b39fb6: Stop waiting for two equal DUST balances before building a contract transaction.

  Before building a contract transaction the contract paths waited for the wallet
  to be strictly synced, and then for two consecutive emissions carrying an
  identical DUST balance. `facade.state()` emits roughly every 30 seconds, and a
  resident daemon has just spent DUST on the previous call, so the pair never
  matched on the first try and every call after the first paid a full emission
  cycle.

  Measured with the wait instrumented, this was 39 s of a 60 s daemon call on a
  local stack and 16-30 s of a ~36 s call on preprod, against 1.7 s of real work.
  Comparing both snapshots at a single instant does not help, because the balance
  genuinely differs after a spend.

  The pair check is removed. The strict-completion filter stays: that is what
  guards against a stale dust tree root (InvalidDustSpendProof, error 170), and it
  is all the transfer path has ever done. Per call this takes preprod from ~36 s
  to ~27 s and a local stack from 60 s to ~29 s.
- 3b39fb6: Sign contract transactions through `facade.signRecipe`, so unshielded inputs reach the node signed.

  The contract paths signed by hand, ending each intent with
  `tx.intents.set(segment, signedIntent)` and discarding the result.
  `Transaction.intents` is a WASM getter that builds a fresh JS Map on every read,
  so this mutated a throwaway copy and the signature never reached WASM. Any
  circuit producing unshielded UTxO inputs — anything calling `receiveUnshielded`
  — was submitted with those inputs and zero signatures, and the node rejected it
  with `1010 Invalid Transaction: Custom error: 192`
  (InputsSignaturesLengthMismatch).

  All four sites (call, deploy, and both maintenance paths) now call
  `facade.signRecipe`, which returns a new recipe rather than mutating in place —
  the same call the transfer path has always made. It also selects the right
  signer per transaction type and stamps DUST registration signatures, neither of
  which the hand-rolled helper did. The three copies of that helper are deleted.

  `deploy` was never affected, because it spends only DUST on fees, which is why
  the failure looked specific to `call`.
- 77edf22: Replace the wallet SDK's DUST fee-balancing loop with one that terminates.

  The SDK's `computeBalancingRecipe` (`wallet-sdk-dust-wallet` 4.2.0) re-selects
  dust coins until they cover the fee of the transaction they produce, with no
  iteration cap and no progress check. It also seeds its first pass with a
  negative dust imbalance and every later pass with a positive fee; the balancer
  reads the positive seed as a surplus, adds an output and selects nothing, so
  only the first pass can ever converge. A wallet holding several part-drained
  dust coins under-covers on that first pass and the loop then spins forever,
  building and proof-erasing a WASM transaction on the calling thread each time
  until the process runs out of memory.

  Moth now supplies its own transacting capability through the SDK's documented
  `V1Builder.withTransacting` seam (`sync/dust-transacting.ts`). It keeps the
  SDK's fee arithmetic — `dryRunFee` and `calculateFee`, the WASM parts — and
  replaces only the control flow: each pass covers the outstanding deficit from
  coins not yet selected, then re-prices the transaction with everything selected
  so far. A pass that does not converge has strictly grown the input set, so the
  loop is bounded by the number of coins; running out surfaces as the SDK's own
  `InsufficientFundsError`. Both `estimateFee` and `balanceTransactions` route
  through the replaced method, so the fee preview and the real spend take the
  same path. Coin selection order is unchanged.

  Trade-off: this couples Moth to the SDK's exported implementation class and
  three of its methods. The test suite pins that surface so an SDK upgrade that
  changes it fails in CI rather than silently reverting to the non-terminating
  loop. `effect` becomes a direct dependency of `@shieldedtech/moth-wallet` (it
  was already in the tree via the SDK) because the capability returns the SDK's
  `Either` values. The same loop is proposed upstream in
  `docs/upstream-issues/dust-fee-balancing-nontermination.md`.
- aa3c276: Pay DUST fees from the largest coin first, so fee balancing terminates.

  The wallet SDK's dust fee balancer (`wallet-sdk-dust-wallet` 4.2.0,
  `computeBalancingRecipe`) loops until the coins it selected cover the fee that
  selecting them produced, with no iteration cap and no progress check. Its
  default selector takes the smallest coin first, so a wallet holding several
  part-drained DUST coins spends a handful of them, which enlarges the
  transaction, which raises the fee past what those coins cover — and the loop
  never exits. It also never fails: only the first pass can converge, because
  that pass is seeded with a negative dust imbalance while every later pass is
  seeded with a positive fee, which sends the balancer down its add-an-output
  branch and selects no inputs at all. Each pass deserialises and erases proofs
  on a fresh WASM transaction while holding the thread, so the wallet stops
  responding and its WASM heap grows until the process dies.

  Moth now sets largest-first selection on the dust wallet through the SDK's
  documented `V1Builder.withCoinSelection` extension point
  (`sync/dust-coin-selection.ts`), on both the restore-from-cache and
  start-from-secret-key paths. One coin near its generation cap covers a fee
  outright, so the first pass converges — which is the only pass that can.

  This costs nothing in DUST fragmentation: a dust spend is one-in-one-out (the
  ledger nullifies the coin and mints a successor worth the remainder), coin
  count is pinned to the number of registered NIGHT UTXOs, and a coin's value
  regenerates toward its cap. Draining the fullest coin therefore rotates across
  backing UTXOs on its own as the drained ones refill, and produces a smaller
  transaction than spending eight coins to reach the same fee.

  **This is a mitigation, not a fix.** A wallet whose dust is spread evenly
  across coins that are all far below fee size still spins, because no single
  coin covers the fee — pinned as a test, and filed upstream with the iteration
  traces in `docs/upstream-issues/dust-fee-balancing-nontermination.md`, which
  asks for the progress check that would close it. Transaction construction,
  signing, and proving are unchanged.
- 19a1a23: Pre-seed the DUST state of restored wallets when the indexer proves it safe.

  Pre-seeding only ran for a wallet whose birthday was at or after the reference
  height — the birthday being the wallet's only local proof that it has no earlier
  history to skip. A wallet restored from a mnemonic or hex seed has no birthday,
  and a wallet whose cache was cleared has one that predates the reference, so
  both walked DUST from genesis: 1.4M events at ~293 events/s, about 78 minutes on
  preprod, of which dust is 99%.

  For the dust part there is a second proof. All of a wallet's DUST descends from
  generation entries owned by its dust key, and the indexer can say whether that
  key owned any entry at the reference height: `Block.dustGenerationEndIndex`
  gives the generation tree's size `N` at that height, and the bounded
  `dustGenerations(dustAddress, 0, N − 1)` subscription ends with `complete` — no
  owned entry before it is a positive "none" (~1.1 s on preprod). When the
  birthday rule fails and the dust cache is missing, `startWalletSync` runs that
  probe and on "none" seeds dust alone from the reference; shielded and
  unshielded still scan from genesis, which is quick. The hour becomes the
  reference's deserialize plus catch-up.

  Fails closed: an owned entry, an indexer without the field (pre-4.2), a timeout
  or an error all keep the genesis walk, with the reason in the sync progress
  line. The decision is the pure `preSeedPlan` (`sync/preseed-parts.ts`); the
  probe is `sync/dust-history.ts`; `IndexerClient.getDustGenerationEndIndex` and
  `dustAddressForKey` (a dust address from the typed key, no seed needed) support
  it. ADR 0003 records the exception.

## 0.13.0

### Minor Changes

- a17b719: Show what a dApp transaction takes from the wallet before the user approves it.

  When a connected dApp calls `balanceSealedTransaction` or
  `balanceUnsealedTransaction`, the wallet is asked to cover whatever the dApp's
  transaction is short of — and the approval screen said only "Network fee: paid
  in DUST". The user was approving a spend without being told the amount or the
  token. The screen now lists, per token, what the wallet has to supply ("You
  pay") and any surplus it collects back ("You get back"), plus the number of
  contract calls when there are any. If the transaction cannot be decoded, it
  says so in a visible warning rather than showing nothing.

  The amounts come from the transaction itself, before anything is balanced,
  booked or spent: core gains `summarizeTransaction` /
  `summarizeConnectorTransaction` (`sync/tx-summary.ts`), which sums the ledger's
  `Transaction.imbalances(segment)` over the guaranteed section and every intent.
  A negative imbalance is what the wallet must put in; a positive one is change.
  The sign convention is pinned by a test against the real ledger. Fees are not
  included — they are only known once the wallet has balanced and proven its own
  segment, and are always paid in DUST.
- b49c96d: Give the CLI and TUI the pre-seed, timings and DUST-registration behaviour the
  extension already had.

  **Birthdays.** `chainTip` moves from the extension's background handlers into
  core, and `wallet generate` on both surfaces records the chain tip as the new
  wallet's birthday. Without one the `reference.height <= birthday` guard can never
  pass, so no CLI or TUI wallet could ever be pre-seeded — the difference between
  29.3s and 78.6 min on preprod. Imports still get none, deliberately: a restored
  wallet may hold funds at any height, and seeding it past its own history would
  lose them silently.

  **`moth preseed status|refresh|build`.** Thin wrappers over core functions
  that already existed but had no caller outside the extension. `refresh` is the
  one worth having — 9.1s to catch a reference up, against 53.6 min to rebuild it
  from genesis, which is what someone does by hand when the command is missing.
  `build` says how long it will take before starting, because an unattended command
  that appears to hang for an hour is indistinguishable from a broken one.

  **Phase timings on disk.** `createFileTimingStore` backs the existing
  storage-agnostic recorder with `~/.moth/timings.json` — the path
  `docs/BENCHMARKING.md` already documented and nothing wrote. `moth diagnostics
  timings` shows the timeline as deltas, and recording stays off until switched on.
  A headless sync is where this matters most: it is the surface with no other
  signal about where the time went.

  **DUST registration in the TUI.** `DustRegistrationNotYetError` is now caught
  distinctly, so a wallet whose NIGHT is too new to cover the registration fee is
  told "not yet" instead of shown the raw SDK error as a failure. The panel and the
  CLI already did this; the TUI was the surface still reporting it as a defect.
- 0508a38: Four CLI fixes found by a manual test pass, none of which the test suite could see.

  **Amounts are parsed strictly (#63).** `moth transfer` used `parseFloat` and
  `Math.round`, and `parseFloat` keeps whatever prefix it understands: `1,5` was
  accepted as **1 NIGHT**, losing a third of the value with no warning; `0.0000001`
  rounded to **zero base units** and was submitted as a transfer that moved nothing
  and still paid a fee; `1e3` became 1000 NIGHT; `1abc` became 1. A shared
  `parseNightAmount` in core now refuses all of them, in BigInt, with a message
  naming what is wrong — and `daemon transfer` already did it this way, so the two
  paths finally agree.

  **`moth transfer` can select a token (#62).** It hardcoded `NIGHT_TOKEN_ID`, so a
  wallet holding anything else could spend it only through `daemon transfer
  --token-id`. Same flag name and default here. The positional amount stays a NIGHT
  decimal and is refused for other tokens, directing to `--amount` in raw base units
  — mis-scaling a token by NIGHT's 10⁶ would be worse than refusing.

  **`moth wallet export-phrase` exists (#59).** `WalletManager.exportPhrase` and
  `exportSeedHex` have always been in core, and the extension exposes them, but no
  CLI command did. So the CLI had no backup path — a phrase was shown once at
  `wallet generate` and never again — no way to move a wallet between machines, and
  no way to recover a seed for a keystore you hold the passphrase to. Confirmed by
  default and refused non-interactively without `--yes`, following `wallet remove`.
  A wallet imported from a hex seed says so rather than presenting a seed as a
  phrase.

  **`wallet address` takes `--wallet` (#60).** It was the only command in the CLI
  requiring `--name`, which made it the only one that could not act on the active
  wallet: `wallet use w1` then `wallet address` failed with "Missing required flag
  name". `--name` remains as an alias.

  **`dust register` distinguishes empty from done (#58).** `designateForDust`
  returns `null` both when every UTXO is already designated and when there are no
  NIGHT UTXOs at all, and the command reported the first for both — vacuously true
  of an empty wallet, and read as success. An unfunded wallet now gets "No NIGHT to
  designate" and a non-zero exit.
- 426b757: Detect and steer users away from the devnet dust-ledger wedge (docs/bugs-found #15-style defect).

  Some devnets (midnight-node 2.0.0-rc.4 / midnight-ledger 9.1.0.0-rc.3) can
  enter a state where a DUST registration leaves the node's dust ledger unable
  to reconcile with any wallet's, permanently — every subsequent dust spend,
  from every wallet, fails with the same `InvalidDustSpendProof` /
  `Custom error: 170` signature that a normal transient race also produces.
  Only a chain reset clears it; retrying does not. This is not a Moth defect —
  see `docs/upstream-issues/dust-ledger-wedge-invalid-dust-spend-proof.md` for
  the evidence and the draft issue against `midnightntwrk/midnight-node` /
  `midnight-ledger` — but Moth users hit it on shared and local devnets, so
  Moth now detects and steers around it rather than retrying forever.

  **Detection** (`@shieldedtech/moth-wallet`, `sync/dust-ledger-health.ts`): a
  run of consecutive, independently built submissions rejected with the same
  ambiguous signature — with the chain confirmed still producing new blocks
  meanwhile — is
  surfaced as `DustLedgerWedgedError` instead of a generic failure. Wired into
  every fee-paying submission path: the extension's offscreen host, `moth
  transfer` / `moth dust register`, and the daemon's `transferTokens` /
  `dustRegister` / `dustDeregister` RPCs (used by both the headless CLI daemon
  and the TUI).

  **Registration UX** (`@shieldedtech/moth-extension`): the "Register for
  DUST" flow now warns before registering a NIGHT coin that has sat
  unregistered for more than a minute — the only pattern with zero known
  failures across four documented occurrences is registering within seconds of
  funding — and a wallet that has never registered is nudged to do so as soon
  as new NIGHT is observed, rather than waiting for the user to find the Dust
  screen on their own.

  **Repro harness**: `packages/cli/tests/integration/daemon/dust-wedge-repro.test.ts`
  isolates the fund-to-register delay as the one variable prior occurrences
  didn't control for, holding UTXO size fixed at the size every known success
  used (10,000,000 NIGHT).

  No change to transaction construction, signing, or proving — every
  registration involved in the underlying defect was accepted by the ledger,
  so this only classifies what a rejection means after the fact.
- eb4d56a: **The extension can restore an account from a raw hex seed.** Previously it
  accepted a 24-word phrase and nothing else, which made accounts created from a
  seed permanently unreachable there.

  That was not a policy — a wallet created from a hex seed **has no mnemonic and
  can never be given one**, because BIP-39's phrase-to-seed step is a one-way KDF.
  There was nothing to type into the word grid. Meanwhile the TUI
  (`tui/src/app.tsx`) and the CLI (`moth wallet import --seed-hex`) both had the
  path, and the extension's own session model is seed-based end to end: it derives
  `seedHex` at unlock and carries it through every operation. A mnemonic was only
  ever a transport format for the seed, and the extension accepted just that one
  format at the door.

  The plumbing was the only thing missing. `wallets` in the browser facade *is* a
  `WalletManager`, so `importFromSeed` was already callable from the offscreen
  document; `unlock` already handled a `seed:` keystore. `ImportWalletRequest` is
  now a union — exactly one of `mnemonic` / `seed`, enforced by the type rather
  than a runtime check — threaded through the background/offscreen RPC, and the
  offscreen host routes to whichever core call fits. The two stay separate calls,
  not one with a branch: `import` runs the BIP-39 checksum, `importFromSeed`
  shape-checks the hex.

  The restore screen now offers both artifacts as tabs on one page. No
  "which do you have?" step first: anyone restoring already knows which they hold,
  so that step would cost a click and gather nothing.

  **New in core: `wallet/hex-seed.ts`, and `importFromSeed` now validates.** It had
  no validation whatsoever — a malformed seed reached the SDK and surfaced as a
  bare `Invalid seed`, and a merely wrong-*length* seed was accepted outright,
  silently producing a different wallet. `checkHexSeed` returns a machine-readable
  problem so each surface can word it itself (the extension localises it; the CLI
  and TUI use `describeHexSeedProblem`). The TUI and CLI inherit the fix.

  **The validation is shaped around the fact that a hex seed has no checksum.**
  Measured against the wallet SDK, `HDWallet.fromSeed` accepts any 16–64 byte
  seed and refuses 15 or 65 — and every accepted length derives a *different*
  wallet. So:

  - change one character and there is **no error**, just a different, valid, empty
    wallet;
  - truncate a paste and the same is true;
  - whereas one wrong word in a phrase fails `validateMnemonic`.

  The bounds therefore match what the SDK actually accepts rather than a rule of
  our own, with a test that fails if an SDK bump moves them. Lengths other than 32
  or 64 bytes — the two sizes real tooling emits — are **warned about, not
  refused**: a truncated paste looks exactly like a seed genuinely created at that
  length, and refusing would lock such a wallet out. And the field is deliberately
  **not** a password input: reading the seed back against a backup is the only
  check available, so masking it would remove the sole defence.

  Note those two sizes are not interchangeable. A 32-byte seed is what the Midnight
  node toolkit and `moth wallet import --seed-hex` deal in; the 64-byte one is the
  BIP-39 seed a phrase expands to, and what `exportSeedHex` returns for a
  phrase-backed wallet. Truncating the latter to the former gives a different
  wallet.

  Restored accounts keep `createdHere: false` and no birthday, so they scan from
  genesis — they may hold funds at any height, and seeding one past its own history
  would hide them (ADR 0003, rule 4).

  **The TUI's hex import was that validation.** `SeedEntryScreen` matched
  `/^[0-9a-fA-F]{64}$/` and did it *before* `importFromSeed`, so core's new check
  never ran and the screen refused every length the SDK accepts bar one — including
  the 128-character seed this release teaches the extension to reveal. Round-trip
  a phrase-backed account (extension → Accounts → Reveal → Hex seed) into the
  TUI's hex import and it answered "Invalid hex seed. Must be exactly 64 hex
  characters", while the CLI took the same string. The check now lives in
  `tui/src/screens/onboarding/seed-input.ts` and delegates to `checkHexSeed`, so
  the TUI inherits the bounds and the unusual-length warning instead of
  re-deciding them; a test sweeps 16..64 bytes so the screen cannot silently drift
  tighter than core again.

  Also corrected: three places documented a BIP-39 seed as 64 hex characters. It is
  128 — 64 hex characters is a 32-byte seed, a different artifact that derives a
  different wallet. `core/src/sync/operations.ts` and two spots in
  `docs/spec/wallet-service/05-key-management.md`. That claim is precisely what
  would lead someone to write `length === 64` validation and reject the seeds this
  app exports (#99).

  Closes #98.
- 3e131e2: Detect an indexer renumbering instead of silently syncing from the wrong place.

  Sync cursors are indexer-assigned event sequence numbers, and nothing ties an id
  to a block — `DustLedgerEvent` carries only `id`, `raw`, `maxId` and
  `protocolVersion`. So when the same URL starts serving a differently-numbered
  stream, a stored cursor names a different event and the sync resumes at the wrong
  point without erroring. The only guard was a string comparison of `indexerUrl`,
  which by definition cannot see a backend swap behind an unchanged name — and it
  lived in the extension's background, so the CLI and TUI had no check at all.

  This has already happened on preprod. The default indexer had a 22-wide hole in
  its dust id space; the host now serving that name numbers contiguously, so cursors
  written before the change sit 22 events too high. The pre-seed reference committed
  for the extension stores dust cursor `1431375`, which under the current numbering
  is 22 events beyond the state the snapshot holds — verified against the live
  indexer, where that id now yields digest `3f3576deb45ad350` while the event the
  reference actually stopped at yields `11c8cf9fd5a736f2`.

  A cursor is now stored with a **witness**: the hash of the event found at that id.
  On resume the id is re-read and compared. Same event means the numbering is
  unchanged; a different event means it moved and the cursor is refused, failing
  closed to a genesis sync — the direction ADR-0003 already establishes as always
  safe.

  A witness rather than one global indexer fingerprint, because a fingerprint has to
  be sampled at a fixed id and any id below the point where two numberings diverge
  returns the *same* event from both. Sampled at preprod's hole (989781), old and
  new both return the event new calls 989781 — old's first existing id at or above
  that probe was 989803, the same event — so a fingerprint there would have matched
  across the exact cutover it existed to detect. The divergence point is not
  knowable in advance; a witness has no such blind spot, because it asks only about
  the id the cache actually depends on.

  Three paths are gated: the warm read verifies before handing a reference to any
  wallet, a build records witnesses for the cursors it stops at, and
  `refreshEmptyRefCache` refuses to resume across a mismatch — resuming would carry
  the old numbering forward into a reference that then looks freshly built, which
  destroys the evidence.

  Scope. Only shielded and dust are witnessed: they ride the global ledger-event
  numbering and are the two the preprod change moved, where unshielded is keyed by
  address. Per-wallet caches are not yet gated — normal sync persistence is written
  by the SDK's own serialization rather than through `saveCachedState`, so covering
  those needs a separate seam. A reference with no witness is treated as
  unverifiable rather than invalid, so upgrading does not force a chain walk on
  everyone at once; new references carry witnesses and the population converges.
- e31eaf8: Record a witness per cursor in exported references, and refuse a bundle without one.

  A published reference records cursors that are indexer-assigned event sequence
  numbers, so its correctness depends on an indexer that the bundle says nothing
  about. That is how the preprod bundle stayed in use after the numbering underneath
  it moved: the bytes were intact, the checksums matched, and the cursors had
  quietly stopped naming the events they were written for.

  `export-preseed.mjs` now reads the event at each cursor and records its hash in
  the manifest under `witnesses`, alongside `height` and the per-part sizes. It
  refuses to export at all if a cursor cannot be witnessed — including the case
  where the indexer returns no event at or after the cursor, which means the
  reference is *ahead* of the indexer it is being exported against and is itself the
  renumbering signal.

  The extension's installer requires them. A manifest without a witness for shielded
  and dust is rejected, and the witnesses are written to the store before the height
  — the height is what marks a reference usable, so a reference that reads as usable
  without its witnesses is one that skips verification.

  The asymmetry with local references is deliberate. A witnessless reference already
  on disk is treated as unverifiable rather than invalid, because the alternative
  forces every existing user into a chain walk on upgrade. A witnessless *bundle* is
  an artefact we control and can re-cut, so refusing it costs one slower first sync
  and trusting it costs a wallet silently resuming at the wrong event. The bundle
  currently in the repository has no witnesses and will therefore no longer install;
  a reference rebuilt from genesis against the current indexer replaces it.
- b49c96d: Move a pre-seed reference between machines: `moth preseed export` / `import`.

  Building a reference IS the chain walk — tens of minutes, once per network per
  machine. That cost is identical for everyone, because a reference holds public
  chain state and nothing else, so it is work that should be done once and shared
  rather than repeated by every developer who clones the repo. ADR 0005 called for
  these two actions; the rest of the command shipped without them.

  The on-disk shape is the one `scripts/export-preseed.mjs` already writes and CI
  already publishes: gzipped state per sub-wallet plus a manifest. One format, so a
  reference exported here can be dropped into the extension package, and one
  downloaded from a release can be imported here.

  `export` never writes the reference wallet's mnemonic. That is the only secret in
  the arrangement — the state blobs are public chain data, but the mnemonic
  controls the wallet they were built from, and a published reference is meant to
  be safe to hand to strangers. The command says so in its own output.

  `import` refuses rather than guesses. A bundle for another network would seed
  wallets from a chain they have never been on, and the mismatch is silent
  afterwards. A bundle older than what is already present is a downgrade that costs
  catch-up time on every wallet created from then on; `--force` allows it, for
  replacing a corrupt newer reference with a known-good older one.

  Every part is decompressed before any part is written. Unpacking as it went left
  the store holding new shielded and unshielded state beside an old dust state when
  a later part turned out to be corrupt — a mixture that never existed on chain,
  with a height key that still looked consistent. The height is written last, since
  it is what marks a reference usable.
- c1c462e: **Reveal no longer offers a recovery phrase for accounts that do not have one.**

  The first version accepted either choice and then answered with the seed for a
  seed-restored account, because that account genuinely has no phrase — BIP-39's
  phrase-to-seed step is one-way, so one cannot be worked back out. Correct
  values, but it read as the selection being ignored: pick "recovery phrase", get
  a hex seed, with the explanation arriving only after the password was entered.

  The phrase option is now disabled for those accounts, with the reason shown
  next to it, and the dialog opens on the seed instead.

  To grey it out *before* asking for a password, the UI has to know which artifact
  an account holds. `WalletInfo.backupKind` (`'mnemonic' | 'seed'`) records it:
  `generate` and `import` write `'mnemonic'`, `importFromSeed` writes `'seed'`.

  `undefined` on accounts written before the field, and deliberately not defaulted
  — guessing `'mnemonic'` would tell a seed-imported account it has a phrase,
  which is the bug this exists to prevent. Unknown leaves the option open and lets
  the revealed value explain itself as before. **`unlock` backfills the field**,
  since the keystore payload (`seed:<hex>` versus a mnemonic) is what distinguishes
  them and the password is the only thing that reveals it — so an account someone
  actually opens stops being unknown after one unlock. The write happens only when
  the stored value is missing or wrong, alongside the address backfill already
  there, so a normal unlock does not touch storage.
- 04f1aa4: **`undeployed` replaces `local` as the local devnet network.** Every interface now
  offers it, including the extension, which could not select it before.

  The two were duplicate presets for the same thing. `undeployed` is the id the
  Midnight tooling, `docs/TESTING.md`, and this repo's own README instructions all
  use for the local stack, and it points at the node port that stack listens on —
  `9944`. `local` pointed at `9933`, which nothing in the documented stack serves,
  so selecting **Local** in the extension connected to a closed port. It has been
  that way since the first commit.

  `local` was kept out of the extension's picker by a comment claiming the wallet
  could not derive addresses for `undeployed`. That was false: `mn_addr_undeployed1…`,
  `mn_dust_undeployed1…` and `mn_shield-addr_undeployed1…` have always derived, and
  `address-parity`'s network loop stopping at `qanet` is why nothing contradicted it.
  The loop now covers `undeployed` and `stagenet`, and a new test holds
  `SUPPORTED_NETWORKS` equal to the keys of `DEFAULT_NETWORKS`, so a preset no
  interface can reach — or an offered network with no preset — fails the suite.

  **Breaking, with a migration.** `local` is gone from `SUPPORTED_NETWORKS` and
  `DEFAULT_NETWORKS`, and the extension rejects it on save. Read paths resolve it via
  `canonicalNetworkId`, exported from core: the extension's stored selection, a
  wallet's meta record, the TUI's `lastNetwork`, `--network local`, and
  `createMothBrowser({ network: 'local' })` all continue to work and land on
  `undeployed`. Per-network birthdays and endpoint overrides move across with it, so
  a migrated wallet keeps its pre-seed shortcut instead of resyncing from genesis.
  Stored records are rewritten lazily, only when something else is already saving
  them. `local` stays in `ALL_NETWORKS` so addresses already handed out still resolve.

  Sync caches are keyed by network, so a migrated account resyncs once under the new
  key — correct, since the node URL genuinely changes — and its old entries are left
  behind rather than cleaned up.

  Also fixed alongside: the four localhost indexer fallbacks pointed at
  `http://localhost:8088` without the `/api/v4/graphql` path the indexer client posts
  queries to, and the README's network table listed `devnet` as localhost, omitted
  `undeployed`, and gave qanet hostnames (`rpc.qanet.dev.midnight.network`) that do
  not resolve. Mainnet stays out of both the table and the `--network` reference:
  the CLI refuses it and the extension keeps it out of the picker, so documenting
  its endpoints only invites someone to try.

### Patch Changes

- b49c96d: Bound the sync-engine teardown, and stop a wedged one from pinning everything
  behind it.

  `facade.stop()` closes the wallet SDK's submission service, which first awaits
  the Polkadot client the facade was built with. That client is created with
  `ApiPromise.create({throwOnConnect: false})`, so against a node that never
  answers it neither resolves nor rejects — WsProvider simply keeps retrying. The
  stop therefore had no failure path, and every caller inherited the hang. The
  trigger is a node URL that does not answer, which is exactly the state a user is
  in while editing one, Local network being the common case.

  Three consequences, all fixed here:

  - **Settings → Network's Save button spun for ever and discarded the edit.**
    `saveNetworkConfig` awaited the stop before persisting, so the save neither
    completed nor failed and the next attempt started from the same broken
    endpoint. Settings are now written before the engine is touched and rolled back
    if the switch fails, and a stop the offscreen document never answers closes that
    document — Chrome destroys it without its cooperation, which is the only
    teardown that reaches a wedged one.
  - **The idle teardown never closed the offscreen document,** so an idle wallet
    kept its worker and WASM heap alive instead of letting the service worker
    suspend.
  - **Locking never freed the worker holding key material,** because `lockNow`'s
    forced teardown waited on the same stop.

  `facade.stop()` is now raced against a 5s bound. The offscreen `syncStop` no
  longer waits unboundedly on a start that may never finish, and still stops that
  engine whenever it does come up, so an abandoned start cannot keep syncing behind
  a new one.
- f736ebd: Settings → Network gains "Clear cache and resync".

  A local network that goes down and comes back as a new chain from genesis
  leaves the wallet holding state for a chain that no longer exists: the
  account's serialized sync state, its pending submissions, and the network's
  pre-seed reference that every fresh sync is seeded from. The engine cannot
  tell, and the only ways out were switching indexer URLs or removing the
  account. The new action, behind a confirmation, stops sync, drops all of that
  for the active account on its network, clears the cached balance snapshot so
  the loading screen shows, and starts syncing again from the start of the
  chain. Nothing is spent.

  Core gains `clearEmptyRefCache(networkId, store)` (`sync/preseed.ts`), which
  removes the reference's state parts, height, cursor witnesses and mnemonic and
  forgets the in-process memo — without the last, a worker that had already
  verified the reference would keep handing the stale one out.
- 2dabc50: Make `moth config` usable, and add smoke coverage for the class of bug it was.

  `config` declared an optional positional argument (`action`) ahead of a required
  one (`key`). @oclif/core rejects that outright — with `action` absent, a single
  value is ambiguous between an action and a key — so every invocation failed at
  spec validation and the command body never ran. `action` is now required, which
  changes no working behaviour because nothing worked.

  Nothing caught this because no test invoked the command. Two probes now cover the
  class:

  - **Positional order, checked statically from source.** This is the one that
    bites: reverting the fix produces `config: required "key" follows optional
    "action"`.
  - **A `--help` sweep over all 35 commands**, which catches a broken flag
    definition, a bad example, or an import that throws on load.

  Worth recording why it takes two. `--help` does not validate positional-argument
  order: with the bad spec in place, `moth config --help` prints help perfectly
  happily while bare `moth config` reports "Invalid argument spec". So the help
  sweep would not have caught the bug that prompted it, and the order rule has to be
  checked separately. Invoking every command bare would catch it, but would also
  run them.
- 9afd580: Refuse mainnet at the `--network` flag, not in one of its consumers.

  The refusal lived inside `BaseCommand.getNetworkConfig`, and twelve commands never
  call it — including both that create wallets. `moth wallet generate --network
  mainnet` derived mainnet addresses, wrote a keystore, printed a recovery phrase
  and exited 0, with no warning shown. A guard in one consumer is not a guard; it is
  a convention that holds wherever someone remembered it.

  It now hangs off the `--network` flag that every command inherits through
  `baseFlags`, so no command can take a network id without it. `getNetworkConfig`
  keeps the check as defence in depth, for an id arriving from stored config or from
  a caller assembling flags itself, and both now route through one
  `assertNotMainnet`.

  Verified across the paths the issue did not cover: `wallet generate`, `wallet
  import`, `wallet use` and `tui` all now print the warning and exit 1 without
  writing a keystore, while `--network preprod` is untouched.

  Also guards `config set default-network mainnet`, which is the second way a
  network id enters the CLI — `WalletManager` falls back to `config.defaultNetwork`
  for a wallet with no network of its own, so a stored value reaches the same code
  paths without `--network` ever being used. Note that path is currently unreachable
  for an unrelated reason: `moth config` declares an optional argument before a
  required one, which oclif rejects, so every invocation of that command fails
  before it runs. Filed separately.
- b49c96d: Read the birthday back, so a CLI or TUI wallet can actually pre-seed.

  The birthday was written and never read. `startWalletSync`'s pre-seed gate is
  `(isNewWallet || birthday)`, and no CLI command passed either — eleven of them
  stopped at `walletName`, and the TUI hook passed `isNewWallet` but no birthday,
  so the guard `emptyRef.height <= birthday` could never be reached. The effect was
  silent: `moth balance -n preprod -v` showed no pre-seed line at all and dust began
  at 0%, with the reference sitting unused.

  Every sync call site now passes it, resolved through a new
  `WalletManager.birthdayOn(name, networkId)`. Per network on purpose: `list()`
  resolves against the wallet's own `meta.network`, so a sync driven by `--network`
  was reading a height belonging to a different chain, or nothing at all. It never
  throws — a wallet with no meta asserts nothing, and "no claim" means scan from
  genesis, which is slow but never wrong.

  Guarded by a test that walks the AST of every `startWalletSync` call in the CLI
  and TUI and fails any that omits the birthday, since nothing else would notice
  this regressing. Verified by deliberately dropping the argument.
- c2f8b73: Re-cut the pre-seed bundles from genesis, and add one for qanet.

  The preprod bundle recorded dust cursor `1431375`, written under the indexer's old
  numbering. Under the numbering now served, that id names an event 22 positions
  later than the state the snapshot holds, so every wallet seeded from it resumed
  past 22 dust events — no error, just missing generation history (#40).

  All three references were rebuilt from genesis rather than refreshed, because a
  refresh resumes from the stored cursor and would have carried the old numbering
  forward into a bundle that then looked freshly built:

  | Network | Height | Build | Dust cursor |
  | --- | --- | --- | --- |
  | preprod | 2,203,416 | 55 min | 1,449,958 (was 1,431,375) |
  | preview | 519,470 | 3 min | 141,062 |
  | qanet | 2,314,786 | 14 min | 346,693 |

  Each manifest now carries a witness per cursor, so a consumer can tell whether the
  numbering it was written under still holds — these are the first bundles that can
  be verified rather than trusted, and the first that the installer will accept.

  qanet ships for the first time. It costs 140 KB, not the several megabytes preprod
  does: its chain is longer but has far fewer dust events, and dust is what makes a
  reference large. The control that offers on-device warming probes which networks
  ship a reference rather than listing them, so no code changed to add it.
- b49c96d: Move the pre-seed commands from `moth dust preseed` to `moth preseed`.

  DUST is why the pre-seed matters — the 4.9 MB blob, the ~1.4M events, the tens of
  minutes, where shielded and unshielded take seconds — which is what put it under
  `dust`. But that describes the motivation, not the thing: the pre-seed writes all
  three sub-wallet caches, and a reference is per-network machine state in `~/.moth`
  shared by every wallet there, whereas `moth dust` groups per-wallet token
  operations. A command tree should say what a thing is, and someone whose first
  sync is crawling searches for "preseed" rather than reasoning their way to DUST.

  Settled while the command had not shipped, so the rename costs no compatibility.

  Each action is now a real subcommand — `preseed status|import|refresh|build|export`
  — instead of one command taking an action argument. `--timeout` therefore belongs
  to `build` and `--force` to `import`, rather than every flag hanging off the group
  with "(build only)" in its description, and each gets its own `--help`. The group
  carries an oclif topic description; without one the help listed the whole group
  under whichever subcommand sorted first.
- b49c96d: Require all three parts of a pre-seed reference, and drop `node:zlib` from core.

  Two findings from review on the CLI/TUI parity work.

  **A missing part was as damaging as a corrupt one.** Both `exportReference` and
  `importReference` checked only dust, so a bundle without shielded state imported
  the other two over an existing reference and moved the height key with them. The
  store was left holding shielded at the old height and the rest at the new one — a
  mixture that never existed on chain, reported as ready by
  `loadUsableRefStates` because the height key still looked consistent, and that
  inflated height then feeding the `emptyRef.height <= birthday` guard, seeding
  wallets whose birthday fell between the two. Both functions now require every
  part: export returns null, import refuses and names each missing file.

  **`node:zlib` had no business in core.** Nothing in the browser or extension
  packages imported `preseed-portable` yet, but it is re-exported from core's
  barrel — and that barrel reaches 36 Node builtins where the browser package's
  walked graph reaches none, so one careless import would have carried zlib into
  every dependent DApp bundle. Compression now goes through `CompressionStream` and
  `DecompressionStream`, which Node 18+ and every current browser provide, so the
  module is genuinely isomorphic rather than allow-listed as an exception. Gzip
  level is not selectable through that API, so bundles written here compress
  slightly less than `scripts/export-preseed.mjs` does at level 9; sizes are
  recorded in the manifest either way, and decompression is level-agnostic.
- 9be5669: Show what a transfer can actually spend.

  A synced wallet reported 500 NIGHT and refused a 10 NIGHT transfer with
  `Insufficient funds`. Both figures were true and neither was reconcilable from
  outside the wallet.

  The displayed balance counts coins reserved by transactions in flight, and does
  so deliberately — dropping them flashes the balance to zero mid-send. But the SDK
  spends from `availableUtxos` alone, so the number shown was never the number that
  could be spent, and nothing surfaced the difference.

  `moth balance` now prints the split when anything is reserved, and stays quiet
  otherwise:

  ```
  NIGHT:
    unshielded: 500.000000  (500000000 STARS)
      available:  0.000000  ← what a transfer can use
      reserved:   500.000000  (a transaction in flight holds these)
  ```

  JSON gains `unshieldedAvailable` and `unshieldedReserved` beside the existing
  fields, so nothing reading it today breaks. The transfer's insufficient-funds
  path names the number that blocked it, and says nothing when a reservation was
  not the cause.

  Nothing new is computed — `WalletBalances.coins` already carried the split.

  This makes the state visible; it does not stop reservations outliving their
  transactions. A wallet already in that state still needs its sync cache cleared.
- ea1793d: Report sync progress that is neither invented nor erased.

  Two defects in how progress reached the surfaces, close enough together in
  `extractBalancesPartial` that fixing them apart would mean resolving the same
  twenty lines twice.

  **A partial emission erased a sub-wallet.** Each sub-wallet's coins and its
  progress were read inside a single `try`, and the coin loops reached into the
  state without the optional chaining used one line above on the balances:

  ```ts
  const sb = state.shielded?.balances;              // guarded
  for (const c of state.shielded.availableCoins) {  // not guarded — throws here
  …
  subProgress.shielded = {applied, total};          // never reached
  ```

  An emission carrying no slice for a part threw in the loop and skipped the
  progress assignment, leaving `{applied: 0, total: 0}` — which `fraction()` treats
  as **complete**, correctly for a sub-wallet with genuinely nothing to apply and
  catastrophically for one whose slice was simply absent. The TUI alternated about
  once a second between real figures and `synced · 0 / 0` with no balance. Coins
  and progress now read separately, all six coin loops are guarded, and each part
  carries its previous value forward when an emission says nothing about it;
  progress does not go backwards inside a session. A genuinely 0/0 part still
  counts as complete rather than stalling the overall figure.

  **The ETA assumed every sync starts at zero.** `etaSeconds` was
  `elapsedMs / percentage - elapsedMs`, which treats cumulative progress as this
  session's work. Dust resumes from cache constantly, so a run that restored at
  ~65% and then ran 152s was read as "67% in 152s" — fifteen times the real rate.
  Measured on preprod it promised 1m15s at 67% and 2m23s at 81% against a true
  ~10m, and the estimate *climbed* as elapsed time corrected the fiction. The rate
  now comes from a per-session baseline: the same inputs give 41m and 12m19s,
  falling as the run proceeds. Below 0.2 points of movement it reports nothing,
  since an admitted unknown beats a number derived from noise.

  Both bugs predate the CLI/TUI parity work, which only made the first visible by
  putting per-sub-wallet counters on screen. The daemon and extension read the same
  balances.
- 316ca82: Document `moth transfer` as it actually works.

  The README showed `moth transfer <amount> NIGHT --to <addr>` on two rows. That form
  does not parse — `transfer` declares one positional and rejects the second with
  `Unexpected argument: NIGHT`. It was the documented invocation, so it was the first
  thing a new user would type.

  Corrected to `moth transfer [<amount>] [--to <addr>]`, and the rows now say what
  was previously stated nowhere: the in-process command is NIGHT-only, with the
  token hardcoded and no flag to change it. A row for `moth daemon transfer` covers
  the path that *can* move other tokens, including the distinction between
  `--amount` (raw smallest units, any token) and `--night` (a decimal converted at
  10⁶ STARS, refused for anything but NIGHT).

  Docs only. Whether the in-process command should grow token selection is the open
  half of #62.
- 89f34aa: Stop the sync before freeing the keys when the TUI quits.

  Quitting printed a wall of WASM errors over the exiting terminal, once per live
  sync:

  ```
  Wallet.Other: Error while applying sync update
    cause: Error: Dust secret key was cleared
      at DustLocalState.replayEventsWithChanges
  ```

  The quit handler called `lockAll()` and then `exit()`, zeroing the
  `DustSecretKey` in the WASM heap while the dust sync was still mid-batch. The
  only `stop()` lived in an unmount cleanup, ran after `exit()`, and was
  fire-and-forget, so the sync's next batch reached for a key that no longer
  existed.

  `useBalance` now exposes an awaited `stop()` — unsubscribe, await the facade's
  stop, bounded by a timeout so a sync that will not settle cannot keep the TUI
  open — and both quit paths await it before locking.

  Nothing was corrupted: the wallet was exiting and its state was already
  persisted. It simply looked like a crash every time, and would have buried a real
  error.

  The non-quit unmount path (Ctrl-C, a crash, the process ending) now stops before
  locking as well, which narrows the window rather than closing it — a React
  cleanup cannot await, so a batch already inside the WASM call can still find the
  key gone.

## 0.12.1

## 0.12.0

### Minor Changes

- ea15676: Coordinate the first public package release under the Moth package names.

  This is a minor bump because no package has previously been published under the
  new names. The release remains experimental and unsupported, so it stays below
  1.0.0. Package names, CLI identifiers, environment variables, connector identity,
  and local state paths are aligned before publication; no compatibility shim is
  required for an unpublished package.

### Patch Changes

- be98f55: Measure test coverage in CI, and share the core test fixtures.

  Adds a second job to `.github/workflows/ci.yml` that runs `yarn test:coverage`
  and archives `lcov.info`. The measurement step is advisory: V8 instrumentation
  slows the scrypt-backed keystore and seed-export suites enough to trip vitest's
  internal worker RPC timeout, so the run exits non-zero even though every test
  passes and the report is written. `continue-on-error` is scoped to that step
  rather than the job, so a run that produces no report at all still fails on the
  upload. The strict gate stays the `test` job. Baseline at the time of writing:
  62.54% lines, 83.76% branch over 686 tests, with entrypoints and screens excluded
  as shells the E2E tier covers.

  The three `exportSeedHex` tests no longer carry a per-test 15s timeout. A
  literal there overrides the project config — which already raises the timeout
  precisely because these derive keys at the v2 scrypt parameters — and made them
  the only thing failing a `--coverage` run.

  Shared test fixtures now live in `packages/core/tests/helpers/`. Every core test
  that needs an in-memory `StorageAdapter` or the reference mnemonic takes it from
  there — four hand-rolled `MemoryStorage` classes and four copies of the mnemonic
  are gone, so a change to `StorageAdapter` now breaks compilation at every call
  site, and no test can drift from the seed the address-parity fixtures pin. The
  keystore suite shares one encrypted keystore across its shape and tamper
  assertions while keeping an independent full-strength round trip, cutting its
  scrypt derivations from thirteen to nine.

  The extension's network picker test now asserts that every network in
  `SUPPORTED_NETWORKS` is both named and described in the rendered markup, with
  developer mode on so the gated mainnet is covered too. The radio count derives
  from the state's `available` list rather than any literal, so gating a second
  network cannot fail a correct picker; a hardcoded count disagreed with the
  picker for twelve days after `local` was added without label entries.
  `NETWORK_LABELS` and `NETWORK_DESCRIPTIONS` are exported for that assertion.

  Root vitest config: `projects` is now globbed rather than listed, so a new
  package cannot be gated by CI while staying invisible to the coverage number,
  and `coverage.exclude` extends vitest's defaults rather than replacing them.

  Removes the root `lint` script and turbo's `lint` task. No package defined a
  `lint` script, so `turbo run lint` linted nothing and reported success, which
  read as a passing gate — worse than having none. `CONTRIBUTING.md` no longer
  claims a linter config lives in the repo.

  The root `vitest` range now matches `@vitest/coverage-v8`, which declares an
  exact peer on the vitest it ships with, so the two cannot drift onto an
  unsupported pairing.

## 0.2.0

### Minor Changes

- b157dd2: Add the browser extension wallet and dApp connector workflow.

  The wallet core now supports browser-safe persisted sync state, activity history,
  message signing, staged transfer construction and submission, fee estimation,
  and DUST and intent operations. Add the WXT side-panel extension and Connector
  Lab mock dApp, expose the new APIs through the browser adapter, and keep the CLI
  and TUI integrations compatible with asynchronous sync cache handling and the
  Ink runtime.

- 36cb067: Add selectable proof-server and local WASM proving across the core wallet, CLI,
  terminal dashboard, browser extension, and dApp connector API.
- fc93b31: Add the opt-in daemon for sharing one live wallet between a long-running host
  (the TUI dashboard or `moth daemon serve`) and CLI clients over an authenticated
  Unix-socket or TCP RPC. The daemon owns the sync engine and spending keys;
  clients route the build/balance/prove/sign/submit pipeline through it, so keys
  never leave the host process. Adds the `moth daemon serve|transfer|call|deploy|
submit-tx|dust register|dust deregister|key gen|key list|key revoke|maintenance`
  subcommands, API-key authentication with read/write scopes, an append-only audit
  log, and an L3 confirmation queue (interactive modal, or headless auto-approve
  gated behind an explicit flag + env var).
- fc93b31: Adopt a single derive-and-drop key model. `deriveWalletKeys(seedHex)` produces a
  typed `WalletKeys` bundle once at unlock and the raw BIP-39 seed is dropped;
  `UnlockedWallet` no longer exposes it. Every Midnight write path accepts
  `WalletKeys` directly (`sendTokensWithKeys`, `designateForDustWithKeys`,
  `dedesignateFromDustWithKeys`, and the contract call/deploy/maintenance paths),
  with the seed-based functions kept as thin wrappers so both API shapes remain
  available. `WalletManager.exportSeedHex` is the one deliberate exception, for a
  key-holder that must re-supply a serializable secret across a process/document
  boundary (the extension's offscreen document, where WASM keys can't cross the
  message channel). See docs/spec/wallet-service/05-key-management.md (D-KM-3).
- fc93b31: Report the NIGHT actually registered for DUST generation.

  `DustGeneration` gains `registeredNight` — the sum of the NIGHT UTXOs flagged
  as registered. Registration binds the NIGHT key, but each UTXO generates via
  its own on-chain record, so three amounts can differ: the balance, the
  registered NIGHT, and the NIGHT generating right now (`designated`). The
  extension's DUST screen now attributes "Total possible" to the generating
  amount instead of the whole balance, quantifies NIGHT that is registered but
  not yet generating, and offers registration whenever unregistered NIGHT
  exists (previously the CTA vanished after the first registration).

  `DustGeneration` also gains `newestRegisteredAt`, and `clearDustSyncCache`
  evicts only the dust sub-wallet's cached state. Together they power the
  extension's automatic dust-view repair: when registered NIGHT older than the
  grace period still has no generation records, the sync host rebuilds just the
  dust view (transaction-free, cooldown-guarded) instead of requiring a manual
  deregister + full resync.

  `designateForDust` now rejects an invalid DUST receiver instead of silently
  falling back to the wallet's own address, `dedesignateFromDust` is exported
  through the browser adapter, and the extension's DUST screen gains a "Stop
  generating" flow plus a receiver-address field on registration (prefilled with
  the wallet's own DUST address; any valid DUST address is accepted).

- 1c597ff: Add an optional auth header for the node, for endpoints that rate-limit.

  preprod's node answers 403 to unauthenticated callers and accepts requests
  carrying an operator-issued bypass header. Settings → Network gains two fields
  under the endpoint URLs: a header name (pre-filled with
  `x-shielded-ratelimit-bypass`, editable so a different operator or a renamed
  header needs no code change) and a masked value.

  **This needs `declarativeNetRequestWithHostAccess`, and that is not incidental.**
  A browser cannot set headers on a WebSocket handshake — `new WebSocket(url,
protocols)` takes no header argument — and the node connection is a WebSocket, so
  no JavaScript reaches it. declarativeNetRequest's `modifyHeaders` action does,
  because it rewrites the request before it leaves the browser and its resource
  types include `websocket`. The `WithHostAccess` variant reuses the
  `https://*.midnight.network/*` host permission already declared rather than
  widening access; it grants header rewriting on those hosts and nothing else.

  Scoped to the node host only. The indexer is not rate-limited today, and a
  credential should reach as few destinations as possible. The rule is dynamic
  rather than a static ruleset — a static one would ship in the package — and is
  removed when the header is cleared or the node URL changes, so a credential is
  never left pointing at a host the wallet no longer uses.

  The value is a secret and is treated as one: masked in the UI, never logged,
  excluded from developer mode (which shows endpoint, HTTP status and attempt
  count), and excluded from the diagnostics export, which promises "labels,
  durations and sizes only". It ships with an empty value — only the header _name_
  has a default — so no credential can enter the package.

  Worth stating plainly: it is stored in `storage.local`, **not** in the encrypted
  keystore, so unlike seeds it is not protected by the wallet passphrase and is
  readable by anything with access to the browser profile. The help text says so.

  Both the name and value are re-validated at the background boundary rather than
  trusted from the panel: names must match the RFC 7230 token characters and values
  must contain no CR or LF, so neither can smuggle a second header. Surrounding
  whitespace is trimmed, since pasting a token reliably introduces it.

  Two related fixes this exposed. `endpointOverridesFor` collapsed to `null`
  whenever the URLs matched the preset, which would have silently discarded a
  header set against default endpoints — the common case, since the endpoint
  needing the header is the preset one. And `getNetworkConfig` did not carry the
  header through, so nothing downstream could see it.

- 24cb16c: Keep each network's synced state and birthday, so switching networks stops costing a full rescan.

  Switching a wallet between networks used to be doubly expensive, and the second
  cost was the larger one.

  `setNetwork` discarded the wallet's `birthday` on every move. That is defensible
  in isolation — a height on preprod means nothing on preview — but `syncEnsure`
  passes `isNewWallet: false`, so the pre-seed block is entered only when a birthday
  exists. A switched wallet therefore had no birthday anywhere, could never satisfy
  `reference.height <= birthday`, and walked from genesis on every network it
  touched, no matter how many references were built or shipped.

  `walletSetNetwork` also cleared the sync cache for BOTH sides of the move, on the
  grounds that "switching back must also perform a fresh scan rather than revive
  state the user explicitly reset" — which conflated switching networks with
  resetting sync state. Resetting is its own deliberate action on the DUST screen.
  The keys were already per-network (`sync/<networkId>/<wallet>/<part>.dat`), so
  the wipe was a choice, not a constraint, and it grew expensive as dust came to
  dominate: a return trip meant 78.6 min on preprod.

  Birthdays are now per network — `birthdays: Record<string, number>` — recorded on
  first arrival and never overwritten on return, because a wallet may have
  transacted on a network before leaving and a later tip would skip that history.
  The legacy single value is folded into the map under the network it belonged to
  rather than dropped.

  Recording is gated on a new explicit `createdHere` flag. An imported wallet may
  hold funds on any chain at any height, so it never gets a birthday and keeps
  scanning from genesis. That distinction used to be implied by `birthday` being
  present at all (generate set it, import did not); splitting birthdays per network
  dissolved that signal, so it is now stored outright. Wallets written before the
  field exists read as imported — the conservative direction, since a slow sync
  costs time whereas the opposite error hides funds.

  Sync caches are no longer cleared on a network switch. Both networks' state
  coexists and a return trip resumes from the last known good state, exactly as an
  ordinary restart does. Indexer changes still clear, since a different indexer can
  disagree about history.

  The Settings copy said "Changing the network or indexer clears local sync data";
  that is now only true of the indexer, and the switch dialog no longer warns about
  losing state it keeps.

- 1f69f66: Add `refreshEmptyRefCache` — sync an existing reference forward instead of rebuilding it.

  `ensureEmptyRefCache` short-circuits on a warm reference, so updating one appeared
  to require deleting it and walking the chain again: 53.6 min on preprod. That was
  never a limitation of the mechanism, only of the entry points.
  `buildEmptyRefCache` already resumed from whatever reference state the store held
  — it syncs under `EMPTY_REF_WALLET`, and `startWalletSync` restores that wallet's
  cache like any other. The only thing in the way was the early return.

  `refreshEmptyRefCache` bypasses it, sharing the same in-flight dedup so a refresh
  cannot start a second chain walk beside a build already running.

  Measured on preview: **9.1s to advance 25,660 blocks to zero stale**, against 96s
  to rebuild the same reference from genesis — and against 53.6 min for preprod's,
  which is the rebuild this would have avoided.

  A stale reference is safe to use; it only means more catch-up for the wallets it
  seeds, at roughly half a second per hour of age. So this is an optimisation rather
  than a repair — run it before cutting a release, or on a schedule.

  ADR 0004 was written on the premise that no refresh path existed and made building
  one the precondition for the CI and distribution work. That premise is corrected
  there, along with everything it gated.

- fc93b31: Add account display labels and local token names.

  `WalletManager.setLabel` stores a user-chosen display label in the wallet's
  metadata (surfaced on `WalletInfo`/`UnlockedWallet`); the storage name stays the
  immutable key, so keystores, sync caches and sessions survive renames. The
  extension exposes this as "Rename account" and also lets shielded token rows be
  given local display names.

- 6766583: Make the phase-timings recorder storage-agnostic, so the CLI, TUI and daemon can use it.

  The recorder was extension-only by construction: it imported `wxt/browser` and
  wrote to `storage.local`, so the three Node surfaces had no equivalent even though
  they run the same core sync engine and emit the same progress stream.

  The arithmetic and the policy are identical everywhere — delta from the previous
  entry, a bounded history, an enabled cache so the hot path does not hit storage,
  and a never-throw guarantee so an instrument can never break the path it measures.
  Only persistence differs. So persistence is now a four-method `TimingStore`
  interface and everything else lives in `diagnostics/timings.ts`, isomorphic and
  dependency-free: no node builtins, no extension APIs, no WASM. Same split as
  `storage/adapter.ts` versus `storage/fs-adapter.ts`.

  Three stores ship: `FilesystemTimingStore` (`~/.moth/timings.json`, for CLI/TUI/
  daemon), the extension's `storage.local` adapter, and an in-memory one for tests
  and short-lived processes. Because the shape is shared, a timeline captured from
  the CLI is directly comparable with one from the panel.

  Two behaviours are deliberate and pinned by tests. A store that cannot answer is
  treated as disabled rather than raising, since recording is the optional
  behaviour and the failure mode must be "no data", never "broken wallet". But
  `setEnabled` and `clear` still propagate: those are deliberate user actions with
  UI behind them, and silently doing nothing would leave a toggle lying about its
  own state. `clear()` drops entries while keeping the enabled flag, which is how
  one phase gets isolated mid-session without losing what follows.

  The extension's public API is unchanged — `record`, `getTimings`, `clearTimings`,
  `setTimingsEnabled`, `timingsEnabled`, `MAX_ENTRIES` and `TimingEntry` all keep
  their names and behaviour, so no call site moved.

  docs/BENCHMARKING.md gains a CLI/TUI/daemon section, documents
  `dust-proving-check.mjs` alongside the other two instruments, corrects the setup
  command (the repo pins yarn; corepack rejects npm), notes that a slow `submitting`
  row is usually the relay backoff rather than the wallet, and flags that
  `sync-benchmark --json`'s `percentage` field changed meaning when progress moved
  to the slowest sub-wallet.

### Patch Changes

- fc93b31: Expose the outgoing transfer count on activity entries.

  `ActivityEntry` gains `outputs` — the number of external destination outputs a
  (possibly batched) transaction carried, counted from the external unshielded
  created UTxOs the wallet can see. This lets the UI represent a multi-transfer
  send as one entry that reads "3 transfers" instead of silently showing only the
  first output. Shielded recipients are unknowable (their notes can't be
  decrypted), so a shielded-only batch reports 0 and the UI falls back to the
  count of distinct tokens moved.

- fc93b31: Count booked (pending) unshielded inputs in the reported balance.

  A send or DUST registration reserves its own NIGHT UTxOs (moved from available
  to pending) while the transaction is in flight, settling them back to the
  wallet on apply. The balance previously counted only available coins, so a
  full-balance registration flashed the displayed balance down to zero until the
  transaction applied. Unshielded pending holds only these booked inputs — never
  incoming coins — so folding them into the balance is safe and never
  over-counts receipts. Shielded is unchanged (its pending includes incoming).

- 12881a3: Make sync-benchmark actually measure the pre-seeded path.

  The script could not measure the thing it exists to measure, and said nothing
  about it. Two independent faults, either of which was sufficient:

  - The measured wallet was given a bare `InMemorySyncStateStore`, but
    `ensureEmptyRefCache` looks for the reference in whatever store the wallet was
    given. So it searched an empty store, found nothing, and measured the unseeded
    path. A run in the same process as `--warm-reference` only found the reference
    through the module-level `refCache`, never from disk.
  - The birthday was read before warming. Warming takes minutes to an hour and the
    chain moves under it, so the birthday came out older than the reference the run
    had just built, `reference.height <= birthday` failed, and the guard correctly
    refused to seed — while the run announced "reference ready … should start at
    tip".

  Both are fixed. The birthday is now read after any warm, and the measured wallet
  gets an overlay store that reads the reference keys through to disk while keeping
  every write in memory — so a run still never leaves wallet state in `~/.moth`,
  and never mutates the reference it is measuring against.

  Verified on preview: 94.5s unseeded, **2.2s** seeded, 96.0s to build the
  reference. Previously both modes reported 94.5s.

  `emptyRefHeightKey` is now exported from the core barrel; the overlay needs it to
  know which keys belong to the reference.

  This also means any previously recorded "warm reference" figure came from a run
  that measured the unseeded path, and should be re-measured rather than trusted.
  docs/BENCHMARKING.md now says so, documents the `Pre-seed complete` line to check
  for, and records the preview numbers.

- c7d1ef7: Apply the SDK console-noise filter in the browser, not just in Node.

  `SDK_NOISE` has always listed the strings the wallet SDK and @polkadot emit on
  every reconnect — `API-WS`, `disconnected from`, `Abnormal Closure`,
  `RPC-CORE`, `subscribeRuntimeVersion`. But the installer bailed out when
  `process` was undefined, so the CLI, TUI and daemon got a clean console while the
  extension — the surface most users actually see — got all of it.

  The console patch now runs everywhere. The stdout/stderr interception stays
  Node-only, since @polkadot's logger writes directly to those streams there and a
  browser worker has no equivalent; so does the `unhandledRejection` handler,
  deliberately, because a swallowed rejection in the worker would hide failures the
  extension has no other channel to report.

  The curated list is unchanged, and the rule behind it still holds: specific
  strings only, never broad patterns that could swallow a security-relevant error.

  One thing this cannot reach: `WebSocket connection to '…' failed: 403`. Chrome
  emits that from its network stack rather than from JavaScript, so no console
  patch touches it. That is the right outcome — it is not benign. It means the node
  is genuinely unreachable, and the relay banner now says so in the UI while the
  backoff keeps the repetition to roughly one line a minute instead of twenty-four.

- 6f914fc: Clear nine Dependabot advisories in transitive build dependencies.

  All ten open alerts are transitive, and every one arrives through build or dev
  tooling — `web-ext` (via WXT's Firefox support), `changesets`, `vite`,
  `node-notifier`. None is reachable from the shipped extension bundle, checked
  against `.output/chrome-mv3`. That lowers the severity in practice but does not
  make them worth leaving.

  Resolved via `resolutions`, which this repo already uses for the same purpose:

  | package         | was    | now    | severity |
  | --------------- | ------ | ------ | -------- |
  | shell-quote     | 1.7.3  | 1.10.0 | critical |
  | adm-zip         | 0.5.18 | 0.6.0  | high     |
  | brace-expansion | 5.0.7  | 5.0.9  | high     |
  | js-yaml         | 4.3.0  | 4.3.1  | high     |
  | tmp             | 0.2.5  | 0.2.7  | high     |
  | uuid            | 8.3.2  | 11.1.1 | medium   |
  | esbuild         | —      | 0.28.2 | low      |

  Pinned to the lowest patched major rather than `>=`. An open-ended range let
  yarn take js-yaml 5.2.3 and uuid 14.0.1 — several majors beyond what the
  advisories require, and a far larger change than the fix warrants.

  `elliptic` (low, via `browserify-sign`) has no patched version published and is
  left open. It is a transitive dependency of a build-time crypto shim, not of the
  wallet's own cryptography, which runs through the Midnight ledger WASM.

- 771338d: Tell the user when registration needs time, instead of failing and blaming the
  proof server.

  Registering NIGHT for DUST generation is self-funding: a `DustRegistration`
  carries `allow_fee_payment`, and the ledger lets the transaction pay its own fee
  from the DUST its NIGHT _would have_ generated had it been registered all along.
  That is what stops the obvious deadlock — DUST pays fees, and registering is how
  you get DUST.

  Self-funding is not free. `generationless_fee_availability` caps the backdated
  amount at `elapsed × night_value × generation_decay_rate`, which starts at zero.
  So a freshly funded wallet cannot cover the fee yet, and the wait is _inversely
  proportional to the balance_: at the ledger's defaults a 0.3 DUST fee needs ~36s
  at 1,000 NIGHT, ~6 min at 100, ~1 hour at 10, and ~10 hours at 1.

  Reported from preprod as a red failure card reading "That didn't go through",
  with the raw SDK message and a footnote suggesting the proof server. Two of those
  three were wrong: nothing went wrong, and proving never happened — the SDK refuses
  before building.

  `estimateRegistrationAffordability` (core, pure, WASM-free) turns the SDK's
  per-UTxO figures into an answer: affordable now, affordable in N seconds, or never
  at this holding. That last case matters — when the ceiling is below the fee,
  "wait" is the wrong advice and "hold more NIGHT" is the right one.

  `designateForDust` throws `DustRegistrationNotYetError` carrying that estimate.
  Because the guard sits in core, it reaches every run mode at once — extension,
  CLI, TUI and daemon RPC all route through the same function.

  Two decisions worth recording. The estimate is computed only on the failure path,
  so a registration that was always going to succeed pays nothing for it. And
  whether to raise the typed error is decided by the affordability numbers, not by
  matching the SDK's message text — string-matching would need re-matching on every
  SDK release, and would fail silently when it drifted.

  The panel now shows "Not quite yet", says nothing was spent, and gives a localized
  wait ("Ready in about 8 hours"). `mayBeProvingFailure` suppresses the proof-server
  footnote for every outcome decided before proving.

  `moth dust register` gains a pre-flight and `--wait` (with `--wait-timeout`). The
  pre-flight matters more on the CLI than in the panel: without it the only way to
  learn the wait is to fail, and re-running means paying for a full sync first.
  `--wait` polls rather than sleeping the predicted duration blind, since the
  estimate moves if the wallet's NIGHT changes underneath it.

  Also corrects the documentation. Four files stated that the ledger imposes a 3h
  grace period before DUST appears. `dust_grace_period` is 3 hours, but it bounds how
  stale a transaction's declared `ctime` may be — it is not a delay before
  generation starts, which is linear from the UTxO's creation with a time-to-cap of
  about a week. The observation behind the claim was real; the mechanism was
  invented to fit it. The guides are corrected in place; ADR 0003 is annotated
  rather than rewritten, since it is a dated record of what was decided.

- fc93b31: Fix contract circuit calls being rejected with "expected proof-preimage-versioned".

  `callCircuit` previously used a hand-rolled proof provider that POSTed the bare
  proof-preimage, producing an unversioned `midnight:proof-preimage:` payload that
  ledger-v8's `check` rejects. Circuit calls now generate proofs through the
  selectable proof provider: for server proving it routes through the SDK's
  proving provider and the ledger's versioned `createProvingPayload`/
  `createCheckPayload` (attaching the circuit's wrapped-IR from the ZK config),
  and it also supports local WASM proving. Verified with an on-chain preprod mint.

- ba86b72: Bump ws from 8.20.1 to 8.21.0.
- fc93b31: Fix the transparent keystore KDF upgrade writing to a phantom storage key
  (`wallets/<name>` instead of `wallets/<name>.keystore`). The re-encryption to
  stronger scrypt parameters never persisted, so it re-ran on every unlock and v1
  keystores were never actually upgraded. It now writes back to the real keystore
  path and upgrades once.
- b7e2f00: add local network support
- 0f9369f: Pre-seed each sub-wallet independently, so a DUST rebuild stops walking from genesis.

  The pre-seed gate tested the SHIELDED cache alone, as a proxy for "this wallet has
  no state yet". That proxy failed exactly where it mattered most.

  `clearDustSyncCache` evicts the dust cache and nothing else, which is what the DUST
  screen's "Rebuild records" does. Shielded was therefore still present, the gate
  stayed shut, and dust walked all 1.4M events from genesis — 78.6 min on preprod —
  with a perfectly usable reference sitting in the store untouched. "Rebuild
  records" is precisely what a user reaches for when dust looks wrong, so the
  narrow, careful-looking operation was the slowest to recover, while a full
  indexer-change wipe (which clears all four parts) re-seeded and finished in
  seconds.

  The gate now opens when ANY seedable part is missing, and each part is written
  only where absent — a part that already has a cache is at least as far along as
  the reference, so seeding over it would discard progress.

  Mixed heights are coherent, and were verified rather than assumed. The
  sub-wallets carry independent cursors, so dust can restore at the reference's
  height while shielded and unshielded resume at tip, each catching up on its own
  stream. Two measurements on preview:

  - dust rewound to the reference (64,771) with shielded at tip (64,982): fully
    synced in 1.0s, balances identical.
  - a real DUST rebuild on a funded, dust-registered wallet: `Pre-seed complete —
dust at chain tip`, dust resumed at 64,771 instead of 0, synced in 1.0s, with
    NIGHT, the DUST registration and the DUST balance all preserved.

  The decision moves to `sync/preseed-parts.ts`, WASM-free so it is unit-testable
  without loading the ledger — the same split as `sync/progress.ts`. Its tests pin
  the case that was broken: shielded and unshielded cached, dust absent, must seed
  dust.

- bf49ced: Sync the pre-seed reference wallet to chain tip before serializing it.

  `buildEmptyRefCache` started the reference wallet and stopped it immediately.
  `startWalletSync` resolves on the first balance emission (or a 5s timeout), so
  `stop()` serialized a wallet that had applied nothing: every sub-wallet snapshot
  was written with `offset: 0`, which the SDK reads back as `appliedIndex: 0n` —
  its "stream from genesis" sentinel. The pre-seed then reported "shielded +
  unshielded + dust at chain tip" while seeding genesis, and had done so for as
  long as the cache had existed. Shielded and unshielded hid it because their
  genesis scan is cheap; dust made it visible as an hour of syncing.

  Measured on preprod, brand-new empty wallet, cold cache:

  - before: dust synced at 4715.8s, total 78.6 min (99.2% of it dust,
    1,382,732 events at ~293/s)
  - after: total 49.2s, of which 46.7s is one DustLocalState.deserialize

  Building the reference now costs one full chain walk (71.3 min on preprod) per
  network per machine, so it must not sit on the wallet-startup path — waiting there
  would block the user's own wallet for over an hour. `ensureEmptyRefCache` therefore
  no longer builds by default: it returns a reference already at tip, or nothing.
  Deliberate builds go through the new `warmEmptyRefCache()`, intended for a
  background task or an explicit command. A warm on-disk reference is picked up in
  0.02s, and a build that times out leaves its partial state for the next attempt to
  resume rather than handing out a useless snapshot.

  `loadUsableRefStates` gates on the serialized cursor, so a reference at offset 0
  is never again treated as warm. Also corrects the docblock claiming dust cannot be
  pre-seeded: dust ledger events are global (the indexer streams `dustLedgerEvents`
  keyed by a global id) and an empty wallet has no designations of its own, so the
  reference's generation tree and cursor do transfer — now verified end to end.

  Also adds the birthday guard that making this work turned from latent into live.
  The pre-seed condition is `(isNewWallet || birthday) && no shielded cache`, which
  admits any wallet merely missing a cache — including a funded one after a cache
  reset, a storage eviction, or a restore from mnemonic. Seeding such a wallet from
  a reference newer than its own first activity starts it past its own history and
  drops funds from view. Harmless while the reference sat at offset 0 (seeding
  genesis is always safe); a real hazard once it carries a tip cursor.

  Pre-seeding now requires `birthday !== undefined && reference.height <= birthday`.
  The height is recorded separately at build time (`emptyRefHeightKey`) because the
  snapshots' `offset` is an event index, not a block height, and the two are not
  comparable — 1,382,805 against 1,977,245 on preprod. It is read after the sync
  completes, which can only overstate it and therefore only make the check stricter,
  and a reference with no recorded height is treated as unusable rather than
  guessed at. Existing callers are unaffected: the TUI passes `isNewWallet` without
  a birthday and the CLI passes neither, so both keep the slow path.

  Nothing calls `warmEmptyRefCache()` yet, so no shipped surface changes behaviour:
  new wallets still sync from genesis until a caller warms the reference.

- 0f197e2: Preserve transaction identities in activity entries and submitted transaction records so applied transactions replace their pending rows instead of appearing as duplicates.
- fc93b31: Fix transfer submission to return `transactionHash()` instead of the facade's
  last intent identifier. Tx history, indexer status queries and explorers are all
  keyed by the transaction hash, so the old value matched nothing — leaving the
  extension's activity feed stuck on "Pending" after a transfer had applied.
- 2fde86f: Report sync progress from the slowest sub-wallet, not the shielded one.

  Progress read shielded indices only, on the stated assumption that shielded was
  the slowest sub-wallet. It is not — dust is, by two orders of magnitude: a full
  dust walk is ~1.4M events at a few hundred per second, where shielded covers the
  same range in under a minute.

  Observed on preprod: a wallet reporting "100% (0s remaining)" with dust at
  178,029/1,395,558 and roughly 69 minutes of work left. That is worse than
  reporting nothing, because it stops the user waiting.

  Progress is now the minimum across all three sub-wallets. A sub-wallet with
  nothing relevant to apply (total 0) counts as complete rather than stalled — a
  fresh wallet's unshielded progress is legitimately 0/0 and must not drag the
  minimum to zero. The figure never rounds up to 100% while the facade still says
  unsynced, since rendering a near-complete fraction as "100% (0s remaining)" is
  the specific lie this change exists to remove. The ETA follows the same fraction,
  so it reflects whichever sub-wallet is actually behind rather than one that
  finished a minute in.

  The arithmetic moved to sync/progress.ts so it can be unit-tested without loading
  WASM — the same split as types/tokens.ts and the extension's dust-heal.ts.
