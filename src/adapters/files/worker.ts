/** Opens a file that anyone could have made, away from the server: if it hangs or needs too much memory, only this ends. */
import { parentPort, workerData } from 'node:worker_threads'
import { parseBuffer } from 'music-metadata'
import { getDocumentProxy } from 'unpdf'

const { bytes, contentType } = workerData as { bytes: Uint8Array; contentType: string }

async function open(): Promise<{ pages?: string[]; seconds?: number; problem?: string }> {
  if (contentType !== 'application/pdf') {
    const { format } = await parseBuffer(bytes, { mimeType: contentType }, { duration: true, skipCovers: true })
    return format.duration && format.duration > 0 ? { seconds: Math.ceil(format.duration) } : { problem: 'damaged' }
  }
  try {
    const pdf = await getDocumentProxy(new Uint8Array(bytes), { stopAtErrors: true })
    const pages: string[] = []
    for (let number = 1; number <= pdf.numPages; number++) {
      const { items } = await (await pdf.getPage(number)).getTextContent()
      pages.push(items.map((item) => ('str' in item ? item.str + (item.hasEOL ? '\n' : '') : '')).join('').trim())
    }
    return { pages }
  } catch (err) {
    return { problem: err instanceof Error && err.name === 'PasswordException' ? 'protected' : 'damaged' }
  }
}

parentPort!.postMessage(await open().catch(() => ({ problem: 'damaged' })))
