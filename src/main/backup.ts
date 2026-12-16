import { randomBytes } from 'node:crypto'
import { readdirSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import type { AppDatabase } from './db'

const KEEP = 8

export async function writeDatabaseBackup(db: AppDatabase, backupDir: string): Promise<{ file: string }> {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const file = join(backupDir, `asf-${stamp}-${randomBytes(3).toString('hex')}.sqlite`)
  await db.backup(file)
  const names = readdirSync(backupDir)
    .filter((name) => name.startsWith('asf-') && name.endsWith('.sqlite'))
    .sort()
  while (names.length > KEEP) {
    const oldest = names.shift()
    if (oldest) unlinkSync(join(backupDir, oldest))
  }
  return { file }
}
