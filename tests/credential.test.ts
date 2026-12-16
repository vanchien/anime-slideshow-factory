import { afterEach, describe, expect, it } from 'vitest'
import { createMemorySecretStore } from '../src/main/secrets'
import { createWindowsCredentialStore } from '../src/main/wincred'

const TARGET = 'AnimeSlideshowFactory/phase2-unit'
const VALUE = 'phase2-unit-secret-value'

describe('windows credential manager', () => {
  const legacy = createMemorySecretStore()
  const store = createWindowsCredentialStore(legacy, TARGET)

  afterEach(() => {
    store.clear('openai')
  })

  it('writes, masks through the store API, and deletes a test credential', () => {
    store.set('openai', VALUE)
    expect(store.location()).toBe('credential-manager')
    expect(store.has('openai')).toBe(true)
    expect(store.read('openai')).toBe(VALUE)
    expect(legacy.has('openai')).toBe(false)
    store.clear('openai')
    expect(store.has('openai')).toBe(false)
    expect(store.read('openai')).toBe(null)
  })
})
