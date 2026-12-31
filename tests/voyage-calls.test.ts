import { randomUUID } from 'node:crypto'
import { afterEach, expect, test, vi } from 'vitest'
import { startApi } from './helpers.ts'

afterEach(() => void vi.unstubAllGlobals())

/** Takes the place of the network: nothing gets out, and every request to Voyage is counted. */
function countVoyage() {
  const inputs: string[][] = []
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    if (url !== 'https://api.voyageai.com/v1/embeddings') throw new Error('Unexpected request')
    const { input } = JSON.parse(String(init.body)) as { input: string[] }
    inputs.push(input)
    return Response.json({ data: input.map((_, index) => ({ index, embedding: Array.from({ length: 1024 }, () => 0.03125) })) })
  })
  return inputs
}

/** What someone does with a list from the first word to the last item, and how many requests each step costs. */
async function useList(env: Record<string, string>) {
  const inputs = countVoyage()
  const api = await startApi({}, { EMBEDDINGS: 'voyage', VOYAGE_API_KEY: 'made-up', ...env })
  // The day the note is written: the API refuses a to-do in the past.
  api.clock.now = new Date('2026-12-28T14:00:00.000Z')
  try {
    // Notes of other tests are indexed first.
    await api.indexer.drain()
    const ana = await api.signIn()
    const costs: Record<string, number> = {}
    const step = async (name: string, method: 'POST' | 'PATCH' | 'GET', url: string, body?: object) => {
      const before = inputs.length
      const answer = await ana.call(method, url, body)
      await api.indexer.drain()
      expect(answer.status, name).toBeLessThan(300)
      costs[name] = inputs.length - before
      return answer.body
    }
    const mentionedDate = { at: '2026-12-30T03:59:59.999Z', hasTime: false }
    const note = { id: randomUUID(), text: 'Mañana comprar leche, huevos y pan', language: 'es', mentionedDate }
    const saved = await step('save', 'POST', '/memories', note)
    await step('save again', 'POST', '/memories', note)
    const url = `/memories/${note.id}`
    const checklist = ['leche', 'huevos', 'pan'].map((text) => ({ id: randomUUID(), text, completed: false }))
    const task = { dueAt: '2026-12-30T03:59:59.999Z', hasTime: false }
    const confirmed = await step('confirm the list', 'PATCH', url, { checklist, task, updatedAt: saved.updatedAt })
    await step('check off', 'POST', `${url}/checklist/${checklist[0]!.id}/complete`)
    const reopened = await step('reopen', 'POST', `${url}/checklist/${checklist[0]!.id}/reopen`)
    expect(confirmed.checklist).toHaveLength(3)
    const edited = await step('edit the items', 'PATCH', url, { checklist: checklist.slice(1), updatedAt: reopened.updatedAt })
    await step('read', 'GET', url)
    const day = await step('ask about a day', 'GET', '/memories?dateFrom=2026-12-29T00:00:00-04:00&dateTo=2026-12-30T00:00:00-04:00')
    expect(day.items).toHaveLength(1)
    await step('edit the text', 'PATCH', url, { text: 'Comprar café', updatedAt: edited.updatedAt })
    await step('search', 'POST', '/search', { query: 'café' })
    return { costs, suggested: 'suggestions' in saved }
  } finally {
    await api.close()
  }
}

test('suggestions, and what is done with a list, add no request to Voyage', async () => {
  const [off, on] = [await useList({}), await useList({ FLAG_SUGGESTIONS: 'on' })]
  expect([off.suggested, on.suggested]).toEqual([false, true])
  expect(on.costs).toEqual({
    save: 1, 'save again': 0, 'confirm the list': 0, 'check off': 0, reopen: 0, 'edit the items': 0, read: 0,
    'ask about a day': 0, 'edit the text': 1, search: 1,
  })
  expect(off.costs).toEqual(on.costs)
})
