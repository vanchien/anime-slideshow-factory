export type SecretLocation = 'credential-manager' | 'dpapi' | 'memory'
export type SecretName = 'openai' | 'elevenlabs'

export interface SecretStore {
  set(name: SecretName, value: string): void
  has(name: SecretName): boolean
  clear(name: SecretName): void
  read(name: SecretName): string | null
  location(): SecretLocation
}

export function createMemorySecretStore(): SecretStore {
  const values = new Map<string, string>()
  return {
    set(name, value) {
      values.set(name, value)
    },
    has(name) {
      return values.has(name)
    },
    clear(name) {
      values.delete(name)
    },
    read(name) {
      return values.get(name) ?? null
    },
    location() {
      return 'memory'
    },
  }
}
