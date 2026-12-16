import { randomUUID } from 'node:crypto'
import {
  checkContinuity,
  draftScenePrompt,
  type ChapterRecord,
  type CharacterRecord,
  type ContinuityFinding,
  type ContinuityType,
  type LoreEntry,
  type RelationKind,
  type RelationshipRecord,
  type SceneCastMember,
  type SceneContinuityRef,
  type ScenePlan,
  type ScenePromptExport,
  type SceneProp,
  type SeriesBible,
  type StoryBundle,
  type StoryEpisode,
  type WorldEntry,
  type WorldKind,
} from '../shared/story'
import type { Result } from '../shared/types'
import { validateId } from '../shared/validate'
import type { AppDatabase } from './db'
import type { Logger } from './logger'

export interface StoryService {
  get(projectId: unknown): Result<StoryBundle>
  saveSeries(input: unknown): Result<SeriesBible>
  saveWorld(input: unknown): Result<WorldEntry>
  removeWorld(id: unknown): Result<{ id: string }>
  saveLore(input: unknown): Result<LoreEntry>
  removeLore(id: unknown): Result<{ id: string }>
  saveEpisode(input: unknown): Result<StoryEpisode>
  saveChapter(input: unknown): Result<ChapterRecord>
  saveCharacter(input: unknown): Result<CharacterRecord>
  saveRelationship(input: unknown): Result<RelationshipRecord>
  removeRelationship(id: unknown): Result<{ id: string }>
  saveScene(input: unknown): Result<ScenePlan>
  check(projectId: unknown): Result<ContinuityFinding[]>
  prompts(projectId: unknown): Result<ScenePromptExport>
  applyPrompt(input: unknown): Result<ScenePlan>
}

const WORLD: WorldKind[] = ['place', 'era', 'rule']
const RELATIONS: RelationKind[] = ['ally', 'rival', 'family', 'mentor', 'cannot_meet', 'other']
const LINKS: ContinuityType[] = ['continues', 'same_moment', 'location_change', 'time_skip', 'prop_change', 'forbids_character']

