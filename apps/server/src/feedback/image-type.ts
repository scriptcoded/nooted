export type ImageType = 'image/png' | 'image/jpeg' | 'image/webp'

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]

const startsWith = (b: Uint8Array, sig: number[], at = 0) => b.length >= at + sig.length && sig.every((v, i) => b[at + i] === v)

/** Detects PNG, JPEG or WebP from magic bytes. Any declared type is ignored; returns null for anything else. */
export function sniffImageType(bytes: Uint8Array): ImageType | null {
  if (startsWith(bytes, PNG)) return 'image/png'
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return 'image/jpeg'
  // RIFF....WEBP
  if (startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) && startsWith(bytes, [0x57, 0x45, 0x42, 0x50], 8)) return 'image/webp'
  return null
}

/** Per image, decoded, and per comment: the same for people and agents. */
export const MAX_ATTACHMENT_BYTES = 2 * 1024 * 1024
export const MAX_COMMENT_ATTACHMENTS = 4

export const attachmentBlobKey = (itemId: string, attachmentId: string) => `attachments/${itemId}/${attachmentId}`
