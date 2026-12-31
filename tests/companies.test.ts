import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest'
import { configurableRoles, defaultPermissions, permissionsOf } from '../src/domain/company.ts'
import type { Role } from '../src/domain/space.ts'
import { plusMinutes, startApi, type Api } from './helpers.ts'

type Person = Awaited<ReturnType<Api['signIn']>>
/** A Monday, at ten in La Paz. */
const START = new Date('2027-01-04T14:00:00.000Z')
const DAY = 24 * 60
const ORDER = 'Necesito 50 unidades de X a Bs 25 para el viernes'

let api: Api
beforeAll(async () => void (api = await startApi({}, { FLAG_COMPANIES: 'on' })))
beforeEach(() => void (api.clock.now = START))
afterAll(() => api.close())

/** A company with someone in each role. */
async function open(roles: string[] = []) {
  const ana = await api.signIn()
  const { status, body } = await ana.call('POST', '/spaces', { kind: 'organization', name: 'Ferretería', memberName: 'Ana' })
  expect(status).toBe(201)
  const at = `/spaces/${body.id}`
  const staff: Record<string, Person> = {}
  for (const role of roles) {
    const person = await api.signIn()
    const { body: invitation } = await ana.call('POST', `${at}/invitations`, { email: person.email, role })
    expect((await person.call('POST', `/invitations/${invitation.id}/accept`)).status).toBe(200)
    staff[role] = person
  }
  return { ana, at, id: body.id as string, staff }
}
const ok = async (answer: Promise<{ status: number; body: any }>) => {
  const { status, body } = await answer
  expect(status, JSON.stringify(body)).toBeLessThan(300)
  return body
}
const customer = (person: Person, at: string, name = 'Carlos', more: object = {}) => ok(person.call('PUT', `${at}/customers/${randomUUID()}`, { name, ...more }))
const says = (person: Person, at: string, customerId: string, text: string, more: object = {}) =>
  ok(person.call('POST', `${at}/customers/${customerId}/messages`, { fromCustomer: true, text, ...more }))
const line = (unitPrice: string | null = '25', quantity = '50') => ({ description: 'X', quantity, unitPrice })
const deal = (person: Person, at: string, customerId: string, more: object = {}) =>
  ok(person.call('POST', `${at}/deals/${randomUUID()}`, { customerId, currency: 'BOB', lines: [line()], ...more })).then(({ deal }) => deal)
const go = (person: Person, at: string, { id, updatedAt }: any, to: string, more: object = {}) => person.call('POST', `${at}/deals/${id}/status`, { to, updatedAt, ...more })
const sell = async (person: Person, at: string, one: any, then: string[] = []) => {
  let { deal: now } = await ok(go(person, at, one, 'agreed', { note: 'Por teléfono' }))
  for (const to of then) now = (await ok(go(person, at, now, to))).deal
  return now
}

