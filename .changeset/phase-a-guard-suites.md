---
---

test: cover the input-validation guards, and make the offline suite order-independent and faster. Test-only; nothing is released.

- Guard suites for path containment (`safePath` and the filesystem adapter that relies on it), the network URL scheme allow-list and its CLI and extension call sites, keystore field-length checks, and the mainnet refusal left in `getNetworkConfig`. Both halves of #191 are pinned with `it.fails`: a keystore with an absent or null field fails with a bare `TypeError` rather than a corrupted-keystore error, and the export paths skip the length checks. Those tests fail once #191 is fixed.
- The address-parity, sync snapshot-reuse, auto-lock and worker-bridge suites pass in any order.
- The CLI help sweep runs concurrently in isolated homes, and CLI unit files no longer run one at a time: the offline suite runs about 2.5–3× faster (45–52 s, down from 117–130 s, on one machine).
