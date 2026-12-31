import { randomUUID } from 'node:crypto'
import { type Alias, type LoanQuestion, loansOf, type OpenLoan } from '../domain/loans.ts'
import type { LoanRepository, Place } from './ports.ts'

/** What is lent and borrowed, only from the notes that the person can see. */
export class Loans {
  constructor(private readonly repository: LoanRepository) {}

  async list(place: Place): Promise<{ open: OpenLoan[]; questions: LoanQuestion[] }> {
    const [notes, people, aliases] = await Promise.all([
      this.repository.notes(place), this.repository.people(place), this.repository.aliases(place),
    ])
    return loansOf(notes, people, aliases)
  }

  aliases(place: Place): Promise<(Alias & { id: string })[]> {
    return this.repository.aliases(place)
  }

  /** The names that a person uses are theirs: the others don't see them. */
  setAlias(place: Place, alias: Alias): Promise<Alias & { id: string }> {
    return this.repository.setAlias(place, randomUUID(), alias)
  }

  removeAlias(userId: string, id: string): Promise<void> {
    return this.repository.removeAlias(userId, id)
  }
}
