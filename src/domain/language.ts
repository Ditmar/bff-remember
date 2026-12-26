/**
 * The language a memory is written in, as an ISO 639 code such as "es" or
 * "en". Keyword search reads each memory, and the question, in the language of
 * that memory: "llaves" then finds "llave", and words like "la" or "the" are
 * left out instead of matching almost everything.
 */
export type Language = string

/** Postgres text search configurations, by code. Every Postgres since version 12 has them. */
const configurations: Readonly<Record<Language, string>> = {
  ar: 'arabic',
  ca: 'catalan',
  da: 'danish',
  de: 'german',
  el: 'greek',
  en: 'english',
  es: 'spanish',
  eu: 'basque',
  fi: 'finnish',
  fr: 'french',
  ga: 'irish',
  hi: 'hindi',
  hu: 'hungarian',
  hy: 'armenian',
  id: 'indonesian',
  it: 'italian',
  lt: 'lithuanian',
  nb: 'norwegian',
  ne: 'nepali',
  nl: 'dutch',
  no: 'norwegian',
  pt: 'portuguese',
  ro: 'romanian',
  ru: 'russian',
  sr: 'serbian',
  sv: 'swedish',
  ta: 'tamil',
  tr: 'turkish',
  yi: 'yiddish',
}

/** Any other language is read word by word, without stems or common words: it works, only less well. */
export const FALLBACK_CONFIGURATION = 'simple'

export function textSearchConfigurations(): [Language, string][] {
  return Object.entries(configurations)
}