describe('from a message to a sale', () => {
  test('an order is read, asked for and, with a proof, agreed', async () => {
    const { ana, at } = await open()
    const carlos = await customer(ana, at, 'Carlos', { phone: '757 326 54' })
    expect(carlos).toMatchObject({ phone: '+59175732654', responsibleId: ana.user.id })
    const { message, order } = await says(ana, at, carlos.id, ORDER)
    expect(message).toMatchObject({ fromCustomer: true, recordedBy: ana.user.id, text: ORDER, channel: 'manual' })
    expect(order).toEqual({ lines: [{ productId: null, description: 'X', quantity: '50', unitPrice: '25', total: '1250.00' }], currency: 'BOB', total: '1250.00', deliveryOn: '2027-01-08' })
    // Read days later, "Friday" is still the same one.
    api.clock.now = plusMinutes(START, 10)
    expect((await ok(ana.call('GET', `${at}/customers/${carlos.id}/messages/${message.id}/order`))).order).toEqual(order)
    // Reading creates nothing.
    expect((await ok(ana.call('GET', `${at}/deals`))).items).toEqual([])

    const id = randomUUID()
    const body = { customerId: carlos.id, messageId: message.id, currency: 'BOB', deliveryOn: order.deliveryOn, lines: [line()] }
    const { deal: asked } = await ok(ana.call('POST', `${at}/deals/${id}`, body))
    expect(asked).toMatchObject({ status: 'request', total: '1250.00', messageId: message.id, customerName: 'Carlos', deliveryOn: '2027-01-08', next: ['quoted', 'agreed', 'lost'] })
    // The same try, twice.
    expect((await ok(ana.call('POST', `${at}/deals/${id}`, body))).events).toHaveLength(1)

    const refused = await go(ana, at, asked, 'agreed')
    expect([refused.status, Object.keys(refused.body.error.fields)]).toEqual([400, ['note']])
    // What an employee says proves nothing.
    const { message: ours, order: none } = await says(ana, at, carlos.id, ORDER, { fromCustomer: false })
    expect(none).toBeNull()
    expect((await go(ana, at, asked, 'agreed', { messageId: ours.id })).status).toBe(400)
    const { message: yes } = await says(ana, at, carlos.id, 'Sí, de acuerdo')
    const { deal: agreed, events } = await ok(go(ana, at, asked, 'agreed', { messageId: yes.id }))
    expect(agreed.status).toBe('agreed')
    expect(events.map((e: any) => [e.kind, e.from, e.to, e.by, e.messageId])).toEqual([
      ['created', null, 'request', ana.user.id, message.id], ['status', 'request', 'agreed', ana.user.id, yes.id],
    ])
    // The one who still sees the request.
    expect((await go(ana, at, asked, 'lost')).status).toBe(409)
    expect((await go(ana, at, agreed, 'request')).status).toBe(409)
  })

  test('is changed only before it is agreed, and is quoted only with every price', async () => {
    const { ana, at } = await open()
    const { id } = await customer(ana, at)
    const first = await deal(ana, at, id, { lines: [line(null), line('10.10', '3')] })
    expect(first.total).toBeNull()
    expect((await go(ana, at, first, 'quoted')).status).toBe(400)
    const { deal: priced } = await ok(ana.call('PATCH', `${at}/deals/${first.id}`, { currency: 'BOB', lines: [line('0.1', '0.5'), line('10.10', '3')], updatedAt: first.updatedAt }))
    expect([priced.total, priced.lines.map((l: any) => l.quantity)]).toEqual(['30.35', ['0.5', '3']])
    const sold = await sell(ana, at, priced)
    const edit = await ana.call('PATCH', `${at}/deals/${first.id}`, { currency: 'BOB', lines: [line('1')], updatedAt: sold.updatedAt })
    expect(edit.status).toBe(409)
    expect((await ok(ana.call('GET', `${at}/deals/${first.id}`))).deal.total).toBe('30.35')
    for (const wrong of [{ lines: [] }, { lines: [line('25', '0')] }, { lines: [line('-1')] }, { lines: [line('1.23456')] }, { lines: [line('999999999.9999', '999999999')] }, { deliveryOn: '2027-02-31' },
      { details: { Placa: '1' } }, { lines: [{ ...line(), productId: randomUUID() }] }]) {
      expect((await ana.call('POST', `${at}/deals/${randomUUID()}`, { customerId: id, currency: 'BOB', lines: [line()], ...wrong })).status, JSON.stringify(wrong)).toBe(400)
    }
  })

  test('knows the products, and what each trade writes down', async () => {
    const { ana, at } = await open()
    const cement = randomUUID()
    const product = await ok(ana.call('PUT', `${at}/products/${cement}`, { name: 'Cemento Portland', unitPrice: '58.50', currency: 'bob' }))
    expect(product).toMatchObject({ unitPrice: '58.5', currency: 'BOB', archived: false })
    await ok(ana.call('PATCH', `${at}/company`, { settings: { fields: ['Placa'] } }))
    const { id } = await customer(ana, at)
    expect((await says(ana, at, id, 'Necesito 20 bolsas de cemento')).order).toMatchObject({ total: '1170.00', lines: [{ productId: cement, description: 'Cemento Portland' }] })
    expect((await deal(ana, at, id, { details: { Placa: '123 ABC' } })).details).toEqual({ Placa: '123 ABC' })
    await ok(ana.call('PUT', `${at}/products/${cement}`, { name: 'Cemento Portland', unitPrice: '60', currency: 'BOB', archived: true, updatedAt: product.updatedAt }))
    expect((await says(ana, at, id, 'Necesito 20 bolsas de cemento')).order.lines[0]).toMatchObject({ productId: null, unitPrice: null })
    expect((await ana.call('PUT', `${at}/products/${cement}`, { name: 'x', unitPrice: null, currency: 'BOB', updatedAt: product.updatedAt })).status).toBe(409)
  })
})

