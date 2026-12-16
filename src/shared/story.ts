export type WorldKind = 'place' | 'era' | 'rule'
export type RelationKind = 'ally' | 'rival' | 'family' | 'mentor' | 'cannot_meet' | 'other'
export type ContinuityType =
  | 'continues'
  | 'same_moment'
  | 'location_change'
  | 'time_skip'
  | 'prop_change'
  | 'forbids_character'

export interface SeriesBible {
  projectId: string
  premise: string
  tone: string
  themes: string
  ending: string
  rules: string
  updatedAt: string
}

export interface WorldEntry {
  id: string
  projectId: string
  name: string
  kind: WorldKind
  description: string
  updatedAt: string
}

export interface CharacterRecord {
  id: string
  projectId: string
  name: string
  age: string
  gender: string
  appearance: string
  hairColor: string
  hairStyle: string
  eyes: string
  outfit: string
  accessories: string
  personality: string
  voice: string
  referenceImages: string[]
  negativePrompt: string
  characterLock: boolean
  debutEpisode: number | null
  exitEpisode: number | null
  createdAt: string
  updatedAt: string
}

export interface RelationshipRecord {
  id: string
  projectId: string
  fromId: string
  toId: string
  kind: RelationKind
  note: string
  updatedAt: string
}

export interface LoreEntry {
  id: string
  projectId: string
  title: string
  body: string
  updatedAt: string
}

export interface ChapterRecord {
  id: string
  projectId: string
  episodeId: string
  number: number
  title: string
  summary: string
  createdAt: string
  updatedAt: string
}

export interface SceneCastMember {
  characterId: string
  outfit: string
  hairColor: string
}

export interface SceneProp {
  name: string
  state: string
}

export interface SceneContinuityRef {
  type: ContinuityType
  sceneId: string
  prop: string
  characterId: string
  note: string
}

export interface ScenePlan {
  id: string
  projectId: string
  episodeId: string | null
  chapterId: string | null
  number: number
  title: string
  content: string
  setting: string
  placeId: string | null
  timeLabel: string
  timeOrder: number | null
  cast: SceneCastMember[]
  action: string
  emotion: string
  camera: string
  lighting: string
  imagePrompt: string
  negativePrompt: string
  narration: string
  continuity: SceneContinuityRef[]
  props: SceneProp[]
  updatedAt: string
}

export interface StoryEpisode {
  id: string
  projectId: string
  number: number
  title: string
  summary: string
}

export interface StoryBundle {
  series: SeriesBible
  world: WorldEntry[]
  characters: CharacterRecord[]
  relationships: RelationshipRecord[]
  lore: LoreEntry[]
  episodes: StoryEpisode[]
  chapters: ChapterRecord[]
  scenes: ScenePlan[]
}

export interface ContinuityFinding {
  code: 'outfit' | 'hair' | 'wrong_scene' | 'time_place' | 'prop' | 'scene_link' | 'relationship'
  sceneId: string
  characterId: string | null
  message: string
}

export interface ScenePromptExport {
  projectId: string
  exportedAt: string
  scenes: Array<{
    sceneId: string
    projectId: string
    episodeId: string | null
    chapterId: string | null
    imagePrompt: string
    draftImagePrompt: string
    promptSource: 'stored' | 'draft'
    negativePrompt: string
    narration: string
    characterIds: string[]
  }>
}

