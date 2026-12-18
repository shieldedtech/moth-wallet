# @shieldedtech/moth-extension

## 0.18.0

### Minor Changes

- 55bc732: Cardano reads and submissions now go to Demeter's Blockfrost-compatible API by default, replacing blockfrost.io. A blockfrost.io project id no longer works with the default endpoint: create a Blockfrost port at demeter.run and store its API key in the same setting. Moth recognises a blockfrost.io project id and stops with that instruction instead of sending it to another provider. Errors and settings labels now say "Cardano API", which stays true whichever provider the URL points at. The extension gains a Cardano API URL field under Settings → Cardano, stored per Cardano network, for pointing at another Blockfrost-compatible provider. The Cardano API URL must use https; plain http is accepted only for localhost and 127.0.0.1.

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
- 666f1a0: The DUST screen tells DUST generated from elsewhere apart from the wallet's own.

  When some of a wallet's DUST capacity comes from NIGHT it does not hold, such as
  cNIGHT registered on Cardano, the screen shows one row per source under "Total
  possible", each with its own amount and status. DUST from outside the wallet is
  one "Other sources" row, because several outside contributors cannot be told
  apart. When this account's own Cardano stake key generates to the wallet, the
  row says so and links to the Cardano screen. The caption no longer credits that
  DUST to NIGHT in the wallet, "Stop generating" appears only when the wallet's
  own NIGHT is registered, its dialog and result say they cover that NIGHT alone,
  and the register button offers to add the wallet's NIGHT to the total. A wallet
  whose DUST comes only from its own NIGHT looks as before. The new labels stay in
  English in de/fr/es until someone reviews the translations.
- 0ac7f1f: Keep syncing after the window closes when auto-lock is set to "Never lock". Closing the last Moth window used to stop the sync engine after 10 seconds, so every reopen restored the saved state and caught up again. With "Never lock", the seed already stays in memory until the browser exits, so an unlocked wallet now keeps syncing in the background and reopens caught up. Any other auto-lock setting, or a locked wallet, still stops syncing when the last window closes. A window opened while the sync is still starting now waits for that start and reports its failure, instead of showing cached balances that never update. The "Never lock" hint in Settings notes that the wallet stays connected to the indexer and sends it more requests.
- 7fa3a7d: Notes and error boxes wrap long unbroken text. An error that quoted an address or hash, such as the Cardano "already registered" message, ran past the edge of the panel.
- Updated dependencies [4f979a3]
- Updated dependencies [55bc732]
- Updated dependencies [eab6076]
  - @shieldedtech/moth-wallet@0.18.0
  - @shieldedtech/moth-browser@0.18.0

## 0.17.0

### Patch Changes

- d304233: Auto-lock no longer waits for the activity feed to load. Reading the feed
  counted as a transaction in progress, and the auto-lock waits for those, so
  a read stuck on an unreachable node kept the wallet unlocked past its
  auto-lock time. The read still keeps the wallet's background document open
  until it finishes.
- Updated dependencies [536e7e6]
- Updated dependencies [dd24760]
  - @shieldedtech/moth-wallet@0.17.0
  - @shieldedtech/moth-browser@0.17.0

## 0.16.2

### Patch Changes

- e4ae59e: Run one sync engine per wallet when the network's endpoints change.

  Changing a network's node, indexer or proof server while a dApp was asking for
  balances could leave the engine for the old endpoints running beside the new
  one. Both engines published into the same panel, so the balance and DUST meter
  switched between two chains every few seconds, and both wrote the same sync
  cache.

  Engine starts and stops now run one at a time, a stop always reaches an engine
  that is still starting, and only an engine that is still the active one can
  publish balances. A dApp request keeps using the running engine; only the
  wallet's own restart after a settings save moves it to new endpoints.
- Updated dependencies [2bd9970]
- Updated dependencies [b85205b]
- Updated dependencies [900a106]
  - @shieldedtech/moth-wallet@0.16.2
  - @shieldedtech/moth-browser@0.16.2

## 0.16.1

### Patch Changes

- 456580d: Record proof-pool diagnostics in the timings log. The log showed only stage changes, so a proof that hung after "tx: proving" left nothing to go on without opening the offscreen console. Each proof job's start, every key and parameter lookup with how long it took, its finish, and a timeout naming what it was waiting on now appear in the debug page under a new `proof` source. A crashed proof worker is logged against its job, and a dApp call's key appears by circuit only, never with its contract address. The core `TimingSource` type gains `'proof'`.
- Updated dependencies [456580d]
- Updated dependencies [045f39d]
  - @shieldedtech/moth-wallet@0.16.1
  - @shieldedtech/moth-browser@0.16.1

## 0.16.0

### Patch Changes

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
- 5899429: Keep the Cardano screen on display when leaving Cardano accounts by the back arrow.

  Without a Blockfrost project ID the Cardano screen cannot read balances, but
  still offers the account switcher. The back arrow on Cardano accounts went
  straight to the balances view, which had nothing to show, so the whole panel
  went blank until the extension was reopened.

  The back arrow now re-reads Cardano, as **Done** does, and returns to whichever
  screen applies. If the balances view is ever reached without balances, it shows
  the "cannot be read yet" notice with **Try again** instead of an empty panel.
  Leaving the account list while **Switch** is still running no longer lets a
  late reply put the previous account back in the account switcher.
- b07688c: Cardano screen: on a visit with no kept status, show the account address at once, then ADA and cNIGHT balances from a quick read of the wallet's own UTXOs, then the DUST registration. The account list, derivation and status reads each give up after 2 minutes with a retry instead of a spinner that never stops, and a finished read no longer replaces a screen the user has moved on to. Renaming a Cardano account no longer re-reads the chain.

  Registering cNIGHT now confirms with the receiving account's label and DUST address, matching the picker, which also lists DUST addresses rather than shielded ones and does not offer an account that has no DUST address yet.
- 1414e53: Show the last Cardano status straight away and refresh it in the background.

  The Cardano screen kept its status only while it was open, so every visit,
  **Try again**, **Done** and account switch read the chain again from scratch,
  and a read left behind by a closed screen kept running. The background now
  keeps the last status for each account until the wallet locks, and runs one
  read at a time per account. The screen shows the kept status at once with
  "Updating from Cardano…", and says so if the update fails.

  A transaction from the Cardano screen clears the kept status, so the screen
  never shows the state from before it. A slow read for an account you have
  since switched away from no longer overwrites the current one.
- f342c84: A dApp that connects and immediately asks the wallet for a transaction no longer
  gets it rejected by the node.

  `balanceSealedTransaction`, `balanceUnsealedTransaction`, `makeTransfer` and
  `makeIntent` built their transactions without waiting for the wallet to finish
  syncing. A midnight-js deploy straight after connecting could reach the wallet
  in that window, and the node rejected its DUST spend as
  `Malformed(InvalidDustSpendProof)`. All four now wait until every sub-wallet has
  caught up this session. A wallet that has caught up and then loses its indexer
  connection still builds straight away from the state it has, rather than
  waiting and then failing the request.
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
- e29a16a: Say when a proof worker never responded. A proof job that timed out without its worker ever asking for a key was reported as "it was proving", which hid a worker that had dropped the job or died. The timeout now says "the proof worker never responded to it" in that case, keeps "it was proving" for a job that had fetched its keys, and still names any key it was waiting on.
- 6d074f3: Fix local (WASM) proving that never finished. The proof worker imported zkir at module load, and zkir-v2 2.2.0 instantiates its WASM with a top-level await; a module worker can deliver messages before that await settles, so the pool's first job could arrive before the worker's message handler existed and be dropped. Every proof then waited without asking for a key until the pool's timeout. zkir is now imported on the first job, so the handler is in place before any message, and an e2e test checks the built worker instantiates no WASM at load and answers a job posted the moment it starts.
- 3c0ef70: Keep every entry the timings log records in a burst. Each record read the stored list, appended and wrote it back, so records in flight at once overwrote each other: a transaction's proof jobs starting together showed only the last. Records now run one at a time in call order, each stamped with the time it was made.
- Updated dependencies [bc2bf29]
- Updated dependencies [254db48]
- Updated dependencies [b07688c]
- Updated dependencies [b74d708]
- Updated dependencies [9aa8ab9]
- Updated dependencies [2afe306]
- Updated dependencies [8343510]
- Updated dependencies [3c0ef70]
  - @shieldedtech/moth-wallet@0.16.0
  - @shieldedtech/moth-browser@0.16.0

## 0.15.0

