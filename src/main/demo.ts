import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { cuesToAss, cuesToSrt, type SubtitleCue } from '../shared/subtitles'
import type { Result } from '../shared/types'
import { solidPng, toneWav } from './demo-media'
import type { ProjectService } from './projects'
import type { SceneLibrary } from './scene-library'
import type { StoryService } from './story'

export const DEMO_PROJECT_NAME = 'Demo slideshow'

const SCENES = [
  { title: 'Mưa', japanese: '雨が降る。', color: [38, 70, 120] as [number, number, number], frequency: 440 },
  { title: 'Ô', japanese: '葵は傘を差す。', color: [120, 48, 64] as [number, number, number], frequency: 494 },
  { title: 'Phố đêm', japanese: '夜の街を歩く。', color: [42, 96, 72] as [number, number, number], frequency: 523 },
]

const OUTFIT = 'áo thủy thủ'
const HAIR = 'đen'

export interface DemoResult {
  projectId: string
  created: boolean
  jobId: string | null
  message: string
}

export function createDemoService(input: {
  dataDir: string
  projects: ProjectService
  story: StoryService
  scenes: SceneLibrary
}) {
  return {
    create(): Result<DemoResult> {
      const existing = input.projects.list().find((project) => project.name === DEMO_PROJECT_NAME)
      if (existing) {
        return {
          ok: true,
          data: {
            projectId: existing.id,
            created: false,
            jobId: null,
            message: 'Project demo đã có. Ảnh và WAV là mẫu tạo tại máy, không phải OpenAI hay VOICEVOX.',
          },
        }
      }
      const project = input.projects.create({
        name: DEMO_PROJECT_NAME,
        idea: 'Demo cục bộ để thử pipeline. Ảnh PNG và WAV được tạo trong ứng dụng. Không gọi OpenAI và không gọi VOICEVOX.',
      })
      if (!project.ok) return project
      const projectId = project.data.id
      const episode = input.story.saveEpisode({ projectId, number: 1, title: 'Tập thử', summary: 'Một tập demo.' })
      if (!episode.ok) return episode
      const chapter = input.story.saveChapter({
        projectId,
        episodeId: episode.data.id,
        number: 1,
        title: 'Chương thử',
        summary: 'Ba cảnh tĩnh.',
      })
      if (!chapter.ok) return chapter
      const character = input.story.saveCharacter({
        projectId,
        name: 'Aoi',
        age: '17',
        gender: 'nữ',
        appearance: 'dáng thấp',
        hairColor: HAIR,
        hairStyle: 'tóc buộc',
        eyes: 'nâu',
        outfit: OUTFIT,
        accessories: '',
        personality: 'điềm',
        voice: 'mẫu cục bộ',
        referenceImages: [],
        negativePrompt: '',
        characterLock: true,
        debutEpisode: 1,
        exitEpisode: null,
      })
      if (!character.ok) return character
      const scratch = join(input.dataDir, 'demo-src')
      mkdirSync(scratch, { recursive: true })
      for (let index = 0; index < SCENES.length; index += 1) {
        const scene = SCENES[index]
        if (!scene) continue
        const saved = input.story.saveScene({
          projectId,
          episodeId: episode.data.id,
          chapterId: chapter.data.id,
          number: index + 1,
          title: scene.title,
          content: `${scene.title}. Aoi đứng trong cảnh.`,
          setting: 'phố',
          timeLabel: 'đêm',
          timeOrder: index + 1,
          cast: [{ characterId: character.data.id, outfit: OUTFIT, hairColor: HAIR }],
          action: 'đứng',
          emotion: 'buồn',
          camera: 'trung cảnh',
          lighting: 'đèn đường',
          imagePrompt: `demo still ${scene.title}`,
          negativePrompt: '',
          narration: scene.japanese,
          continuity: [],
          props: [],
        })
        if (!saved.ok) return saved
      }
      return finishDemo(input, projectId, character.data.id, scratch)
    },
  }
}

function finishDemo(
  input: { story: StoryService; scenes: SceneLibrary },
  projectId: string,
  characterId: string,
  scratch: string,
): Result<DemoResult> {
  const bundle = input.story.get(projectId)
  if (!bundle.ok) return bundle
  const scenes = [...bundle.data.scenes].sort((left, right) => left.number - right.number)
  if (scenes.length !== SCENES.length) {
    return { ok: false, error: { code: 'internal', message: 'Demo không tạo đủ 3 cảnh.' } }
  }
  for (let index = 0; index < scenes.length; index += 1) {
    const plan = scenes[index]
    const sample = SCENES[index]
    if (!plan || !sample) continue
    const cue: SubtitleCue = { startMs: 0, endMs: 1200, text: sample.japanese, timingSource: 'manual' }
    const image = input.scenes.importImage({ sceneId: plan.id, base64: solidPng(160, 90, sample.color).toString('base64') })
    if (!image.ok) return image
    const desk = input.scenes.desk(plan.id)
    if (!desk.ok) return desk
    const imageAsset = desk.data.assets.find((asset) => asset.role === 'image')
    if (imageAsset) {
      const metadataPath = join(dirname(imageAsset.filePath), 'image_metadata.json')
      const metadata = JSON.parse(readFileSync(metadataPath, 'utf8')) as Record<string, unknown>
      metadata.characterId = characterId
      metadata.outfit = OUTFIT
      metadata.hairColor = HAIR
      metadata.demo = true
      writeFileSync(metadataPath, JSON.stringify(metadata, null, 2), 'utf8')
    }
    const wavPath = join(scratch, `${plan.id}.wav`)
    const srtPath = join(scratch, `${plan.id}.srt`)
    const assPath = join(scratch, `${plan.id}.ass`)
    writeFileSync(wavPath, toneWav(1200, sample.frequency))
    writeFileSync(srtPath, cuesToSrt([cue]), 'utf8')
    writeFileSync(assPath, cuesToAss([cue]), 'utf8')
    input.scenes.publishVoice({ sceneId: plan.id, wavPath, srtPath, assPath, narration: sample.japanese })
  }
  const chapter = bundle.data.chapters[0]
  if (!chapter) return { ok: false, error: { code: 'internal', message: 'Demo không có chương.' } }
  const queued = input.scenes.renderEpisode(chapter.episodeId)
  if (!queued.ok) return queued
  return {
    ok: true,
    data: {
      projectId,
      created: true,
      jobId: queued.data.jobId,
      message: 'Đã tạo 1 project, 1 tập, 1 chương, 3 cảnh, 3 ảnh PNG, 3 WAV và 3 phụ đề tại máy. Video MP4 được xếp render bằng FFmpeg. Đây không phải ảnh OpenAI và không phải giọng VOICEVOX.',
    },
  }
}
