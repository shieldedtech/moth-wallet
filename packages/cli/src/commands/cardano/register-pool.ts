import { readFile } from 'node:fs/promises';
import { Flags } from '@oclif/core';
import { CardanoCommand, cardanoFlags } from '../../cardano-command.js';
import { getPassphrase } from '../../adapters/passphrase.js';
import { canonicalNetworkId, formatNight, parseNightAmount } from '@shieldedtech/moth-wallet';
import {
  buildPoolRegistration,
  explorerTxUrl,
  midnightRewardAddressBytes,
  parseNodeSignatures,
} from '@shieldedtech/moth-wallet/cardano';

export default class CardanoRegisterPool extends CardanoCommand {
  static override description =
    'Register a Cardano stake pool as a Midnight block producer (a Create in the NIGHT registration set); '
    + "the pool's cold key signs it";

  static override flags = {
    ...CardanoCommand.baseFlags,
    ...cardanoFlags,
    pool: Flags.string({ description: 'The pool: pool1… or its cold key hash in hex', required: true }),
    signatures: Flags.string({
      description: "The node's signatures file, from `midnight-node night-registration-signatures`",
      required: true,
    }),
    'reward-address': Flags.string({
      description: "Midnight unshielded address paid the operator's rewards, mn_addr… or 32 bytes hex (default: this wallet's)",
    }),
    'fixed-cost': Flags.string({ description: 'NIGHT the pool takes per Cardano epoch before its margin', default: '0' }),
    yes: Flags.boolean({ char: 'y', default: false, description: 'Submit without asking once signed' }),
  };

  async run(): Promise<void> {
    const { flags } = await this.parse(CardanoRegisterPool);
    this.outputFormat = (flags.output as 'text' | 'json') ?? 'text';
    this.verbose = flags.verbose;

    const walletName = await this.resolveWalletName(flags);
    const config = await this.getCardanoConfig(flags.network, flags);
    const signatures = parseNodeSignatures(await readFile(flags.signatures, 'utf8'));
    const fixedCost = parseNightAmount(flags['fixed-cost']);
    const passphrase = await getPassphrase();
    const network = canonicalNetworkId(flags.network);
    const own = await this.getOwnRewardAddress(walletName, passphrase, flags.network);
    const rewardAddress = midnightRewardAddressBytes(flags['reward-address'] ?? own, network);
    const ownBytes = midnightRewardAddressBytes(own, network);

    const { txHash, plan } = await this.withCardano(walletName, passphrase, config, flags, async (session) => {
      process.stderr.write('Building the registration...\n');
      const plan = await buildPoolRegistration(session, { pool: flags.pool, signatures, rewardAddress, fixedCost });
      const txHash = await this.signAndSubmitPoolRegistration(
        plan,
        {
          'Cardano net': config.network,
          'Cross-chain key': plan.crch,
          'Session keys': signatures.keys.map((k) => Buffer.from(k.id, 'hex').toString('latin1')).join(', '),
          'Rewards to': rewardAddress === ownBytes ? `${rewardAddress} (this wallet)` : `${rewardAddress} (NOT this wallet)`,
          'Fixed cost': `${formatNight(fixedCost)} NIGHT per Cardano epoch`,
          'Owner': `stake key ${plan.owner} (this wallet; may update keys and terms)`,
          'Delegation': `${plan.delegation === 'delegate' ? 'delegates' : 'registers and delegates'} this wallet's stake key to the pool`,
          'Anchors': plan.anchors.join(', '),
        },
        flags,
      );
      return { txHash, plan };
    });

    this.outputSuccess({
      status: 'registered',
      txHash,
      explorer: explorerTxUrl(config, txHash),
      poolId: plan.poolId,
      crossChainKey: plan.crch,
      rewardAddress,
      note: 'Registered on Cardano. Midnight considers the pool from the snapshot two Cardano epochs on.',
    });
  }
}
