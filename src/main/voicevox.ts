import type { VoiceQuery, VoiceSpeaker, VoiceStyle } from '../shared/subtitles'

export interface VoicevoxSpeakerDetailed extends VoiceSpeaker {
  speakerUuid: string
}

export interface VoicevoxClient {
  version(): Promise<{ ok: true; version: string } | { ok: false; message: string }>
  speakers(): Promise<{ ok: true; speakers: VoiceSpeaker[] } | { ok: false; message: string }>
  speakersDetailed(): Promise<{ ok: true; speakers: VoicevoxSpeakerDetailed[] } | { ok: false; message: string }>
  synthesize(input: {
    speaker: number
    text: string
    speedScale?: number
    pitchScale?: number
    intonationScale?: number
    volumeScale?: number
    pauseSec?: number
  }): Promise<{ ok: true; wav: Uint8Array; query: VoiceQuery } | { ok: false; message: string }>
}

export function createVoicevoxClient(readUrl: () => string): VoicevoxClient {
  const origin = () => loopbackOrigin(readUrl())

  return {
    async version() {
      const base = origin()
      if (!base) return { ok: false, message: 'URL VOICEVOX không hợp lệ.' }
      const response = await request(new URL('/version', base), { method: 'GET' }, 3000)
      if (!response.ok) return response
      const version = response.body.replaceAll('"', '').trim()
      if (!/^[0-9][0-9A-Za-z.+-]{0,40}$/.test(version)) {
        return { ok: false, message: 'VOICEVOX không trả số phiên bản.' }
      }
      return { ok: true, version }
    },
    async speakers() {
      const detailed = await this.speakersDetailed()
      if (!detailed.ok) return detailed
      return {
        ok: true,
        speakers: detailed.speakers.map((speaker) => ({
          name: speaker.name,
          styles: speaker.styles,
          speakerUuid: speaker.speakerUuid,
        })),
      }
    },
    async speakersDetailed() {
      const base = origin()
      if (!base) return { ok: false, message: 'URL VOICEVOX không hợp lệ.' }
      const response = await request(new URL('/speakers', base), { method: 'GET' }, 8000)
      if (!response.ok) return response
      try {
        return { ok: true, speakers: parseSpeakersDetailed(JSON.parse(response.body)) }
      } catch {
        return { ok: false, message: 'VOICEVOX không trả danh sách speaker.' }
      }
    },
    async synthesize(input) {
      const { speaker, text } = input
      const base = origin()
      if (!base) return { ok: false, message: 'URL VOICEVOX không hợp lệ.' }
      const queryUrl = new URL('/audio_query', base)
      queryUrl.searchParams.set('speaker', String(speaker))
      queryUrl.searchParams.set('text', text)
      const queryResponse = await request(queryUrl, { method: 'POST' }, 20000)
      if (!queryResponse.ok) return queryResponse
      let query: VoiceQuery
      try {
        query = JSON.parse(queryResponse.body) as VoiceQuery
      } catch {
        return { ok: false, message: 'VOICEVOX không trả audio query.' }
      }
      if (typeof input.speedScale === 'number') query.speedScale = input.speedScale
      if (typeof input.pitchScale === 'number') query.pitchScale = input.pitchScale
      if (typeof input.intonationScale === 'number') query.intonationScale = input.intonationScale
      if (typeof input.volumeScale === 'number') query.volumeScale = input.volumeScale
      if (typeof input.pauseSec === 'number') query.postPhonemeLength = input.pauseSec
      const synthUrl = new URL('/synthesis', base)
      synthUrl.searchParams.set('speaker', String(speaker))
      const wav = await requestBytes(
        synthUrl,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(query),
        },
        60000,
      )
      if (!wav.ok) return wav
      return { ok: true, wav: wav.bytes, query }
    },
  }
}

function parseSpeakersDetailed(value: unknown): VoicevoxSpeakerDetailed[] {
  if (!Array.isArray(value)) throw new Error('speakers')
  const speakers: VoicevoxSpeakerDetailed[] = []
  for (const item of value) {
    if (!item || typeof item !== 'object') continue
    const record = item as { name?: unknown; styles?: unknown; speaker_uuid?: unknown }
    if (typeof record.name !== 'string' || !Array.isArray(record.styles)) continue
    if (typeof record.speaker_uuid !== 'string' || record.speaker_uuid.length < 8) continue
    const styles: VoiceStyle[] = []
    for (const style of record.styles) {
      if (!style || typeof style !== 'object') continue
      const row = style as { name?: unknown; id?: unknown }
      if (typeof row.name !== 'string' || !Number.isInteger(row.id)) continue
      styles.push({ name: row.name.slice(0, 80), id: row.id as number })
    }
    if (styles.length === 0) continue
    speakers.push({
      name: record.name.slice(0, 80),
      styles,
      speakerUuid: record.speaker_uuid,
    })
  }
  return speakers
}

function loopbackOrigin(raw: string): string | null {
  try {
    const url = new URL(raw)
    const host = url.hostname
    const local = host === '127.0.0.1' || host === 'localhost'
    if (url.protocol !== 'http:' || !local || !url.port || url.username || url.password) return null
    return url.origin
  } catch {
    return null
  }
}

async function request(
  url: URL,
  init: RequestInit,
  timeoutMs: number,
): Promise<{ ok: true; body: string } | { ok: false; message: string }> {
  try {
    const response = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) })
    if (!response.ok) return { ok: false, message: `VOICEVOX trả HTTP ${response.status}.` }
    return { ok: true, body: await response.text() }
  } catch {
    return { ok: false, message: 'Không kết nối được VOICEVOX.' }
  }
}

async function requestBytes(
  url: URL,
  init: RequestInit,
  timeoutMs: number,
): Promise<{ ok: true; bytes: Uint8Array } | { ok: false; message: string }> {
  try {
    const response = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) })
    if (!response.ok) return { ok: false, message: `VOICEVOX trả HTTP ${response.status}.` }
    return { ok: true, bytes: new Uint8Array(await response.arrayBuffer()) }
  } catch {
    return { ok: false, message: 'Không kết nối được VOICEVOX.' }
  }
}
