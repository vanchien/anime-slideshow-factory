const SECRET_KEYS = new Set([
  'apikey',
  'authorization',
  'bearer',
  'key',
  'secret',
  'token',
  'password',
])

export function redactText(value: string): string {
  return value
    .replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g, '[redacted]')
    .replace(
      /(api[_-]?key|authorization|bearer|token|secret|password)\s*[:=]\s*\S+/gi,
      '$1=[redacted]',
    )
}

export function redactValue(value: unknown): unknown {
  if (typeof value === 'string') return redactText(value)
  if (Array.isArray(value)) return value.map((item) => redactValue(item))
  if (value && typeof value === 'object') {
    const output: Record<string, unknown> = {}
    for (const [key, entry] of Object.entries(value)) {
      output[key] = SECRET_KEYS.has(key.toLowerCase().replace(/[-_]/g, ''))
        ? '[redacted]'
        : redactValue(entry)
    }
    return output
  }
  return value
}
