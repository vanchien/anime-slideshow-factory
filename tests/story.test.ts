import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createAppContext, type AppContext } from '../src/main/context'
import { createMemorySecretStore } from '../src/main/secrets'
import { checkContinuity, type CharacterRecord, type ScenePlan, type StoryEpisode } from '../src/shared/story'

const open: AppContext[] = []

async function app() {
  const dir = mkdtempSync(join(tmpdir(), 'asf-story-'))
  const ctx = await createAppContext({
    databasePath: join(dir, 'asf.sqlite'),
    logFilePath: join(dir, 'logs', 'app.log'),
    dataDir: dir,
    secretStore: createMemorySecretStore(),
    probe: {
      run: async () => ({ ok: true, output: 'ok' }),
      httpGet: async () => ({ ok: false, output: 'offline' }),
    },
    locateTool: async () => null,
    detectTools: false,
    autoStartJobs: false,
  })
  open.push(ctx)
  return ctx
}

afterEach(() => {
  while (open.length > 0) open.pop()?.dispose()
})

function character(partial: Partial<CharacterRecord> & Pick<CharacterRecord, 'id' | 'name'>): CharacterRecord {
  return {
    projectId: 'proj_story1',
    age: '17',
    gender: 'nữ',
    appearance: 'dáng thấp',
    hairColor: 'đen',
    hairStyle: 'tóc buộc',
    eyes: 'nâu',
    outfit: 'áo thủy thủ',
    accessories: '',
    personality: '',
    voice: '',
    referenceImages: [],
    negativePrompt: 'mờ',
    characterLock: true,
    debutEpisode: 1,
    exitEpisode: null,
    createdAt: '',
    updatedAt: '',
    ...partial,
  }
}

function scene(partial: Partial<ScenePlan> & Pick<ScenePlan, 'id' | 'number'>): ScenePlan {
  return {
    projectId: 'proj_story1',
    episodeId: 'episode01',
    chapterId: 'chap_0001',
    title: 'Cảnh',
    content: 'Aoi đi trong mưa.',
    setting: 'phố',
    placeId: null,
    timeLabel: 'đêm',
    timeOrder: 1,
    cast: [],
    action: '',
    emotion: '',
    camera: '',
    lighting: '',
    imagePrompt: '',
    negativePrompt: '',
    narration: '',
    continuity: [],
    props: [],
    updatedAt: '',
    ...partial,
  }
}

const episodes: StoryEpisode[] = [{ id: 'episode01', projectId: 'proj_story1', number: 1, title: 'Tập 1', summary: '' }]

