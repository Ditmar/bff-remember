import type { Memory } from './memory.ts'

/** Positions in `text`, counted like JavaScript string indexes. */
export interface Range {
  start: number
  end: number
}

// People may write in English or Spanish, whatever the language of the app.
const ASKS_WHO = /\b(who|whom|whose|quien|quienes)\b/
const ASKS_WHERE = /\b(where|donde)\b/

/**
 * Points at the part of the original text that answers the question: the person
 * for "who", the place for "where". It only uses details the person typed in;
 * nothing is inferred.
 */
export function highlight(query: string, memory: Memory): Range[] {
  const question = normalize(query)
  const answer = ASKS_WHO.test(question) ? memory.person : ASKS_WHERE.test(question) ? memory.place : null
  if (!answer) return []

  const text = normalize(memory.text)
  const value = normalize(answer)
  // If removing accents changed the length, the indexes would be wrong.
  if (text.length !== memory.text.length || value.length === 0) return []

  const ranges: Range[] = []
  for (let i = text.indexOf(value); i !== -1; i = text.indexOf(value, i + value.length)) {
    const end = i + value.length
    if (!isWordCharacter(text[i - 1]) && !isWordCharacter(text[end])) ranges.push({ start: i, end })
  }
  return ranges
}

/** Lowercase without accents, one output character per input character. */
function normalize(text: string): string {
  return text.normalize('NFC').replace(/\p{L}/gu, (letter) => {
    const base = letter.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
    return base.length === letter.length ? base : letter
  })
}

function isWordCharacter(character: string | undefined): boolean {
  return character !== undefined && /[\p{L}\p{N}]/u.test(character)
}
