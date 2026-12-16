import { classifyOpenAiResponse, type OpenAiCheck } from '../shared/provider-rules'
import type { OpenAiHttp } from './openai-http'

export async function checkOpenAiConnection(http: OpenAiHttp, apiKey: string): Promise<OpenAiCheck> {
  const path = '/v1/models'
  const response = await http.request(path, apiKey)
  const classified = classifyOpenAiResponse(response.status, response.body)
  return {
    code: classified.code,
    message: classified.code === 'ok' ? 'Kết nối OpenAI thành công. Chưa gọi API tạo ảnh.' : classified.message,
    path,
    generationRequested: false,
    imageSaved: false,
    imagePath: null,
    imageBytes: null,
  }
}

export async function checkOpenAiImageModel(
  http: OpenAiHttp,
  apiKey: string,
  model: string,
  quality: string,
): Promise<OpenAiCheck> {
  const path = `/v1/models/${encodeURIComponent(model)}`
  const response = await http.request(path, apiKey)
  const classified = classifyOpenAiResponse(response.status, response.body)
  return {
    code: classified.code,
    message:
      classified.code === 'ok'
        ? `Model ${model} truy cập được. Chất lượng đã chọn: ${quality}. Lệnh tạo ảnh chưa được gửi — dùng Test OpenAI image generation để tạo ảnh thật.`
        : classified.message,
    path,
    generationRequested: false,
    imageSaved: false,
    imagePath: null,
    imageBytes: null,
  }
}
