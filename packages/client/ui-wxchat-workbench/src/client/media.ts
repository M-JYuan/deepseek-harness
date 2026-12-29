/**
 * Client-side media upload validation and revocable Blob URL management.
 * Allows <= 4 MiB PNG, JPEG, WebP images and WAV, MP3 audio matching file headers.
 */

/** Maximum attachment upload size (4 MiB). */
export const MAX_MEDIA_BYTES = 4 * 1024 * 1024

/** Allowed upload MIME types. */
export type AllowedMediaMime = 'image/png' | 'image/jpeg' | 'image/webp' | 'audio/wav' | 'audio/mpeg'

/** Result of validating a user-selected media file before RPC upload. */
export type MediaValidation =
  | { readonly ok: true; readonly mime: AllowedMediaMime; readonly bytes: Uint8Array; readonly name: string }
  | { readonly ok: false; readonly reason: 'size' | 'type' }

function matchAscii(bytes: Uint8Array, offset: number, text: string): boolean {
  if (bytes.byteLength < offset + text.length) return false
  for (let i = 0; i < text.length; i++) {
    if (bytes[offset + i] !== text.charCodeAt(i)) return false
  }
  return true
}

/**
 * Detect an allowed MIME type strictly from the binary magic bytes.
 * @param bytes - Leading binary bytes of the selected file.
 * @returns Matching MIME type, or undefined if unrecognized.
 */
export function sniffMediaMime(bytes: Uint8Array): AllowedMediaMime | undefined {
  if (
    bytes.byteLength >= 8
    && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
    && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a
  ) return 'image/png'
  if (bytes.byteLength >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg'
  }
  if (bytes.byteLength >= 12 && matchAscii(bytes, 0, 'RIFF') && matchAscii(bytes, 8, 'WEBP')) {
    return 'image/webp'
  }
  if (bytes.byteLength >= 12 && matchAscii(bytes, 0, 'RIFF') && matchAscii(bytes, 8, 'WAVE')) {
    return 'audio/wav'
  }
  if (bytes.byteLength >= 3 && matchAscii(bytes, 0, 'ID3')) {
    return 'audio/mpeg'
  }
  if (bytes.byteLength >= 2 && bytes[0] === 0xff && ((bytes[1] ?? 0) & 0xe0) === 0xe0) {
    return 'audio/mpeg'
  }
  return undefined
}

/**
 * Read and validate a user-selected File against the 4 MiB, 12-byte minimum header, and magic-byte rules.
 * @param file - User-selected image or audio file.
 * @returns Validation outcome with normalized MIME type and bytes, or failure reason.
 */
export async function validateMediaFile(file: File): Promise<MediaValidation> {
  if (file.size <= 0 || file.size > MAX_MEDIA_BYTES) {
    return { ok: false, reason: 'size' }
  }
  const buffer = await file.arrayBuffer()
  const bytes = new Uint8Array(buffer)
  if (bytes.byteLength <= 0 || bytes.byteLength > MAX_MEDIA_BYTES) {
    return { ok: false, reason: 'size' }
  }
  if (bytes.byteLength < 12) {
    return { ok: false, reason: 'type' }
  }
  const mime = sniffMediaMime(bytes)
  if (mime === undefined) {
    return { ok: false, reason: 'type' }
  }
  return { ok: true, mime, bytes, name: file.name || 'attachment' }
}

/**
 * Encode raw bytes into standard base64 without overflowing the JS call stack on 4 MiB uploads.
 * @param bytes - Binary payload to encode.
 * @returns Standard base64 representation.
 */
export function bytesToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000
  const parts: string[] = []
  for (let offset = 0; offset < bytes.byteLength; offset += chunkSize) {
    const slice = bytes.subarray(offset, Math.min(offset + chunkSize, bytes.byteLength))
    parts.push(String.fromCharCode(...slice))
  }
  return btoa(parts.join(''))
}

/**
 * Determine whether a MIME type should render in an image or audio element.
 * @param mime - Attachment MIME type.
 * @returns `'audio'` for audio MIME types, otherwise `'image'`.
 */
export function mediaKind(mime: string): 'image' | 'audio' {
  return mime.startsWith('audio/') ? 'audio' : 'image'
}

/** Tracks created Blob URLs and revokes them on replacement, deletion, or disposal. */
export class BlobUrlRegistry {
  private readonly urls = new Map<number, string>()

  /**
   * Create and track a Blob URL for an attachment, revoking any previous URL for the same ID.
   * @param id - Attachment identifier.
   * @param bytes - Attachment bytes returned by the API.
   * @param mime - Attachment MIME type.
   * @returns Newly created object URL.
   */
  create(id: number, bytes: Uint8Array, mime: string): string {
    this.revoke(id)
    const copy = new Uint8Array(bytes.byteLength)
    copy.set(bytes)
    const blob = new Blob([copy], { type: mime })
    const url = URL.createObjectURL(blob)
    this.urls.set(id, url)
    return url
  }

  /**
   * Revoke and forget the Blob URL associated with an attachment ID.
   * @param id - Attachment identifier.
   */
  revoke(id: number): void {
    const existing = this.urls.get(id)
    if (existing !== undefined) {
      URL.revokeObjectURL(existing)
      this.urls.delete(id)
    }
  }

  /** Revoke every tracked Blob URL and clear the registry. */
  revokeAll(): void {
    for (const url of this.urls.values()) URL.revokeObjectURL(url)
    this.urls.clear()
  }
}
