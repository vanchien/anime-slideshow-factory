import { useEffect, useState } from 'react'
import type { ContinuityFinding, ProjectRecord, ScenePlan, StoryBundle } from '../../../shared/types'
import { SceneProduction } from './SceneProduction'

const blank = {
  id: '',
  episodeId: '',
  chapterId: '',
  number: '1',
  title: '',
  content: '',
  setting: '',
  placeId: '',
  timeLabel: '',
  timeOrder: '',
  action: '',
  emotion: '',
  camera: '',
  lighting: '',
  imagePrompt: '',
  negativePrompt: '',
  narration: '',
}

export function SceneStudioScreen() {
  const [projects, setProjects] = useState<ProjectRecord[]>([])
  const [projectId, setProjectId] = useState('')
  const [bundle, setBundle] = useState<StoryBundle | null>(null)
  const [form, setForm] = useState(blank)
  const [cast, setCast] = useState<Record<string, { on: boolean; outfit: string; hairColor: string }>>({})
  const [props, setProps] = useState<{ name: string; state: string }[]>([])
  const [continuity, setContinuity] = useState<ScenePlan['continuity']>([])
  const [findings, setFindings] = useState<ContinuityFinding[] | null>(null)
  const [exported, setExported] = useState('')
  const [confirmApply, setConfirmApply] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  const load = async (id = projectId) => {
    if (!id) return
    const result = await window.asf!.story.get(id)
    if (!result.ok) return setError(result.error.message)
    setBundle(result.data)
    setForm((current) => ({
      ...current,
      episodeId: current.episodeId || result.data.episodes[0]?.id || '',
      chapterId: current.chapterId || result.data.chapters[0]?.id || '',
    }))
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

  const edit = (scene: ScenePlan) => {
    setForm({
      id: scene.id,
      episodeId: scene.episodeId ?? '',
      chapterId: scene.chapterId ?? '',
      number: String(scene.number),
      title: scene.title,
      content: scene.content,
      setting: scene.setting,
      placeId: scene.placeId ?? '',
      timeLabel: scene.timeLabel,
      timeOrder: scene.timeOrder?.toString() ?? '',
      action: scene.action,
      emotion: scene.emotion,
      camera: scene.camera,
      lighting: scene.lighting,
      imagePrompt: scene.imagePrompt,
      negativePrompt: scene.negativePrompt,
      narration: scene.narration,
    })
    const next: Record<string, { on: boolean; outfit: string; hairColor: string }> = {}
    for (const member of scene.cast) next[member.characterId] = { on: true, outfit: member.outfit, hairColor: member.hairColor }
    setCast(next)
    setProps(scene.props)
    setContinuity(scene.continuity)
  }

  const save = async () => {
    const result = await window.asf!.story.saveScene({
      id: form.id || undefined,
      projectId,
      episodeId: form.episodeId,
      chapterId: form.chapterId,
      number: Number(form.number),
      title: form.title,
      content: form.content,
      setting: form.setting,
      placeId: form.placeId || undefined,
      timeLabel: form.timeLabel,
      timeOrder: form.timeOrder === '' ? null : Number(form.timeOrder),
      cast: Object.entries(cast)
        .filter(([, value]) => value.on)
        .map(([characterId, value]) => ({ characterId, outfit: value.outfit, hairColor: value.hairColor })),
      action: form.action,
      emotion: form.emotion,
      camera: form.camera,
      lighting: form.lighting,
      imagePrompt: form.imagePrompt,
      negativePrompt: form.negativePrompt,
      narration: form.narration,
      continuity,
      props,
    })
    if (!result.ok) return setError(result.error.message)
    setError(null)
    setNotice(`Đã lưu cảnh ${result.data.id}. Nội dung không bị checker tự sửa.`)
    setForm({ ...form, id: result.data.id })
    await load()
  }

  const check = async () => {
    const result = await window.asf!.story.check(projectId)
    if (!result.ok) return setError(result.error.message)
    setFindings(result.data)
    setNotice('Đã kiểm tra. Không có cảnh nào bị viết lại.')
    await load()
  }

  const exportJson = async () => {
    const result = await window.asf!.story.prompts(projectId)
    if (!result.ok) return setError(result.error.message)
    setExported(JSON.stringify(result.data, null, 2))
  }

  const apply = async () => {
    if (!form.id) return setError('Hãy lưu cảnh trước khi điền prompt.')
    const result = await window.asf!.story.applyPrompt({ sceneId: form.id, confirm: confirmApply })
    if (!result.ok) return setError(result.error.message)
    setNotice('Đã điền prompt vào ô còn trống. Prompt đã có sẵn được giữ nguyên.')
    edit(result.data)
    await load()
  }

  if (projects.length === 0) return <p className="muted">Tạo một project trước khi lập cảnh.</p>

  const chapters = bundle?.chapters.filter((chapter) => chapter.episodeId === form.episodeId) ?? []
  const places = bundle?.world.filter((entry) => entry.kind === 'place') ?? []

  return (
    <div className="stack">
      <div className="page-head">
        <p>
          Scene Planner lưu nội dung, bối cảnh, thời gian, nhân vật, hành động, cảm xúc, góc máy, ánh sáng,
          prompt và narration. Continuity Checker chỉ báo lỗi. Nó không tự sửa cốt truyện.
        </p>
      </div>
      {error ? <div className="banner">{error}</div> : null}
      {notice ? <div className="notice">{notice}</div> : null}
      <label className="field">
        <span>Project</span>
        <select value={projectId} onChange={(event) => { setProjectId(event.target.value); setForm(blank); void load(event.target.value) }}>
          {projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
        </select>
      </label>
      <strong>Danh sách cảnh</strong>
      <div className="row">
        {bundle?.scenes.map((scene) => (
          <button type="button" className="btn" key={scene.id} onClick={() => edit(scene)}>
            {scene.number}. {scene.title}
          </button>
        ))}
      </div>
      <SceneProduction sceneId={form.id} />
      <form className="panel stack" onSubmit={(event) => { event.preventDefault(); void save() }}>
        <strong>Scene Planner</strong>
        <p className="muted">Scene ID: {form.id || 'sẽ được tạo khi lưu'}</p>
        <label className="field">
          <span>Tập</span>
          <select value={form.episodeId} onChange={(event) => setForm({ ...form, episodeId: event.target.value, chapterId: '' })}>
            {bundle?.episodes.map((episode) => <option key={episode.id} value={episode.id}>Tập {episode.number}</option>)}
          </select>
        </label>
        <label className="field">
          <span>Chương</span>
          <select value={form.chapterId} onChange={(event) => setForm({ ...form, chapterId: event.target.value })}>
            {chapters.map((chapter) => <option key={chapter.id} value={chapter.id}>Chương {chapter.number}: {chapter.title}</option>)}
          </select>
        </label>
        <Input label="Số cảnh" value={form.number} onChange={(number) => setForm({ ...form, number })} />
        <Input label="Tên cảnh" value={form.title} onChange={(title) => setForm({ ...form, title })} />
        <Input label="Nội dung" value={form.content} onChange={(content) => setForm({ ...form, content })} area />
        <Input label="Bối cảnh" value={form.setting} onChange={(setting) => setForm({ ...form, setting })} />
        <label className="field">
          <span>Địa điểm trong World Bible</span>
          <select value={form.placeId} onChange={(event) => setForm({ ...form, placeId: event.target.value })}>
            <option value="">Không gắn</option>
            {places.map((place) => <option key={place.id} value={place.id}>{place.name}</option>)}
          </select>
        </label>
        <Input label="Thời gian" value={form.timeLabel} onChange={(timeLabel) => setForm({ ...form, timeLabel })} />
        <Input label="Thứ tự thời gian" value={form.timeOrder} onChange={(timeOrder) => setForm({ ...form, timeOrder })} />
        <Input label="Hành động" value={form.action} onChange={(action) => setForm({ ...form, action })} />
        <Input label="Cảm xúc" value={form.emotion} onChange={(emotion) => setForm({ ...form, emotion })} />
        <Input label="Góc máy" value={form.camera} onChange={(camera) => setForm({ ...form, camera })} />
        <Input label="Ánh sáng" value={form.lighting} onChange={(lighting) => setForm({ ...form, lighting })} />
        <Input label="Image prompt" value={form.imagePrompt} onChange={(imagePrompt) => setForm({ ...form, imagePrompt })} area />
        <Input label="Negative prompt" value={form.negativePrompt} onChange={(negativePrompt) => setForm({ ...form, negativePrompt })} area />
        <Input label="Narration text" value={form.narration} onChange={(narration) => setForm({ ...form, narration })} area />
        <strong>Nhân vật xuất hiện</strong>
        {bundle?.characters.map((character) => {
          const member = cast[character.id] ?? { on: false, outfit: '', hairColor: '' }
          return (
            <div key={character.id} className="stack">
              <label className="row">
                <input
                  type="checkbox"
                  checked={member.on}
                  onChange={(event) => setCast({ ...cast, [character.id]: { ...member, on: event.target.checked } })}
                />
                <span>{character.name}</span>
              </label>
              {member.on ? (
                <div className="grid-2">
                  <Input label="Trang phục trong cảnh" value={member.outfit} onChange={(outfit) => setCast({ ...cast, [character.id]: { ...member, outfit } })} />
                  <Input label="Màu tóc trong cảnh" value={member.hairColor} onChange={(hairColor) => setCast({ ...cast, [character.id]: { ...member, hairColor } })} />
                </div>
              ) : null}
            </div>
          )
        })}
        <PropEditor props={props} onChange={setProps} />
        <ContinuityEditor continuity={continuity} scenes={bundle?.scenes ?? []} characters={bundle?.characters ?? []} onChange={setContinuity} />
        <button type="submit" className="btn-primary">Lưu cảnh</button>
      </form>
      <section className="panel stack">
        <strong>Continuity Checker</strong>
        <button type="button" className="btn" onClick={() => void check()}>Kiểm tra liên tục</button>
        {findings ? (
          findings.length === 0 ? <p>Không thấy mâu thuẫn theo các quy tắc đã cấu hình.</p> : (
            findings.map((finding, index) => (
              <p key={`${finding.sceneId}-${finding.code}-${index}`}>{finding.code}: {finding.message}</p>
            ))
          )
        ) : <p className="muted">Chưa chạy.</p>}
      </section>
      <section className="panel stack">
        <strong>Prompt Generator</strong>
        <label className="row">
          <input type="checkbox" checked={confirmApply} onChange={(event) => setConfirmApply(event.target.checked)} />
          <span>Tôi xác nhận điền prompt nháp vào các ô còn trống</span>
        </label>
        <div className="row">
          <button type="button" className="btn" onClick={() => void apply()}>Điền prompt đã xác nhận</button>
          <button type="button" className="btn-primary" onClick={() => void exportJson()}>Xuất JSON prompt cảnh</button>
        </div>
        {exported ? <textarea readOnly value={exported} /> : null}
      </section>
    </div>
  )
}

function PropEditor({ props, onChange }: { props: { name: string; state: string }[]; onChange: (props: { name: string; state: string }[]) => void }) {
  const [name, setName] = useState('')
  const [state, setState] = useState('')
  return (
    <div className="stack">
      <strong>Đạo cụ</strong>
      {props.map((prop, index) => <p key={`${prop.name}-${index}`}>{prop.name}: {prop.state}</p>)}
      <div className="grid-2">
        <Input label="Tên đạo cụ" value={name} onChange={setName} />
        <Input label="Trạng thái" value={state} onChange={setState} />
      </div>
      <button type="button" className="btn" onClick={() => { if (!name.trim() || !state.trim()) return; onChange([...props, { name: name.trim(), state: state.trim() }]); setName(''); setState('') }}>
        Thêm đạo cụ
      </button>
    </div>
  )
}

function ContinuityEditor({
  continuity,
  scenes,
  characters,
  onChange,
}: {
  continuity: ScenePlan['continuity']
  scenes: ScenePlan[]
  characters: StoryBundle['characters']
  onChange: (value: ScenePlan['continuity']) => void
}) {
  const [type, setType] = useState<ScenePlan['continuity'][number]['type']>('continues')
  const [sceneId, setSceneId] = useState(scenes[0]?.id ?? '')
  const [prop, setProp] = useState('')
  const [characterId, setCharacterId] = useState(characters[0]?.id ?? '')
  const [note, setNote] = useState('')
  return (
    <div className="stack">
      <strong>Continuity references</strong>
      {continuity.map((ref, index) => (
        <p key={`${ref.type}-${index}`}>{ref.type} → {ref.sceneId || ref.characterId || ref.prop} {ref.note}</p>
      ))}
      <label className="field">
        <span>Loại</span>
        <select value={type} onChange={(event) => setType(event.target.value as ScenePlan['continuity'][number]['type'])}>
          <option value="continues">continues</option>
          <option value="same_moment">same_moment</option>
          <option value="location_change">location_change</option>
          <option value="time_skip">time_skip</option>
          <option value="prop_change">prop_change</option>
          <option value="forbids_character">forbids_character</option>
        </select>
      </label>
      <label className="field">
        <span>Cảnh liên kết</span>
        <select value={sceneId} onChange={(event) => setSceneId(event.target.value)}>
          <option value="">Không chọn</option>
          {scenes.map((scene) => <option key={scene.id} value={scene.id}>{scene.number}. {scene.title}</option>)}
        </select>
      </label>
      <Input label="Đạo cụ của quy tắc" value={prop} onChange={setProp} />
      <label className="field">
        <span>Nhân vật của quy tắc</span>
        <select value={characterId} onChange={(event) => setCharacterId(event.target.value)}>
          <option value="">Không chọn</option>
          {characters.map((character) => <option key={character.id} value={character.id}>{character.name}</option>)}
        </select>
      </label>
      <Input label="Ghi chú" value={note} onChange={setNote} />
      <button
        type="button"
        className="btn"
        onClick={() => {
          onChange([...continuity, { type, sceneId, prop, characterId, note }])
          setNote('')
        }}
      >
        Thêm liên kết
      </button>
    </div>
  )
}

function Input({ label, value, onChange, area }: { label: string; value: string; onChange: (value: string) => void; area?: boolean }) {
  return (
    <label className="field">
      <span>{label}</span>
      {area ? <textarea value={value} onChange={(event) => onChange(event.target.value)} /> : <input value={value} onChange={(event) => onChange(event.target.value)} />}
    </label>
  )
}
