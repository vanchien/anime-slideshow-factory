export interface OpenAiHttp {
  request(path: string, apiKey: string): Promise<{ status: number; body: string }>
}

function allowedPath(path: string): boolean {
  return path === '/v1/models' || /^\/v1\/models\/[A-Za-z0-9._%+-]+$/.test(path)
}

export function createOpenAiHttp(): OpenAiHttp {
  return {
    async request(path, apiKey) {
      if (!allowedPath(path)) {
        return { status: 0, body: 'blocked-path' }
      }
      const url = new URL(path, 'https://api.openai.com')
      if (url.origin !== 'https://api.openai.com') {
        return { status: 0, body: 'blocked-host' }
      }
      try {
        const response = await fetch(url, {
          headers: { Authorization: `Bearer ${apiKey}` },
          signal: AbortSignal.timeout(20000),
        })
        const body = await response.text()
        return { status: response.status, body: body.slice(0, 4000) }
      } catch (error) {
        const message = error instanceof Error ? error.message : 'network'
        return { status: 0, body: message }
      }
    },
  }
}
