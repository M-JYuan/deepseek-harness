/** Media type detection for attachments the archive accepts. */
/**
 * Allow only raster images or audio, never active documents or file paths.
 * @param bytes - Browser-selected attachment.
 * @returns Media type from its signature, or undefined for an unsupported upload.
 */
export function detectMedia(bytes: Uint8Array): string | undefined {
  if (bytes.byteLength > 4 * 1024 * 1024 || bytes.byteLength < 12) return undefined
  const data = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const signature = data.toString('latin1', 0, 4)
  const format = data.toString('latin1', 8, 12)
  if (data.toString('hex', 0, 8) === '89504e470d0a1a0a') return 'image/png'
  if (data.toString('hex', 0, 3) === 'ffd8ff') return 'image/jpeg'
  if (signature === 'RIFF' && format === 'WEBP') return 'image/webp'
  if (signature === 'RIFF' && format === 'WAVE') return 'audio/wav'
  if (signature.startsWith('ID3') || (data.readUInt16BE(0) & 0xffe0) === 0xffe0) return 'audio/mpeg'
  return undefined
}
