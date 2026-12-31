import type { FastifyPluginAsync } from 'fastify'
import type { ZodTypeProvider } from 'fastify-type-provider-zod'
import { z } from 'zod'
import { MAX_DOCUMENTS } from '../../domain/document.ts'
import { AppError } from '../../domain/errors.ts'
import { identityOf, requireIdentity } from './identity.ts'
import { documentOutput, errorOutput, presentDocument, words } from './schemas.ts'
import type { Services } from './server.ts'

const base = { tags: ['documents'], security: [{ token: [] }] }
const params = z.object({ id: z.uuid().toLowerCase(), fileId: z.uuid().toLowerCase() })

export function documentRoutes({ documents, fileReader, identity }: Services, maxBytes: number): FastifyPluginAsync {
  return async (root) => {
    requireIdentity(root, identity)
    // They arrive as they are, not inside JSON.
    root.addContentTypeParser(/^(?:application\/pdf|audio\/)/, { parseAs: 'buffer', bodyLimit: maxBytes }, (_req, body, done) => done(null, body))
    const app = root.withTypeProvider<ZodTypeProvider>()

    app.put(
      '/memories/:id/documents/:fileId',
      {
        bodyLimit: maxBytes,
        config: { rateLimit: { max: 20, timeWindow: '1 minute' } },
        schema: {
          ...base,
          summary: `Add a PDF or an audio, up to ${MAX_DOCUMENTS} per memory. The body is the file itself, at most ${maxBytes / 1024 / 1024} MB, with its Content-Type. The id is made by the app, so retrying never adds it twice`,
          params,
          querystring: z.object({ name: words.max(200).optional().describe('The one of the file on the phone') }),
          response: { 200: documentOutput, 201: documentOutput, '4xx': errorOutput },
        },
      },
      async (req, res) => {
        if (!Buffer.isBuffer(req.body)) throw new AppError('invalid_document', 'Use a PDF or an audio in M4A, MP3, OGG, WAV or WebM.')
        const { id, fileId } = req.params
        const { document, isNew } = await documents.add(identityOf(req).id, id, fileId, req.body, req.query.name || null)
        return res.status(isNew ? 201 : 200).send((await presentDocument(document, documents.urlOf))!)
      },
    )

    app.delete('/memories/:id/documents/:fileId', { schema: { ...base, params } }, async (req, res) => {
      await documents.remove(identityOf(req).id, req.params.id, req.params.fileId)
      return res.status(204).send()
    })

    app.get(
      '/memories/:id/files/:fileId/text',
      {
        schema: {
          ...base,
          summary: 'What is written or said in a document or a photo. Empty while it was not read',
          params,
          response: { 200: z.object({ pages: z.array(z.object({ page: z.number().nullable(), text: z.string() })) }), '4xx': errorOutput },
        },
      },
      async (req) => ({ pages: await documents.textOf(identityOf(req).id, req.params.id, req.params.fileId) }),
    )

    app.post(
      '/memories/:id/files/:fileId/read',
      {
        config: { rateLimit: { max: 20, timeWindow: '1 minute' } },
        schema: { ...base, summary: 'Read again a document or a photo that could not be read, or one from before', params },
      },
      async (req, res) => {
        await fileReader.askAgain(identityOf(req).id, req.params.id, req.params.fileId)
        return res.status(202).send()
      },
    )
  }
}
