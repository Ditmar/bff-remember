import type { DealLine } from './deal.ts'
import { readAmount } from './money.ts'
import { plain, thingKey } from './names.ts'

/** What someone asks for in a message, to propose it. A person decides if it is right. */
export interface OrderRead {
  lines: DealLine[]
  currency: string
  /** As 2027-01-08. */
  deliveryOn: string | null
}

export interface KnownProduct {
  id: string
  name: string
  unitPrice: string | null
  currency: string
}

const MARKS = /[̀-ͯ]/g
const WEEKDAYS = [
  ['domingo', 'sunday'], ['lunes', 'monday'], ['martes', 'tuesday'], ['miercoles', 'wednesday'], ['jueves', 'thursday'], ['viernes', 'friday'], ['sabado', 'saturday'],
]
const MONTHS = [
  ['enero', 'january'], ['febrero', 'february'], ['marzo', 'march'], ['abril', 'april'], ['mayo', 'may'], ['junio', 'june'], ['julio', 'july'],
  ['agosto', 'august'], ['septiembre', 'setiembre', 'september'], ['octubre', 'october'], ['noviembre', 'november'], ['diciembre', 'december'],
]
const NUMBERS: Record<string, string> = {
  un: '1', una: '1', uno: '1', one: '1', dos: '2', two: '2', tres: '3', three: '3', cuatro: '4', four: '4', cinco: '5', five: '5', seis: '6', six: '6',
  siete: '7', seven: '7', ocho: '8', eight: '8', nueve: '9', nine: '9', diez: '10', ten: '10', doce: '12', twelve: '12', veinte: '20', twenty: '20',
  cincuenta: '50', fifty: '50', cien: '100',
}
const CURRENCIES: [RegExp, string][] = [
  [/\$us|\bus\$|\busd\b|\bdolar(?:es)?\b|\bdollars?\b/, 'USD'], [/\bbs\b|\bbob\b|\bbolivianos?\b/, 'BOB'], [/€|\beuros?\b|\beur\b/, 'EUR'],
]
const COIN = String.raw`(?:\$us|us\$|usd|dolares|dolar|dollars?|bs|bob|bolivianos?|€|euros?|eur|\$)`
const AMOUNT = String.raw`\d+(?:[.,]\d+)*`
const ASKS = /\b(?:necesito|necesitamos|quiero|queremos|quisiera|quisieramos|pido|pedimos|encargo|encargar|pedir|mandame|mandeme|enviame|enviame|envieme|reservame|cotizame|coticeme|cotizar|cotizacion|dame|deme|i need|we need|i want|we want|i would like|i'd like|we'd like|can i get|send me|order|quote)\b/
const REFUSES = /\b(?:no|ya no|nunca|cancela|cancelar|cancelen|not|don't|dont|cancel)\b/
const UNITS = String.raw`(?:unidades|unidad|piezas|pieza|cajas|caja|bolsas|bolsa|paquetes|paquete|kilos|kilo|kg|litros|litro|metros|metro|units|unit|pieces|piece|boxes|box|bags|bag|packs|pack|liters|meters)`
const LINE = new RegExp(
  String.raw`(?:^|\s)(?<quantity>${AMOUNT}|${Object.keys(NUMBERS).join('|')})\s+(?:(?<unit>${UNITS})\s+(?:de\s+|of\s+)?)?(?<thing>\S.*?)(?:\s+(?:a|por|at|for|@)\s+(?<before>${COIN}\.?\s*)?(?<price>${AMOUNT})(?<after>\s*${COIN})?(?:\s+(?:cada\s+un[oa]|c/u|la\s+unidad|por\s+unidad|each|per\s+unit))?)?$`,
)

/** Same length as the original, so that the words can be taken from it. */
const flat = (text: string): string =>
  [...text].map((letter) => {
    const plainLetter = letter.normalize('NFD').replace(MARKS, '').toLowerCase()
    return plainLetter.length === letter.length ? plainLetter : letter
  }).join('')

const addDays = (day: string, days: number): string => new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10)

function dayFrom(day: number, month: number, year: string | undefined, today: string): string | null {
  const thisYear = Number(today.slice(0, 4))
  const write = (y: number) => {
    const date = new Date(Date.UTC(y, month - 1, day))
    return date.getUTCMonth() === month - 1 && date.getUTCDate() === day ? date.toISOString().slice(0, 10) : null
  }
  if (year) return write(year.length === 2 ? 2000 + Number(year) : Number(year))
  const soon = write(thisYear)
  // Nobody asks for something for last month.
  return soon && soon < today ? write(thisYear + 1) : soon
}

