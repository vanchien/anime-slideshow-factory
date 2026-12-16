import { useEffect, useState } from 'react'
import type { CharacterRecord, ProjectRecord, StoryBundle } from '../../../shared/types'

const blank = {
  id: '',
  name: '',
  age: '',
  gender: '',
  appearance: '',
  hairColor: '',
  hairStyle: '',
  eyes: '',
  outfit: '',
  accessories: '',
  personality: '',
  voice: '',
  referenceImages: '',
  negativePrompt: '',
  characterLock: false,
  debutEpisode: '',
  exitEpisode: '',
}

export function CharactersScreen() {
  const [projects, setProjects] = useState<ProjectRecord[]>([])
  const [projectId, setProjectId] = useState('')
  const [bundle, setBundle] = useState<StoryBundle | null>(null)
  const [form, setForm] = useState(blank)
  const [fromId, setFromId] = useState('')
  const [toId, setToId] = useState('')
  const [kind, setKind] = useState<'ally' | 'rival' | 'family' | 'mentor' | 'cannot_meet' | 'other'>('ally')
  const [note, setNote] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  const load = async (id = projectId) => {
    if (!id) return
    const result = await window.asf!.story.get(id)
    if (!result.ok) return setError(result.error.message)
    setBundle(result.data)
    const ids = result.data.characters.map((character) => character.id)
    setFromId((current) => (current && ids.includes(current) ? current : ids[0] ?? ''))
    setToId((current) => (current && ids.includes(current) ? current : ids[1] ?? ids[0] ?? ''))
  }

  useEffect(() => {
    void window.asf!.projects.list().then((result) => {
      if (!result.ok) return setError(result.error.message)
      setProjects(result.data)
      const first = result.data[0]?.id ?? ''
      setProjectId(first)
      void load(first)
    })
  }, [])

  const edit = (character: CharacterRecord) => {
    setForm({
      id: character.id,
      name: character.name,
      age: character.age,
      gender: character.gender,
      appearance: character.appearance,
      hairColor: character.hairColor,
      hairStyle: character.hairStyle,
      eyes: character.eyes,
      outfit: character.outfit,
      accessories: character.accessories,
      personality: character.personality,
      voice: character.voice,
      referenceImages: character.referenceImages.join('\n'),
      negativePrompt: character.negativePrompt,
      characterLock: character.characterLock,
      debutEpisode: character.debutEpisode?.toString() ?? '',
      exitEpisode: character.exitEpisode?.toString() ?? '',
    })
  }

  const save = async () => {
    const result = await window.asf!.story.saveCharacter({
      id: form.id || undefined,
      projectId,
      name: form.name,
      age: form.age,
      gender: form.gender,
      appearance: form.appearance,
      hairColor: form.hairColor,
      hairStyle: form.hairStyle,
      eyes: form.eyes,
      outfit: form.outfit,
      accessories: form.accessories,
      personality: form.personality,
      voice: form.voice,
      referenceImages: form.referenceImages.split('\n').map((line) => line.trim()).filter(Boolean),
      negativePrompt: form.negativePrompt,
      characterLock: form.characterLock,
      debutEpisode: form.debutEpisode === '' ? null : Number(form.debutEpisode),
      exitEpisode: form.exitEpisode === '' ? null : Number(form.exitEpisode),
    })
    if (!result.ok) return setError(result.error.message)
    setError(null)
    setNotice(`Đã lưu ${result.data.name}. Character ID cố định: ${result.data.id}`)
    setForm({ ...form, id: result.data.id })
    await load()
  }

  const saveRelation = async () => {
    const result = await window.asf!.story.saveRelationship({ projectId, fromId, toId, kind, note })
    if (!result.ok) return setError(result.error.message)
    setNote('')
    setNotice('Đã lưu quan hệ. Quan hệ cannot_meet chỉ được checker báo, không tự xóa nhân vật khỏi cảnh.')
    await load()
  }

  if (projects.length === 0) return <p className="muted">Tạo một project trước khi thêm nhân vật.</p>

  return (
    <div className="stack">
      <div className="page-head">
        <p>Character Bible giữ ID cố định. Character Lock đưa ngoại hình vào prompt nháp và làm checker soi trang phục, tóc.</p>
      </div>
      {error ? <div className="banner">{error}</div> : null}
      {notice ? <div className="notice">{notice}</div> : null}
      <label className="field">
        <span>Project</span>
        <select value={projectId} onChange={(event) => { setProjectId(event.target.value); void load(event.target.value) }}>
          {projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
        </select>
      </label>
      <div className="row">
        {bundle?.characters.map((character) => (
          <button type="button" className="btn" key={character.id} onClick={() => edit(character)}>
            {character.name}{character.characterLock ? ' · đã khóa' : ''}
          </button>
        ))}
        <button type="button" className="btn" onClick={() => setForm(blank)}>Nhân vật mới</button>
      </div>
      <form className="panel stack" onSubmit={(event) => { event.preventDefault(); void save() }}>
        <strong>Character Bible</strong>
        <p className="muted">Character ID: {form.id || 'sẽ được tạo khi lưu và không đổi về sau'}</p>
        <Text label="Tên" value={form.name} onChange={(name) => setForm({ ...form, name })} />
        <Text label="Tuổi" value={form.age} onChange={(age) => setForm({ ...form, age })} />
        <Text label="Giới tính nhân vật trong truyện" value={form.gender} onChange={(gender) => setForm({ ...form, gender })} />
        <Text label="Ngoại hình" value={form.appearance} onChange={(appearance) => setForm({ ...form, appearance })} area />
        <Text label="Màu tóc" value={form.hairColor} onChange={(hairColor) => setForm({ ...form, hairColor })} />
        <Text label="Kiểu tóc" value={form.hairStyle} onChange={(hairStyle) => setForm({ ...form, hairStyle })} />
        <Text label="Mắt" value={form.eyes} onChange={(eyes) => setForm({ ...form, eyes })} />
        <Text label="Trang phục" value={form.outfit} onChange={(outfit) => setForm({ ...form, outfit })} />
        <Text label="Phụ kiện" value={form.accessories} onChange={(accessories) => setForm({ ...form, accessories })} />
        <Text label="Tính cách" value={form.personality} onChange={(personality) => setForm({ ...form, personality })} area />
        <Text label="Giọng nói" value={form.voice} onChange={(voice) => setForm({ ...form, voice })} />
        <Text label="Reference images, mỗi dòng một đường dẫn" value={form.referenceImages} onChange={(referenceImages) => setForm({ ...form, referenceImages })} area />
        <Text label="Negative prompt" value={form.negativePrompt} onChange={(negativePrompt) => setForm({ ...form, negativePrompt })} area />
        <Text label="Tập ra mắt" value={form.debutEpisode} onChange={(debutEpisode) => setForm({ ...form, debutEpisode })} />
        <Text label="Tập rời truyện" value={form.exitEpisode} onChange={(exitEpisode) => setForm({ ...form, exitEpisode })} />
        <label className="row">
          <input type="checkbox" checked={form.characterLock} onChange={(event) => setForm({ ...form, characterLock: event.target.checked })} />
          <span>Character Lock</span>
        </label>
        <button type="submit" className="btn-primary">Lưu nhân vật</button>
      </form>
      <section className="panel stack">
        <strong>Character Relationships</strong>
        {bundle?.relationships.map((relation) => (
          <p key={relation.id}>{relation.kind}: {relation.fromId} → {relation.toId} {relation.note}</p>
        ))}
        <label className="field">
          <span>Từ</span>
          <select value={fromId} onChange={(event) => setFromId(event.target.value)}>
            {bundle?.characters.map((character) => <option key={character.id} value={character.id}>{character.name}</option>)}
          </select>
        </label>
        <label className="field">
          <span>Tới</span>
          <select value={toId} onChange={(event) => setToId(event.target.value)}>
            {bundle?.characters.map((character) => <option key={character.id} value={character.id}>{character.name}</option>)}
          </select>
        </label>
        <label className="field">
          <span>Loại</span>
          <select value={kind} onChange={(event) => setKind(event.target.value as typeof kind)}>
            <option value="ally">ally</option>
            <option value="rival">rival</option>
            <option value="family">family</option>
            <option value="mentor">mentor</option>
            <option value="cannot_meet">cannot_meet</option>
            <option value="other">other</option>
          </select>
        </label>
        <Text label="Ghi chú" value={note} onChange={setNote} />
        <button type="button" className="btn" onClick={() => void saveRelation()} disabled={(bundle?.characters.length ?? 0) < 2}>
          Lưu quan hệ
        </button>
      </section>
    </div>
  )
}

function Text({ label, value, onChange, area }: { label: string; value: string; onChange: (value: string) => void; area?: boolean }) {
  return (
    <label className="field">
      <span>{label}</span>
      {area ? <textarea value={value} onChange={(event) => onChange(event.target.value)} /> : <input value={value} onChange={(event) => onChange(event.target.value)} />}
    </label>
  )
}
