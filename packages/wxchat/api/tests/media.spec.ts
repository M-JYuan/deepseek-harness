import { expect, it, vi } from 'vitest'
import { canonicalWave, detectMedia, localSpeech, transcribeLocal } from '../src/media.ts'

function wave(): Buffer {
  const data = Buffer.alloc(44 + 48000)
  data.write('RIFF'); data.writeUInt32LE(data.length - 8, 4); data.write('WAVEfmt ', 8)
  data.writeUInt32LE(16, 16); data.writeUInt16LE(1, 20); data.writeUInt16LE(1, 22)
  data.writeUInt32LE(24000, 24); data.writeUInt32LE(48000, 28); data.writeUInt16LE(2, 32)
  data.writeUInt16LE(16, 34); data.write('data', 36); data.writeUInt32LE(48000, 40)
  return data
}

it('handles only bounded image/audio data and normalizes PCM WAV to 16 kHz', () => {
  const recording = wave()
  expect(detectMedia(Buffer.from('<svg onload=""/>'))).toBeUndefined()
  expect(detectMedia(Buffer.alloc(4194305))).toBeUndefined()
  expect(detectMedia(recording)).toBe('audio/wav')
  const normalized = Buffer.from(canonicalWave(recording))
  expect(normalized.readUInt32LE(24)).toBe(16000)
  expect(normalized).toHaveLength(32044)
  expect(() => canonicalWave(recording.subarray(0, 2048))).toThrow()
})

it('does not use a cloud fallback and rechecks provider identity before transcription', async () => {
  const provider = { id: 'sensevoice-local', location: 'host-local', preparation: { phase: 'ready' } }
  const speech = {
    snapshot: () => ({ providers: [provider] }),
    resolve: vi.fn(() => ({ provider: { info: { ...provider, location: 'cloud' } } })),
    transcribe: vi.fn(async () => ({ text: 'synthetic' })),
  }
  const signal = new AbortController().signal
  expect(localSpeech(undefined)).toBeUndefined()
  expect(localSpeech(speech)).toBe(speech)
  await expect(transcribeLocal(speech, wave(), signal)).rejects.toThrow('Local provider required')
  expect(speech.transcribe).not.toHaveBeenCalled()
  speech.resolve.mockReturnValue({ provider: { info: provider } })
  await expect(transcribeLocal(speech, wave(), signal)).resolves.toBe('synthetic')
  expect(speech.resolve).toHaveBeenCalledWith(expect.objectContaining({ providerId: 'sensevoice-local' }))
  provider.location = 'cloud'
  expect(localSpeech(speech)).toBeUndefined()
})
