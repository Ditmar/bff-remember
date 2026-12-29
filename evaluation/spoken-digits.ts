/** Turns a phone dictated in words into digits, to check its label. It only knows the ways used in the data. */
const digits: Record<string, string> = {
  cero: '0', uno: '1', dos: '2', tres: '3', cuatro: '4', cinco: '5', seis: '6', siete: '7', ocho: '8', nueve: '9',
  oh: '0', zero: '0', one: '1', two: '2', three: '3', four: '4', five: '5', six: '6', seven: '7', eight: '8', nine: '9',
}
const teens: Record<string, number> = {
  diez: 10, once: 11, doce: 12, trece: 13, catorce: 14, quince: 15, dieciséis: 16, diecisiete: 17, dieciocho: 18,
  diecinueve: 19, veinte: 20, veintiuno: 21, veintidós: 22, veintitrés: 23, veinticuatro: 24, veinticinco: 25,
  veintiséis: 26, veintisiete: 27, veintiocho: 28, veintinueve: 29,
}
const tens: Record<string, number> = {
  treinta: 30, cuarenta: 40, cincuenta: 50, sesenta: 60, setenta: 70, ochenta: 80, noventa: 90,
}
const hundreds: Record<string, number> = {
  doscientos: 200, trescientos: 300, cuatrocientos: 400, quinientos: 500, seiscientos: 600, setecientos: 700,
  ochocientos: 800, novecientos: 900,
}

/** Null if a word is unknown. */
export function spokenDigits(text: string): string | null {
  const words = text.toLowerCase().split(/\s+/)
  let result = ''
  while (words.length) {
    const word = words.shift()!
    if (word === 'double') {
      const digit = digits[words.shift() ?? '']
      if (!digit) return null
      result += digit + digit
    } else if (digits[word]) {
      result += digits[word]
    } else {
      const hundred = hundreds[word]
      const rest = hundred === undefined ? belowHundred(word, words) : belowHundred(words[0] ?? '', words.slice(1))
      if (hundred === undefined && rest === null) return null
      if (hundred !== undefined && rest !== null) words.splice(0, rest.used + 1)
      else words.splice(0, rest?.used ?? 0)
      result += (hundred ?? 0) + (rest?.value ?? 0)
    }
  }
  return result
}

/** `used`: how many of the following words belong to the number, as in "setenta y dos". */
function belowHundred(word: string, following: string[]): { value: number; used: number } | null {
  if (teens[word]) return { value: teens[word], used: 0 }
  const ten = tens[word]
  if (!ten) return null
  const unit = following[0] === 'y' ? digits[following[1] ?? ''] : undefined
  return unit ? { value: ten + Number(unit), used: 2 } : { value: ten, used: 0 }
}