describe('what each one can do', () => {
  test('follows the role: what others look after, selling, products, reports and settings', async () => {
    const { ana, at, staff } = await open(['admin', 'manager', 'supervisor', 'member', 'seller', 'viewer'])
    const { id } = await customer(ana, at)
    const tries: [string, (p: Person) => Promise<{ status: number }>, string[]][] = [
      ['see', (p) => p.call('GET', `${at}/customers/${id}`), ['admin', 'manager', 'supervisor', 'member', 'viewer']],
      ['create', (p) => p.call('PUT', `${at}/customers/${randomUUID()}`, { name: 'Otro' }), ['admin', 'manager', 'supervisor', 'member', 'seller']],
      ['product', (p) => p.call('PUT', `${at}/products/${randomUUID()}`, { name: 'x', unitPrice: null, currency: 'BOB' }), ['admin', 'manager']],
      ['report', (p) => p.call('GET', `${at}/report?from=2027-01-01&to=2027-01-31`), ['admin', 'manager', 'supervisor']],
      ['settings', (p) => p.call('PATCH', `${at}/company`, { settings: { quoteDays: 5 } }), ['admin']],
      ['department', (p) => p.call('PUT', `${at}/departments/${randomUUID()}`, { name: 'Ventas' }), ['admin']],
      ['sell', async (p) => go(p, at, await deal(ana, at, id), 'quoted'), ['admin', 'manager', 'supervisor', 'member']],
      ['confirm', async (p) => go(p, at, await deal(ana, at, id), 'agreed', { note: 'Dijo que sí' }), ['admin', 'manager', 'supervisor']],
    ]
    for (const [what, attempt, allowed] of tries) {
      const could: string[] = []
      for (const [role, person] of Object.entries(staff)) if ((await attempt(person)).status < 300) could.push(role)
      expect(could, what).toEqual(allowed)
    }
    for (const role of ['member', 'seller', 'viewer', 'supervisor']) expect((await staff[role]!.call('DELETE', `${at}/customers/${id}`)).status, role).toBeGreaterThanOrEqual(403)
    expect((await staff.manager!.call('DELETE', `${at}/customers/${id}`)).status).toBe(204)
  })

  test('a seller only knows of their own customers, everywhere', async () => {
    const { ana, at, id: spaceId, staff: { seller } } = await open(['seller'])
    const [theirs, mine] = [await customer(ana, at, 'De Ana', { phone: '75732654' }), await customer(seller!, at, 'Del vendedor')]
    const { message } = await says(ana, at, theirs.id, ORDER)
    const hidden = await deal(ana, at, theirs.id)
    await deal(seller!, at, mine.id)
    api.clock.now = plusMinutes(START, 2 * DAY)
    const back = await api.signIn(seller!.email)
    for (const url of [`customers/${theirs.id}`, `customers/${theirs.id}/messages`, `customers/${theirs.id}/messages/${message.id}/order`, `deals/${hidden.id}`]) {
      expect((await back.call('GET', `${at}/${url}`)).status, url).toBe(404)
    }
    expect((await go(back, at, hidden, 'lost')).status).toBe(404)
    expect((await back.call('POST', `${at}/customers/${theirs.id}/messages`, { fromCustomer: true, text: 'x' })).status).toBe(404)
    expect((await back.call('POST', `${at}/deals/${randomUUID()}`, { customerId: theirs.id, currency: 'BOB', lines: [line()] })).status).toBe(404)
    expect((await back.call('POST', '/memories', { spaceId, text: 'x', customerId: theirs.id })).status).toBe(404)
    // Nor by taking the id of one that is there, or its proof.
    expect((await back.call('PUT', `${at}/customers/${theirs.id}`, { name: 'Robado' })).status).toBe(409)
    expect((await back.call('POST', `${at}/deals/${hidden.id}`, { customerId: mine.id, currency: 'BOB', lines: [line()] })).status).toBe(409)
    expect((await back.call('POST', `${at}/deals/${randomUUID()}`, { customerId: mine.id, messageId: message.id, currency: 'BOB', lines: [line()] })).status).toBe(400)
    expect((await ok(back.call('GET', `${at}/customers`))).items.map((c: any) => c.name)).toEqual(['Del vendedor'])
    expect((await ok(back.call('GET', `${at}/deals`))).items).toHaveLength(1)
    expect((await ok(back.call('GET', `${at}/follow-ups`))).items).toEqual([])
    expect((await ok((await api.signIn(ana.email)).call('GET', `${at}/follow-ups`))).items).toMatchObject([{ kind: 'unanswered', customerId: theirs.id }])
    // They can't give theirs to another, because they would lose it.
    expect((await back.call('PUT', `${at}/customers/${mine.id}`, { name: 'x', responsibleId: ana.user.id, updatedAt: mine.updatedAt })).status).toBe(403)
  })

  test('what is saved about a customer is only for those who can see them', async () => {
    const { ana, at, id: spaceId, staff: { seller, member, viewer } } = await open(['seller', 'member', 'viewer'])
    const theirs = await customer(ana, at, 'De Ana')
    const text = 'Carlos pidió un descuento secreto'
    const { id } = await ok(ana.call('POST', '/memories', { spaceId, customerId: theirs.id, text }))
    const sees = async (person: Person) => {
      const listed = (await ok(person.call('GET', `/memories?spaceId=${spaceId}`))).items.length
      const found = (await ok(person.call('POST', '/search', { query: 'descuento secreto', spaceId }))).results.length
      const got = (await person.call('GET', `/memories/${id}`)).status === 200 ? 1 : 0
      expect([found, got]).toEqual([listed, listed])
      return listed === 1
    }
    const everyone = async () => [await sees(seller!), await sees(member!), await sees(viewer!), await sees(ana)]
    expect(await everyone()).toEqual([false, true, true, true])
    // The table of permissions changes, and then who looks after them.
    const table = (role: string, can: string[]) => ok(ana.call('PATCH', `${at}/company`, { permissions: { [role]: can } }))
    await table('seller', ['sell', 'see_all'])
    await table('viewer', [])
    expect(await everyone()).toEqual([true, true, false, true])
    await table('seller', ['sell'])
    expect(await everyone()).toEqual([false, true, false, true])
    // And the role.
    await ok(ana.call('PATCH', `${at}/members/${viewer!.user.id}`, { role: 'admin' }))
    await ok(ana.call('PATCH', `${at}/members/${member!.user.id}`, { role: 'seller' }))
    expect(await everyone()).toEqual([false, false, true, true])
    await ok(ana.call('PUT', `${at}/customers/${theirs.id}`, { name: 'De Ana', responsibleId: seller!.user.id, updatedAt: theirs.updatedAt }))
    expect(await everyone()).toEqual([true, false, true, true])
    // Chosen one by one, whoever wrote it wanted them to see it.
    const { id: chosen } = await ok(ana.call('POST', '/memories', { spaceId, customerId: theirs.id, text: 'Para ti', audience: { visibility: 'selected', with: [member!.user.id] } }))
    expect((await member!.call('GET', `/memories/${chosen}`)).status).toBe(200)
  })

  test('without changes, the database knows the same table as the code', async () => {
    const roles = ['admin', ...configurableRoles]
    const { ana, at, id: spaceId, staff } = await open(roles)
    const { id: customerId } = await customer(ana, at)
    const { id } = await ok(ana.call('POST', '/memories', { spaceId, customerId, text: 'x' }))
    for (const role of roles) {
      const expected = permissionsOf(role as Role, defaultPermissions).includes('see_all') ? 200 : 404
      expect((await staff[role]!.call('GET', `/memories/${id}`)).status, role).toBe(expected)
    }
  })

  test('can be changed for each role, and works at once; never for who runs it', async () => {
    const { ana, at, staff: { seller, viewer } } = await open(['seller', 'viewer'])
    const { id } = await customer(ana, at)
    expect((await seller!.call('GET', `${at}/customers/${id}`)).status).toBe(404)
    const changed = await ok(ana.call('PATCH', `${at}/company`, { permissions: { seller: ['see_all'], viewer: [] } }))
    expect(changed.permissions).toMatchObject({ seller: ['see_all'], member: ['see_all', 'sell'] })
    expect((await seller!.call('GET', `${at}/customers/${id}`)).status).toBe(200)
    expect((await seller!.call('PUT', `${at}/customers/${randomUUID()}`, { name: 'x' })).status).toBe(403)
    expect((await viewer!.call('GET', `${at}/customers/${id}`)).status).toBe(404)
    expect((await ok(seller!.call('GET', `${at}/company`))).can).toEqual(['see_all'])
    for (const permissions of [{ owner: [] }, { admin: [] }, { seller: ['everything'] }]) expect((await ana.call('PATCH', `${at}/company`, { permissions })).status).toBe(400)
  })

  test('nothing goes from one company to another, nor to who leaves', async () => {
    const [one, two] = [await open(['manager']), await open()]
    const { id } = await customer(one.ana, one.at)
    const theirs = await customer(two.ana, two.at)
    const sold = await deal(one.ana, one.at, id)
    for (const url of ['company', 'customers', 'deals', 'products', 'follow-ups', `customers/${id}`]) {
      expect((await two.ana.call('GET', `${one.at}/${url}`)).status, url).toBe(404)
    }
    // With the address of the own company and the ids of the other.
    expect((await two.ana.call('GET', `${two.at}/customers/${id}`)).status).toBe(404)
    expect((await two.ana.call('GET', `${two.at}/deals/${sold.id}`)).status).toBe(404)
    expect((await two.ana.call('POST', `${two.at}/deals/${randomUUID()}`, { customerId: id, currency: 'BOB', lines: [line()] })).status).toBe(404)
    expect((await two.ana.call('POST', '/memories', { spaceId: two.id, text: 'x', customerId: id })).status).toBe(404)
    expect((await two.ana.call('PUT', `${two.at}/customers/${theirs.id}`, { name: 'x', responsibleId: one.ana.user.id, updatedAt: theirs.updatedAt })).status).toBe(400)
    const { manager } = one.staff
    const own = await customer(manager!, one.at, 'De la gerente')
    await one.ana.call('DELETE', `${one.at}/members/${manager!.user.id}`)
    expect((await manager!.call('GET', `${one.at}/customers`)).status).toBe(404)
    // Someone has to look after them now.
    expect((await ok(one.ana.call('GET', `${one.at}/customers/${own.id}`))).responsibleId).toBeNull()
  })

  test('departments group the people, and only the flag opens it all', async () => {
    const { ana, at, staff: { member } } = await open(['member'])
    const id = randomUUID()
    expect((await ana.call('PUT', `${at}/departments/${id}`, { name: 'Ventas' })).status).toBe(204)
    const url = `${at}/members/${member!.user.id}`
    expect((await ok(ana.call('PATCH', url, { departmentId: id }))).members.at(-1).departmentId).toBe(id)
    expect((await member!.call('PATCH', url, { departmentId: null })).status).toBe(403)
    expect((await ana.call('PATCH', url, { departmentId: randomUUID() })).status).toBe(404)
    await ana.call('DELETE', `${at}/departments/${id}`)
    expect((await ok(ana.call('GET', at))).members.at(-1).departmentId).toBeNull()
    const off = await startApi()
    off.clock.now = START
    const eva = await off.signIn(ana.email)
    expect((await eva.call('GET', `${at}/customers`)).body.error.code).toBe('feature_off')
    expect((await eva.call('POST', '/spaces', { kind: 'organization', name: 'x' })).body.error.code).toBe('feature_off')
    await off.close()
  })
})

