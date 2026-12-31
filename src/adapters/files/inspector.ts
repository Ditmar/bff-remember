import { Worker } from 'node:worker_threads'
import type { FileInspector } from '../../application/ports.ts'
import { FileProblem } from '../../application/ports.ts'
import type { DocumentType, ReadingProblem } from '../../domain/document.ts'

/** The compiled server has it in JavaScript. */
const WORKER = new URL(import.meta.url.endsWith('.ts') ? './worker.ts' : './worker.js', import.meta.url)

export class WorkerInspector implements FileInspector {
  constructor(private readonly timeoutMs = 15_000) {}

  inspect(bytes: Uint8Array, contentType: DocumentType): Promise<{ pages: string[] | null; seconds: number | null }> {
    return new Promise((resolve, reject) => {
      const worker = new Worker(WORKER, {
        workerData: { bytes, contentType },
        resourceLimits: { maxOldGenerationSizeMb: 256 },
        // Nothing of what it finds in the file is written in the logs.
        stdout: true,
        stderr: true,
      })
      const end = (action: () => void) => {
        clearTimeout(timer)
        void worker.terminate()
        action()
      }
      const damaged = () => end(() => reject(new FileProblem('damaged')))
      const timer = setTimeout(damaged, this.timeoutMs)
      worker.once('message', ({ pages, seconds, problem }: { pages?: string[]; seconds?: number; problem?: ReadingProblem }) =>
        end(() => (problem ? reject(new FileProblem(problem)) : resolve({ pages: pages ?? null, seconds: seconds ?? null }))),
      )
      worker.once('error', damaged)
      worker.once('exit', damaged)
    })
  }
}