describe('continuity checker', () => {
  const aoi = character({ id: 'chr_aoi_01', name: 'Aoi' })

  it('detects an outfit that differs from the bible', () => {
    const findings = checkContinuity({
      episodes,
      characters: [aoi],
      relationships: [],
      world: [],
      scenes: [scene({ id: 'scene_0001', number: 1, cast: [{ characterId: aoi.id, outfit: 'áo khoác đỏ', hairColor: '' }] })],
    })
    expect(findings.some((item) => item.code === 'outfit')).toBe(true)
  })

  it('detects a hair color that differs from the bible', () => {
    const findings = checkContinuity({
      episodes,
      characters: [aoi],
      relationships: [],
      world: [],
      scenes: [scene({ id: 'scene_0001', number: 1, cast: [{ characterId: aoi.id, outfit: '', hairColor: 'vàng' }] })],
    })
    expect(findings.some((item) => item.code === 'hair')).toBe(true)
  })

  it('detects a character who appears before the debut episode', () => {
    const findings = checkContinuity({
      episodes: [{ ...episodes[0], number: 1 }],
      characters: [{ ...aoi, debutEpisode: 2 }],
      relationships: [],
      world: [],
      scenes: [scene({ id: 'scene_0001', number: 1, cast: [{ characterId: aoi.id, outfit: '', hairColor: '' }] })],
    })
    expect(findings.some((item) => item.code === 'wrong_scene')).toBe(true)
  })

  it('detects a same-moment link whose place and time disagree', () => {
    const first = scene({ id: 'scene_0001', number: 1, setting: 'phố', timeLabel: 'đêm' })
    const second = scene({
      id: 'scene_0002',
      number: 2,
      setting: 'sân trường',
      timeLabel: 'trưa',
      continuity: [{ type: 'same_moment', sceneId: first.id, prop: '', characterId: '', note: '' }],
    })
    const findings = checkContinuity({
      episodes,
      characters: [],
      relationships: [],
      world: [],
      scenes: [first, second],
    })
    expect(findings.some((item) => item.code === 'time_place')).toBe(true)
  })

  it('detects a prop state change that has no prop_change rule', () => {
    const findings = checkContinuity({
      episodes,
      characters: [],
      relationships: [],
      world: [],
      scenes: [
        scene({ id: 'scene_0001', number: 1, props: [{ name: 'ô', state: 'mở' }] }),
        scene({ id: 'scene_0002', number: 2, props: [{ name: 'ô', state: 'gãy' }] }),
      ],
    })
    expect(findings.some((item) => item.code === 'prop')).toBe(true)
  })

  it('detects a broken scene link and two characters who cannot meet', () => {
    const other = character({ id: 'chr_ren_01', name: 'Ren' })
    const findings = checkContinuity({
      episodes,
      characters: [aoi, other],
      relationships: [{ id: 'rel_000001', projectId: 'proj_story1', fromId: aoi.id, toId: other.id, kind: 'cannot_meet', note: '', updatedAt: '' }],
      world: [],
      scenes: [
        scene({
          id: 'scene_0001',
          number: 1,
          cast: [
            { characterId: aoi.id, outfit: '', hairColor: '' },
            { characterId: other.id, outfit: '', hairColor: '' },
          ],
          continuity: [{ type: 'continues', sceneId: 'scene_missing', prop: '', characterId: '', note: '' }],
        }),
      ],
    })
    expect(findings.some((item) => item.code === 'scene_link')).toBe(true)
    expect(findings.some((item) => item.code === 'relationship')).toBe(true)
  })
})

