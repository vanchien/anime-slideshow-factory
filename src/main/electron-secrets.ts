import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { safeStorage } from 'electron'
import type { SecretStore } from './secrets'

export function createElectronSecretStore(directory: string): SecretStore {
  const fileOf = (name: string) => join(directory, `${name}.bin`)
  return {
    set(name, value) {
      if (!safeStorage.isEncryptionAvailable()) {
        throw new Error('Mã hóa của hệ điều hành không sẵn sàng.')
      }
      mkdirSync(directory, { recursive: true })
      writeFileSync(fileOf(name), safeStorage.encryptString(value))
    },
    has(name) {
      return existsSync(fileOf(name))
    },
    clear(name) {
      rmSync(fileOf(name), { force: true })
    },
    read(name) {
      const file = fileOf(name)
      if (!existsSync(file) || !safeStorage.isEncryptionAvailable()) return null
      return safeStorage.decryptString(readFileSync(file))
    },
    location() {
      return 'dpapi'
    },
  }
}
