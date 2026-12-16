import { classifyOpenAiResponse, readOpenAiError } from '../shared/provider-rules'
import { redactText } from '../shared/redact'
import type { ImageRoutingConfig } from '../shared/image-routing'
import type { MuseBrowserPort } from './muse-port'

export interface GeneratedImage {
  model: string
  actualCost: number
  bytes?: Uint8Array
  url?: string
}

export interface ImageGenerator {
  readonly id: 'openai' | 'muse'
  supportsImageGeneration(): boolean
  generate(input: {
    prompt: string
    model: string
    quality: 'high' | 'medium' | 'low'
    apiKey: string | null
    size: string
    estimatedCost: number
  }): Promise<{ ok: true; image: GeneratedImage } | { ok: false; code: string; message: string }>
}

const OPENAI_IMAGES_PATH = '/v1/images/generations'
const OPENAI_IMAGES_URL = `https://api.openai.com${OPENAI_IMAGES_PATH}`

export function createOpenAiImageGenerator(config: ImageRoutingConfig): ImageGenerator {
  return {
    id: 'openai',
    supportsImageGeneration: () => true,
    async generate(input) {
      if (!input.apiKey) {
        return { ok: false, code: 'missing_key', message: 'Chưa có API key OpenAI.' }
      }
      const model = input.model || 'gpt-image-1'
      const size = input.size || config.openai.size || '1024x1024'
      const quality = input.quality || 'high'
      try {
        const response = await fetch(OPENAI_IMAGES_URL, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${input.apiKey}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            model,
            prompt: input.prompt,
            n: 1,
            size,
            quality,
            output_format: 'png',
          }),
          signal: AbortSignal.timeout(120_000),
        })
        const body = await response.text()
        if (response.status !== 200) {
          const classified = classifyOpenAiResponse(response.status, body)
          const fields = readOpenAiError(body)
          const detail = fields.message ? ` ${redactText(fields.message).slice(0, 180)}` : ''
          return {
            ok: false,
            code: classified.code,
            message: `Image API ${OPENAI_IMAGES_PATH} model=${model} HTTP ${response.status}: ${classified.message}${detail}`.slice(
              0,
              400,
            ),
          }
        }
        let parsed: {
          data?: Array<{ b64_json?: string; url?: string }>
          output?: Array<{ b64_json?: string; url?: string }>
        }
        try {
          parsed = JSON.parse(body) as typeof parsed
        } catch {
          return {
            ok: false,
            code: 'invalid_image',
            message: `Image API ${OPENAI_IMAGES_PATH} trả JSON không hợp lệ (HTTP 200).`,
          }
        }
        const first = parsed.data?.[0] ?? parsed.output?.[0]
        if (!first?.b64_json && !first?.url) {
          return {
            ok: false,
            code: 'invalid_image',
            message: `Image API ${OPENAI_IMAGES_PATH} model=${model} không trả b64_json/url.`,
          }
        }
        return {
          ok: true,
          image: {
            model,
            actualCost: input.estimatedCost,
            bytes: first.b64_json ? Buffer.from(first.b64_json, 'base64') : undefined,
            url: first.url,
          },
        }
      } catch (error) {
        const raw = error instanceof Error ? error.message : 'network'
        const classified = classifyOpenAiResponse(0, raw)
        return {
          ok: false,
          code: classified.code,
          message: `Image API ${OPENAI_IMAGES_PATH} model=${model}: ${classified.message}`,
        }
      }
    },
  }
}

export function createMuseImageGenerator(muse?: MuseBrowserPort): ImageGenerator {
  return {
    id: 'muse',
    supportsImageGeneration: () => Boolean(muse),
    async generate(input) {
      if (!muse) {
        return {
          ok: false,
          code: 'unsupported',
          message: 'Muse browser chưa được nối để tạo ảnh.',
        }
      }
      const generated = await muse.generateImage(input.prompt)
      if (!generated.ok) {
        return { ok: false, code: generated.code, message: generated.message }
      }
      return {
        ok: true,
        image: {
          model: 'muse-browser',
          actualCost: input.estimatedCost,
          bytes: generated.bytes,
        },
      }
    },
  }
}
