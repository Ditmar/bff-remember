import type { Clock, Device, DeviceRepository, Identity } from './ports.ts'

/** The phone of each session. */
export class Devices {
  constructor(
    private readonly repository: DeviceRepository,
    private readonly clock: Clock = () => new Date(),
  ) {}

  register({ id, sessionId }: Identity, device: Device): Promise<void> {
    return this.repository.save(id, sessionId, device, this.clock())
  }

  forget({ sessionId }: Identity): Promise<void> {
    return this.repository.remove(sessionId)
  }
}