describe('what needs attention', () => {
  const kinds = async (person: Person, at: string) => (await ok(person.call('GET', `${at}/follow-ups`))).items.map((f: any) => [f.kind, f.customerName, f.late])

  test('unanswered, quotes, deliveries, payments, commitments and silence', async () => {
    const { ana, at, id: spaceId } = await open()
    const make = async (name: string) => (await customer(ana, at, name)).id as string
    const [asks, quote, delivery, payment, promise, paid] = [await make('Pregunta'), await make('Cotiza'), await make('Entrega'), await make('Paga'), await make('Promesa'), await make('Pagó')]
    await says(ana, at, asks, '¿Tienen X?')
    await ok(go(ana, at, await deal(ana, at, quote), 'quoted'))
    await sell(ana, at, await deal(ana, at, delivery, { deliveryOn: '2027-01-08' }))
    await sell(ana, at, await deal(ana, at, payment), ['delivered'])
    const done = await sell(ana, at, await deal(ana, at, paid), ['delivered'])
    expect((await ok(ana.call('POST', `${at}/deals/${done.id}/payment`, { paid: true, updatedAt: done.updatedAt }))).deal.paidAt).not.toBeNull()
    const task = await ok(ana.call('POST', '/memories', { spaceId, customerId: promise, text: 'Llevarle el catálogo', task: { dueAt: plusMinutes(START, 60).toISOString() } }))
    expect(task.customerId).toBe(promise)
    expect((await ok(ana.call('GET', `/memories?spaceId=${spaceId}&customerId=${promise}`))).items.map((m: any) => m.id)).toEqual([task.id])
    expect(await kinds(ana, at)).toEqual([['payment', 'Paga', false]])

    api.clock.now = plusMinutes(START, 3 * DAY + 1)
    const later = await api.signIn(ana.email)
    expect(await kinds(later, at)).toEqual([['commitment', 'Promesa', true], ['unanswered', 'Pregunta', false], ['delivery', 'Entrega', false], ['payment', 'Paga', false], ['quote', 'Cotiza', false]])
    await says(later, at, asks, 'Sí tenemos', { fromCustomer: false })
    await later.call('POST', `/memories/${task.id}/complete`)
    api.clock.now = plusMinutes(START, 5 * DAY)
    expect(await kinds(await api.signIn(ana.email), at)).toEqual([['delivery', 'Entrega', true], ['payment', 'Paga', false], ['quote', 'Cotiza', false]])
    api.clock.now = plusMinutes(START, 31 * DAY)
    expect((await kinds(await api.signIn(ana.email), at)).filter(([kind]: string[]) => kind === 'silent')).toHaveLength(5)
  })

  test('the report adds what was sold, each currency apart', async () => {
    const { ana, at, staff: { manager } } = await open(['manager'])
    const [a, b] = [await customer(ana, at, 'A'), await customer(manager!, at, 'B')]
    const first = await sell(ana, at, await deal(ana, at, a.id), ['delivered', 'agreed', 'delivered'])
    await ok(ana.call('POST', `${at}/deals/${first.id}/payment`, { paid: true, updatedAt: first.updatedAt }))
    await sell(ana, at, await deal(ana, at, b.id, { lines: [line('0.1', '3')] }))
    await sell(ana, at, await deal(ana, at, b.id, { currency: 'USD', lines: [line('10', '1')] }))
    await ok(go(ana, at, await deal(ana, at, a.id), 'lost'))
    const lost = await sell(ana, at, await deal(ana, at, a.id))
    await ok(go(ana, at, lost, 'lost'))
    const report = (from: string, to: string) => ok(ana.call('GET', `${at}/report?from=${from}&to=${to}`))
    expect(await report('2027-01-04', '2027-01-04')).toEqual({
      created: { request: 0, quoted: 0, agreed: 2, delivered: 1, lost: 2 },
      sold: [{ currency: 'BOB', total: '1250.30', count: 2 }, { currency: 'USD', total: '10.00', count: 1 }],
      toCollect: [{ currency: 'BOB', total: '0.30', count: 1 }, { currency: 'USD', total: '10.00', count: 1 }],
      bySeller: [
        { userId: manager!.user.id, count: 2, sold: [{ currency: 'BOB', total: '0.30', count: 1 }, { currency: 'USD', total: '10.00', count: 1 }] },
        { userId: ana.user.id, count: 1, sold: [{ currency: 'BOB', total: '1250.00', count: 1 }] },
      ],
      byProduct: [{ description: 'X', count: 3, sold: [{ currency: 'BOB', total: '1250.30', count: 2 }, { currency: 'USD', total: '10.00', count: 1 }] }],
    })
    expect((await report('2027-01-05', '2027-01-31')).sold).toEqual([])
    expect((await ana.call('GET', `${at}/report?from=2027-01-05&to=2027-01-01`)).status).toBe(400)
  })
})

