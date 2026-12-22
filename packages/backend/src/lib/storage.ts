import { randomUUID } from 'node:crypto'
import { Client as MinioClient } from 'minio'
import { config } from '../config/index.js'
import { isActiveMime } from './mime.js'

export const minio = new MinioClient({
  endPoint: config.MINIO_ENDPOINT,
  port: config.MINIO_PORT,
  useSSL: config.MINIO_USE_SSL,
  accessKey: config.MINIO_USER,
  secretKey: config.MINIO_PASSWORD,
})

export const BUCKET = config.MINIO_BUCKET
const CODE_IMPORT_BUCKET = 'sinoutx-code-imports-private'
const CODE_IMPORT_PREFIX = 'code-project-imports/'
let codeImportBucketReady: Promise<void> | undefined

export function isCodeImportStoragePath(key: string) {
  return key.startsWith(CODE_IMPORT_PREFIX)
}

export const OFFICE_BUCKET = 'sinoutx-office-private'
export function isOfficeKey(key: string) { return key.startsWith('office-documents/') }

export async function ensureOfficeBucket() {
  if (OFFICE_BUCKET === BUCKET) throw new Error('Office storage must be private')
  if (!await minio.bucketExists(OFFICE_BUCKET)) {
    try { await minio.makeBucket(OFFICE_BUCKET, 'us-east-1') }
    catch (err) { if (!await minio.bucketExists(OFFICE_BUCKET)) throw err }
  }
}

export async function putOfficeFile(buffer: Buffer, ext: string, mime: string) {
  await ensureOfficeBucket()
  const key = 'office-documents/' + randomUUID() + '.' + ext
  await minio.putObject(OFFICE_BUCKET, key, buffer, buffer.length, {'Content-Type':mime})
  return key
}

export function bucketFor(key: string) {
  if (isOfficeKey(key)) return OFFICE_BUCKET
  return isCodeImportStoragePath(key) ? CODE_IMPORT_BUCKET : BUCKET
}

export async function uploadCodeImport(id: string, buffer: Buffer) {
  codeImportBucketReady ??= (async () => {
    if (CODE_IMPORT_BUCKET === BUCKET) throw new Error('Code import bucket must differ from the public bucket')
    if (await minio.bucketExists(CODE_IMPORT_BUCKET)) return
    try {
      await minio.makeBucket(CODE_IMPORT_BUCKET, 'us-east-1')
    } catch (error) {
      if (!await minio.bucketExists(CODE_IMPORT_BUCKET)) throw error
    }
  })().catch(error => {
    codeImportBucketReady = undefined
    throw error
  })
  await codeImportBucketReady
  const key = `${CODE_IMPORT_PREFIX}${id}/project.zip`
  await minio.putObject(CODE_IMPORT_BUCKET, key, buffer, buffer.length, {
    'Content-Type': 'application/zip',
    'Content-Disposition': 'attachment',
  })
  return key
}

export function readStoredFile(key: string) {
  return minio.getObject(bucketFor(key), key)
}

export async function setupStorage() {
  const exists = await minio.bucketExists(BUCKET)
  if (!exists) {
    await minio.makeBucket(BUCKET, 'us-east-1')
    // Public read policy for the bucket
    const policy = JSON.stringify({
      Version: '2012-10-17',
      Statement: [
        {
          Effect: 'Allow',
          Principal: { AWS: ['*'] },
          Action: ['s3:GetObject'],
          Resource: [`arn:aws:s3:::${BUCKET}/*`],
        },
      ],
    })
    await minio.setBucketPolicy(BUCKET, policy)
  }
}

export async function uploadFile(
  key: string,
  buffer: Buffer,
  mimeType: string,
  size: number,
): Promise<string> {
  // A file the browser would execute (HTML, SVG, XML, scripts) is stored as a
  // download: opened straight from /uploads/ it would run as the app itself.
  if (isOfficeKey(key)) await ensureOfficeBucket()
  await minio.putObject(isOfficeKey(key) ? OFFICE_BUCKET : BUCKET, key, buffer, size, {
    'Content-Type': mimeType,
    ...(isActiveMime(mimeType) ? { 'Content-Disposition': 'attachment' } : {}),
  })
  return key
}

export async function deleteFile(key: string): Promise<void> {
  await minio.removeObject(bucketFor(key), key)
}

export function getPublicUrl(key: string): string {
  // /uploads/ is proxied to MinIO by nginx, so the browser can load files
  return `/uploads/${key}`
}

export async function getPresignedUrl(key: string, expirySeconds = 3600): Promise<string> {
  return minio.presignedGetObject(bucketFor(key), key, expirySeconds)
}