export function checkContinuity(input: {
  scenes: ScenePlan[]
  episodes: StoryEpisode[]
  characters: CharacterRecord[]
  relationships: RelationshipRecord[]
  world: WorldEntry[]
}): ContinuityFinding[] {
  const findings: ContinuityFinding[] = []
  const episodeNumber = new Map(input.episodes.map((episode) => [episode.id, episode.number]))
  const characters = new Map(input.characters.map((character) => [character.id, character]))
  const places = new Set(input.world.filter((entry) => entry.kind === 'place').map((entry) => entry.id))
  const ordered = [...input.scenes].sort((a, b) => {
    const episodeDelta = (episodeNumber.get(a.episodeId ?? '') ?? 0) - (episodeNumber.get(b.episodeId ?? '') ?? 0)
    if (episodeDelta !== 0) return episodeDelta
    return a.number - b.number
  })
  const byId = new Map(ordered.map((scene) => [scene.id, scene]))

  for (const scene of ordered) {
    const episode = episodeNumber.get(scene.episodeId ?? '') ?? 0
    for (const member of scene.cast) {
      const character = characters.get(member.characterId)
      if (!character) {
        findings.push({
          code: 'wrong_scene',
          sceneId: scene.id,
          characterId: member.characterId,
          message: `Nhân vật ${member.characterId} không có trong Character Bible nhưng đang được ghi là có mặt.`,
        })
        continue
      }
      if (character.outfit && member.outfit && norm(character.outfit) !== norm(member.outfit)) {
        findings.push({
          code: 'outfit',
          sceneId: scene.id,
          characterId: character.id,
          message: character.characterLock
            ? `${character.name} đang mặc khác trang phục đã khóa trong bible (${character.outfit}).`
            : `${character.name} đang mặc khác trang phục trong bible (${character.outfit}).`,
        })
      }
      if (character.hairColor && member.hairColor && norm(character.hairColor) !== norm(member.hairColor)) {
        findings.push({
          code: 'hair',
          sceneId: scene.id,
          characterId: character.id,
          message: `${character.name} có màu tóc khác bible (${character.hairColor}).`,
        })
      }
      if (character.debutEpisode !== null && episode > 0 && episode < character.debutEpisode) {
        findings.push({
          code: 'wrong_scene',
          sceneId: scene.id,
          characterId: character.id,
          message: `${character.name} xuất hiện ở tập ${episode}, trước tập ra mắt ${character.debutEpisode}.`,
        })
      }
      if (character.exitEpisode !== null && episode > character.exitEpisode) {
        findings.push({
          code: 'wrong_scene',
          sceneId: scene.id,
          characterId: character.id,
          message: `${character.name} xuất hiện ở tập ${episode}, sau tập rời truyện ${character.exitEpisode}.`,
        })
      }
    }
    if (scene.placeId && !places.has(scene.placeId)) {
      findings.push({
        code: 'time_place',
        sceneId: scene.id,
        characterId: null,
        message: 'Địa điểm của cảnh không còn trong World Bible.',
      })
    }
    for (const ref of scene.continuity) {
      if (ref.type === 'forbids_character' && scene.cast.some((member) => member.characterId === ref.characterId)) {
        const name = characters.get(ref.characterId)?.name ?? ref.characterId
        findings.push({
          code: 'wrong_scene',
          sceneId: scene.id,
          characterId: ref.characterId || null,
          message: `${name} bị đánh dấu không được có mặt ở cảnh này.`,
        })
      }
      if (!ref.sceneId) continue
      const target = byId.get(ref.sceneId)
      if (!target) {
        findings.push({
          code: 'scene_link',
          sceneId: scene.id,
          characterId: null,
          message: `Liên kết ${ref.type} trỏ tới cảnh không tồn tại.`,
        })
        continue
      }
      if (ref.type === 'continues' && compareOrder(scene, target, episodeNumber) <= 0) {
        findings.push({
          code: 'scene_link',
          sceneId: scene.id,
          characterId: null,
          message: 'Liên kết continues phải trỏ về một cảnh đã xảy ra trước.',
        })
      }
      if (ref.type === 'continues' && bothDiffer(scene.setting, target.setting) && !hasType(scene, 'location_change')) {
        findings.push({
          code: 'time_place',
          sceneId: scene.id,
          characterId: null,
          message: 'Cảnh nối tiếp đổi địa điểm nhưng chưa có quy tắc location_change.',
        })
      }
      if (
        ref.type === 'continues' &&
        scene.timeOrder !== null &&
        target.timeOrder !== null &&
        scene.timeOrder < target.timeOrder &&
        !hasType(scene, 'time_skip')
      ) {
        findings.push({
          code: 'time_place',
          sceneId: scene.id,
          characterId: null,
          message: 'Thời gian của cảnh nối tiếp đi lùi và chưa có quy tắc time_skip.',
        })
      }
      if (ref.type === 'same_moment' && momentConflicts(scene, target)) {
        findings.push({
          code: 'time_place',
          sceneId: scene.id,
          characterId: null,
          message: 'Hai cảnh đánh dấu cùng thời điểm nhưng lệch thời gian hoặc địa điểm.',
        })
      }
    }
    const present = new Set(scene.cast.map((member) => member.characterId))
    for (const relation of input.relationships) {
      if (relation.kind !== 'cannot_meet') continue
      if (present.has(relation.fromId) && present.has(relation.toId)) {
        findings.push({
          code: 'relationship',
          sceneId: scene.id,
          characterId: relation.fromId,
          message: 'Hai nhân vật có quan hệ cannot_meet đang đứng cùng một cảnh.',
        })
      }
    }
  }

  const props = new Map<string, { state: string }>()
  for (const scene of ordered) {
    for (const prop of scene.props) {
      const key = norm(prop.name)
      if (!key) continue
      const previous = props.get(key)
      const allowed = scene.continuity.some(
        (ref) => ref.type === 'prop_change' && norm(ref.prop) === key,
      )
      if (previous && norm(previous.state) !== norm(prop.state) && !allowed) {
        findings.push({
          code: 'prop',
          sceneId: scene.id,
          characterId: null,
          message: `Đạo cụ "${prop.name}" đổi trạng thái từ "${previous.state}" sang "${prop.state}" khi chưa có quy tắc prop_change.`,
        })
      }
      props.set(key, { state: prop.state })
    }
  }
  return findings
}

