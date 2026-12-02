import { Flags } from '@oclif/core';
import { CardanoCommand, cardanoFlags } from '../../cardano-command.js';
import { getPassphrase } from '../../adapters/passphrase.js';
import { buildPoolDeregistration, explorerTxUrl } from '@shieldedtech/moth-wallet/cardano';

export default class CardanoDeregisterPool extends CardanoCommand {
  static override description =
    "Deactivate a pool's Midnight block producer registration, for good; the pool's cold key signs it";

  static override flags = {
    ...CardanoCommand.baseFlags,
    ...cardanoFlags,
    pool: Flags.string({ description: 'The pool: pool1… or its cold key hash in hex', required: true }),
    yes: Flags.boolean({ char: 'y', default: false, description: 'Submit without asking once signed' }),
  };

  async run(): Promise<void> {
    const { flags } = await this.parse(CardanoDeregisterPool);
    this.outputFormat = (flags.output as 'text' | 'json') ?? 'text';
    this.verbose = flags.verbose;

    const walletName = await this.resolveWalletName(flags);
    const config = await this.getCardanoConfig(flags.network, flags);
    const passphrase = await getPassphrase();

    const { txHash, plan } = await this.withCardano(walletName, passphrase, config, flags, async (session) => {
      process.stderr.write('Building the deactivation...\n');
      const plan = await buildPoolDeregistration(session, flags.pool);
      const txHash = await this.signAndSubmitPoolRegistration(
        plan,
        {
          'Cardano net': config.network,
          'Cross-chain key': `${plan.crch} (taken for good: a new registration needs a new one)`,
          'Anchor': plan.anchors.join(', '),
        },
        flags,
      );
      return { txHash, plan };
    });

    this.outputSuccess({
      status: 'deactivated',
      txHash,
      explorer: explorerTxUrl(config, txHash),
      poolId: plan.poolId,
      crossChainKey: plan.crch,
    });
  }
}
