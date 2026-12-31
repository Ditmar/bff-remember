import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3'
import { getSignedUrl } from '@aws-sdk/s3-request-presigner'
import type { PhotoStorage } from '../../application/ports.ts'

const HOUR = 60 * 60_000

export interface S3Options {
  /** For Cloudflare R2: https://<account id>.r2.cloudflarestorage.com */
  endpoint: string
  bucket: string
  accessKeyId: string
  secretAccessKey: string
  region: string
}

/** Any storage with the S3 API: Cloudflare R2, Amazon S3, MinIO… The bucket stays private. */
export class S3PhotoStorage implements PhotoStorage {
  private readonly client: S3Client
  private readonly bucket: string

  constructor({ endpoint, bucket, accessKeyId, secretAccessKey, region }: S3Options) {
    this.bucket = bucket
    this.client = new S3Client({
      endpoint,
      region,
      credentials: { accessKeyId, secretAccessKey },
      forcePathStyle: true,
      // Not every storage supports the checksums the SDK adds by default.
      requestChecksumCalculation: 'WHEN_REQUIRED',
      responseChecksumValidation: 'WHEN_REQUIRED',
      maxAttempts: 3,
    })
  }

  async put(key: string, bytes: Uint8Array, contentType: string): Promise<void> {
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: bytes,
        ContentType: contentType,
        // A key is never reused: the file under it never changes.
        CacheControl: 'private, max-age=31536000, immutable',
      }),
    )
  }

  async get(key: string): Promise<Uint8Array> {
    const { Body } = await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }))
    if (!Body) throw new Error('The file is empty')
    return Body.transformToByteArray()
  }

  async delete(key: string): Promise<void> {
    await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }))
  }

  /**
   * Valid for one to two hours. Signed as of the start of the hour, so the URL
   * stays the same during it and the phone can keep the photo in its cache.
   */
  url(key: string, now: Date): Promise<string> {
    const signingDate = new Date(Math.floor(now.getTime() / HOUR) * HOUR)
    const command = new GetObjectCommand({ Bucket: this.bucket, Key: key })
    return getSignedUrl(this.client, command, { expiresIn: (2 * HOUR) / 1000, signingDate })
  }
}
