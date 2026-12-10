---
'@shieldedtech/moth-wallet': minor
'@shieldedtech/moth-cli': patch
'@shieldedtech/moth-extension': patch
---

Let the extension ask the local Moth daemon to check a remote proof server. The daemon compares the certificate to the stored pin before the witness is sent. Localhost still proves in the extension. If the daemon is not running, the witness stays in the extension.
