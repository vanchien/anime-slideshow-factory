export type GptSovitsLang = 'ja' | 'en' | 'zh' | 'yue' | 'ko' | 'auto'

export interface GptSovitsTtsRequest {
  text: string
  text_lang: GptSovitsLang
  ref_audio_path: string
  prompt_text: string
  /** Language of the reference clip transcript (can differ from Japanese script). */
  prompt_lang: GptSovitsLang
  top_k: number
  top_p: number
  temperature: number
  speed_factor: number
  fragment_interval: number
  text_split_method: 'cut0' | 'cut1' | 'cut3' | 'cut5'
  media_type: 'wav'
  streaming_mode: false
  seed?: number
  aux_ref_audio_paths?: string[]
  repetition_penalty?: number
  sample_steps?: number
  super_sampling?: boolean
  parallel_infer?: boolean
  batch_size?: number
}

export interface GptSovitsClient {
  health(url: string): Promise<{ ok: true } | { ok: false; message: string }>
  /** Force engine to reload reference features (path-based prompt cache). */
  setReferAudio(url: string, refAudioPath: string): Promise<{ ok: true } | { ok: false; message: string }>
  setGptWeights(url: string, weightsPath: string): Promise<{ ok: true } | { ok: false; message: string }>
  setSovitsWeights(url: string, weightsPath: string): Promise<{ ok: true } | { ok: false; message: string }>
  synthesize(url: string, body: GptSovitsTtsRequest): Promise<{ ok: true; wav: Buffer } | { ok: false; message: string }>
}

export function humanizeGptSovitsError(raw: string): string {
  const text = raw.trim()
  if (!text) return ''
  let exception = text
  try {
    const parsed = JSON.parse(text) as { message?: string; Exception?: string; detail?: string }
    exception = parsed.Exception || parsed.message || parsed.detail || text
  } catch {
    exception = text
  }
  if (/3-10 second|outside the 3-10/i.test(exception)) {
    return 'File mẫu phải dài 3–10 giây (GPT-SoVITS). Hãy Clone lại — app sẽ tự cắt còn tối đa 8 giây — hoặc chọn file khác.'
  }
  if (/fast-langdetect|fast_langdetect|Cache directory not found/i.test(exception)) {
    return 'Thiếu thư mục model fast_langdetect. Chạy lại start_voice.bat (đã tự tạo cache) rồi Preview lại.'
  }
  if (/ref.?audio|reference audio/i.test(exception) && /not found|missing|exist/i.test(exception)) {
    return 'Không tìm thấy file giọng mẫu. Hãy chọn lại MP3/WAV và Clone.'
  }
  if (/charmap|codec can't encode|codec cannot encode/i.test(exception)) {
    return 'Lỗi encoding Windows khi đọc chữ (Nhật/Hàn/Trung/Anh). Đóng start_voice.bat, mở lại (đã bật UTF-8), rồi Nghe thử lại.'
  }
  if (/No module named ['"]?wordsegment['"]?/i.test(exception)) {
    return 'Thiếu gói wordsegment (cần để đọc chữ Anh). Cài vào venv GPT-SoVITS rồi tạo audio lại.'
  }
  return exception
}

export function createGptSovitsClient(fetchImpl: typeof fetch = fetch): GptSovitsClient {
  let lastReferPath = ''
  return {
    async health(url) {
      try {
        const response = await fetchImpl(new URL('/', url).toString(), {
          method: 'GET',
          signal: AbortSignal.timeout(4000),
        })
        if (response.ok || response.status === 404) return { ok: true }
        // Some builds expose /control or only /tts — treat any response as alive.
        return { ok: true }
      } catch (error) {
        return {
          ok: false,
          message: error instanceof Error ? error.message : 'Không kết nối được GPT-SoVITS API.',
        }
      }
    },
    async setReferAudio(url, refAudioPath) {
      try {
        const endpoint = new URL('/set_refer_audio', url)
        endpoint.searchParams.set('refer_audio_path', refAudioPath)
        const response = await fetchImpl(endpoint.toString(), { method: 'GET' })
        if (!response.ok) {
          const detail = await response.text().catch(() => '')
          return {
            ok: false,
            message: humanizeGptSovitsError(detail) || `set_refer_audio lỗi HTTP ${response.status}.`,
          }
        }
        return { ok: true }
      } catch (error) {
        return {
          ok: false,
          message: error instanceof Error ? error.message : 'Không gọi được set_refer_audio.',
        }
      }
    },
    async setGptWeights(url, weightsPath) {
      try {
        const endpoint = new URL('/set_gpt_weights', url)
        endpoint.searchParams.set('weights_path', weightsPath)
        const response = await fetchImpl(endpoint.toString(), { method: 'GET' })
        if (!response.ok) {
          const detail = await response.text().catch(() => '')
          return { ok: false, message: humanizeGptSovitsError(detail) || `set_gpt_weights HTTP ${response.status}.` }
        }
        return { ok: true }
      } catch (error) {
        return { ok: false, message: error instanceof Error ? error.message : 'Không đổi GPT weights.' }
      }
    },
    async setSovitsWeights(url, weightsPath) {
      try {
        const endpoint = new URL('/set_sovits_weights', url)
        endpoint.searchParams.set('weights_path', weightsPath)
        const response = await fetchImpl(endpoint.toString(), { method: 'GET' })
        if (!response.ok) {
          const detail = await response.text().catch(() => '')
          return { ok: false, message: humanizeGptSovitsError(detail) || `set_sovits_weights HTTP ${response.status}.` }
        }
        return { ok: true }
      } catch (error) {
        return { ok: false, message: error instanceof Error ? error.message : 'Không đổi SoVITS weights.' }
      }
    },
    async synthesize(url, body) {
      try {
        if (body.ref_audio_path !== lastReferPath) {
          const refer = await this.setReferAudio(url, body.ref_audio_path)
          if (refer.ok) lastReferPath = body.ref_audio_path
        }
        const endpoint = new URL('/tts', url).toString()
        const response = await fetchImpl(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'audio/wav, application/json, */*' },
          body: JSON.stringify(body),
        })
        if (!response.ok) {
          const detail = await response.text().catch(() => '')
          return {
            ok: false,
            message: humanizeGptSovitsError(detail) || `GPT-SoVITS TTS lỗi HTTP ${response.status}.`,
          }
        }
        const contentType = response.headers.get('content-type') || ''
        const bytes = Buffer.from(await response.arrayBuffer())
        if (contentType.includes('application/json')) {
          return {
            ok: false,
            message: humanizeGptSovitsError(bytes.toString('utf8')) || 'GPT-SoVITS trả JSON lỗi.',
          }
        }
        if (bytes.byteLength < 44) return { ok: false, message: 'GPT-SoVITS không trả WAV hợp lệ.' }
        return { ok: true, wav: bytes }
      } catch (error) {
        return {
          ok: false,
          message: error instanceof Error ? error.message : 'Không gọi được GPT-SoVITS /tts.',
        }
      }
    },
  }
}
