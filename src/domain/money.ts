/*
 * Amounts are written as text, such as "1250.50", and worked out with whole
 * numbers: 0.1 + 0.2 has to be 0.3.
 */

const SCALE = 6

/** Millionths. */
function parse(amount: string): bigint {
  const found = /^(\d{1,15})(?:\.(\d{1,6}))?$/.exec(amount)
  if (!found) throw new RangeError('Not an amount')
  return BigInt(found[1]!) * 10n ** BigInt(SCALE) + BigInt((found[2] ?? '').padEnd(SCALE, '0'))
}

function show(millionths: bigint, decimals: number): string {
  const unit = 10n ** BigInt(SCALE - decimals)
  // Half goes up, as on an invoice.
  const rounded = String((millionths + unit / 2n) / unit).padStart(decimals + 1, '0')
  return decimals === 0 ? rounded : `${rounded.slice(0, -decimals)}.${rounded.slice(-decimals)}`
}

/** What so many of something cost, with cents. */
export const multiply = (quantity: string, price: string): string =>
  show((parse(quantity) * parse(price) + 10n ** BigInt(SCALE) / 2n) / 10n ** BigInt(SCALE), 2)

export const add = (amounts: string[]): string => show(amounts.reduce((sum, amount) => sum + parse(amount), 0n), 2)

/** "50.000" is "50", and "25.5000" is "25.5". */
export const trimmed = (amount: string): string => (amount.includes('.') ? amount.replace(/\.?0+$/, '') : amount)

const signs: Record<string, string> = { BOB: 'Bs', USD: '$us', EUR: '€' }

/** For people to read, as the app shows it: "Bs 1.250,50" in Spanish, "Bs 1,250.50" in English. */
export function moneyInWords(amount: string, currency: string, language: 'es' | 'en'): string {
  const [whole = '', cents = ''] = amount.split('.')
  const [thousands, decimal] = language === 'es' ? ['.', ','] : [',', '.']
  return `${signs[currency] ?? currency} ${whole.replace(/\B(?=(\d{3})+$)/g, thousands)}${cents && `${decimal}${cents.padEnd(2, '0')}`}`
}

/**
 * As people write it: "1.250,50", "1,250.50", "1250" and "1.250" are all known.
 * A single sign with three digits after it is of thousands. Null if it is no amount.
 */
export function readAmount(written: string): string | null {
  const signs = written.replace(/\d/g, '')
  const last = Math.max(written.lastIndexOf('.'), written.lastIndexOf(','))
  const [whole, cents] = last < 0 ? [written, ''] : [written.slice(0, last), written.slice(last + 1)]
  const isThousands = last >= 0 && cents.length === 3 && new Set(signs).size === 1 && whole !== '0'
  const amount = isThousands || last < 0 ? written.replace(/[.,]/g, '') : `${whole.replace(/[.,]/g, '')}.${cents}`
  if (!/^\d{1,12}(\.\d{1,4})?$/.test(amount)) return null
  return trimmed(amount.replace(/^0+(?=\d)/, ''))
}
