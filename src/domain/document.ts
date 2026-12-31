/** A PDF or an audio of a memory. The original is kept as it is. */
export interface Document {
  /** Made by the app, so that trying again never adds it twice. */
  id: string
  memoryId: string
  /** Where the storage keeps it. Made by the server. */
  key: string
  /** The one of the file on the phone. */
  name: string | null
  contentType: DocumentType
  size: number
  /** Of a PDF. */
  pages: number | null
  /** Of an audio, rounded up. */
  seconds: number | null
  createdAt: Date
}

export const MAX_DOCUMENTS = 4

export interface DocumentLimits {
  bytes: number
  pages: number
  seconds: number
}

export type AudioType = 'audio/mp4' | 'audio/mpeg' | 'audio/ogg' | 'audio/wav' | 'audio/webm'
export type DocumentType = 'application/pdf' | AudioType

/** By what the file is, not by what the request says it is. */
export function documentTypeOf(bytes: Uint8Array): DocumentType | null {
  const has = (text: string, at = 0) => [...text].every((letter, i) => bytes[at + i] === letter.charCodeAt(0))
  if (has('%PDF-')) return 'application/pdf'
  if (has('OggS')) return 'audio/ogg'
  if (has('RIFF') && has('WAVE', 8)) return 'audio/wav'
  if (has('ID3') || (bytes[0] === 0xff && (bytes[1]! & 0xe6) === 0xe2)) return 'audio/mpeg'
  if ([0x1a, 0x45, 0xdf, 0xa3].every((byte, i) => bytes[i] === byte)) return 'audio/webm'
  // The photos of an iPhone (HEIC) have the same container.
  if (has('ftyp', 4) && ['M4A ', 'M4B ', 'mp42', 'mp41', 'isom', 'iso2', '3gp4', '3gp5'].some((brand) => has(brand, 8))) return 'audio/mp4'
  return null
}

export const isAudio = ({ contentType }: Pick<Document, 'contentType'>): boolean => contentType !== 'application/pdf'

/** The text of a page, or of a whole photo or audio: then there is no number. */
export interface Page {
  page: number | null
  text: string
}

export type ReadingProblem =
  /** Blurry, or nothing is written there. */
  | 'illegible'
  /** Incomplete, or not what it says. */
  | 'damaged'
  | 'protected'
  /** Scanned, and too long to read it as images. */
  | 'too_long'
  /** This server has no AI to read it. */
  | 'no_ai'
  /** The AI failed too many times, or there is no budget. */
  | 'failed'

/** What is known of reading a photo or a document. */
export interface Reading {
  fileId: string
  status: 'waiting' | 'done' | 'failed'
  reason: ReadingProblem | null
}
