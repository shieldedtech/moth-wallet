export const accounts = {
  accounts_title: 'Accounts',
  accounts_newAccount: '+ New account',
  accounts_intro: 'Each account has its own shielded and unshielded addresses, plus fee-generation state.',
  accounts_networkAria: 'Network: $1',
  accounts_menuAria: 'Account menu',
  accounts_renameMenu: 'Rename account',
  accounts_removeMenu: 'Remove account',
  accounts_removeNote: 'Removing an account only hides it here. You can bring it back with your secret phrase.',
  accounts_removeTitle: 'Remove $1?',
  accounts_removeBody:
    'This hides the account from Moth. Its addresses and tokens stay on Midnight. You can bring it back anytime with your 24 words.',
  accounts_renameTitle: 'Rename $1',
  accounts_namePlaceholder: 'Account name',
  accounts_renameHint: 'Only shown in this wallet. Leave empty to go back to the default name.',
  accounts_revealMenu: 'Reveal secret phrase',
  // Reveal can show either artifact. Chosen before the password is entered so
  // only what was asked for is ever decrypted.
  accounts_revealAsBackup:
    'Recovery phrase',
  accounts_revealAsSeed:
    'Hex seed',
  accounts_revealAsBackupNote:
    'Reveals what this account was created from. Accounts restored from a seed show that seed, because they have no phrase.',
  accounts_revealNoPhraseReason:
    'This account was restored from a hex seed, so it has no recovery phrase — a phrase cannot be worked out from a seed. Its seed is the backup.',
  // States the length because the length is the trap: a phrase expands to 64
  // bytes, while `moth wallet import --seed-hex` and the node toolkit deal in
  // 32. Pasting 128 characters where 64 are expected errors out harmlessly;
  // truncating to 64 does not — it restores a different, empty wallet and
  // reports nothing, which is what setup_importSeedNoChecksum warns about on the
  // way in. And it names the phrase as the backup: 128 characters cannot be
  // hand-transcribed, and a seed kept as the record of a phrase-backed account
  // can never regenerate that phrase.
  accounts_revealAsSeedNote:
    'Reveals the 128-character (64-byte) seed your 24 words expand to, for tools that take a seed instead of a phrase. Most Midnight tooling expects a 64-character (32-byte) seed — these are not interchangeable, and truncating this one restores a different, empty wallet. Your 24 words remain the backup for this account.',
  accounts_revealTitle: 'Secret phrase for $1',
  accounts_revealHint: "Enter this account's password to reveal its secret phrase.",
  accounts_revealPasswordPlaceholder: 'Account password',
  accounts_revealButton: 'Reveal',
  accounts_revealWrongPassword: 'Wrong password for this account.',
  accounts_revealWarning:
    "Anyone with these words can spend your tokens. Don't screenshot them, and never share them, not even with us.",
  accounts_revealSeedNote:
    'This account was imported from a raw hex seed, so it has no word phrase. Back up this seed instead.',
  accounts_revealCopy: 'Copy to clipboard',
  accounts_revealCopied: 'Secret phrase copied — paste it somewhere safe. It clears from your clipboard in 1 minute.',
  // Change password. The policy floor ($1) comes from core's MIN_PASSPHRASE_LENGTH.
  accounts_changePasswordMenu: "Change password",
  accounts_changePasswordTitle: "Change password for $1",
  accounts_changePasswordIntro: "Imported Cardano accounts move to the new password too. If this account is unlocked, it stays unlocked.",
  accounts_changePasswordCurrent: "Current password",
  accounts_changePasswordNew: "New password",
  accounts_changePasswordConfirm: "Confirm new password",
  accounts_changePasswordHint: "At least $1 characters",
  accounts_changePasswordTooShort: "Use at least $1 characters.",
  accounts_changePasswordSame: "The new password is the same as the current one.",
  accounts_changePasswordMismatch: "Passwords don't match",
  accounts_changePasswordWrong: "Wrong current password. Nothing was changed.",
  accounts_changePasswordFailed: "Could not change the password, so the current one still works: $1",
  accounts_changePasswordButton: "Change password",
  accounts_changePasswordDone: "Password changed.",
  accounts_changePasswordUntouched: "These imported Cardano accounts did not open with the current password, so they were left as they were: $1. Remove and import them again to bring them under the new password.",
} as const;
