---
'@shieldedtech/moth-wallet': minor
'@shieldedtech/moth-cli': minor
'@shieldedtech/moth-tui': minor
'@shieldedtech/moth-extension': minor
---

Change a wallet's passphrase from the CLI, the TUI and the extension.

`moth wallet change-passphrase` asks for the current passphrase (or reads
`MOTH_PASSPHRASE`) and the new one twice (or reads `MOTH_NEW_PASSPHRASE`). The TUI
offers it on the Keys screen (`k`), the extension as "Change password" in an
account's menu. The new passphrase must be at least 8 characters, on every surface.

The wallet's keystore and the phrase of each imported Cardano account move
together, and nothing is written unless all of them decrypted. An imported account
that was stored under some other passphrase is reported and left as it was. An
unlocked wallet stays unlocked, and a running daemon needs the new passphrase only
when it next starts.
