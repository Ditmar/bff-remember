/**
 * Reads an invented invoice as a photo, a PDF and a scanned PDF, a blurry photo and a voice note, with the real AI
 * and as the server does it. It costs a part of a cent: see ../ai-ledger.ts.
 *   npx tsx evaluation/reading/measure-files.ts --spend
 */
import { readFileSync } from 'node:fs'
import { WorkerInspector } from '../../src/adapters/files/inspector.ts'
import { copyRequest, parseCopy } from '../../src/application/file-reader.ts'
import type { AiFile } from '../../src/application/ports.ts'
import { documentFacts, documentRequest, parseDocument } from '../../src/application/reader.ts'
import type { Page } from '../../src/domain/document.ts'
import { realAi, spent } from '../ai-ledger.ts'

if (!process.argv.includes('--spend')) throw new Error('It calls the AI, and that costs money: add --spend')
const EXPECTED = [
  'document_type invoice', 'store ELECTROHOGAR DEL SUR S.R.L.', 'invoice_number 004521', 'purchase_date 2026-01-03', 'product lavadora',
  'brand Acme', 'model WX-200', 'serial_number AC20931B', 'total 3200.00 BOB', 'warranty_months 24',
]
const file = (name: string) => readFileSync(new URL(`files/${name}`, import.meta.url))
const ai = realAi()

async function copy(bytes: Uint8Array, contentType: AiFile['contentType']): Promise<Page[] | null> {
  const { legible, pages } = parseCopy((await ai.ask('evaluation', null, copyRequest({ bytes, contentType, pages: 1 }))).text)
  return legible && pages.length ? pages : null
}
async function measure(name: string, copied: () => Promise<Page[] | null>) {
  const [start, before] = [performance.now(), spent()]
  const pages = await copied()
  if (!pages) return console.log(`${name}: it says that it can't be read. ${(spent() - before).toFixed(6)} USD`)
  const { text } = await ai.ask('evaluation', null, documentRequest(pages, new Date('2026-12-30T15:00:00Z')))
  const found = documentFacts(pages, parseDocument(text), { type: 'document', id: null }, 'x').map(({ kind, value }) => `${kind} ${value}`)
  const has = (list: string[], one: string) => list.some((other) => other.toLowerCase() === one.toLowerCase())
  const [missing, extra] = [EXPECTED.filter((one) => !has(found, one)), found.filter((one) => !has(EXPECTED, one))]
  console.log(`${name}: ${EXPECTED.length - missing.length}/${EXPECTED.length} in ${Math.round(performance.now() - start)} ms, ${(spent() - before).toFixed(6)} USD`, { missing, extra })
}

// One by one: what each costs is the difference.
await measure('photo', () => copy(file('invoice.jpg'), 'image/jpeg'))
await measure('blurry photo', () => copy(file('blurry.jpg'), 'image/jpeg'))
await measure('PDF with text', async () => (await new WorkerInspector().inspect(file('invoice.pdf'), 'application/pdf')).pages!.map((text, i) => ({ page: i + 1, text })))
await measure('PDF as pictures', () => copy(file('invoice.pdf'), 'application/pdf'))
const before = spent()
console.log('audio of 4 s:', await ai.transcribe(null, file('note.m4a'), 'audio/mp4', 4), `${(spent() - before).toFixed(6)} USD`)
console.log(`Spent in all: ${spent().toFixed(6)} of 5 USD`)
