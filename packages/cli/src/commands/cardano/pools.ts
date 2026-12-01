import { CardanoCommand, cardanoFlags } from '../../cardano-command.js';
import { formatAda, listStakePools } from '@shieldedtech/moth-wallet/cardano';

export default class CardanoPools extends CardanoCommand {
  static override description = 'List the stake pools registered on Cardano (networks read through Ogmios)';

  static override flags = {
    ...CardanoCommand.baseFlags,
    ...cardanoFlags,
  };

  async run(): Promise<void> {
    const { flags } = await this.parse(CardanoPools);
    this.outputFormat = (flags.output as 'text' | 'json') ?? 'text';
    this.verbose = flags.verbose;

    const config = await this.getCardanoConfig(flags.network, flags);
    const pools = await listStakePools(config);

    // A list on its own, which the text formatter renders as a table.
    this.outputSuccess(
      pools.map((pool) => ({
        id: pool.id,
        hash: pool.hash,
        margin: `${pool.margin[0]}/${pool.margin[1]}`,
        cost: formatAda(pool.cost),
        pledge: formatAda(pool.pledge),
      })),
    );
  }
}
