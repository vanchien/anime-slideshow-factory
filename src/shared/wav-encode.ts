/** Encode mono PCM16 samples as a RIFF/WAVE byte array (no Node Buffer). */
export function encodeWav(sampleRate: number, samples: Int16Array): Uint8Array {
  const data = new Uint8Array(samples.length * 2)
  const view = new DataView(data.buffer)
  for (let index = 0; index < samples.length; index += 1) view.setInt16(index * 2, samples[index] ?? 0, true)

  const header = new Uint8Array(44)
  const headerView = new DataView(header.buffer)
  writeAscii(header, 0, 'RIFF')
  headerView.setUint32(4, 36 + data.length, true)
  writeAscii(header, 8, 'WAVE')
  writeAscii(header, 12, 'fmt ')
  headerView.setUint32(16, 16, true)
  headerView.setUint16(20, 1, true)
  headerView.setUint16(22, 1, true)
  headerView.setUint32(24, sampleRate, true)
  headerView.setUint32(28, sampleRate * 2, true)
  headerView.setUint16(32, 2, true)
  headerView.setUint16(34, 16, true)
  writeAscii(header, 36, 'data')
  headerView.setUint32(40, data.length, true)

  const out = new Uint8Array(header.length + data.length)
  out.set(header, 0)
  out.set(data, header.length)
  return out
}

function writeAscii(target: Uint8Array, offset: number, text: string) {
  for (let index = 0; index < text.length; index += 1) target[offset + index] = text.charCodeAt(index)
}
