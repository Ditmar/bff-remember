import { createHash } from 'node:crypto'
import { MAX_CHECKLIST_ITEM_LENGTH, MAX_CHECKLIST_ITEMS } from './memory.ts'
import type { Classification, Entity, Intent } from './intents/classify.ts'

/** Something the app can offer to do with a note. Nothing happens until the person confirms it. */
export type Action = ContactAction | ChecklistAction

interface ContactAction {
  id: string
  type: 'CREATE_CONTACT'
  requiresConfirmation: true
  data: {
    name: string
    /** The digits as they were written, with their zeros. */
    phone: string
    /** Only for a valid number. Never guessed from the language. */
    phoneE164: string | null
  }
}

interface ChecklistAction {
  id: string
  type: 'CREATE_CHECKLIST'
  requiresConfirmation: true
  /** The app adds the date: only the phone knows what day it is there. */
  data: { items: { id: string; text: string }[] }
}

export interface Suggestions {
  /** Null when it isn't clear. */
  intent: Intent | null
  /** From 0 to 1. Null with rules: they don't measure how sure they are. */
  score: number | null
  /** The exact words of the note. */
  entities: Entity[]
  actions: Action[]
}

/**
 * What to propose for a note. The same note always gets the same identifiers, so
 * a retry doesn't propose it twice.
 */
export function suggest(
  memoryId: string,
  { intent, entities, phone }: Classification,
  toE164: (phone: string) => string | null,
): Suggestions {
  const suggestions: Suggestions = {
    intent,
    score: null,
    entities: entities.map(({ type, text, start, end }) => ({ type, text, start, end })),
    actions: [],
  }
  if (intent === 'CREATE_CHECKLIST') suggestions.actions.push(checklist(memoryId, entities))
  if (intent !== 'CREATE_CONTACT') return suggestions
  const person = entities.find(({ type }) => type === 'person')
  const written = entities.find(({ type }) => type === 'phone')
  if (!person || !written || !phone) throw new TypeError('A contact needs a name and a phone')
  suggestions.actions.push({
    id: uuidV5(`${memoryId}:${intent}`),
    type: intent,
    requiresConfirmation: true,
    data: {
      name: person.text.replace(/\s+/g, ' '),
      phone,
      phoneE164: toE164(written.text.includes('+') ? `+${phone}` : phone),
    },
  })
  return suggestions
}

function checklist(memoryId: string, entities: Entity[]): ChecklistAction {
  const type = 'CREATE_CHECKLIST'
  const id = uuidV5(`${memoryId}:${type}`)
  const items = entities
    .filter((entity) => entity.type === 'item')
    .map(({ text }, position) => ({ id: uuidV5(`${id}:${position}`), text: text.replace(/\s+/g, ' ') }))
  // Confirming it would be refused.
  const fits = items.length > 0 && items.length <= MAX_CHECKLIST_ITEMS && items.every(({ text }) => text.length <= MAX_CHECKLIST_ITEM_LENGTH)
  if (!fits) throw new RangeError('A list that cannot be saved')
  return { id, type, requiresConfirmation: true, data: { items } }
}

/** Changing it changes every identifier: the app would no longer recognise a proposal it already showed. */
const NAMESPACE = Buffer.from('6f1c1f0e5d0b4c399a552f0d6f0b7a11', 'hex')

/** Always the same UUID for the same name (RFC 9562, version 5). */
export function uuidV5(name: string): string {
  const bytes = createHash('sha1').update(NAMESPACE).update(name).digest().subarray(0, 16)
  bytes[6] = (bytes[6]! & 0x0f) | 0x50
  bytes[8] = (bytes[8]! & 0x3f) | 0x80
  return bytes.toString('hex').replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5')
}