const LEAD = String.raw`(?:,?\s*\b(?:para|hasta|antes de|entrega|entregar|for|by|on|before|delivery)\s+)?(?:\b(?:el|este|esta|la|this|next|proximo|the)\s+)*`
const names = (list: string[][]) => list.flat().join('|')

/** The first day that it names, and the text without it. `today`: when it was written, where the company is. */
export function readDay(text: string, today: string): { day: string | null; rest: string } {
  const low = flat(text)
  const tries: [string, (found: RegExpExecArray) => string | null][] = [
    [String.raw`(?:pasado manana|day after tomorrow)`, () => addDays(today, 2)],
    [String.raw`(?:manana|tomorrow)`, () => addDays(today, 1)],
    [String.raw`(?:hoy|today)`, () => today],
    [String.raw`(\d{1,2})\s+(?:de\s+)?(${names(MONTHS)})(?:\s+(?:de\s+|del\s+)?(\d{4}))?`, ([, day, month, year]) =>
      dayFrom(Number(day), MONTHS.findIndex((all) => all.includes(month!)) + 1, year, today)],
    [String.raw`(\d{1,2})/(\d{1,2})(?:/(\d{4}|\d{2}))?`, ([, day, month, year]) => dayFrom(Number(day), Number(month), year, today)],
    [String.raw`(${names(WEEKDAYS)})`, ([, name]) => {
      const wanted = WEEKDAYS.findIndex((all) => all.includes(name!))
      const now = new Date(`${today}T00:00:00Z`).getUTCDay()
      return addDays(today, (wanted - now + 7) % 7 || 7)
    }],
  ]
  for (const [pattern, day] of tries) {
    const found = new RegExp(String.raw`${LEAD}\b${pattern}\b`).exec(low)
    const read = found && day(found)
    if (found && read) return { day: read, rest: `${text.slice(0, found.index)} ${text.slice(found.index + found[0].length)}`.trim() }
  }
  return { day: null, rest: text }
}

/**
 * "Necesito 50 unidades de X a Bs 25 para el viernes". Null if nobody asks for
 * anything: a quantity alone is not an order. `today` as 2027-01-04.
 */
export function readOrder(text: string, { products, today, currency }: { products: KnownProduct[]; today: string; currency: string }): OrderRead | null {
  const { day, rest } = readDay(text.slice(0, 1_000).replace(/\s+/g, ' '), today)
  const low = flat(rest)
  if (REFUSES.test(low)) return null
  const asks = ASKS.test(low)
  const coin = CURRENCIES.find(([names]) => names.test(low))?.[1] ?? null
  const lines: DealLine[] = []
  let isPriced = false
  let at = 0
  // A comma inside a number does not split it.
  for (const piece of low.split(/(\s*(?:[;\n.!?]|,(?!\d))\s+|[.!?]+$|\s+(?:y|e|and)\s+)/)) {
    const start = at
    at += piece.length
    const found = LINE.exec(piece)
    if (!found?.groups) continue
    const { quantity: written, unit, thing, price, before, after } = found.groups
    // "A las 3" or "for 5" without a currency is not a price, unless the message says one or asks for something.
    const isPrice = price !== undefined && (asks || Boolean(before ?? after))
    const quantity = NUMBERS[written!] ?? readAmount(written!)
    const from = start + piece.indexOf(thing!, found.index + written!.length)
    const said = rest.slice(from, from + thing!.length).replace(/[\s.,]+$/, '')
    if (!quantity || Number(quantity) === 0 || !said || said.length > 120) continue
    const key = thingKey(said)
    const product = products.find(({ name }) => thingKey(name) === key || plain(name) === plain(`${unit ?? ''} de ${said}`)) ?? closest(products, key)
    if (!asks && !isPrice && !product) continue
    isPriced ||= isPrice
    lines.push({
      productId: product?.id ?? null, description: product?.name ?? (unit && !/^uni/.test(unit) ? `${said} (${unit})` : said), quantity,
      unitPrice: isPrice ? readAmount(price!) : (product?.currency === (coin ?? currency) ? product.unitPrice : null),
    })
  }
  if (lines.length === 0 || (!asks && !isPriced)) return null
  return { lines, currency: coin ?? currency, deliveryOn: day }
}

/** "Cemento" is "Cemento Portland" if no other product has that word. */
function closest(products: KnownProduct[], key: string): KnownProduct | undefined {
  const has = (name: string) => new Set(thingKey(name).split(' '))
  const singular = (word: string) => word.replace(/(?<=[^aeiou])es$|s$/, '')
  const words = key.split(' ').map(singular)
  const found = products.filter(({ name }) => {
    const all = new Set([...has(name)].map(singular))
    return words.every((word) => all.has(word))
  })
  return found.length === 1 ? found[0] : undefined
}
