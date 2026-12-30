import { Flags } from '@oclif/core';
import { MIN_PASSPHRASE_LENGTH } from '@shieldedtech/moth-wallet';
import { BaseCommand } from '../../base-command.js';
import { getPassphrase, NEW_PASSPHRASE_ENV_VAR, resolveNewPassphrase } from '../../adapters/passphrase.js';

/**
 * Change the passphrase a wallet is encrypted under.
 *
 * Until this existed the only route was export-phrase, remove and import again,
 * which puts the recovery phrase on screen to do something that never needs it.
 * The current passphrase comes from MOTH_PASSPHRASE or a prompt, the new one
 * from MOTH_NEW_PASSPHRASE or two prompts. Neither is ever a flag (SR-001).
 */
export default class WalletChangePassphrase extends BaseCommand {
  static override description = "Change a wallet's passphrase (prompts for the current and the new one)";

  static override examples = [
    '<%= config.bin %> wallet change-passphrase',
    '<%= config.bin %> wallet change-passphrase --wallet my-wallet',
    `MOTH_PASSPHRASE=... ${NEW_PASSPHRASE_ENV_VAR}=... <%= config.bin %> wallet change-passphrase --wallet my-wallet`,
  ];

  static override flags = {
    ...BaseCommand.baseFlags,
    name: Flags.string({ description: 'Wallet name (alias for --wallet)' }),
  };

  async run(): Promise<void> {
    const { flags } = await this.parse(WalletChangePassphrase);
    this.outputFormat = (flags.output as 'text' | 'json') ?? 'text';
    this.verbose = flags.verbose;

    const walletName = flags.name ?? (await this.resolveWalletName(flags));

    const current = await getPassphrase('Current passphrase: ');
    const next = await resolveNewPassphrase(MIN_PASSPHRASE_LENGTH);
    const result = await this.walletManager.changePassphrase(walletName, current, next);

    if (this.outputFormat === 'json') {
      this.outputSuccess({ wallet: walletName, changed: true, ...result });
      return;
    }

    this.log(`Passphrase changed for "${walletName}".`);
    if (result.cardanoReencrypted > 0) {
      const n = result.cardanoReencrypted;
      this.log(`${n} imported Cardano account${n === 1 ? '' : 's'} moved to the new passphrase as well.`);
    }
    if (result.cardanoUntouched.length > 0) {
      this.log('');
      this.log('These imported Cardano accounts did not open with the current passphrase and were left as they are:');
      for (const { label, id } of result.cardanoUntouched) this.log(`  ${label} (${id})`);
      this.log('They were imported under a different passphrase. Remove and import them again to bring them under this one.');
    }
    this.log('A running daemon keeps working; it asks for the new passphrase next time it starts.');
  }
}