### Minor Changes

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
- 68408b1: Show a token's name in the activity feed, not its id.

  A feed row read `Sent to mn_shiel…z9e5  -2 24419f09…` for a token the asset list
  already called `stNIGHT`, because the user had named it. The feed now uses that
  name, in the amount and in the swap and received titles.

  The id stays visible beside the name, as it is on the asset list: a token a user
  names `tNIGHT` would otherwise produce a row indistinguishable from a real NIGHT
  send.
- 55c47e0: Using a connected dApp now counts as activity for the auto-lock, and the
  default inactivity window is one hour.

  The inactivity clock was reset only by the side panel — opening it, clicking or
  typing in it. A user working in a dApp with the panel closed produced no
  activity at all, so the wallet locked out from under them mid-session as soon as
  the window elapsed between two requests; only an operation actually in flight
  was protected. Every successful connector request from a connected origin now
  records activity, so a dApp session stays unlocked for as long as it keeps
  talking to the wallet. Requests from origins the user has not connected, and
  requests that fail, do not count.

  The default window moves from 15 minutes to 1 hour. Installs that have saved an
  explicit choice keep it.
- db695ea: The Cardano screen shows the DUST generation rate in DUST per second.

  The indexer reports the rate in SPECK per second (10^15 per DUST), and the
  "Generating" row rendered that integer as-is, with no unit — 37204806800000000
  next to a meter reading in DUST. It now goes through the same SPECK → DUST
  conversion as the capacities and reads, for example, "37.204806 tDUST/s".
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
- df520e9: Reject an empty transaction on the dApp connector with `InvalidRequest`.

  `submitTransaction`, `balanceSealedTransaction` and `balanceUnsealedTransaction`
  accepted `''` (or a missing argument) as valid hex. A balance call then showed
  the user an approval with unknown amounts, and both paths failed only in the
  ledger, as `InternalError`, after a wallet sync. They now refuse it before any
  prompt or wallet work, as the connector spec asks for a malformed transaction.

  Also adds connector conformance tests: the spec error shape, the announced
  method list and API version, permission and lock gating for every method, and
  the previously untested `getUnshieldedAddress`, `getDustAddress` and
  `submitTransaction`.
- 83f1e8a: Carry an error's structured fields through to the dApp, by allowlist.

  `serializeError` reduces every failure to `{code, reason}` with `reason` a plain
  string, so a dApp receives the message and nothing else. Wallet SDK errors keep
  the useful part in their fields: `InsufficientFundsError` carries `tokenType`
  and `amount` — exactly which token is short and by how much. Debugging a
  contract call that could not be balanced, the page saw only

  ```
  Insufficient funds for fallible segment 31897
  ```

  with no way to tell whether the shortfall was the contract's token or the fee
  token, which need entirely different fixes.

  `describeErrorFields` now folds a fixed set of fields — `tokenType` and
  `amount` — from an error and its `cause` chain into the reason, with per-value
  and total length caps, following only `cause` values that are themselves
  Errors.

  Errors crossing the offscreen → service worker hop now have their bigints
  converted to decimal strings first. That hop is JSON, and @webext-core
  serializes an Error by spreading its own enumerable properties, so the SDK's
  `amount` reached `JSON.stringify` and threw "Do not know how to serialize a
  BigInt" — failing the entire reply rather than dropping one field. The error a
  dApp most needs was the one that could not arrive.

  An allowlist rather than a denylist because this is a trust boundary into an
  untrusted page. Forwarding every scalar own property, as the first version of
  this did, reached further than intended: a probe with an HTTP context hung off
  a cause produced `url=https://user:tok@indexer.example/...`, its `status` and
  its response `body`; a 200 KB `responseText` was copied whole; and the
  `originalStack` that `core/contract/deploy.ts` attaches to a failed deploy
  would have put a stack trace on the page. It also changed `reason` for errors
  that were never the point — every `WalletError` gained `[category=...]`, and a
  thrown array rendered as `0=a, 1=b, length=2` — which would break a dApp
  matching exact reason strings.
- 0eae5be: Send a dApp's prover key to the wallet once, not with every proof.

  The connector's `getProvingProvider` proxy carried each contract circuit's full key material
  with every `check` and `prove`, re-encoded as base64 JSON at each hop from the page to the
  wallet host. compactc 0.36 writes prover keys uncompressed (22 MB for a small circuit, 98 MB
  for a k=16 one), so a proof spent seconds moving its key before reaching the prover, twice
  per proof, and a key above ~48 MB could not cross Chrome's 64 MiB message cap at all.

  - The page now sends a prover key once, in 8 MiB chunks, and later requests name it by
    SHA-256. The wallet host checks the hash on arrival and holds keys per dApp origin, the
    least recently used going first beyond 512 MiB.
  - A request naming a key the wallet no longer holds is refused, and the page sends the key
    and asks again. Concurrent proofs of one circuit share one upload.
  - Outside a secure context, where the page has no `crypto.subtle`, requests carry their keys
    in full as before.
- bf0b018: Prove dApp transactions off the sync lane, with a bound.

  A dApp's proving request (the connector's `getProvingProvider` path) could be
  held for minutes and then answered together with later requests. The proof was
  dispatched on the wallet worker that owns the sync engine, whose thread a cold
  start blocks while it restores the account's sync caches; the requests queued
  behind that restore and were all proved when it finished, by which time the
  transactions were too old for the chain to accept. Proof requests now run on
  the second worker instance, together with the prover-key uploads they read
  from; proving uses only those keys and the network's prover, so it never needed
  the sync session. A proof the worker
  does not answer within six minutes fails with a clear error instead of waiting
  out the page's ten-minute timeout.
