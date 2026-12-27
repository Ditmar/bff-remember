/** A photo of a memory. It is kept as it is: nothing reads or interprets it. */
export interface Photo {
  /** Made by the app, so that trying again never adds it twice. */
  id: string
  memoryId: string
  /** Where the storage keeps it. Made by the server, so nobody can write over someone else's photo. */
  key: string
  contentType: ImageType
  size: number
  createdAt: Date
}

export const MAX_PHOTOS = 4
/** The app sends them smaller: around 1600 pixels on the longest side. */
export const MAX_PHOTO_BYTES = 5 * 1024 * 1024

export type ImageType = 'image/jpeg' | 'image/png' | 'image/webp'

/** By what the file is, not by what the request says it is. */
export function imageTypeOf(bytes: Uint8Array): ImageType | null {
  const startsWith = (...expected: number[]) => expected.every((byte, i) => bytes[i] === byte)
  if (startsWith(0xff, 0xd8, 0xff)) return 'image/jpeg'
  if (startsWith(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'image/png'
  const webp = [0x57, 0x45, 0x42, 0x50].every((byte, i) => bytes[8 + i] === byte)
  if (startsWith(0x52, 0x49, 0x46, 0x46) && webp) return 'image/webp'
  return null
}
