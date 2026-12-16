import { copyFileSync, mkdirSync, mkdtempSync, writeFileSync, existsSync, readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createAppContext, type AppContext } from '../src/main/context'
import { toneWav } from '../src/main/demo-media'
import { createMemorySecretStore } from '../src/main/secrets'
import type { VoicevoxClient } from '../src/main/voicevox'

const open: AppContext[] = []

afterEach(() => {
  while (open.length > 0) open.pop()?.dispose()
  vi.unstubAllGlobals()
})

function voicevox(withSora = false): VoicevoxClient {
  const speakers = withSora
    ? [
        {
          name: '九州そら',
          speakerUuid: '481fb609-6446-4870-9f46-90c4dd623403',
          styles: [{ name: 'ノーマル', id: 16 }],
        },
      ]
    : []
  return {
    version: async () => ({ ok: true, version: '0.26.2-test' }),
    speakers: async () => ({ ok: true, speakers }),
    speakersDetailed: async () => ({ ok: true, speakers }),
    synthesize: async ({ text }) => ({
      ok: true,
      wav: new Uint8Array(toneWav(800, text.includes('静かな夜') ? 700 : 400)),
      query: {},
    }),
  }
}

describe('voice library', () => {
  it('downloads an official VVM with digest check into the engine model dir', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'asf-vlib-'))
    const modelDir = join(dir, 'voicevox', 'voicevox-windows-cpu-0.26.2', 'vv-engine', 'model')
    mkdirSync(modelDir, { recursive: true })
    writeFileSync(join(modelDir, 'keep.vvm'), Buffer.alloc(2048, 1))

    const payload = Buffer.alloc(4096, 7)
    const sha = createHash('sha256').update(payload).digest('hex')
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL) => {
        const url = String(input)
        if (url.includes('api.github.com')) {
          return new Response(
            JSON.stringify({
              tag_name: '0.17.1-test',
              assets: [
                {
                  name: '2.vvm',
                  size: payload.byteLength,
                  browser_download_url: 'https://example.test/2.vvm',
                  digest: `sha256:${sha}`,
                },
              ],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          )
        }
        if (url.includes('example.test/2.vvm')) {
          return new Response(payload, {
            status: 200,
            headers: { 'content-length': String(payload.byteLength) },
          })
        }
        return new Response('missing', { status: 404 })
      }),
    )

    const catalog = join(dir, 'voicevox_voice_libraries.json')
    copyFileSync(join(process.cwd(), 'config', 'voicevox_voice_libraries.json'), catalog)
    const ctx = await createAppContext({
      databasePath: join(dir, 'asf.sqlite'),
      logFilePath: join(dir, 'logs', 'app.log'),
      dataDir: dir,
      secretStore: createMemorySecretStore(),
      probe: { run: async () => ({ ok: true, output: 'ok' }), httpGet: async () => ({ ok: false, output: 'offline' }) },
      locateTool: async () => null,
      detectTools: false,
      autoStartJobs: false,
      voicevox: voicevox(false),
      voiceLibrariesPath: catalog,
      voiceAllowPackageInstall: false,
    })
    open.push(ctx)

    const before = await ctx.voiceLibrary.desk()
    expect(before.ok).toBe(true)
    if (!before.ok) return
    expect(before.data.packages.some((item) => item.fileName === '2.vvm')).toBe(true)

    const downloaded = await ctx.voiceLibrary.download(['vvm-2'])
    expect(downloaded.ok).toBe(true)
    if (!downloaded.ok) return
    const pack = downloaded.data.packages.find((item) => item.id === 'vvm-2')
    expect(pack?.downloaded).toBe(true)
    expect(existsSync(join(modelDir, '2.vvm'))).toBe(true)
    expect(existsSync(join(modelDir, 'keep.vvm'))).toBe(true)
    expect(createHash('sha256').update(readFileSync(join(modelDir, '2.vvm'))).digest('hex')).toBe(sha)
  })

  it('previews and confirms a recognized speaker without hardcoding style ids', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'asf-vlib-prev-'))
    const catalog = join(dir, 'voicevox_voice_libraries.json')
    copyFileSync(join(process.cwd(), 'config', 'voicevox_voice_libraries.json'), catalog)
    copyFileSync(
      join(process.cwd(), 'config', 'voicevox_audiobook_candidates.json'),
      join(dir, 'voicevox_audiobook_candidates.json'),
    )
    const ctx = await createAppContext({
      databasePath: join(dir, 'asf.sqlite'),
      logFilePath: join(dir, 'logs', 'app.log'),
      dataDir: dir,
      secretStore: createMemorySecretStore(),
      probe: { run: async () => ({ ok: true, output: 'ok' }), httpGet: async () => ({ ok: false, output: 'offline' }) },
      locateTool: async () => null,
      detectTools: false,
      autoStartJobs: false,
      voicevox: voicevox(true),
      voiceLibrariesPath: catalog,
      voiceAudiobookCandidatesPath: join(dir, 'voicevox_audiobook_candidates.json'),
      voiceAllowPackageInstall: false,
    })
    open.push(ctx)

    const desk = await ctx.voiceLibrary.desk()
    expect(desk.ok && desk.data.recognizedSpeakers.some((item) => item.name === '九州そら')).toBe(true)

    const preview = await ctx.voiceBootstrap.generatePreview({
      speakerName: '九州そら',
      styleName: 'ノーマル',
      params: { speedScale: 0.95 },
    })
    expect(preview.ok).toBe(true)
    if (!preview.ok) return
    expect(preview.data.candidates.some((item) => item.name === '九州そら' && item.previewValid)).toBe(true)

    const selected = await ctx.voiceBootstrap.selectDefault({
      speakerName: '九州そら',
      styleName: 'ノーマル',
      params: { speedScale: 0.94 },
    })
    expect(selected.ok).toBe(true)
    if (!selected.ok) return
    expect(selected.data.ready).toBe(true)
    expect(selected.data.speakerName).toBe('九州そら')
    expect(selected.data.speakerId).toBe(16)
  })
})