- 1452c52: Answer `deriveAppSecret` and `signData` promptly, drop a prompt whose page is gone, and show a prompt even when another extension has covered the Moth panel.

  A dApp's `deriveAppSecret` could be approved and then answered tens of seconds
  or minutes later, or never. Both seed-only connector methods ran on the wallet
  worker that owns the sync engine, whose thread a cold start blocks for minutes
  while it restores the account's sync caches (a synced preprod DUST state takes
  ~50 s to deserialize in Node, longer in the browser). A secret the user had
  just approved sat behind that restore, and behind a wedged worker forever. They
  now run on the second worker instance alongside `walletList` and `txSummary`,
  and a request on that lane that goes unanswered for 60 s fails with a clear
  error and respawns the worker instead of hanging until the page's timeout.

  A prompt raised by a page that was then reloaded, navigated away or closed
  stayed queued ahead of every later request. The content script now holds a port
  for the life of its document, and when it closes the background rejects that
  document's pending approvals, closes their popup windows and surfaces the next
  request. A prompt the page asked for before it went away, but which was still
  being prepared (a transaction summary loading, the panel opening), is refused
  rather than queued. The approval screen also answers the request it is
  displaying rather than the id the panel last sent, and offers no decision while
  the next request loads, so a decision can never land on a request that replaced
  the one on screen.

  Opening another extension's side panel covers Moth's panel without closing it,
  so the panel kept its port and the background took a prompt sent there as shown
  on screen; the dApp waited until the user opened Moth by hand. Panels now report
  their visibility over that port, and a prompt opens the panel or a popup unless
  a Moth panel is actually visible.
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
- b6bcea2: A DUST balance whose generation records have not been applied locally now
  reports its capacity as **unknown** rather than as zero, so a wallet holding
  real DUST no longer reads "3,301.04 of 0" at "0% generated" beside a detail
  screen saying it is registered and generating. While the records are still
  settling — the normal window after registering — the wallet says so instead of
  reporting them missing. Rebuilding the records now says it can take up to an
  hour, which is the honest figure for a wallet that has to walk the chain.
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
- 9007fce: Make dApp approvals and auto-lock say and do what they claim.

  - The connect screen no longer says a site cannot see your balances or history. A connected site reads balances, addresses and transaction history without asking, so the screen now lists that under what it can do, and the transfer note no longer claims the site never sees your balances (#203).
  - A connected dApp can no longer keep the wallet unlocked indefinitely (#204). Its requests still extend the session, so a dApp in use does not lock mid-session, but only up to four auto-lock windows without the user touching the panel or answering an approval. A pending approval no longer blocks the lock: when the window expires, it is rejected and the wallet locks. Showing an approval counts as dApp activity, so the user gets a full window to decide, and an approval answered as the window expires is never locked out from under.
  - The `makeIntent` approval shows the inputs the wallet contributes as what you send, and lists the outputs as paid out with their recipients. It previously showed only the outputs, under "You send" (#206).
- 2e37d10: The side panel no longer stays blank while a large chain restores. It shows the
  loading screen right away, with the network being loaded and a Settings
  button, so a wallet opened on the wrong network can switch without waiting for
  the restore to finish. A network switch made during the restore closes the
  still-restoring engine immediately instead of waiting 45 seconds for a stop it
  cannot answer.
- 34ba28e: Take the dApp connector API types from `@midnightntwrk/dapp-connector-api`.
  The `@midnight-ntwrk` scope is being retired and that copy stops receiving
  updates; 4.1.0 is the same release under the new name, so the API the wallet
  announces and implements is unchanged.
- 7be3a7f: A wallet created in the extension keeps its pre-seeded sync when it moves to
  another network.

  The background read the destination network's chain tip and sent it as the
  wallet's birthday there, but the offscreen dispatch dropped the argument on its
  way to the host. With no birthday the pre-seed guard (`reference.height <=
  birthday`) can never pass, so the first sync on the new network scanned from
  genesis. The host parameter is optional and positional, which is why the type
  checker did not catch it; `tests/host-dispatch.test.ts` now does.
- fd3366a: Stop the panel's first paint and dApp approval prompts from waiting behind the
  sync engine's cache restore.

  A cold start of the offscreen wallet worker restores the account's sync caches
  with long synchronous WASM calls — a synced preprod account's dust state alone
  is ~50 s to deserialize in Node and longer in the browser — and while one runs,
  nothing else on that thread does. Two requests were queued behind it that have
  nothing to do with sync: `walletList`, the IndexedDB read the side panel needs
  before it renders anything (so the panel was black for the duration), and
  `txSummary`, the pure ledger decode behind a dApp's approve/reject prompt (so a
  dApp transaction sat for a minute or two before the user was even asked). Since
  0.13.0 the idle teardown closes the worker 10 s after the panel closes, so every
  interaction after a short pause paid the full restore again.

  The offscreen page now runs a second instance of the same worker script as a
  "fast lane" for exactly those two stateless methods (`host-dispatch.ts`
  `laneFor`); the first keeps the sync engine and everything that needs it. The
  panel paints, and the approval prompt appears, as soon as the fast worker has
  loaded — seconds, not the restore — while balancing still waits for sync as
  before. The lane split is pinned by a test: widening it is a deliberate
  decision, since the fast worker holds its own copy of every module-level
  variable in wallet-host.
- c8decf7: The extension installs a bundled pre-seed reference whose DUST was synced from
  projections. From the v9 fork on, a DUST snapshot's offset is a block height, not
  an event id, so there is nothing to witness and the export records no DUST
  witness. The extension used to require one, so it would have refused every such
  bundle and new wallets would have synced from genesis. A DUST snapshot that
  replayed events still has to arrive witnessed, and the shielded witness is still
  required.

  `scripts/export-preseed.mjs` follows the same rule: it no longer tries to read a
  projections DUST offset as an event id, which made it refuse to export.
- e3f8a35: New preprod wallets start at the chain tip again instead of walking from
  genesis. The bundled preprod pre-seed reference was cut against the
  decommissioned indexer, and the new indexer numbers its shielded events
  differently, so every new wallet refused it and synced from genesis, which took
  about an hour. The reference is now cut against the new indexer, at height
  2,969,772, and a fresh preprod wallet is synced in seconds. The preview
  reference is refreshed to its current tip as well.
- ada2b52: The Settings dropdowns (pre-seed warming, Developer mode, Auto-lock) are
  readable in the dark theme again.

  Their open list showed white text on a white background, so only the
  highlighted choice could be read. Options now take the card colors of the
  current theme, in light, dark and the Midnight Ink panels alike.
- f71cc41: Send waits for a previous transaction to confirm instead of failing.

  A transaction books the coins it spends, including a whole DUST coin for its
  fee, until the wallet sees it confirmed. Once every coin is booked, the next
  send cannot be built until an earlier transaction confirms and returns its
  change. The fee estimate failed in that state, and the screen said "You can
  still send", but sending failed the same way.

  The send screen now recognises this case. It shows "Waiting for previous
  transaction", holds the Send button, and re-checks every few seconds. When the
  coins come back, the fee appears and Send is enabled. An estimate that fails
  with nothing in flight still shows "Unavailable right now" and lets the user
  send, as before.
- 6859a83: Saving a setting no longer freezes every other setting at its current default.

  `updateSettings` merged the caller's patch into the fully *resolved* settings and
  wrote the result, so the first write persisted all six keys — including the ones
  the caller never mentioned, carrying whatever the defaults happened to be. Every
  unlock performs such a write (it saves the account's network), so any install
  that had been unlocked once held a complete settings object, and changing a
  default in code could never reach it. That is why raising the auto-lock default
  to an hour had no effect on existing installs.

  Writes now merge into the stored object rather than the resolved one, so a key
  nobody has set stays absent and keeps tracking the default. An explicitly saved
  value — including `null` for demo mode — is still honoured and still wins.

  Existing installs keep the auto-lock value already written to their storage,
  which for most is the old 15 minutes; it can be changed in Settings. Values are
  deliberately not migrated: raising someone's lock timeout without asking would
  weaken a security setting they may have chosen on purpose.
- 917846d: Mainnet can be chosen during first-run setup.

  The setup tab's network step hid mainnet behind developer mode and told the
  user to turn it on in Settings, but Settings is only reachable once an account
  exists. Choosing mainnet meant creating an account on another network first,
  waiting for it to start syncing, enabling developer mode, then switching. The
  notice under the network list now has its own "Turn on Developer mode" button,
  on the setup step and in Settings → Network alike.

  Choosing mainnet during setup now asks for the same real-funds acknowledgement
  that Settings → Network already required.
- 7519c11: fix: point the hosted network endpoints at `*.shielded.tools`

  The built-in mainnet, preprod, qanet and devnet presets now use `rpc.<network>.shielded.tools` and
  `indexer.<network>.shielded.tools`. This repairs mainnet: its old indexer, `indexer.mainnet.midnight.network`, has been
  retired and answers 410, so the mainnet preset could not sync. qanet and devnet's new hosts resolve to private addresses, so reaching them needs
  the VPN. The preview preset stays on `*.midnight.network` until its `shielded.tools` hosts have DNS records. Wallets
  with custom endpoints keep them.

  The extension adds a `https://*.shielded.tools/*` host permission alongside `https://*.midnight.network/*`, so a node
  auth header set in Settings is still attached now that the nodes have moved. Because the update adds a host permission,
  Chrome may disable the extension on update until the user accepts it.
- d84413f: Stop the top-bar badge saying "Synced" while the DUST wallet is still syncing.

  The badge called itself synced when the three progress rows averaged to 100,
  and 100, 100 and 99 average to 99.67, which rounds to 100. On a mainnet wallet
  the top bar read "Synced" at DUST 99% while the DUST panel beneath still said
  syncing, and the regression grace then held that "Synced" in place. The badge
  now takes synced from the per-sub-wallet flags the rows and the DUST panel
  already read, so the three cannot disagree.

  The percentage beside the spinner is now the slowest sub-wallet rather than the
  rows' average, matching the ETA shown next to it and the CLI's progress line: a
  wallet at 100 / 75 / 25 reads 25%, not 67%.

  A dropped indexer connection on a caught-up wallet still reads "Synced", as
  before; it does not get a spinner. A distinct "not connected" state is a
  follow-up.
- 2c4d4b5: Stop the sync indicator claiming more than it knows.

  **A rebuild was reported as "Synced".** The regression grace held "Synced" and
  forced every displayed percentage to 100 after any regression. That is right for
  an ordinary tip advance, which dips a fraction of a percent. It is wrong for a
  cache rebuild, which drops progress to near zero — the user asked for the
  rescan, and the UI answered that there was nothing to do. A drop below 90% is
  now reported immediately, treating only small dips as noise. Applied to all
  three call sites, so the DUST rebuild — which had the same latent bug — is
  fixed too.

  **The ETA existed and was being thrown away.** `SyncProgress.etaSeconds` was
  already baseline-corrected for resumed syncs and already reached the extension,
  which then dropped it; the CLI showed it. A rescan with no duration signal
  leaves no way to tell a slow job from a stuck one, so it now appears beside the
  percentage.

  It is deliberately coarse — five-second buckets under a minute, then whole
  minutes and hours — because it is a rate extrapolation and finer precision would
  imply accuracy it does not have. Suppressed when not estimable rather than
  showing a misleading `0s`, and hidden while synced so an ETA never sits beside a
  completion state. The unit is part of each translated string, so it is not an
  English `min` inside a localised sentence.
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
- Updated dependencies [5ed095d]
- Updated dependencies [8fcbeaa]
- Updated dependencies [e38ea20]
- Updated dependencies [b3ca358]
- Updated dependencies [451cf52]
- Updated dependencies [cabe681]
- Updated dependencies [c59cb7e]
- Updated dependencies [773443b]
- Updated dependencies [6eeba08]
- Updated dependencies [8b3cc3b]
- Updated dependencies [9e6c972]
- Updated dependencies [891e7f3]
- Updated dependencies [db1b886]
- Updated dependencies [5ce169b]
- Updated dependencies [58b2553]
- Updated dependencies [5aff21e]
- Updated dependencies [d07668a]
- Updated dependencies [fd3366a]
- Updated dependencies [b57f3e9]
- Updated dependencies [e3f8a35]
- Updated dependencies [1fb2591]
- Updated dependencies [353b8c5]
- Updated dependencies [b66d004]
- Updated dependencies [7519c11]
- Updated dependencies [842b48b]
- Updated dependencies [844ee29]
- Updated dependencies [78300a1]
- Updated dependencies [f12e1dd]
- Updated dependencies [3f70d37]
- Updated dependencies [3f70d37]
- Updated dependencies [8f1356e]
- Updated dependencies [fd3366a]
- Updated dependencies [25570f0]
- Updated dependencies [fa2a009]
- Updated dependencies [ab76749]
  - @shieldedtech/moth-wallet@0.15.0
  - @shieldedtech/moth-browser@0.15.0

## 0.14.1

### Patch Changes

- 5ce7ed2: Stop a superseded wallet publishing its balance after a wallet switch.

  `syncEnsure` records the session in `current` before awaiting the sync start, so
  switching wallets while one is still starting supersedes that record. When the
  first start finally resolved it subscribed unconditionally — and core's
  `subscribe` invokes the callback synchronously with that wallet's own balances
  before returning — so the superseded wallet published one `os/eventBalances`
  into the shared channel after the user had already moved on. The panel showed it
  as the balance of the wallet being viewed.

  It shows until the active wallet next emits, and a synced wallet emits only on
  change, audited at one second — so the wrong figure can sit on screen for
  minutes rather than flicker. Two wallets whose balances differ made this look
  like a balance flipping between two values.

  The emission is now dropped unless its wallet is still the active one. Where the
  existing `current?.key === key` guard fails, the unsubscribe handle is called
  rather than discarded: nothing would ever have stored it, so `syncStop` could
  not have reached it and the callback stayed in core's subscriber list for the
  lifetime of the document.

  The rejection path is guarded the same way. It nulled `current` without checking
  whose it was, so a start failing after `syncStop`'s 30s bound would have torn
  down the session of the wallet the user had switched to.

  No arithmetic changed. Both balances were always correct; only the attribution
  was wrong.
- Updated dependencies [0f0afa3]
  - @shieldedtech/moth-wallet@0.14.1
  - @shieldedtech/moth-browser@0.14.1

## 0.14.0

### Patch Changes

- 8cd2eae: Keep the underscores in an address visible, by naming a real monospace face
  ahead of the generic one.

  `--font-mono` ended in `ui-monospace, 'SF Mono', Menlo, monospace`, which lists
  only faces that exist on macOS. Everywhere else it fell through to the generic
  `monospace`, which on most Linux desktops resolves to DejaVu Sans Mono — and
  inside an `<input>` at 14px Chromium renders that face's underscore as no
  pixels at all, so `mn_addr_undeployed1…` read as `mn addr undeployed1…`. An
  address is exactly the string where a silently dropped character matters.

  The loss is specific to the combination: the same face renders the underscore
  in a plain element, and at 13px or 15px in the same input. Line-height,
  padding and box height do not move it, so the font stack is the only lever.
  Consolas covers Windows and Liberation Mono and Noto Sans Mono cover Linux,
  each of which renders the underscore at every size in the 12–16px range.
- 320b6c5: Declare `clipboardRead`, so the Paste button on a recipient address works
  outside Chrome.

  Both Paste affordances — the one on the recipient field in Send and the DUST
  designation dialog (`components/moth/address-picker.tsx`), and the seed-phrase
  one in setup — call `navigator.clipboard.readText()`, but the manifest never
  asked for the permission that read requires. Chrome serves the read to an
  extension page off a user gesture regardless of whether it was declared, so the
  omission was invisible there and the buttons worked. Stricter Chromium builds
  enforce the declaration: on Brave the promise rejected, and the picker's
  `catch` discarded the rejection without touching the field or saying anything,
  so Paste was a button that did nothing.

  The rejection is now logged rather than swallowed. It still leaves the field
  alone — a keyboard paste was never affected and remains the fallback — but a
  refused read raises no UI of its own, so silence made a permission problem
  indistinguishable from a dead button.

  A guard test resolves the manifest for both targets and asserts the permission
  is present, since the only builds that would otherwise notice its absence are
  the ones we do not test on.
- Updated dependencies [3b39fb6]
- Updated dependencies [3b39fb6]
- Updated dependencies [3b39fb6]
- Updated dependencies [55a878c]
- Updated dependencies [77edf22]
- Updated dependencies [aa3c276]
- Updated dependencies [19a1a23]
  - @shieldedtech/moth-wallet@0.14.0
  - @shieldedtech/moth-browser@0.14.0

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
- 09d3c88: **Accounts → Reveal can now show an account's hex seed, not only its recovery
  phrase.**

  The 24 words cannot be expanded to their seed by hand — BIP-39's phrase-to-seed
  step is PBKDF2 — so for a phrase-backed account the seed was simply unobtainable
  from the extension, even though tooling that wants a seed rather than a phrase is
  common. `walletExportPhrase` takes an `as: 'backup' | 'seed'` and the offscreen
  host routes to `exportPhrase` or `exportSeedHex` accordingly.

  The choice is made **before** the password is entered, not as a toggle on the
  revealed value. Fetching both on one password entry would be the smoother
  interaction and would put a secret on the page nobody asked to see; only the
  artifact actually requested is decrypted. Both arms read the keystore with the
  password just supplied and neither touches the unlocked session's key material,
  per D-KM-2 in `docs/spec/wallet-service/05-key-management.md`.

  The seed is deliberately **not** offered next to the phrase during wallet
  creation. A phrase carries a BIP-39 checksum, so one wrong word is caught on
  restore; a seed carries nothing, and one wrong character restores a different,
  valid, empty wallet with no error at all. Presenting the two as equivalent
  backups at the moment someone is writing one down would quietly downgrade the
  backup. This is an interop and recovery-of-last-resort affordance, sited
  accordingly.

  An account restored from a hex seed has no phrase, so its `backup` arm returns
  the seed and the existing view labels it as one — the choice self-corrects
  instead of needing a stored "which kind" flag on the account.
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
- 35df097: Ask which account to unlock when there is more than one.

  Deleting the active account left the password apparently rejected. Removal
  promotes the next account to active, but silently: the unlock screen showed a
  generic "Welcome back" with no indication the target had changed, so a correct
  password for the account the user had in mind was rejected by a different one.

  The screen now lists the accounts with their network, defaults to the active
  one, and unlocks whichever is selected. A single account is unchanged.
- Updated dependencies [a17b719]
- Updated dependencies [b49c96d]
- Updated dependencies [f736ebd]
- Updated dependencies [b49c96d]
- Updated dependencies [0508a38]
- Updated dependencies [2dabc50]
- Updated dependencies [426b757]
- Updated dependencies [eb4d56a]
- Updated dependencies [3e131e2]
- Updated dependencies [9afd580]
- Updated dependencies [b49c96d]
- Updated dependencies [e31eaf8]
- Updated dependencies [c2f8b73]
- Updated dependencies [b49c96d]
- Updated dependencies [b49c96d]
- Updated dependencies [b49c96d]
- Updated dependencies [c1c462e]
- Updated dependencies [9be5669]
- Updated dependencies [ea1793d]
- Updated dependencies [316ca82]
- Updated dependencies [89f34aa]
- Updated dependencies [04f1aa4]
  - @shieldedtech/moth-wallet@0.13.0
  - @shieldedtech/moth-browser@0.13.0

## 0.12.1

### Patch Changes

- @shieldedtech/moth-wallet@0.12.1
- @shieldedtech/moth-browser@0.12.1

## 0.12.0

### Minor Changes

- ea15676: Coordinate the first public package release under the Moth package names.

  This is a minor bump because no package has previously been published under the
  new names. The release remains experimental and unsupported, so it stays below
  1.0.0. Package names, CLI identifiers, environment variables, connector identity,
  and local state paths are aligned before publication; no compatibility shim is
  required for an unpublished package.

- ea15676: Count requests to the node and indexer, with outcomes, on the debug page.

  Written for a specific problem: one person sees HTTP 403 from the node and
  nobody else does. 403 there means rate limiting, so the useful evidence is
  request volume — but nothing measured it, and "it feels like a lot" is not
  something you can take to whoever runs the endpoint.

  `debug.html` now shows, per host over a rolling five minutes: total requests,
  the rate now, the mean over the last minute, the **busiest single second and
  when it occurred**, and what came back.

  The peak is the number that matters most. A mean of 0.8/s reads as harmless
  while a burst of forty in one second is what actually gets refused — and by the
  time anyone opens this page the burst is over, so it has to be retained rather
  than sampled. It is measured as a sliding second, not a fixed bucket, so a burst
  that straddles a boundary is not split in half and understated. 403 is
  called out by name rather than folded into a 4xx bucket, because it is the
  answer this exists to give, and a network-level failure is counted separately
  from an HTTP error — they are different problems.

  The figures outlive both things that used to erase them. Rates are windowed
  because a rate over all time means nothing, but totals, outcomes and the peak
  are kept for as long as the browser has been open. Two separate mechanisms were
  throwing them away: the rolling window pruned a host out of existence once its
  last request aged past five minutes, and the meter itself lives in the offscreen
  document, which every lock closes — so a wallet that got two 403s and then
  auto-locked showed an empty page. Both cases hid exactly the evidence someone
  opened the page to read. The peak is now computed as each request arrives rather
  than swept from a list that pruning may since have emptied, and the background
  retains each meter's figures across the gap when a new one replaces it. Folding
  is a sum for counts and a **max** for the peak — two bursts of 30 are a peak of
  30, not 60. Each row carries how long that host has been quiet, so a retained
  403 from an hour ago cannot read as one happening now.

  The retained figures live in `storage.session`: memory-only, never written to
  disk, which matters because the captured failures carry request bodies. Nothing
  drops them implicitly — which is why **Clear** now zeroes the counters as well
  as the timings, since otherwise there would be no way to start from a known
  baseline before reproducing a problem.

  Two things worth knowing about the numbers. Requests are counted when **sent**,
  not when they resolve, because that is what a rate limiter sees; a request still
  in flight appears in the total with no outcome yet. And the meter wraps `fetch`
  and `WebSocket` in the offscreen worker, installed before the host is
  lazy-imported, so it catches the wallet SDK's own traffic — which is most of it.
  Counting only our `IndexerClient` would have measured a small fraction and
  looked reassuring.

  Always on, with no toggle. A counter you have to remember to enable is one you
  do not have when the problem happens. The cost is an array push per request
  against a network round trip, and the window is pruned on every read so a long
  session cannot grow it.

  Counts alone answer "how much", but not "is it us". A 403 could be the wallet
  sending something malformed or the endpoint refusing this caller, and telling
  those apart means sending the same request from outside the extension. So the
  last five failures are also kept verbatim — method, URL, headers, body, and
  what came back — each with a **Copy as curl** button that replays it.

  The curl emits `$MOTH_NODE_AUTH` where the node auth header belongs. That header
  is injected by `declarativeNetRequest` after JavaScript hands the request off,
  so it is genuinely not visible to the capture; a command that quietly omitted it
  would fail for a different reason than the original and send someone chasing the
  wrong thing.

  One rejection is deliberately not captured. The relay probe GETs the JSON-RPC
  endpoint once a minute in order to be refused — a healthy Midnight node answers
  405, and any HTTP answer at all proves the endpoint is alive rather than down.
  Recording that as a failure filled all five slots with the same expected 405
  within five minutes and evicted the 403s the panel exists to preserve. It is
  still counted in the table, because volume is volume; it just does not consume
  the evidence buffer. A POST that gets 405 is a genuine surprise and is still
  captured.

  Capture is deliberately conservative. A request body is only read when it is
  already a string — a stream is left alone and reported as absent, because
  consuming it would break the very request being diagnosed. The response is read
  from a clone, so the wallet still gets its own body. Header values matching
  `auth|token|cookie|secret|key|bypass` are replaced with `[redacted]`, bodies are
  truncated, and only the newest five are held.

  This splits the page in two, and the UI says so. The counts remain hosts and
  numbers only, and **Copy JSON** exports just those — still safe to paste into an
  issue unread. The failures panel carries real request contents, is marked as
  such, and is copied one at a time on purpose: nothing puts it on the clipboard
  without a deliberate click.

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

- ea15676: Say what the wallet is on the first screen: a developer wallet for Midnight.

  The welcome panel and setup tab opened with **"Money, but private."** Both halves
  of that were claims the wallet does not keep.

  There is no money. `DEFAULT_SETTINGS` puts a fresh install on preprod, and the
  comment above it says why: the wallet is unaudited and for development, so a new
  install must not land on a network carrying real value. The first screen was
  promising money immediately before a deliberate decision to keep the user away
  from any. What they actually hold is tNIGHT.

  Privacy is not unconditional. This wallet holds a shielded _and_ an unshielded
  sub-wallet, and unshielded balances and transfers are public on chain. "but
  private." made an absolute promise on the screen before the user learns there
  are two kinds of address — the intro line beneath it was already more careful
  ("with your details shielded"), but the 72px headline is what gets read.

  It now reads **"Your wallet for Midnight."**, describing the tool rather than
  making a claim on the network's behalf, with the qualification below the buttons
  where it belongs: unaudited, built for development, new wallets start on a test
  network. Under the buttons rather than in the headline, so it qualifies the
  offer instead of competing with it.

  Both screens also stop naming mainnet's assets. `nativeAssetLabelsForNetwork`
  was called with a hardcoded `'mainnet'`, so the intro said "hold NIGHT" on a
  screen whose own button creates a wallet on preprod holding tNIGHT. There is no
  selected network before a wallet exists, so the honest thing to name is the one
  the next step will use — `DEFAULT_SETTINGS.network`.

  Translations updated. The French line one is "Portefeuille" rather than "Votre
  portefeuille": the setup tab sets the first line at 72px in a 520px column, and
  eighteen characters there wrap into a third line the layout is not built for.

- ea15676: Stop reporting a DUST registration that never happened, and show why.

  A registration that registers nothing resolves normally — it returns no
  transaction hash rather than throwing. The timings log recorded "complete" for
  anything that did not throw, so a wallet which submitted nothing at all wrote
  `tx: register complete`, indistinguishable from a real registration. A log
  showing two of those, with NIGHT flat and DUST at zero for thirteen minutes,
  therefore said the opposite of what had happened.

  The label now names the outcome: `submitted`, `no-op (fee not affordable yet)`,
  or `no-op (no available unregistered NIGHT)`. The two no-ops are kept apart
  because they have different causes and different fixes — one resolves by
  waiting, the other by settling a stuck transaction — so folding them together
  would only move the ambiguity somewhere else. No transaction hash is recorded:
  the timings page promises labels and durations only, and a hash is
  chain-linkable to the wallet.

  "Your NIGHT is not available to register right now" is raised when there is no
  available _unregistered_ NIGHT while the wallet still shows a balance. Those are
  different numbers. The displayed balance folds in **booked** coins — inputs
  reserved by a transaction that has not settled — so a wallet can read 500 NIGHT
  and have nothing to register. Telling "all booked" apart from "all already
  registered" meant opening the TUI, the only surface carrying per-coin flags.

  The DUST screen now offers a per-coin breakdown: each NIGHT coin as generating,
  not registered, or booked, with the booked total named explicitly. Values only —
  no UTXO ids, addresses or nonces: enough to explain the balance, not enough to
  identify a coin on chain. Collapsed by default, since it answers a question most
  people never ask and the fetch reaches the offscreen host.

- ea15676: Stop telling people to wait for tNIGHT they already hold, and always show the
  DUST meter.

  The meter's fallback text was "Waiting for tNIGHT" whenever generation capacity
  was zero. Capacity is zero in two quite different situations: the wallet holds no
  NIGHT, and the wallet holds NIGHT that has not been registered for generation.
  Only the first is waiting for anything. The second is a wallet with capacity
  available to it and an action to take, being told to sit still.

  It now distinguishes them. No NIGHT reads "Waiting for tNIGHT"; NIGHT held but
  unregistered reads "tNIGHT not registered yet"; registered NIGHT reports its ETA
  as before. `DustView` also exposes `unregisteredNight`, so a caller can offer the
  registration action rather than re-deriving the state.

  The card is now shown whenever balances exist. It was previously hidden for a
  wallet with no NIGHT and no tokens, which made the DUST mechanism look absent
  rather than idle — and #101 had already carved out an exception for holding DUST
  without NIGHT. Two exceptions to a rule is a sign the rule was wrong: the card
  says which state it is in, so the panel does not need to decide by omission.

  This supersedes #101's "hide the meter when there is no DUST either", and that
  test is updated rather than deleted so the change of intent is visible.

- ea15676: Make the DUST components' asset labels a required prop, so mainnet cannot
  silently render tNIGHT/tDUST.

  `DustMeterCard` and `DustRingGauge` defaulted `labels` to
  `TESTNET_NATIVE_ASSET_LABELS`. Any caller that omitted the prop got testnet
  naming on every network, mainnet included, with nothing to indicate it — a
  default that is wrong on the one network where being wrong matters. Calling real
  NIGHT "tNIGHT" tells someone their funds are test funds.

  Both existing callers already pass labels, so this changes no rendering today.
  It makes the failure a compile error rather than a silent one, which is the
  point: the next caller cannot introduce it.

  Adds tests for `nativeAssetLabelsForNetwork`, including that it tolerates case
  and whitespace in the network id — it is fed from stored settings and message
  payloads, neither normalised — and that an unknown network falls back to testnet
  names. That direction is deliberate: understating real assets as test assets is
  recoverable, while labelling test assets as real could persuade someone to send
  funds they cannot get back.

- ea15676: Show the real version in Settings, instead of "Moth 1.0".

  The footer read `Moth 1.0 · Your keys never leave this device`. Two problems in
  one line.

  The version was wrong, and had been through eleven releases — the extension is
  at 0.11.0. A hardcoded version string has no mechanism to stay true, so it drifts
  from the first release onward. It now reads
  `browser.runtime.getManifest().version`, which cannot.

  The claim was dropped rather than reworded. It is broadly accurate — keys are
  derived and dropped, and the keystore never leaves the device — but an
  unqualified security assurance sits badly on a wallet that says elsewhere, at
  some length, that it is unaudited, unsupported and for development. The mainnet
  gating exists to make exactly that point. A footer quietly asserting the opposite
  undercuts it.

  Keeping a version display rather than removing the footer entirely: the
  bug-report template asks reporters for "Version / commit", and this was the only
  place in the UI showing one.

  Adds a **Copy diagnostics** button under a new Support section, producing a
  markdown block for bug reports: wallet version, browser, OS, network, whether
  endpoints are overridden and to what, prover type, auto-lock, developer mode,
  and pre-seed reference state.

  What it excludes matters more than what it includes, because a user pastes this
  into a public issue without auditing it first. No addresses, account names,
  balances or key material — the input type has no field for any of them, so a
  later edit to the renderer cannot leak one by accident. The node auth header is
  reported as set or not set, never by value; it is a shared secret. Any userinfo
  in a URL is stripped, since `https://user:pass@host` is a credential wearing a
  URL's clothes. The output says so on its last line, so a reader can trust it at
  a glance rather than reading it line by line.

  The redaction rules are a pure function with 12 tests, since that is the part
  worth getting right.

- ea15676: Show the DUST meter when a wallet holds DUST but no NIGHT or tokens.

  DUST is earned by registering NIGHT, not received, so it outlives the NIGHT that
  generated it — after spending, or while a transfer is in flight, a wallet can
  hold DUST and nothing else. The panel treated that as an unfunded wallet: it hid
  the meter and showed the "add your first NIGHT" prompt, reporting a balance of
  nothing while the total was demonstrably non-zero.

  The `fresh` flag is deliberately unchanged. It also disables Send, and with no
  NIGHT there is genuinely nothing to send — so the funding prompt stays and Send
  stays disabled. Only the meter's visibility is separated out, because that is
  what was actually wrong.

- Updated dependencies [be98f55]
- Updated dependencies [ea15676]
  - @shieldedtech/moth-wallet@0.12.0
  - @shieldedtech/moth-browser@0.12.0

## 0.11.0

### Minor Changes

- ebd0648: Ship a pre-built pre-seed reference for preprod, so a fresh install doesn't walk the chain.

  Without a reference, a new account walks the whole chain — 78.6 minutes on
  preprod, 99.2% of it dust. Building one on the device costs that same walk, so it
  cannot sit on the startup path, which left every fresh install paying full price.
  The reference is public chain state with no user-specific content (preSeedNewWallet
  swaps the new wallet's keys in and keeps only `state`, `protocolVersion` and
  `offset`), so it can simply be shipped already built.

  Measured on preprod, seeded from a reference 59,236 blocks stale: **103.1s to
  fully synced, against 78.6 minutes**. Staleness costs catch-up time, not
  correctness — the wallet syncs forward from the reference height — so a reference
  cut at release time stays useful for as long as the release does.

  Bundled rather than fetched at runtime. Inside the signed package it is exactly as
  trustworthy as the code that reads it, adds no network dependency, and leaks
  nothing; a runtime fetch would tell whoever hosts it that a given IP created a
  wallet on a given network at a given time, which is the moment least worth
  leaking in a privacy wallet.

  Costs 4.81 MB gzipped, taking the package from 17.1 MB to 21.9 MB — proportionate
  against the 13.6 MB of WASM already there.

  Safety properties, each pinned by a test:

  - The height is written LAST. `loadUsableRefStates` treats a reference with no
    recorded height as unusable, so an interrupted install leaves state that is
    ignored rather than trusted — the failure mode is a slow sync, never a wallet
    seeded from half a reference.
  - All three states or none. A reference missing its dust state is worthless, and
    writing the other two would waste quota.
  - Never overwrites an existing reference, since a locally built one is at least as
    fresh as anything shipped.
  - Never throws. A missing, corrupt or unfetchable asset falls back to the slow
    sync path rather than stopping the wallet.

  The `reference.height <= birthday` guard is unchanged and still decides who may
  use it, so an account created before the shipped reference was cut is refused
  exactly as it would be for a locally built one.

  `scripts/export-preseed.mjs` regenerates the packaged files from a locally built
  reference; re-run it before a release to cut a fresher one. Only preprod ships
  today — other networks are a no-op and sync the slow way.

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

### Patch Changes

- dd59043: Give dark mode a solid `--secondary` so the active tab pill reads.

  `--secondary` was a translucent Moonlime tint — the same family as `--accent` —
  and it carries lifted surfaces: pills, chips, the dust card, the active tab.
  Against the TabsList track, which is `--muted` (white at 8%), a translucent tint
  of the accent does not separate, so the active pill and its track read as nearly
  the same surface.

  Now solid deep green `#2e4a1e`, the light theme's `accent-foreground`. Dark leans
  green rather than remapping the light roles: Moonlime marks selection, this
  carries surfaces, and the two stop competing. Separation is by hue, with text
  colour as a second cue rather than the only one — the same reasoning as this
  theme's colourblind-safe status colours.

  `--muted` and `--secondary` are a pair and have to move together; that is now
  recorded next to them.

- fac5a30: Add an opt-in phase-timings instrument and a benchmarking guide.

  The wallet already announces every phase it moves through — core sync progress
  messages and transaction stages. Stamping those at the service-worker boundary
  turns them into a timeline with no changes to core: the gap between two labels is
  the cost of the phase between them. That technique localised the pre-seed
  reference cost to a single 46.7s DustLocalState.deserialize with every other
  startup stage at 0.0s; this makes it available in the browser.

  Recording is off by default and a no-op when off, keeps the newest 500 entries in
  storage.local, and every write is wrapped so instrumentation can never disturb the
  path it measures. It captures labels, durations and sizes only — never addresses,
  amounts, token ids or wallet names — so a timings file is safe to paste into an
  issue.

  Surfaced as a standalone `debug.html` entrypoint rather than a Settings row,
  because the panel shows the get-started screen until a wallet exists, and account
  creation and the reference build are exactly the phases worth measuring then. The
  page is reachable in any state, including with no wallet and no unlocked session.

  Also records the markers the event streams cannot infer — `unlock: start`,
  `unlock: keys ready`, `create: start`, and the first balances emission, which is
  the moment the panel can finally render and therefore the number "why is unlock
  slow" is actually about.

  docs/BENCHMARKING.md documents both instruments (this page and
  scripts/sync-benchmark.mjs), the per-phase recipes, the measured reference
  figures, and the pitfalls — including the measurement contamination that produced
  a 1052s outlier against two independent ~49s measurements.

- 7b1849c: Stop reporting a failed DUST registration as success.

  Core's `designateForDust` returns a bare `null` for two unrelated situations —
  every NIGHT UTxO is already registered, and there were no NIGHT UTxOs available
  to register — and the panel mapped `txHash === null` straight to the success
  screen "Already generating tDUST · Your tNIGHT was already registered".

  Observed on preprod while its node was refusing connections (HTTP 403): a
  registration was built and proved, submission never landed, and its NIGHT stayed
  booked. Every later attempt found nothing _available_, returned null, and was
  reported as an accomplished registration — on the same screen whose detail row
  read "Dust generation: Not registered". The displayed balance still showed 10
  tNIGHT throughout, because the unshielded balance deliberately folds in booked
  coins so a send doesn't flash it to zero mid-flight. So the wallet showed a
  balance, claimed it was registered, and said it wasn't, all at once.

  `registerOutcome` now classifies the four cases from data the panel already
  holds, with no change to core and no change to the five other callers of
  `designateForDust`:

  | txHash | registered | NIGHT balance | outcome            | screen  |
  | ------ | ---------- | ------------- | ------------------ | ------- |
  | set    | —          | —             | submitted          | success |
  | null   | true       | —             | already-registered | success |
  | null   | false      | 0             | no-night           | failure |
  | null   | false      | > 0           | unavailable        | failure |

  The last two registered nothing, so neither is shown as success. `unavailable`
  explains that an earlier transaction may still be in flight and to retry once it
  settles — which is the actionable truth when a node is unreachable.

  The classifier is a pure function in its own module so each case is pinned by a
  test, since conflating them is exactly what produced the wrong screen.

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

- 73d26e1: Add an opt-in "Speed up new accounts" setting that prepares the pre-seed reference.

  Wires `warmEmptyRefCache` and `preseedReferenceStatus` through the offscreen host,
  messaging, dispatch, client and protocol layers, and re-exports them from the
  browser package. Building a network's reference to chain tip is what lets accounts
  created afterwards start there instead of walking the chain — measured on preprod
  as 78.6 min of dust sync becoming ~49s.

  Surfaced under Settings → Network with three states rather than a bare toggle,
  because the build takes about an hour and "in progress" forever is
  indistinguishable from stuck:

  - `Off` — not started (the default)
  - `Preparing 34%` — building, from the reference's dust applied/total
  - `Ready` — a static badge, since there is nothing left to toggle once the work
    is banked

  Progress is polled via `preseedStatus` every 5s while enabled and not yet ready,
  rather than pushed as a new port event: fewer moving parts for a number that
  changes slowly. The percentage caps at 99% so it cannot sit at 100% during the
  minutes between the last dust event and the reference being serialized and
  verified — `Ready` is driven by the store's usability gate, not by arithmetic.

  Two deliberate departures from how the other long operations are wired:

  - Not bracketed in `beginOp`/`endOp`. Every transaction op is, but this runs for
    tens of minutes and holding the wallet open that long would defeat the idle
    teardown that drops key material from memory. The build is expected to be
    interrupted and resumes from partial state on the next unlock, so progress
    accumulates across sessions.
  - No unlocked session required. The reference is an unfunded throwaway wallet with
    its own keys, so warming needs neither the user's seed nor an unlocked wallet.

  Off by default: an hour of background chain traffic per network should be a
  deliberate choice. Only accounts created AFTER the reference completes benefit —
  older ones are refused by the birthday guard and take the slow path, which is the
  guard working rather than the feature failing.

- c1971a2: Hide mainnet unless developer mode is on, and warn before switching to it.

  The package description has always said what this is: experimental, unaudited,
  no warranty, for development and testing. The network picker did not act like it
  — mainnet sat in the list beside the testnets, and `DEFAULT_SETTINGS.network` was
  `mainnet`, so a fresh install landed on real value without choosing to.

  `selectableNetworks(developerMode, current)` filters the picker, and the
  confirmation dialog gains a warning when the target carries real value. The
  default moves to preprod in both `DEFAULT_SETTINGS` and the setup flow's initial
  state — the two had to agree, and preprod is also the network with a bundled
  pre-seed reference, so the safe default is the fast one.

  The network a wallet is already on is always offered, whatever the setting.
  Hiding it would strand that account with no way back — the gate is there to stop
  people arriving by accident, not to trap anyone who is already there.

  Existing installs keep the network they saved; only new ones see the new default.

  The list is a constant rather than a flag on the network definition, because
  "carries real value" is a property of the deployment rather than of the wallet's
  configuration, and there is exactly one of them today.

- 4b0d09e: Stop emitting modulepreload links that Chrome discards and complains about.

  Vite emits a `<link rel="modulepreload" crossorigin>` per shared chunk per HTML
  entry. On a `chrome-extension://` URL the `crossorigin` attribute puts the
  preload in a different fetch world from the module load that follows, so Chrome
  discards it and logs "A preload for … is found, but is not used because it is a
  cross-world extension resource mismatch" — then logs a second time when the
  unused preload expires. Several lines on every page load, across the panel, the
  offscreen document, setup, approval and debug pages.

  Nothing is lost by dropping them. Preloading exists to hide network latency, and
  these resources come off local disk inside the extension package; Chrome was
  already refusing to use them, so the only thing that disappears is the warnings
  about them. Purely a tidiness change — three lines per page load, no behaviour
  attached.

- 015bbe3: Keep panel CTAs on screen when content overflows.

  `PanelScreen` used `min-h-screen`, which sets a floor with no ceiling: content
  taller than the viewport grew the container past it, pushing the bottom CTA below
  the fold, and `overflow-y-auto` never engaged because its parent had grown to fit
  rather than constraining it. On a taller window the content fitted and the button
  reappeared, which made it look like a rendering quirk rather than a layout bug.

  Reported as the Accounts screen's "+ New account" button being invisible unless
  the browser was full-screen or on a larger monitor — but it affects every screen
  built on PanelScreen (16 of them) once its content is tall enough.

  Bounds the container with `h-screen`, adds the `min-h-0` a scrolling flex child
  requires (its min-content height otherwise floors it), and `shrink-0` on the CTA
  row so it cannot be compressed instead.

- f793def: Offer the "Speed up new accounts" build only where nothing prepared ships.

  The setting predates bundling. When it was added, no reference shipped with the
  extension, so building one on the device — a chain walk, 53.6 min measured on
  preprod — was the only way to get one, and offering it on every network was
  right.

  preprod now ships a reference in the package, installed on first unlock. Offering
  the build there is offering an hour of work to arrive at what the user already
  has on disk, and the "Off" copy telling them new accounts would otherwise scan
  the whole chain is no longer true for that network.

  `preseedStatus` gains `bundled`, probed from the packaged manifest rather than a
  hardcoded network list, so the answer cannot drift from what `public/preseed/`
  actually contains. `preseedControl` turns that into the three states the row can
  be in — ready, included, or offer — and only `offer` renders the control.

  Two details worth stating because they were nearly wrong:

  The probe requires a manifest that parses with a positive height, not merely a
  fetch that succeeded. `wxt dev` answers unknown paths with the app's HTML rather
  than a 404, so a bare `response.ok` would report every network as bundled in dev
  and silently hide the toggle. `installBundledReference` shares the same parse.

  Before the status arrives the row renders nothing rather than guessing. Guessing
  "offer" flashes an hour-long build offer that the first poll retracts; guessing
  "included" claims a reference not yet confirmed.

  This does not change what warming can achieve where it is still offered. The
  `height <= birthday` guard means a reference never seeds the account whose
  creation prompted the user to enable it, only later ones — true before, and the
  copy says so.

- fac5a30: Back off node-relay reconnects, and tell the user when the node is unreachable.

  The wallet SDK opens the relay connection itself and its config type is
  `{ relayURL: URL }` — there is no retry knob to pass. Underneath,
  @polkadot/rpc-provider's `WsProvider` retries on a flat `RETRY_DELAY = 2_500`
  with no backoff and no ceiling. Against an endpoint that refuses connections
  that is 24 doomed handshakes a minute, indefinitely, and every other console
  message drowns in the wreckage — which is exactly how this was found, with
  preprod's node answering 403 from its load balancer to every caller.

  So the intervention sits one layer below the SDK, at the WebSocket constructor,
  which is ours inside the dedicated worker. While a backoff window is open the
  wrapper hands `WsProvider` a stub socket that never touches the network and
  reports failure when the window closes; its own 2.5s timer then fires and gets a
  real socket. Its retry loop is untouched and unaware — only the spacing between
  attempts that reach the wire has changed: 2.5s, 5s, 10s, 20s, 40s, then 60s
  ±20% jitter, roughly 7 attempts in the first two minutes and one a minute after.

  Deliberately never gives up. A node coming back must heal without the user
  knowing to click anything, so the curve flattens rather than stopping. Installed
  in the worker entry ahead of the lazy `wallet-host` import, since a swap after
  `WsProvider` has captured the global would be invisible to it; the build output
  is checked for that ordering.

  Surfaced as a banner on Home and the Send compose screen, shown to everyone
  rather than behind a flag: the relay is what broadcasts transactions, so a send
  will fail while it is down, and finding that out at the end of a signing flow is
  worse than being told up front. The copy says what is actually true — sync runs
  off the indexer, so balances stay correct and only sending is affected — and it
  avoids the phrase "rate limited", because a flat 403 is an allowlist or WAF
  block, not a throughput limit, and naming it as one sends people hunting a quota
  that does not exist. A new Developer mode setting (off by default) adds the
  endpoint, the HTTP status behind the failure, the attempt count and a live
  countdown; the warning itself is never gated, only how much it says.

  Classification needs a separate `fetch` probe because browsers withhold a failed
  handshake's HTTP status from JavaScript. It is rate-limited to once a minute so
  labelling a failure does not become a second source of traffic against an
  endpoint already in trouble. 401/403 reads as a refusal; anything else, or no
  answer, as plain unreachability — note that 405 is what a _healthy_ Midnight node
  answers to a plain GET on its WebSocket endpoint, so it must never be reported as
  a refusal.

- 2e02c37: Make the relay backoff actually engage — it was matching the wrong URL and doing nothing.

  The backoff only throttles sockets it recognises as the node relay, comparing the
  URL being dialled against the one the host names via `setRelayUrl`. Those two were
  never equal.

  `wallet-host` derived the relay URL from `network.nodeUrl` with a string replace,
  producing `wss://rpc.preprod.midnight.network`. Core builds the SDK's actual
  `relayURL` as `new URL(toWsUrl(network.nodeUrl))`, and URL normalisation appends
  the root path — so WsProvider dials `wss://rpc.preprod.midnight.network/`, with a
  trailing slash. The comparison failed on every socket, each one was passed
  straight through, and WsProvider's flat 2.5s retry ran exactly as it had before:
  24 failed handshakes a minute against an unreachable node.

  The mechanism was inert from the moment it shipped, while looking installed.
  `__mothWrapped` was present in the bundle and the install ordering was verified,
  so every check that had been run still passed.

  Both sides are now canonicalised through `new URL()`, so any spelling of one
  endpoint compares equal, and `setRelayUrl` is idempotent across spellings rather
  than resetting live backoff state when handed the same endpoint written
  differently.

  The new tests assert this through behaviour rather than internals: a recognised
  endpoint must return a stub on the construction following a failure, so the test
  counts dials that reach the wire. They were confirmed to fail against the previous
  code — earlier drafts passed either way, which is worse than no test.

- 730eeac: Copy the recovery phrase without its position numbers, and accept comma-separated phrases on import.

  The backup step showed the 24 words in a numbered grid with no copy button, so
  the only way to get the phrase out was to select the grid by hand — which takes
  the positions with it and yields "1 abandon 2 ability …", a string no import
  field accepts. Two changes: a **Copy phrase** button that writes the words
  space-separated and nothing else, and `select-none` on the position labels so
  hand-selection produces the same thing. The button is the supported path, but
  hand-selection is what people reach for first and it should not produce garbage.

  The copy routes through a shared `copySecret` helper, extracted from the Accounts
  reveal dialog, which clears the clipboard again after 60s — guarded by a read, so
  it only wipes the clipboard if it still holds the secret and never clobbers
  something copied since. A recovery phrase on a shared clipboard is readable by
  any other app on the machine, so a copy button is the start of an exposure
  window, not the end of an action; both places that expose key material now close
  it the same way.

  Import now parses with `splitSeedPhrase`, which accepts whatever the user
  actually has rather than one blessed format: spaces (a password manager),
  commas or semicolons (a spreadsheet or CSV export), and line breaks (a printed
  backup). It applies both to the "Paste phrase" button and to pasting into any
  single cell, which spreads across the grid from that cell on — previously a
  comma-separated paste landed as one unusable "abandon,ability,able" word.

  Bare numbers are dropped, so a numbered phrase round-trips back in. That is
  unambiguous rather than merely convenient: no BIP39 word is numeric, so a purely
  numeric token can only be an index. The guard is "purely numeric", not "contains
  a digit" — `abandon12` survives intact. Case is never folded: the caller
  validates against the wordlist, and quietly correcting case would hide a
  genuinely wrong word behind a guess.

  Also rewords the proving options. "Remote · Required for complex transactions"
  becomes "Dedicated local or remote-hosted proof server", and the explanatory text
  now says a proof server should be run locally (a Docker container is available)
  or by a trusted operator in a TEE with appropriate attestation — plus why it
  matters: proving discloses transaction details to whoever runs the server, so a
  remote one without attestation sees everything you prove.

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

- e88d552: Restore phase timings and relay-state replay in the sync service.

  The phase-timings instrument records nothing for sync messages or transaction
  stages, and a panel that reconnects after the service worker recycles never
  learns the relay is unreachable — it waits for the next probe, up to a minute
  later, showing no warning meanwhile.

  Both were lost in a conflict resolution. The commit that introduced them also
  touched `startSync`, where the incoming version called `getSnapshotOwner()` — a
  function that had not landed yet — so the whole file was resolved to the other
  side. That was right for `startSync` and wrong for everything else in the file.

  Restores the four `recordTiming` call sites (first-balances marker, sync
  messages, tx stages) and the cached `lastRelayState` replayed to each newly
  connected port, while keeping the snapshot-owner guard and the null-owner check
  that arrived later in the same function.

- ec20090: Show NIGHT balances as whole numbers when they have no fractional part.

  A balance of 120 NIGHT now reads `120 tNIGHT` rather than `120.000000 tNIGHT`,
  and thousands are grouped. Balances that do have a fractional part keep it, and
  sub-unit balances keep all six decimal places, so nothing is rounded away.
  Balances are never abbreviated to `1.2M` — unlike the DUST gauge, an exact
  figure matters when reading off what you hold.

  Applies to the Home balance header and asset rows, the DUST detail screen's
  backing-NIGHT line and registration prompts, and the Send flow's balance line and
  token picker.

  Minted-token amounts in the activity feed are grouped to match their asset rows,
  so a holding of 123,456 no longer reads `123,456` in one place and `+123456` in
  the other.

  Negative amounts now format with the sign in front. Balances are non-negative, so
  nothing on screen changes today, but the shared formatter derived its fractional
  part from an operation that keeps the sign, which rendered -1.5 as `-1.-5` — a
  trap for the next caller to pass it a delta.

- Updated dependencies [fc93b31]
- Updated dependencies [fc93b31]
- Updated dependencies [12881a3]
- Updated dependencies [b157dd2]
- Updated dependencies [c7d1ef7]
- Updated dependencies [36cb067]
- Updated dependencies [fc93b31]
- Updated dependencies [6f914fc]
- Updated dependencies [fc93b31]
- Updated dependencies [fc93b31]
- Updated dependencies [771338d]
- Updated dependencies [73d26e1]
- Updated dependencies [fc93b31]
- Updated dependencies [ba86b72]
- Updated dependencies [fc93b31]
- Updated dependencies [b7e2f00]
- Updated dependencies [1c597ff]
- Updated dependencies [24cb16c]
- Updated dependencies [0f9369f]
- Updated dependencies [bf49ced]
- Updated dependencies [0f197e2]
- Updated dependencies [1f69f66]
- Updated dependencies [fc93b31]
- Updated dependencies [6766583]
- Updated dependencies [fc93b31]
- Updated dependencies [2fde86f]
  - @shieldedtech/moth-wallet@0.2.0
  - @shieldedtech/moth-browser@0.1.1