describe('story engine storage', () => {
  it('keeps the character id, exports prompts, and does not rewrite the plot without confirmation', async () => {
    const ctx = await app()
    const project = ctx.projects.create({ name: 'Mùa mưa', idea: '' })
    if (!project.ok) throw new Error('project')
    const projectId = project.data.id
    ctx.story.saveSeries({
      projectId,
      premise: 'Một thị trấn mưa.',
      tone: 'dịu',
      themes: 'ký ức',
      ending: '',
      rules: 'Đổi tóc Aoi thành xanh.',
    })
    const episode = ctx.story.saveEpisode({ projectId, number: 1, title: 'Đêm đầu', summary: '' })
    if (!episode.ok) throw new Error('episode')
    const chapter = ctx.story.saveChapter({
      projectId,
      episodeId: episode.data.id,
      number: 1,
      title: 'Phố',
      summary: '',
    })
    if (!chapter.ok) throw new Error('chapter')
    const created = ctx.story.saveCharacter({
      projectId,
      name: 'Aoi',
      age: '17',
      gender: 'nữ',
      appearance: 'dáng thấp',
      hairColor: 'đen',
      hairStyle: 'tóc buộc',
      eyes: 'nâu',
      outfit: 'áo thủy thủ',
      accessories: '',
      personality: 'điềm',
      voice: 'nhẹ',
      referenceImages: [],
      negativePrompt: '',
      characterLock: true,
      debutEpisode: 1,
      exitEpisode: null,
    })
    if (!created.ok) throw new Error('character')
    const renamed = ctx.story.saveCharacter({
      id: created.data.id,
      projectId,
      name: 'Aoi Linh',
      age: '17',
      gender: 'nữ',
      appearance: 'dáng thấp',
      hairColor: 'đen',
      hairStyle: 'tóc buộc',
      eyes: 'nâu',
      outfit: 'áo thủy thủ',
      accessories: '',
      personality: 'điềm',
      voice: 'nhẹ',
      referenceImages: [],
      negativePrompt: '',
      characterLock: true,
      debutEpisode: 1,
      exitEpisode: null,
    })
    expect(renamed.ok && renamed.data.id).toBe(created.data.id)
    expect(renamed.ok && renamed.data.name).toBe('Aoi Linh')

    const saved = ctx.story.saveScene({
      projectId,
      episodeId: episode.data.id,
      chapterId: chapter.data.id,
      number: 1,
      title: 'Mưa',
      content: 'Aoi đứng dưới hiên.',
      setting: 'phố',
      timeLabel: 'đêm',
      timeOrder: 1,
      cast: [{ characterId: created.data.id, outfit: 'áo khoác đỏ', hairColor: 'vàng' }],
      action: 'đứng',
      emotion: 'buồn',
      camera: 'trung cảnh',
      lighting: 'đèn đường',
      imagePrompt: '',
      negativePrompt: '',
      narration: 'Mưa rơi.',
      continuity: [],
      props: [{ name: 'ô', state: 'mở' }],
    })
    if (!saved.ok) throw new Error(saved.error.message)
    const before = saved.data.content
    const checked = ctx.story.check(projectId)
    expect(checked.ok && checked.data.some((item) => item.code === 'outfit')).toBe(true)
    expect(checked.ok && checked.data.some((item) => item.code === 'hair')).toBe(true)
    const after = ctx.story.get(projectId)
    expect(after.ok && after.data.scenes[0]?.content).toBe(before)
    expect(after.ok && after.data.scenes[0]?.cast[0]?.hairColor).toBe('vàng')
    expect(after.ok && after.data.series.rules).toContain('xanh')

    const refused = ctx.story.applyPrompt({ sceneId: saved.data.id, confirm: false })
    expect(refused.ok).toBe(false)
    const stillEmpty = ctx.story.get(projectId)
    expect(stillEmpty.ok && stillEmpty.data.scenes[0]?.imagePrompt).toBe('')

    const applied = ctx.story.applyPrompt({ sceneId: saved.data.id, confirm: true })
    expect(applied.ok && applied.data.imagePrompt).toContain('Aoi đứng dưới hiên.')
    expect(applied.ok && applied.data.imagePrompt).toContain('áo thủy thủ')
    const locked = ctx.story.saveScene({
      id: saved.data.id,
      projectId,
      episodeId: episode.data.id,
      chapterId: chapter.data.id,
      number: 1,
      title: 'Mưa',
      content: 'Aoi đứng dưới hiên.',
      setting: 'phố',
      timeLabel: 'đêm',
      timeOrder: 1,
      cast: [{ characterId: created.data.id, outfit: 'áo khoác đỏ', hairColor: 'vàng' }],
      action: 'đứng',
      emotion: 'buồn',
      camera: 'trung cảnh',
      lighting: 'đèn đường',
      imagePrompt: 'GIỮ NGUYÊN',
      negativePrompt: '',
      narration: 'Mưa rơi.',
      continuity: [],
      props: [{ name: 'ô', state: 'mở' }],
    })
    if (!locked.ok) throw new Error(locked.error.message)
    const kept = ctx.story.applyPrompt({ sceneId: saved.data.id, confirm: true })
    expect(kept.ok && kept.data.imagePrompt).toBe('GIỮ NGUYÊN')

    const exported = ctx.story.prompts(projectId)
    expect(exported.ok).toBe(true)
    if (!exported.ok) return
    expect(exported.data.scenes[0]?.sceneId).toBe(saved.data.id)
    expect(exported.data.scenes[0]?.promptSource).toBe('stored')
    expect(JSON.stringify(exported.data)).toContain('GIỮ NGUYÊN')
    expect(exported.data.scenes[0]?.narration).toBe('Mưa rơi.')
  })
})