test('customers are found by name, email or phone, and no two have the same phone', async () => {
  const { ana, at } = await open()
  const carlos = await customer(ana, at, 'Carlos Rojas', { phone: '75732654', email: 'C@example.com' })
  await customer(ana, at, '100% Obras')
  const find = async (q: string) => (await ok(ana.call('GET', `${at}/customers?q=${encodeURIComponent(q)}`))).items.map((c: any) => c.name)
  expect([await find('rojas'), await find('7573 26'), await find('c@ex'), await find('%'), await find('_')]).toEqual([['Carlos Rojas'], ['Carlos Rojas'], ['Carlos Rojas'], ['100% Obras'], []])
  const again = await ana.call('PUT', `${at}/customers/${randomUUID()}`, { name: 'Otro', phone: '+591 75732654' })
  expect([again.status, again.body.error.fields]).toEqual([409, { phone: 'Another customer has it.' }])
  // The same try, twice; and an old version.
  expect((await ok(ana.call('PUT', `${at}/customers/${carlos.id}`, { name: 'Carlos Rojas', phone: '75732654' }))).name).toBe('Carlos Rojas')
  api.clock.now = plusMinutes(START, 1)
  await ok(ana.call('PUT', `${at}/customers/${carlos.id}`, { name: 'Carlos R.', updatedAt: carlos.updatedAt }))
  expect((await ana.call('PUT', `${at}/customers/${carlos.id}`, { name: 'Otro', updatedAt: carlos.updatedAt })).status).toBe(409)
})

test('a memory about a customer forgets them when it goes to another space', async () => {
  const { ana, at, id: spaceId } = await open()
  const { id } = await customer(ana, at)
  const memory = await ok(ana.call('POST', '/memories', { spaceId, customerId: id, text: 'Le gusta el café' }))
  const moved = await ok(ana.call('POST', `/memories/${memory.id}/move`, { updatedAt: memory.updatedAt }))
  expect(moved).not.toHaveProperty('customerId')
  expect((await ana.call('POST', '/memories', { customerId: id, text: 'x' })).status).toBe(404)
})
