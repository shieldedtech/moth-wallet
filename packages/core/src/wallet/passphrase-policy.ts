/**
 * The shortest passphrase moth will set. The TUI's onboarding and the
 * extension's setup have asked for 8 since they were written; a passphrase
 * change enforces the same floor on every surface.
 *
 * A module of its own, with no imports, so a UI can read it without pulling
 * the keystore's ciphers into its bundle.
 */
export const MIN_PASSPHRASE_LENGTH = 8;
