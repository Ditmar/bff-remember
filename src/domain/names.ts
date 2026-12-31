/** Without accents, capitals or signs, to compare. */
export const plain = (text: string): string =>
  text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()

const LEADING = /^(?:el|la|los|las|un|una|unos|unas|mi|mis|su|sus|tu|tus|nuestro|nuestra|nuestros|nuestras|the|a|an|my|our|his|her|their|your)\s+/

/** "Mi taladro" and "el taladro" are the same one. */
export const thingKey = (thing: string): string => plain(thing).replace(LEADING, '')
