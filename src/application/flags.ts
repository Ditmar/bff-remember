import { type Flag, flagDefinitions, flagNames, type FlagValues } from '../domain/flags.ts'
import type { Clock, FlagRepository, Logger } from './ports.ts'

/** How long another server may take to notice a change. */
const FRESH = 15_000

/** Which features are on. Reading them is cheap: the database is asked once in a while. */
export class Flags {
  private values: FlagValues
  private readAt = Number.NEGATIVE_INFINITY
  private reading: Promise<void> | undefined

  constructor(
    private readonly repository: FlagRepository,
    private readonly logger: Logger,
    private readonly clock: Clock = () => new Date(),
    /** Set by the environment. They win over the database. */
    private readonly fixed: Partial<FlagValues> = {},
  ) {
    this.values = { ...defaults(), ...fixed }
  }

  async isOn(flag: Flag): Promise<boolean> {
    return (await this.all())[flag]
  }

  /** The ones that the app needs. */
  async forApp(): Promise<Partial<FlagValues>> {
    const values = await this.all()
    const sent = flagNames.filter((name) => flagDefinitions[name].sentToApp)
    return Object.fromEntries(sent.map((name) => [name, values[name]]))
  }

  /** `null` goes back to the default. */
  async set(flag: Flag, enabled: boolean | null): Promise<void> {
    if (enabled === null) await this.repository.reset(flag)
    else await this.repository.set(flag, enabled, this.clock())
    // A read that started before the change would bring the old value.
    await this.reading
    this.readAt = Number.NEGATIVE_INFINITY
  }

  private async all(): Promise<FlagValues> {
    if (this.clock().getTime() - this.readAt >= FRESH) {
      await (this.reading ??= this.read().finally(() => {
        this.reading = undefined
      }))
    }
    return this.values
  }

  private async read(): Promise<void> {
    try {
      const changed = await this.repository.changed()
      const values = defaults()
      // Flags that were removed from the code may still be in the database.
      for (const name of flagNames) values[name] = changed.get(name) ?? values[name]
      this.values = { ...values, ...this.fixed }
    } catch (err) {
      this.logger.error({ err }, 'Could not read the feature flags; using the last known ones')
    }
    this.readAt = this.clock().getTime()
  }
}

function defaults(): FlagValues {
  return Object.fromEntries(flagNames.map((name) => [name, flagDefinitions[name].enabled])) as FlagValues
}
