/** No provider auto-selection: a cloud default must never receive an archive recording. */
interface Provider {
  id: string
  location: string
}
interface Spec { provider: { info: Provider } }
interface Speech {
  snapshot(): { providers: (Provider & { preparation: { phase: string } })[] }
  resolve(request: { providerId: string; language: string; audio: Uint8Array }): Spec
  transcribe(spec: Spec, signal: AbortSignal): Promise<{ text: string }>
}

const providerId = 'sensevoice-local'
function isSpeech(value: unknown): value is Speech {
  return typeof value === 'object' && value !== null && 'snapshot' in value && typeof value.snapshot === 'function'
    && 'resolve' in value && typeof value.resolve === 'function' && 'transcribe' in value && typeof value.transcribe === 'function'
}

/**
 * Resolve a prepared local provider without installing any model.
 * @param service - Optional speech registry provided by the active profile.
 * @returns The registry only when the local provider is ready.
 */
export function localSpeech(service: unknown): Speech | undefined {
  if (!isSpeech(service)) return undefined
  const ready = service.snapshot().providers.some(p => p.id === providerId && p.location === 'host-local'
    && ['ready', 'standby'].includes(p.preparation.phase))
  return ready ? service : undefined
}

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

/**
 * Convert up to two minutes of 16-bit mono or stereo PCM.
 * @param bytes - RIFF/WAVE file.
 * @returns Canonical mono PCM16 WAV at 16 kHz for SenseVoice.
 */
export function canonicalWave(bytes: Uint8Array): Uint8Array {
  if (detectMedia(bytes) !== 'audio/wav') throw /* plain-error: archive bad-request signal, mapped to gateway/bad-request by the controller */ new RangeError('Use a PCM WAV recording')
  const data = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let rate = 0
  let channels = 0
  let pcm: Buffer | undefined
  for (let pos = 12; pos + 8 <= data.length;) {
    const tag = data.toString('latin1', pos, pos + 4)
    const size = data.readUInt32LE(pos + 4)
    pos += 8
    if (pos + size > data.length) throw /* plain-error: archive bad-request signal, mapped to gateway/bad-request by the controller */ new RangeError('Truncated WAV')
    if (tag === 'fmt ' && size >= 16 && data.readUInt16LE(pos) === 1 && data.readUInt16LE(pos + 14) === 16) {
      channels = data.readUInt16LE(pos + 2)
      rate = data.readUInt32LE(pos + 4)
    }
    if (tag === 'data') pcm = data.subarray(pos, pos + size)
    pos += size + (size % 2)
  }
  if (!pcm || rate < 8000 || rate > 96000 || ![1, 2].includes(channels) || pcm.length % (2 * channels)) throw /* plain-error: archive bad-request signal, mapped to gateway/bad-request by the controller */ new RangeError('Invalid PCM16')
  const frames = pcm.length / (2 * channels)
  const count = Math.floor(frames * 16000 / rate)
  if (!count || frames > rate * 120) throw /* plain-error: archive bad-request signal, mapped to gateway/bad-request by the controller */ new RangeError('Unsupported recording duration')
  const wav = Buffer.alloc(44 + count * 2)
  wav.write('RIFF', 0); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8)
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22)
  wav.writeUInt32LE(16000, 24); wav.writeUInt32LE(32000, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34)
  wav.write('data', 36); wav.writeUInt32LE(count * 2, 40)
  const samples = pcm
  const sample = (index: number): number => {
    const offset = index * channels * 2
    const left = samples.readInt16LE(offset)
    if (channels === 1) return left
    return (left + samples.readInt16LE(offset + 2)) / 2
  }
  for (let i = 0; i < count; i++) {
    const at = i * rate / 16000
    const index = Math.floor(at)
    const value = sample(index) + (at - index) * (sample(Math.min(frames - 1, index + 1)) - sample(index))
    wav.writeInt16LE(Math.round(value), 44 + i * 2)
  }
  return new Uint8Array(wav)
}

/**
 * Recheck the selected provider immediately before sending bytes.
 * @param speech - Local-capable speech registry.
 * @param bytes - Archived WAV recording.
 * @param signal - Combined request and plugin lifetime.
 * @returns Recognized text if it fits the archive's transcript limit.
 */
export async function transcribeLocal(speech: Speech, bytes: Uint8Array, signal: AbortSignal): Promise<string> {
  signal.throwIfAborted()
  const spec = speech.resolve({ audio: canonicalWave(bytes), providerId, language: 'auto' })
  if (spec.provider.info.location !== 'host-local' || spec.provider.info.id !== providerId) throw /* plain-error: load-time provider validation fails loud without a machine code */ new Error('Local provider required')
  const result = await speech.transcribe(spec, signal)
  signal.throwIfAborted()
  if (!result.text.trim() || result.text.length > 65536) throw /* plain-error: archive bad-request signal, mapped to gateway/bad-request by the controller */ new RangeError('No usable transcript')
  return result.text
}