export function createStoryService(db: AppDatabase, logger: Logger): StoryService {
  const projectExists = (id: string) => Boolean(db.get('SELECT id FROM projects WHERE id = ?', id))

  const requireProject = (id: unknown): Result<string> => {
    const parsed = validateId(id, 'Project')
    if (!parsed.ok) return parsed
    if (!projectExists(parsed.data)) return { ok: false, error: { code: 'not_found', message: 'Không tìm thấy project.' } }
    return parsed
  }

  return {
    get(projectId) {
      const project = requireProject(projectId)
      if (!project.ok) return project
      return { ok: true, data: loadBundle(db, project.data) }
    },
    saveSeries(input) {
      const source = record(input)
      if (!source) return invalid()
      const project = requireProject(source.projectId)
      if (!project.ok) return project
      const premise = text(source.premise, 'Tiền đề', 4000, true)
      if (!premise.ok) return premise
      const tone = text(source.tone, 'Giọng điệu', 500, true)
      if (!tone.ok) return tone
      const themes = text(source.themes, 'Chủ đề', 1000, true)
      if (!themes.ok) return themes
      const ending = text(source.ending, 'Hướng kết', 2000, true)
      if (!ending.ok) return ending
      const rules = text(source.rules, 'Quy tắc', 4000, true)
      if (!rules.ok) return rules
      const now = new Date().toISOString()
      db.run(
        `INSERT INTO series_bibles (project_id, premise, tone, themes, ending, rules, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(project_id) DO UPDATE SET
           premise = excluded.premise, tone = excluded.tone, themes = excluded.themes,
           ending = excluded.ending, rules = excluded.rules, updated_at = excluded.updated_at`,
        project.data,
        premise.data,
        tone.data,
        themes.data,
        ending.data,
        rules.data,
        now,
      )
      logger.info('story', 'series bible saved', { projectId: project.data })
      return { ok: true, data: loadBundle(db, project.data).series }
    },
    saveWorld(input) {
      const source = record(input)
      if (!source) return invalid()
      const project = requireProject(source.projectId)
      if (!project.ok) return project
      const name = text(source.name, 'Tên địa điểm hoặc quy tắc', 80, false)
      if (!name.ok) return name
      if (!WORLD.includes(source.kind as WorldKind)) {
        return { ok: false, error: { code: 'validation', message: 'Loại world chỉ nhận place, era hoặc rule.' } }
      }
      const kind = source.kind as WorldKind
      const description = text(source.description, 'Mô tả', 4000, true)
      if (!description.ok) return description
      const now = new Date().toISOString()
      const id = typeof source.id === 'string' && source.id ? source.id : newId('wld')
      const parsedId = validateId(id, 'World')
      if (!parsedId.ok) return parsedId
      db.run(
        `INSERT INTO world_entries (id, project_id, name, kind, description, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET name = excluded.name, kind = excluded.kind,
           description = excluded.description, updated_at = excluded.updated_at
         WHERE project_id = excluded.project_id`,
        parsedId.data,
        project.data,
        name.data,
        kind,
        description.data,
        now,
      )
      const saved = loadBundle(db, project.data).world.find((entry) => entry.id === parsedId.data)
      if (!saved) return { ok: false, error: { code: 'not_found', message: 'Không lưu được world entry.' } }
      return { ok: true, data: saved }
    },
    removeWorld(id) {
      return removeRow(db, logger, id, 'World', 'world_entries')
    },
    saveLore(input) {
      const source = record(input)
      if (!source) return invalid()
      const project = requireProject(source.projectId)
      if (!project.ok) return project
      const title = text(source.title, 'Tiêu đề lore', 120, false)
      if (!title.ok) return title
      const body = text(source.body, 'Nội dung lore', 4000, true)
      if (!body.ok) return body
      const now = new Date().toISOString()
      const id = typeof source.id === 'string' && source.id ? source.id : newId('lor')
      const parsedId = validateId(id, 'Lore')
      if (!parsedId.ok) return parsedId
      db.run(
        `INSERT INTO lore_entries (id, project_id, title, body, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET title = excluded.title, body = excluded.body, updated_at = excluded.updated_at
         WHERE project_id = excluded.project_id`,
        parsedId.data,
        project.data,
        title.data,
        body.data,
        now,
      )
      const saved = loadBundle(db, project.data).lore.find((entry) => entry.id === parsedId.data)
      if (!saved) return { ok: false, error: { code: 'not_found', message: 'Không lưu được lore.' } }
      return { ok: true, data: saved }
    },
    removeLore(id) {
      return removeRow(db, logger, id, 'Lore', 'lore_entries')
    },
    saveEpisode(input) {
      const source = record(input)
      if (!source) return invalid()
      const project = requireProject(source.projectId)
      if (!project.ok) return project
      const number = positiveInt(source.number, 'Số tập')
      if (!number.ok) return number
      const title = text(source.title, 'Tên tập', 120, false)
      if (!title.ok) return title
      const summary = text(source.summary, 'Tóm tắt tập', 4000, true)
      if (!summary.ok) return summary
      const duplicate = db.get<{ id: string }>(
        'SELECT id FROM episodes WHERE project_id = ? AND number = ? AND id != ?',
        project.data,
        number.data,
        typeof source.id === 'string' ? source.id : '',
      )
      if (duplicate) return { ok: false, error: { code: 'conflict', message: 'Số tập này đã có.' } }
      const now = new Date().toISOString()
      const id = typeof source.id === 'string' && source.id ? source.id : newId('eps')
      const parsedId = validateId(id, 'Tập')
      if (!parsedId.ok) return parsedId
      db.run(
        `INSERT INTO episodes (id, project_id, number, title, summary, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET number = excluded.number, title = excluded.title,
           summary = excluded.summary, updated_at = excluded.updated_at
         WHERE project_id = excluded.project_id`,
        parsedId.data,
        project.data,
        number.data,
        title.data,
        summary.data,
        now,
        now,
      )
      const saved = loadBundle(db, project.data).episodes.find((episode) => episode.id === parsedId.data)
      if (!saved) return { ok: false, error: { code: 'not_found', message: 'Không lưu được tập.' } }
      logger.info('story', 'episode saved', { id: parsedId.data })
      return { ok: true, data: saved }
    },
    saveChapter(input) {
      const source = record(input)
      if (!source) return invalid()
      const project = requireProject(source.projectId)
      if (!project.ok) return project
      const episodeId = validateId(source.episodeId, 'Tập')
      if (!episodeId.ok) return episodeId
      const episode = db.get<{ id: string }>(
        'SELECT id FROM episodes WHERE id = ? AND project_id = ?',
        episodeId.data,
        project.data,
      )
      if (!episode) return { ok: false, error: { code: 'not_found', message: 'Tập không thuộc project này.' } }
      const number = positiveInt(source.number, 'Số chương')
      if (!number.ok) return number
      const title = text(source.title, 'Tên chương', 120, false)
      if (!title.ok) return title
      const summary = text(source.summary, 'Tóm tắt chương', 4000, true)
      if (!summary.ok) return summary
      const now = new Date().toISOString()
      const id = typeof source.id === 'string' && source.id ? source.id : newId('chp')
      const parsedId = validateId(id, 'Chương')
      if (!parsedId.ok) return parsedId
      db.run(
        `INSERT INTO chapters (id, project_id, episode_id, number, title, summary, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET episode_id = excluded.episode_id, number = excluded.number,
           title = excluded.title, summary = excluded.summary, updated_at = excluded.updated_at
         WHERE project_id = excluded.project_id`,
        parsedId.data,
        project.data,
        episodeId.data,
        number.data,
        title.data,
        summary.data,
        now,
        now,
      )
      const saved = loadBundle(db, project.data).chapters.find((chapter) => chapter.id === parsedId.data)
      if (!saved) return { ok: false, error: { code: 'not_found', message: 'Không lưu được chương.' } }
      return { ok: true, data: saved }
    },
    saveCharacter(input) {
      const source = record(input)
      if (!source) return invalid()
      const project = requireProject(source.projectId)
      if (!project.ok) return project
      const name = text(source.name, 'Tên nhân vật', 80, false)
      if (!name.ok) return name
      const fields = {
        age: text(source.age, 'Tuổi', 40, true),
        gender: text(source.gender, 'Giới tính nhân vật', 40, true),
        appearance: text(source.appearance, 'Ngoại hình', 2000, true),
        hairColor: text(source.hairColor, 'Màu tóc', 80, true),
        hairStyle: text(source.hairStyle, 'Kiểu tóc', 80, true),
        eyes: text(source.eyes, 'Mắt', 200, true),
        outfit: text(source.outfit, 'Trang phục', 500, true),
        accessories: text(source.accessories, 'Phụ kiện', 500, true),
        personality: text(source.personality, 'Tính cách', 2000, true),
        voice: text(source.voice, 'Giọng nói', 500, true),
        negativePrompt: text(source.negativePrompt, 'Negative prompt', 1000, true),
      }
      for (const value of Object.values(fields)) if (!value.ok) return value
      const images = stringList(source.referenceImages, 12, 300)
      if (!images.ok) return images
      const debut = optionalInt(source.debutEpisode, 'Tập ra mắt')
      if (!debut.ok) return debut
      const exit = optionalInt(source.exitEpisode, 'Tập rời truyện')
      if (!exit.ok) return exit
      const now = new Date().toISOString()
      const creating = typeof source.id !== 'string' || source.id.trim() === ''
      const id = creating ? newId('chr') : source.id
      const parsedId = validateId(id, 'Nhân vật')
      if (!parsedId.ok) return parsedId
      const existing = db.get<{ id: string; project_id: string }>(
        'SELECT id, project_id FROM characters WHERE id = ?',
        parsedId.data,
      )
      if (existing && existing.project_id !== project.data) {
        return { ok: false, error: { code: 'conflict', message: 'Character ID đã thuộc project khác.' } }
      }
      const locked = source.characterLock === true ? 1 : 0
      if (!existing) {
        db.run(
          `INSERT INTO characters (
            id, project_id, name, age, gender, appearance, hair_color, hair_style, eyes, outfit,
            accessories, personality, voice, reference_images, negative_prompt, character_lock,
            debut_episode, exit_episode, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          parsedId.data,
          project.data,
          name.data,
          fields.age.ok ? fields.age.data : '',
          fields.gender.ok ? fields.gender.data : '',
          fields.appearance.ok ? fields.appearance.data : '',
          fields.hairColor.ok ? fields.hairColor.data : '',
          fields.hairStyle.ok ? fields.hairStyle.data : '',
          fields.eyes.ok ? fields.eyes.data : '',
          fields.outfit.ok ? fields.outfit.data : '',
          fields.accessories.ok ? fields.accessories.data : '',
          fields.personality.ok ? fields.personality.data : '',
          fields.voice.ok ? fields.voice.data : '',
          JSON.stringify(images.data),
          fields.negativePrompt.ok ? fields.negativePrompt.data : '',
          locked,
          debut.data,
          exit.data,
          now,
          now,
        )
      } else {
        db.run(
          `UPDATE characters SET name = ?, age = ?, gender = ?, appearance = ?, hair_color = ?, hair_style = ?,
             eyes = ?, outfit = ?, accessories = ?, personality = ?, voice = ?, reference_images = ?,
             negative_prompt = ?, character_lock = ?, debut_episode = ?, exit_episode = ?, updated_at = ?
           WHERE id = ?`,
          name.data,
          fields.age.ok ? fields.age.data : '',
          fields.gender.ok ? fields.gender.data : '',
          fields.appearance.ok ? fields.appearance.data : '',
          fields.hairColor.ok ? fields.hairColor.data : '',
          fields.hairStyle.ok ? fields.hairStyle.data : '',
          fields.eyes.ok ? fields.eyes.data : '',
          fields.outfit.ok ? fields.outfit.data : '',
          fields.accessories.ok ? fields.accessories.data : '',
          fields.personality.ok ? fields.personality.data : '',
          fields.voice.ok ? fields.voice.data : '',
          JSON.stringify(images.data),
          fields.negativePrompt.ok ? fields.negativePrompt.data : '',
          locked,
          debut.data,
          exit.data,
          now,
          parsedId.data,
        )
      }
      const saved = loadBundle(db, project.data).characters.find((character) => character.id === parsedId.data)
      if (!saved) return { ok: false, error: { code: 'internal', message: 'Không lưu được nhân vật.' } }
      logger.info('story', 'character saved', { id: parsedId.data })
      return { ok: true, data: saved }
    },
    saveRelationship(input) {
      const source = record(input)
      if (!source) return invalid()
      const project = requireProject(source.projectId)
      if (!project.ok) return project
      const fromId = validateId(source.fromId, 'Nhân vật')
      if (!fromId.ok) return fromId
      const toId = validateId(source.toId, 'Nhân vật')
      if (!toId.ok) return toId
      if (fromId.data === toId.data) {
        return { ok: false, error: { code: 'validation', message: 'Quan hệ cần hai nhân vật khác nhau.' } }
      }
      if (!RELATIONS.includes(source.kind as RelationKind)) {
        return { ok: false, error: { code: 'validation', message: 'Loại quan hệ không hợp lệ.' } }
      }
      const kind = source.kind as RelationKind
      const owns = db.get<{ total: number }>(
        'SELECT COUNT(*) AS total FROM characters WHERE project_id = ? AND id IN (?, ?)',
        project.data,
        fromId.data,
        toId.data,
      )
      if (Number(owns?.total ?? 0) !== 2) {
        return { ok: false, error: { code: 'not_found', message: 'Cả hai nhân vật phải thuộc project này.' } }
      }
      const note = text(source.note, 'Ghi chú quan hệ', 500, true)
      if (!note.ok) return note
      const now = new Date().toISOString()
      const id = typeof source.id === 'string' && source.id ? source.id : newId('rel')
      const parsedId = validateId(id, 'Quan hệ')
      if (!parsedId.ok) return parsedId
      db.run(
        `INSERT INTO character_relationships (id, project_id, from_id, to_id, kind, note, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET from_id = excluded.from_id, to_id = excluded.to_id,
           kind = excluded.kind, note = excluded.note, updated_at = excluded.updated_at
         WHERE project_id = excluded.project_id`,
        parsedId.data,
        project.data,
        fromId.data,
        toId.data,
        kind,
        note.data,
        now,
      )
      const saved = loadBundle(db, project.data).relationships.find((item) => item.id === parsedId.data)
      if (!saved) return { ok: false, error: { code: 'not_found', message: 'Không lưu được quan hệ.' } }
      return { ok: true, data: saved }
    },
    removeRelationship(id) {
      return removeRow(db, logger, id, 'Quan hệ', 'character_relationships')
    },
    saveScene(input) {
      const source = record(input)
      if (!source) return invalid()
      const project = requireProject(source.projectId)
      if (!project.ok) return project
      const episodeId = validateId(source.episodeId, 'Tập')
      if (!episodeId.ok) return episodeId
      const episode = db.get<{ id: string }>(
        'SELECT id FROM episodes WHERE id = ? AND project_id = ?',
        episodeId.data,
        project.data,
      )
      if (!episode) return { ok: false, error: { code: 'not_found', message: 'Tập không thuộc project này.' } }
      const chapterId = validateId(source.chapterId, 'Chương')
      if (!chapterId.ok) return chapterId
      const chapter = db.get<{ id: string }>(
        'SELECT id FROM chapters WHERE id = ? AND episode_id = ?',
        chapterId.data,
        episodeId.data,
      )
      if (!chapter) return { ok: false, error: { code: 'not_found', message: 'Chương không thuộc tập này.' } }
      const number = positiveInt(source.number, 'Số cảnh')
      if (!number.ok) return number
      const title = text(source.title, 'Tên cảnh', 120, false)
      if (!title.ok) return title
      const content = text(source.content, 'Nội dung', 4000, true)
      if (!content.ok) return content
      const setting = text(source.setting, 'Bối cảnh', 500, true)
      if (!setting.ok) return setting
      const timeLabel = text(source.timeLabel, 'Thời gian', 120, true)
      if (!timeLabel.ok) return timeLabel
      const timeOrder = optionalInt(source.timeOrder, 'Thứ tự thời gian')
      if (!timeOrder.ok) return timeOrder
      const action = text(source.action, 'Hành động', 1000, true)
      if (!action.ok) return action
      const emotion = text(source.emotion, 'Cảm xúc', 200, true)
      if (!emotion.ok) return emotion
      const camera = text(source.camera, 'Góc máy', 200, true)
      if (!camera.ok) return camera
      const lighting = text(source.lighting, 'Ánh sáng', 200, true)
      if (!lighting.ok) return lighting
      const imagePrompt = text(source.imagePrompt, 'Image prompt', 4000, true)
      if (!imagePrompt.ok) return imagePrompt
      const negativePrompt = text(source.negativePrompt, 'Negative prompt', 1000, true)
      if (!negativePrompt.ok) return negativePrompt
      const narration = text(source.narration, 'Narration', 4000, true)
      if (!narration.ok) return narration
      let placeId: string | null = null
      if (source.placeId !== undefined && source.placeId !== null && source.placeId !== '') {
        const place = validateId(source.placeId, 'Địa điểm')
        if (!place.ok) return place
        const world = db.get('SELECT id FROM world_entries WHERE id = ? AND project_id = ? AND kind = ?', place.data, project.data, 'place')
        if (!world) return { ok: false, error: { code: 'not_found', message: 'Địa điểm không có trong World Bible.' } }
        placeId = place.data
      }
      const cast = parseCast(source.cast)
      if (!cast.ok) return cast
      const continuity = parseContinuity(source.continuity)
      if (!continuity.ok) return continuity
      const props = parseProps(source.props)
      if (!props.ok) return props
      const now = new Date().toISOString()
      const id = typeof source.id === 'string' && source.id ? source.id : newId('scn')
      const parsedId = validateId(id, 'Cảnh')
      if (!parsedId.ok) return parsedId
      const owned = db.get<{ project_id: string }>('SELECT project_id FROM scenes WHERE id = ?', parsedId.data)
      if (owned && owned.project_id !== project.data) {
        return { ok: false, error: { code: 'conflict', message: 'Scene ID đã thuộc project khác.' } }
      }
      db.transaction(() => {
        db.run(
          `INSERT INTO scenes (id, project_id, episode_id, number, title, script, status, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, 'draft', ?, ?)
           ON CONFLICT(id) DO UPDATE SET episode_id = excluded.episode_id, number = excluded.number,
             title = excluded.title, script = excluded.script, updated_at = excluded.updated_at
           WHERE project_id = excluded.project_id`,
          parsedId.data,
          project.data,
          episodeId.data,
          number.data,
          title.data,
          content.data,
          now,
          now,
        )
        db.run(
          `INSERT INTO scene_plans (
            scene_id, chapter_id, content, setting_text, place_id, time_label, time_order, cast_json,
            action, emotion, camera, lighting, image_prompt, negative_prompt, narration,
            continuity_json, props_json, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(scene_id) DO UPDATE SET
            chapter_id = excluded.chapter_id, content = excluded.content, setting_text = excluded.setting_text,
            place_id = excluded.place_id, time_label = excluded.time_label, time_order = excluded.time_order,
            cast_json = excluded.cast_json, action = excluded.action, emotion = excluded.emotion,
            camera = excluded.camera, lighting = excluded.lighting, image_prompt = excluded.image_prompt,
            negative_prompt = excluded.negative_prompt, narration = excluded.narration,
            continuity_json = excluded.continuity_json, props_json = excluded.props_json,
            updated_at = excluded.updated_at`,
          parsedId.data,
          chapterId.data,
          content.data,
          setting.data,
          placeId,
          timeLabel.data,
          timeOrder.data,
          JSON.stringify(cast.data),
          action.data,
          emotion.data,
          camera.data,
          lighting.data,
          imagePrompt.data,
          negativePrompt.data,
          narration.data,
          JSON.stringify(continuity.data),
          JSON.stringify(props.data),
          now,
        )
      })
      const saved = loadBundle(db, project.data).scenes.find((scene) => scene.id === parsedId.data)
      if (!saved) return { ok: false, error: { code: 'not_found', message: 'Không lưu được cảnh.' } }
      logger.info('story', 'scene saved', { id: parsedId.data })
      return { ok: true, data: saved }
    },
    check(projectId) {
      const project = requireProject(projectId)
      if (!project.ok) return project
      const bundle = loadBundle(db, project.data)
      const before = JSON.stringify(bundle.scenes)
      const findings = checkContinuity(bundle)
      const after = JSON.stringify(loadBundle(db, project.data).scenes)
      if (before !== after) {
        return { ok: false, error: { code: 'internal', message: 'Checker đã làm thay đổi cảnh. Thao tác bị chặn.' } }
      }
      return { ok: true, data: findings }
    },
    prompts(projectId) {
      const project = requireProject(projectId)
      if (!project.ok) return project
      const bundle = loadBundle(db, project.data)
      return {
        ok: true,
        data: {
          projectId: project.data,
          exportedAt: new Date().toISOString(),
          scenes: bundle.scenes.map((scene) => {
            const draft = draftScenePrompt(scene, bundle.characters)
            return {
              sceneId: scene.id,
              projectId: scene.projectId,
              episodeId: scene.episodeId,
              chapterId: scene.chapterId,
              imagePrompt: draft.imagePrompt,
              draftImagePrompt: draftScenePrompt({ ...scene, imagePrompt: '' }, bundle.characters).imagePrompt,
              promptSource: draft.source,
              negativePrompt: draft.negativePrompt,
              narration: scene.narration,
              characterIds: scene.cast.map((member) => member.characterId),
            }
          }),
        },
      }
    },
    applyPrompt(input) {
      const source = record(input)
      if (!source) return invalid()
      if (source.confirm !== true) {
        return {
          ok: false,
          error: { code: 'validation', message: 'Chưa xác nhận. Prompt đã lưu không bị thay.' },
        }
      }
      const sceneId = validateId(source.sceneId, 'Cảnh')
      if (!sceneId.ok) return sceneId
      const row = db.get<{ project_id: string }>('SELECT project_id FROM scenes WHERE id = ?', sceneId.data)
      if (!row) return { ok: false, error: { code: 'not_found', message: 'Không tìm thấy cảnh.' } }
      const bundle = loadBundle(db, row.project_id)
      const scene = bundle.scenes.find((item) => item.id === sceneId.data)
      if (!scene) return { ok: false, error: { code: 'not_found', message: 'Cảnh chưa có kế hoạch.' } }
      const draft = draftScenePrompt(scene, bundle.characters)
      const nextImage = scene.imagePrompt.trim() ? scene.imagePrompt : draft.imagePrompt
      const nextNegative = scene.negativePrompt.trim() ? scene.negativePrompt : draft.negativePrompt
      db.run(
        `UPDATE scene_plans SET image_prompt = ?, negative_prompt = ?, updated_at = ? WHERE scene_id = ?`,
        nextImage,
        nextNegative,
        new Date().toISOString(),
        scene.id,
      )
      const saved = loadBundle(db, row.project_id).scenes.find((item) => item.id === scene.id)
      if (!saved) return { ok: false, error: { code: 'internal', message: 'Không đọc lại được cảnh.' } }
      logger.info('story', 'prompt applied to empty fields', { id: scene.id })
      return { ok: true, data: saved }
    },
  }
}

function loadBundle(db: AppDatabase, projectId: string): StoryBundle {
  const seriesRow = db.get<{
    premise: string
    tone: string
    themes: string
    ending: string
    rules: string
    updated_at: string
  }>('SELECT premise, tone, themes, ending, rules, updated_at FROM series_bibles WHERE project_id = ?', projectId)
  const series: SeriesBible = seriesRow
    ? {
        projectId,
        premise: seriesRow.premise,
        tone: seriesRow.tone,
        themes: seriesRow.themes,
        ending: seriesRow.ending,
        rules: seriesRow.rules,
        updatedAt: seriesRow.updated_at,
      }
    : { projectId, premise: '', tone: '', themes: '', ending: '', rules: '', updatedAt: '' }
  return {
    series,
    world: db
      .all<{ id: string; name: string; kind: WorldKind; description: string; updated_at: string }>(
        'SELECT id, name, kind, description, updated_at FROM world_entries WHERE project_id = ? ORDER BY name',
        projectId,
      )
      .map((row) => ({
        id: row.id,
        projectId,
        name: row.name,
        kind: row.kind,
        description: row.description,
        updatedAt: row.updated_at,
      })),
    characters: db
      .all<{
        id: string
        name: string
        age: string
        gender: string
        appearance: string
        hair_color: string
        hair_style: string
        eyes: string
        outfit: string
        accessories: string
        personality: string
        voice: string
        reference_images: string
        negative_prompt: string
        character_lock: number
        debut_episode: number | null
        exit_episode: number | null
        created_at: string
        updated_at: string
      }>(
        `SELECT id, name, age, gender, appearance, hair_color, hair_style, eyes, outfit, accessories,
                personality, voice, reference_images, negative_prompt, character_lock, debut_episode,
                exit_episode, created_at, updated_at
         FROM characters WHERE project_id = ? ORDER BY name`,
        projectId,
      )
      .map((row) => ({
        id: row.id,
        projectId,
        name: row.name,
        age: row.age,
        gender: row.gender,
        appearance: row.appearance,
        hairColor: row.hair_color,
        hairStyle: row.hair_style,
        eyes: row.eyes,
        outfit: row.outfit,
        accessories: row.accessories,
        personality: row.personality,
        voice: row.voice,
        referenceImages: parseJson(row.reference_images, []),
        negativePrompt: row.negative_prompt,
        characterLock: row.character_lock === 1,
        debutEpisode: row.debut_episode,
        exitEpisode: row.exit_episode,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      })),
    relationships: db
      .all<{ id: string; from_id: string; to_id: string; kind: RelationKind; note: string; updated_at: string }>(
        'SELECT id, from_id, to_id, kind, note, updated_at FROM character_relationships WHERE project_id = ?',
        projectId,
      )
      .map((row) => ({
        id: row.id,
        projectId,
        fromId: row.from_id,
        toId: row.to_id,
        kind: row.kind,
        note: row.note,
        updatedAt: row.updated_at,
      })),
    lore: db
      .all<{ id: string; title: string; body: string; updated_at: string }>(
        'SELECT id, title, body, updated_at FROM lore_entries WHERE project_id = ? ORDER BY title',
        projectId,
      )
      .map((row) => ({ id: row.id, projectId, title: row.title, body: row.body, updatedAt: row.updated_at })),
    episodes: db
      .all<{ id: string; number: number; title: string; summary: string }>(
        'SELECT id, number, title, summary FROM episodes WHERE project_id = ? ORDER BY number',
        projectId,
      )
      .map((row) => ({ id: row.id, projectId, number: row.number, title: row.title, summary: row.summary ?? '' })),
    chapters: db
      .all<{ id: string; episode_id: string; number: number; title: string; summary: string; created_at: string; updated_at: string }>(
        'SELECT id, episode_id, number, title, summary, created_at, updated_at FROM chapters WHERE project_id = ? ORDER BY number',
        projectId,
      )
      .map((row) => ({
        id: row.id,
        projectId,
        episodeId: row.episode_id,
        number: row.number,
        title: row.title,
        summary: row.summary,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      })),
    scenes: loadScenes(db, projectId),
  }
}

function loadScenes(db: AppDatabase, projectId: string): ScenePlan[] {
  return db
    .all<{
      id: string
      episode_id: string | null
      number: number
      title: string
      chapter_id: string | null
      content: string
      setting_text: string
      place_id: string | null
      time_label: string
      time_order: number | null
      cast_json: string
      action: string
      emotion: string
      camera: string
      lighting: string
      image_prompt: string
      negative_prompt: string
      narration: string
      continuity_json: string
      props_json: string
      updated_at: string
    }>(
      `SELECT s.id, s.episode_id, s.number, s.title, p.chapter_id, p.content, p.setting_text, p.place_id,
              p.time_label, p.time_order, p.cast_json, p.action, p.emotion, p.camera, p.lighting,
              p.image_prompt, p.negative_prompt, p.narration, p.continuity_json, p.props_json, p.updated_at
       FROM scenes s JOIN scene_plans p ON p.scene_id = s.id
       WHERE s.project_id = ?
       ORDER BY s.number`,
      projectId,
    )
    .map((row) => ({
      id: row.id,
      projectId,
      episodeId: row.episode_id,
      chapterId: row.chapter_id,
      number: row.number,
      title: row.title,
      content: row.content,
      setting: row.setting_text,
      placeId: row.place_id,
      timeLabel: row.time_label,
      timeOrder: row.time_order,
      cast: parseJson<SceneCastMember[]>(row.cast_json, []),
      action: row.action,
      emotion: row.emotion,
      camera: row.camera,
      lighting: row.lighting,
      imagePrompt: row.image_prompt,
      negativePrompt: row.negative_prompt,
      narration: row.narration,
      continuity: parseJson<SceneContinuityRef[]>(row.continuity_json, []),
      props: parseJson<SceneProp[]>(row.props_json, []),
      updatedAt: row.updated_at,
    }))
}

function removeRow(
  db: AppDatabase,
  logger: Logger,
  id: unknown,
  label: string,
  table: 'world_entries' | 'lore_entries' | 'character_relationships',
): Result<{ id: string }> {
  const parsed = validateId(id, label)
  if (!parsed.ok) return parsed
  const deleted = db.run(`DELETE FROM ${table} WHERE id = ?`, parsed.data)
  if (deleted.changes !== 1) return { ok: false, error: { code: 'not_found', message: `Không tìm thấy ${label}.` } }
  logger.info('story', 'row removed', { table, id: parsed.data })
  return { ok: true, data: { id: parsed.data } }
}

function newId(prefix: string): string {
  return `${prefix}_${randomUUID()}`
}

function record(input: unknown): Record<string, unknown> | null {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return null
  return input as Record<string, unknown>
}

function invalid<T>(): Result<T> {
  return { ok: false, error: { code: 'validation', message: 'Dữ liệu không hợp lệ.' } }
}

function text(value: unknown, label: string, max: number, optional: boolean): Result<string> {
  if (value === undefined || value === null) value = ''
  if (typeof value !== 'string') return { ok: false, error: { code: 'validation', message: `${label} không hợp lệ.` } }
  const trimmed = value.trim()
  if (!optional && trimmed.length === 0) {
    return { ok: false, error: { code: 'validation', message: `Nhập ${label}.` } }
  }
  if (trimmed.length > max) return { ok: false, error: { code: 'validation', message: `${label} tối đa ${max} ký tự.` } }
  return { ok: true, data: trimmed }
}

function positiveInt(value: unknown, label: string): Result<number> {
  const number = typeof value === 'number' ? value : Number(value)
  if (!Number.isInteger(number) || number < 1 || number > 999) {
    return { ok: false, error: { code: 'validation', message: `${label} phải là số từ 1 đến 999.` } }
  }
  return { ok: true, data: number }
}

function optionalInt(value: unknown, label: string): Result<number | null> {
  if (value === undefined || value === null || value === '') return { ok: true, data: null }
  const number = typeof value === 'number' ? value : Number(value)
  if (!Number.isInteger(number) || number < -1000 || number > 9999) {
    return { ok: false, error: { code: 'validation', message: `${label} không hợp lệ.` } }
  }
  return { ok: true, data: number }
}

function stringList(value: unknown, maxItems: number, maxItem: number): Result<string[]> {
  if (value === undefined || value === null) return { ok: true, data: [] }
  if (!Array.isArray(value)) return { ok: false, error: { code: 'validation', message: 'Danh sách ảnh tham chiếu không hợp lệ.' } }
  if (value.length > maxItems) {
    return { ok: false, error: { code: 'validation', message: `Tối đa ${maxItems} ảnh tham chiếu.` } }
  }
  const items: string[] = []
  for (const item of value) {
    if (typeof item !== 'string' || item.trim().length === 0 || item.trim().length > maxItem || /[\r\n]/.test(item)) {
      return { ok: false, error: { code: 'validation', message: 'Đường dẫn ảnh tham chiếu không hợp lệ.' } }
    }
    items.push(item.trim())
  }
  return { ok: true, data: items }
}

function parseCast(value: unknown): Result<SceneCastMember[]> {
  if (value === undefined || value === null) return { ok: true, data: [] }
  if (!Array.isArray(value)) return { ok: false, error: { code: 'validation', message: 'Danh sách nhân vật trong cảnh không hợp lệ.' } }
  const cast: SceneCastMember[] = []
  for (const item of value) {
    const row = record(item)
    if (!row) return { ok: false, error: { code: 'validation', message: 'Nhân vật trong cảnh không hợp lệ.' } }
    const id = validateId(row.characterId, 'Nhân vật')
    if (!id.ok) return id
    const outfit = text(row.outfit, 'Trang phục cảnh', 500, true)
    if (!outfit.ok) return outfit
    const hair = text(row.hairColor, 'Màu tóc cảnh', 80, true)
    if (!hair.ok) return hair
    cast.push({ characterId: id.data, outfit: outfit.data, hairColor: hair.data })
  }
  return { ok: true, data: cast }
}

function parseContinuity(value: unknown): Result<SceneContinuityRef[]> {
  if (value === undefined || value === null) return { ok: true, data: [] }
  if (!Array.isArray(value)) return { ok: false, error: { code: 'validation', message: 'Continuity references không hợp lệ.' } }
  const refs: SceneContinuityRef[] = []
  for (const item of value) {
    const row = record(item)
    if (!row || !LINKS.includes(row.type as ContinuityType)) {
      return { ok: false, error: { code: 'validation', message: 'Loại continuity không hợp lệ.' } }
    }
    const sceneId = row.sceneId === undefined || row.sceneId === null || row.sceneId === '' ? '' : row.sceneId
    if (sceneId !== '') {
      const parsed = validateId(sceneId, 'Cảnh liên kết')
      if (!parsed.ok) return parsed
    }
    const characterId = row.characterId === undefined || row.characterId === null || row.characterId === '' ? '' : row.characterId
    if (characterId !== '') {
      const parsed = validateId(characterId, 'Nhân vật')
      if (!parsed.ok) return parsed
    }
    const prop = text(row.prop, 'Đạo cụ', 80, true)
    if (!prop.ok) return prop
    const note = text(row.note, 'Ghi chú liên kết', 200, true)
    if (!note.ok) return note
    refs.push({
      type: row.type as ContinuityType,
      sceneId: String(sceneId),
      prop: prop.data,
      characterId: String(characterId),
      note: note.data,
    })
  }
  return { ok: true, data: refs }
}

function parseProps(value: unknown): Result<SceneProp[]> {
  if (value === undefined || value === null) return { ok: true, data: [] }
  if (!Array.isArray(value)) return { ok: false, error: { code: 'validation', message: 'Danh sách đạo cụ không hợp lệ.' } }
  const props: SceneProp[] = []
  for (const item of value) {
    const row = record(item)
    if (!row) return { ok: false, error: { code: 'validation', message: 'Đạo cụ không hợp lệ.' } }
    const name = text(row.name, 'Tên đạo cụ', 80, false)
    if (!name.ok) return name
    const state = text(row.state, 'Trạng thái đạo cụ', 120, false)
    if (!state.ok) return state
    props.push({ name: name.data, state: state.data })
  }
  return { ok: true, data: props }
}

function parseJson<T>(value: string, fallback: T): T {
  try {
    return JSON.parse(value) as T
  } catch {
    return fallback
  }
}
