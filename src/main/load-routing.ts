import { readFileSync } from 'node:fs'
import { DEFAULT_IMAGE_ROUTING, parseImageRouting, type ImageRoutingConfig } from '../shared/image-routing'

export function loadImageRouting(filePath: string | null): ImageRoutingConfig {
  if (!filePath) return DEFAULT_IMAGE_ROUTING
  try {
    const parsed = parseImageRouting(JSON.parse(readFileSync(filePath, 'utf8')))
    return parsed ?? DEFAULT_IMAGE_ROUTING
  } catch {
    return DEFAULT_IMAGE_ROUTING
  }
}
