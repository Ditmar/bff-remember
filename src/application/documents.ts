import { randomUUID } from 'node:crypto'
import { type Document, type DocumentLimits, documentTypeOf, MAX_DOCUMENTS, type Page } from '../domain/document.ts'
import { AppError } from '../domain/errors.ts'
import type { FileReader } from './file-reader.ts'
import type { Flags } from './flags.ts'
import { errorType } from './intents.ts'
import type { Memories } from './memories.ts'
import {
  type Clock, type DocumentRepository, type FileInspector, type FileMatch, FileProblem, type Logger, type PhotoDeletionQueue, type PhotoStorage, type Place,
} from './ports.ts'

/** The PDF and audio of memories. They are looked at before keeping them, and read later. */
export class Documents {
  constructor(
    private readonly repository: DocumentRepository,
    private readonly memories: Pick<Memories, 'getTo' | 'get'>,
    private readonly deletions: PhotoDeletionQueue,
    /** Null when the server has none: then nobody can add documents. */
    private readonly storage: PhotoStorage | null,
    private readonly inspector: FileInspector,
    private readonly reader: Pick<FileReader, 'plan' | 'textOf'>,
    private readonly flags: Pick<Flags, 'isOn'>,
    private readonly limits: DocumentLimits,
    private readonly logger: Logger,
    /** Signals that there are files to read or to delete; does not wait for it. */
    private readonly notify: () => void = () => {},
    private readonly clock: Clock = () => new Date(),
  ) {}

  /** With the same `id`, trying again gives back the one already saved. */
  async add(userId: string, memoryId: string, id: string, bytes: Uint8Array, name: string | null): Promise<{ document: Document; isNew: boolean }> {
    const existing = await this.repository.find(userId, id)
    if (existing) return sameOne(existing, memoryId)

    if (!this.storage || !(await this.flags.isOn('documents'))) {
      throw new AppError('feature_off', 'Documents are not available right now.')
    }
    const contentType = documentTypeOf(bytes)
    if (!contentType) throw new AppError('invalid_document', 'Use a PDF or an audio in M4A, MP3, OGG, WAV or WebM.')
    if (bytes.length > this.limits.bytes) throw new AppError('too_large', 'The file is too big.')
    // Checked before opening or uploading anything. `add` checks it again, safely.
    await this.memories.getTo('edit', userId, memoryId)
    const count = await this.repository.count(userId, memoryId)
    if (count === null) throw notFound()
    if (count >= MAX_DOCUMENTS) throw tooMany()

    const { pages, seconds } = await this.inspector.inspect(bytes, contentType).catch((err: unknown) => {
      if (!(err instanceof FileProblem)) throw err
      throw new AppError('invalid_document', err.problem === 'protected' ? 'This PDF has a password.' : 'The file is damaged or incomplete.')
    })
    if ((pages?.length ?? 0) > this.limits.pages) throw new AppError('too_large', `A PDF can have up to ${this.limits.pages} pages.`)
    if ((seconds ?? 0) > this.limits.seconds) throw new AppError('too_large', `An audio can last up to ${Math.floor(this.limits.seconds / 60)} minutes.`)

    const document: Document = {
      id, memoryId, key: `${userId}/${randomUUID()}`, name, contentType, size: bytes.length, pages: pages?.length ?? null, seconds, createdAt: this.clock(),
    }
    try {
      await this.storage.put(document.key, bytes, contentType)
    } catch (err) {
      this.logger.error({ error: errorType(err), size: document.size, contentType }, 'Could not save a document file')
      throw new AppError('storage_failed', "We couldn't save the file. Try again.")
    }
    const result = await this.repository.add(userId, document, MAX_DOCUMENTS, await this.reader.plan(memoryId, id, userId))
    this.notify()
    if (result === 'added') return { document, isNew: true }

    // The file was uploaded for nothing.
    await this.deletions.queue(document.key)
    this.notify()
    if (result === 'taken') {
      const winner = await this.repository.find(userId, id)
      if (winner) return sameOne(winner, memoryId)
    }
    throw result === 'full' ? tooMany() : notFound()
  }

  async remove(userId: string, memoryId: string, id: string): Promise<void> {
    await this.memories.getTo('edit', userId, memoryId)
    if (!(await this.repository.delete(userId, memoryId, id))) throw new AppError('not_found', "We couldn't find that document.")
    this.notify()
  }

  /** Inside those that were already read. */
  search(place: Place, query: string, limit: number): Promise<FileMatch[]> {
    return this.repository.search(place, query, limit)
  }

  /** What is written or said in a document or a photo of a memory that the person can see. */
  async textOf(userId: string, memoryId: string, id: string): Promise<Page[]> {
    const { documents, photos } = await this.memories.get(userId, memoryId)
    if (![...documents, ...photos].some((file) => file.id === id)) throw new AppError('not_found', "We couldn't find that document.")
    return this.reader.textOf(id)
  }

  readonly urlOf = async (document: Document): Promise<string | null> =>
    this.storage ? this.storage.url(document.key, this.clock()) : null
}

function sameOne({ document, isVisible }: { document: Document; isVisible: boolean }, memoryId: string) {
  if (!isVisible || document.memoryId !== memoryId) throw new AppError('conflict', 'That identifier is already in use.')
  return { document, isNew: false }
}

const notFound = () => new AppError('not_found', "We couldn't find that memory.")
const tooMany = () => new AppError('too_many_documents', `A memory can have up to ${MAX_DOCUMENTS} documents.`)
