/**
 * Live VOICEVOX bootstrap (downloads ~2GB official Windows CPU zip when needed).
 * Usage: npx tsx scripts/run-voice-bootstrap.mts
 */
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createAppContext } from '../src/main/context'
import { createMemorySecretStore } from '../src/main/secrets'

const dataDir = process.env.ASF_BOOTSTRAP_DIR || mkdtempSync(join(tmpdir(), 'asf-live-boot-'))
console.log('dataDir', dataDir)

const ctx = await createAppContext({
  databasePath: join(dataDir, 'asf.sqlite'),
  logFilePath: join(dataDir, 'logs', 'app.log'),
  dataDir,
  secretStore: createMemorySecretStore(),
  probe: {
    run: async () => ({ ok: true, output: 'ok' }),
    httpGet: async () => ({ ok: false, output: 'offline' }),
  },
  locateTool: async () => null,
  detectTools: false,
  autoStartJobs: false,
  voiceAllowPackageInstall: true,
  voiceFemaleCatalogPath: join(process.cwd(), 'config', 'voicevox_female_speakers.json'),
})

const timer = setInterval(() => {
  const status = ctx.voiceBootstrap.status()
  console.log(`[${status.stage}] ${status.progress}% ${status.detail}`)
}, 2000)

try {
  const result = await ctx.voiceBootstrap.run(false)
  clearInterval(timer)
  console.log(JSON.stringify(result, null, 2))
  if (!result.ok) process.exitCode = 1
} finally {
  clearInterval(timer)
  ctx.dispose()
}
