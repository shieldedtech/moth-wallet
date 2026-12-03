import { CardanoCommand, cardanoFlags } from '../../cardano-command.js';
import { formatNight } from '@shieldedtech/moth-wallet';
import { formatAda, listMidnightPools, withCardanoReader } from '@shieldedtech/moth-wallet/cardano';

export default class CardanoPools extends CardanoCommand {
  static override description =
    'List the stake pools registered on Cardano, with their Midnight registration and admission (networks read through Ogmios)';

  static override flags = {
    ...CardanoCommand.baseFlags,
    ...cardanoFlags,
  };

  async run(): Promise<void> {
    const { flags } = await this.parse(CardanoPools);
    this.outputFormat = (flags.output as 'text' | 'json') ?? 'text';
    this.verbose = flags.verbose;

    const config = await this.getCardanoConfig(flags.network, flags);
    const network = await this.getNetworkConfig(flags.network, this.getNetworkOverrides(flags));
    const { pools, admissionEpoch } = await withCardanoReader(config, (reader) => listMidnightPools(reader, network));

    process.stderr.write(admissionEpoch === null
      ? 'Midnight admission: unknown (no permissionless registration on this network, or not readable).\n'
      : `Midnight admission as decided for Cardano epoch ${admissionEpoch}.\n`);
    const yesNo = (value: boolean | null) => (value === null ? '?' : value ? 'yes' : '-');
    // A list on its own, which the text formatter renders as a table.
    this.outputSuccess(
      pools.map((pool) => ({
        pool: pool.poolId,
        margin: `${pool.margin[0]}/${pool.margin[1]}`,
        // Cardano's, which ADA delegators pay there; Midnight's split ignores it.
        fixedAda: formatAda(pool.fixedCostLovelace),
        // Midnight's, per Cardano epoch, from the pool's registration.
        fixedNight: pool.fixedCostStars === null ? '-' : formatNight(pool.fixedCostStars),
        registeredOnCardano: yesNo(pool.registeredOnCardano),
        admittedByMidnight: yesNo(pool.admitted),
      })),
    );
  }
}
