import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createSoundEffectService } from '../src/main/sound-effects'
import { createMemorySecretStore } from '../src/main/secrets'
import { matchSoundRecipe, renderLocalSoundEffect } from '../src/shared/sound-effects'
import { isFreeLibraryLicense, libraryNote, vietnameseSoundTitle } from '../src/shared/sound-library'
import { createLogger } from '../src/main/logger'
import { openDatabase } from '../src/main/db'

function service() {
  const dir = mkdtempSync(join(tmpdir(), 'asf-sfx-'))
  const db = openDatabase(join(dir, 'asf.sqlite'))
  const logger = createLogger(db, join(dir, 'app.log'))
  const secrets = createMemorySecretStore()
  const api = createSoundEffectService({ dataDir: dir, logger, secrets })
  return { dir, api, secrets, db }
}

describe('sound effects', () => {
  it('maps Vietnamese and English prompts to a recipe and renders audible audio', () => {
    expect(matchSoundRecipe('mưa nhẹ trên cửa sổ')).toBe('rain')
    expect(matchSoundRecipe('short button click')).toBe('click')
    const rain = renderLocalSoundEffect({ prompt: 'soft rain', durationSec: 1.2, loop: true, promptInfluence: 0.4 })
    const click = renderLocalSoundEffect({ prompt: 'button click', durationSec: 0.6, loop: false, promptInfluence: 0.8 })
    expect(rain.wav.byteLength).toBeGreaterThan(1000)
    expect(rain.peaks.some((peak) => peak > 0.2)).toBe(true)
    expect(click.recipe).toBe('click')
    expect(rain.durationSec).toBe(1.2)
  })

  it('saves history, favorite, and playback without calling the network', async () => {
    const { api, db } = service()
    const created = await api.generate({ prompt: 'Gió đêm thổi đều', durationSec: 1, loop: true, source: 'local' })
    expect(created.ok).toBe(true)
    if (!created.ok) return
    const audio = api.audio({ id: created.data.id })
    expect(audio.ok).toBe(true)
    const fav = api.setFavorite({ id: created.data.id, favorite: true })
    expect(fav.ok && fav.data.items[0]?.favorite).toBe(true)
    const desk = api.desk()
    expect(desk.ok && desk.data.items).toHaveLength(1)
    db.close()
  })

  it('calls ElevenLabs only when a key is stored and keeps the key out of the result', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'asf-sfx-'))
    const db = openDatabase(join(dir, 'asf.sqlite'))
    const secrets = createMemorySecretStore()
    const calls: string[] = []
    const api = createSoundEffectService({
      dataDir: dir,
      logger: createLogger(db, join(dir, 'app.log')),
      secrets,
      fetchSound: async (url, init) => {
        calls.push(url)
        expect(init.headers['xi-api-key']).toBe('test-eleven-key')
        expect(init.body).not.toContain('test-eleven-key')
        return { status: 200, bytes: new Uint8Array(128).fill(7), text: '' }
      },
    })
    const missing = await api.generate({ prompt: 'deep braam trailer', source: 'elevenlabs' })
    expect(missing.ok).toBe(false)
    expect(calls).toHaveLength(0)
    expect(api.setKey({ key: 'test-eleven-key' }).ok).toBe(true)
    const created = await api.generate({
      prompt: 'deep braam trailer',
      source: 'elevenlabs',
      durationSec: 2,
      model: 'eleven_text_to_sound_v3',
    })
    expect(created.ok).toBe(true)
    if (created.ok) {
      expect(created.data.source).toBe('elevenlabs')
      expect(JSON.stringify(created.data)).not.toContain('test-eleven-key')
      const saved = readFileSync(join(dir, 'sound-effects', created.data.fileName))
      expect(saved.byteLength).toBe(128)
    }
    expect(calls[0]).toContain('/v1/sound-generation')
    db.close()
  })

  it('keeps only free licenses and writes a Vietnamese note', () => {
    expect(isFreeLibraryLicense('CC BY-SA 4.0')).toBe(false)
    expect(isFreeLibraryLicense('Public domain')).toBe(true)
    expect(isFreeLibraryLicense('https://creativecommons.org/publicdomain/zero/1.0/')).toBe(true)
    expect(vietnameseSoundTitle('File:Rain and thunder.ogg')).toContain('Mưa')
    expect(libraryNote({ title: 'Mưa', durationSec: 4, license: 'CC0', sourceName: 'Wikimedia Commons', description: 'Light rain' })).toContain(
      'Dùng làm tiếng nền',
    )
  })

  it('downloads a free library sound and skips a restricted license', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'asf-sfx-'))
    const db = openDatabase(join(dir, 'asf.sqlite'))
    const api = createSoundEffectService({
      dataDir: dir,
      logger: createLogger(db, join(dir, 'app.log')),
      secrets: createMemorySecretStore(),
      fetchJson: async (url) => {
        if (url.includes('commons.wikimedia.org')) {
          return {
            query: {
              pages: {
                a: {
                  title: 'File:Rain and thunder.ogg',
                  imageinfo: [
                    {
                      mime: 'application/ogg',
                      duration: 4.2,
                      url: 'https://upload.wikimedia.org/rain.ogg',
                      extmetadata: {
                        LicenseShortName: { value: 'Public domain' },
                        ImageDescription: { value: 'Rain and distant thunder' },
                      },
                    },
                  ],
                },
                b: {
                  title: 'File:Heavy Rain.ogg',
                  imageinfo: [
                    {
                      mime: 'application/ogg',
                      duration: 3,
                      url: 'https://upload.wikimedia.org/heavy.ogg',
                      extmetadata: { LicenseShortName: { value: 'CC BY-SA 4.0' } },
                    },
                  ],
                },
              },
            },
          }
        }
        if (url.endsWith('/metadata')) return { result: { licenseurl: 'https://creativecommons.org/licenses/by/4.0/', title: 'Nope' } }
        return { result: [] }
      },
      fetchBytes: async () => ({ status: 200, bytes: new Uint8Array(128).fill(3) }),
    })
    const synced = await api.syncLibrary({ force: true })
    expect(synced.ok).toBe(true)
    if (!synced.ok) return
    const library = synced.data.items.filter((item) => item.source === 'library')
    expect(library.length).toBeGreaterThan(0)
    expect(library.every((item) => item.remoteId.includes('Rain and thunder'))).toBe(true)
    expect(library[0]?.note).toContain('Nguồn Wikimedia Commons')
    expect(library.some((item) => item.title.includes('Heavy'))).toBe(false)

    const off = api.setAutoUpdate({ enabled: false })
    expect(off.ok && off.data.autoUpdate).toBe(false)
    const skipped = await api.syncLibrary({ force: false })
    expect(skipped.ok && skipped.data.libraryCount).toBe(library.length)
    db.close()
  })
})