export function draftScenePrompt(
  scene: ScenePlan,
  characters: CharacterRecord[],
): { imagePrompt: string; negativePrompt: string; source: 'stored' | 'draft' } {
  const byId = new Map(characters.map((character) => [character.id, character]))
  const locks = scene.cast
    .map((member) => byId.get(member.characterId))
    .filter((character): character is CharacterRecord => Boolean(character?.characterLock))
    .map((character) =>
      [
        `[${character.name}]`,
        character.appearance,
        character.hairColor && `tóc ${character.hairColor}`,
        character.hairStyle,
        character.eyes && `mắt ${character.eyes}`,
        character.outfit && `trang phục ${character.outfit}`,
        character.accessories,
      ]
        .filter(Boolean)
        .join(', '),
    )
  const draftBody = [scene.content, scene.action, scene.emotion, scene.setting, scene.timeLabel, scene.camera, scene.lighting]
    .map((part) => part.trim())
    .filter(Boolean)
    .join(', ')
  const draft = [draftBody, ...locks].filter(Boolean).join('\n')
  const stored = scene.imagePrompt.trim()
  const negatives = [
    scene.negativePrompt.trim(),
    ...scene.cast
      .map((member) => byId.get(member.characterId))
      .filter((character): character is CharacterRecord => Boolean(character?.characterLock && character.negativePrompt.trim()))
      .map((character) => character.negativePrompt.trim()),
  ].filter(Boolean)
  return {
    imagePrompt: stored || draft,
    negativePrompt: scene.negativePrompt.trim() || negatives.join(', '),
    source: stored ? 'stored' : 'draft',
  }
}

function norm(value: string): string {
  return value.trim().toLocaleLowerCase('vi').replace(/\s+/g, ' ')
}

function bothDiffer(left: string, right: string): boolean {
  return Boolean(left.trim() && right.trim() && norm(left) !== norm(right))
}

function hasType(scene: ScenePlan, type: ContinuityType): boolean {
  return scene.continuity.some((ref) => ref.type === type)
}

function compareOrder(
  source: ScenePlan,
  target: ScenePlan,
  episodes: Map<string, number>,
): number {
  const sourceEpisode = episodes.get(source.episodeId ?? '') ?? 0
  const targetEpisode = episodes.get(target.episodeId ?? '') ?? 0
  if (sourceEpisode !== targetEpisode) return sourceEpisode - targetEpisode
  return source.number - target.number
}

function momentConflicts(source: ScenePlan, target: ScenePlan): boolean {
  if (bothDiffer(source.setting, target.setting)) return true
  if (bothDiffer(source.timeLabel, target.timeLabel)) return true
  if (source.placeId && target.placeId && source.placeId !== target.placeId) return true
  if (source.timeOrder !== null && target.timeOrder !== null && source.timeOrder !== target.timeOrder) return true
  return false
}
