import { describe, expect, test } from 'vitest'
import { add, moneyInWords, multiply, readAmount } from '../src/domain/money.ts'
import { type KnownProduct, readDay, readOrder } from '../src/domain/order-reader.ts'

/** A Monday. */
const today = '2027-01-04'
const products: KnownProduct[] = [
  { id: 'cement', name: 'Cemento Portland', unitPrice: '58', currency: 'BOB' },
  { id: 'red', name: 'Ladrillo rojo', unitPrice: '1.2', currency: 'BOB' },
  { id: 'grey', name: 'Ladrillo gris', unitPrice: '1.1', currency: 'BOB' },
]
const read = (text: string) => readOrder(text, { products, today, currency: 'BOB' })
const short = (text: string) => {
  const order = read(text)
  return order && [order.lines.map((l) => [l.quantity, l.description, l.unitPrice]), order.currency, order.deliveryOn]
}

test('amounts are exact', () => {
  expect(multiply('50', '25')).toBe('1250.00')
  expect(multiply('3', '0.1')).toBe('0.30')
  expect(multiply('0.333', '0.05')).toBe('0.02')
  expect(multiply('1.5', '0.01')).toBe('0.02')
  expect(multiply('999999999', '9999999.99')).toBe('9999999979999990.00'.replace('9999999979999990.00', String((999999999n * 999999999n)).replace(/(\d\d)$/, '.$1')))
  expect(add(['0.10', '0.20'])).toBe('0.30')
  expect(['1.250,50', '1,250.50', '1.250', '1250', '25,5', '0.125', '1.250.000', 'x', '1,2,3'].map(readAmount)).toEqual([
    '1250.5', '1250.5', '1250', '1250', '25.5', '0.125', '1250000', null, '12.3',
  ])
  expect([moneyInWords('1250.5', 'BOB', 'es'), moneyInWords('1250.5', 'BOB', 'en'), moneyInWords('1000000', 'USD', 'es'), moneyInWords('0.125', 'PEN', 'es')]).toEqual(['Bs 1.250,50', 'Bs 1,250.50', '$us 1.000.000', 'PEN 0,125'])
})

describe('an order in a message', () => {
  test('has its quantity, price, currency and day', () => {
    expect(short('Necesito 50 unidades de X a Bs 25 para el viernes')).toEqual([[['50', 'X', '25']], 'BOB', '2027-01-08'])
    expect(short('I need 50 units of X at 25 USD for Friday')).toEqual([[['50', 'X', '25']], 'USD', '2027-01-08'])
    expect(short('Buenas, quisiera 3 cajas de tornillos a $us 1.250,50 cada una, para mañana')).toEqual([[['3', 'tornillos (cajas)', '1250.5']], 'USD', '2027-01-05'])
    expect(short('Mándame dos escritorios blancos')).toEqual([[['2', 'escritorios blancos', null]], 'BOB', null])
  })

  test('can have several things, and knows the products', () => {
    expect(short('Necesito 20 bolsas de cemento, 500 ladrillos rojos y 3 palas para el 15 de enero')).toEqual([
      [['20', 'Cemento Portland', '58'], ['500', 'Ladrillo rojo', '1.2'], ['3', 'palas', null]], 'BOB', '2027-01-15',
    ])
    // Two bricks have that word: which one is for a person to say.
    expect(read('Quiero 500 ladrillos')?.lines[0]).toMatchObject({ productId: null, description: 'ladrillos', unitPrice: null })
    // Its price is in bolivianos.
    expect(read('Necesito 2 bolsas de cemento, pago en dólares')?.lines[0]?.unitPrice).toBeNull()
  })

  test('is not seen where there is none', () => {
    for (const text of [
      'Hola, ¿están abiertos?', 'Ya no necesito 50 unidades de X', 'No quiero 3 cajas', 'Llego a las 3', 'Somos 4 personas', 'Gracias por los 20 minutos',
      'Mi número es 75732654', 'Cancela las 50 unidades', "I don't need 50 units", 'Pagué el 50 por ciento ayer', '',
    ]) expect(read(text), text).toBeNull()
  })
})

test('days are the next ones', () => {
  const day = (text: string) => readDay(text, today).day
  expect(day('para el lunes')).toBe('2027-01-11')
  expect(day('para el domingo')).toBe('2027-01-10')
  expect(day('hoy')).toBe('2027-01-04')
  expect(day('pasado mañana')).toBe('2027-01-06')
  expect(day('el 3 de enero')).toBe('2028-01-03')
  expect(day('10/02')).toBe('2027-02-10')
  expect(day('el 31/02')).toBeNull()
  expect(day('sin fecha')).toBeNull()
})
