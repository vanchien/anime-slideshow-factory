import { useEffect, useState } from 'react'
import type { ProjectRecord, StoryBundle } from '../../../shared/types'

const emptySeries = { premise: '', tone: '', themes: '', ending: '', rules: '' }

export function StoryScreen() {
  const [projects, setProjects] = useState<ProjectRecord[]>([])
  const [projectId, setProjectId] = useState('')
  const [bundle, setBundle] = useState<StoryBundle | null>(null)
  const [series, setSeries] = useState(emptySeries)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  const loadProjects = async () => {
    const result = await window.asf!.projects.list()
    if (!result.ok) return setError(result.error.message)
    setProjects(result.data)
    setProjectId((current) => current || result.data[0]?.id || '')
  }

  const loadBundle = async (id: string) => {
    if (!id) {
      setBundle(null)
      return
    }
    const result = await window.asf!.story.get(id)
    if (!result.ok) return setError(result.error.message)
    setError(null)
    setBundle(result.data)
    setSeries({
      premise: result.data.series.premise,
      tone: result.data.series.tone,
      themes: result.data.series.themes,
      ending: result.data.series.ending,
      rules: result.data.series.rules,
    })
  }

  useEffect(() => {
    void loadProjects()
  }, [])

  useEffect(() => {
    void loadBundle(projectId)
  }, [projectId])

  const saveSeries = async () => {
    const result = await window.asf!.story.saveSeries({ projectId, ...series })
    if (!result.ok) return setError(result.error.message)
    setNotice('Đã lưu Series Bible. Đoạn quy tắc chỉ được lưu, không tự sửa cảnh.')
    await loadBundle(projectId)
  }

  if (projects.length === 0) {
    return <p className="muted">Tạo một project trước khi lập series.</p>
  }

  return (
    <div className="stack">
      <div className="page-head">
        <p>
          Series Bible, World Bible, Lore, kế hoạch tập và chương của một series dài. Checker không
          đọc đoạn văn quy tắc để tự viết lại cốt truyện.
        </p>
      </div>
      {error ? <div className="banner">{error}</div> : null}
      {notice ? <div className="notice">{notice}</div> : null}
      <label className="field">
        <span>Project</span>
        <select value={projectId} onChange={(event) => setProjectId(event.target.value)}>
          {projects.map((project) => (
            <option key={project.id} value={project.id}>
              {project.name}
            </option>
          ))}
        </select>
      </label>
      <form
        className="panel stack"
        onSubmit={(event) => {
          event.preventDefault()
          void saveSeries()
        }}
      >
        <strong>Series Bible</strong>
        <Field label="Tiền đề" value={series.premise} onChange={(premise) => setSeries({ ...series, premise })} />
        <Field label="Giọng điệu" value={series.tone} onChange={(tone) => setSeries({ ...series, tone })} />
        <Field label="Chủ đề" value={series.themes} onChange={(themes) => setSeries({ ...series, themes })} />
        <Field label="Hướng kết" value={series.ending} onChange={(ending) => setSeries({ ...series, ending })} area />
        <Field label="Quy tắc ghi nhớ, không tự thi hành" value={series.rules} onChange={(rules) => setSeries({ ...series, rules })} area />
        <button type="submit" className="btn-primary">Lưu series</button>
      </form>
      {bundle ? <WorldBlock projectId={projectId} bundle={bundle} onSaved={() => void loadBundle(projectId)} onError={setError} /> : null}
      {bundle ? <LoreBlock projectId={projectId} bundle={bundle} onSaved={() => void loadBundle(projectId)} onError={setError} /> : null}
      {bundle ? <EpisodeBlock projectId={projectId} bundle={bundle} onSaved={() => void loadBundle(projectId)} onError={setError} /> : null}
      {bundle ? <ChapterBlock projectId={projectId} bundle={bundle} onSaved={() => void loadBundle(projectId)} onError={setError} /> : null}
    </div>
  )
}

function WorldBlock({
  projectId,
  bundle,
  onSaved,
  onError,
}: {
  projectId: string
  bundle: StoryBundle
  onSaved: () => void
  onError: (message: string) => void
}) {
  const [name, setName] = useState('')
  const [kind, setKind] = useState<'place' | 'era' | 'rule'>('place')
  const [description, setDescription] = useState('')
  const save = async () => {
    const result = await window.asf!.story.saveWorld({ projectId, name, kind, description })
    if (!result.ok) return onError(result.error.message)
    setName('')
    setDescription('')
    onSaved()
  }
  return (
    <section className="panel stack">
      <strong>World Bible</strong>
      {bundle.world.map((entry) => (
        <p key={entry.id}>{entry.kind}: {entry.name} — {entry.description || 'chưa có mô tả'}</p>
      ))}
      <Field label="Tên" value={name} onChange={setName} />
      <label className="field">
        <span>Loại</span>
        <select value={kind} onChange={(event) => setKind(event.target.value as 'place' | 'era' | 'rule')}>
          <option value="place">place</option>
          <option value="era">era</option>
          <option value="rule">rule</option>
        </select>
      </label>
      <Field label="Mô tả" value={description} onChange={setDescription} area />
      <button type="button" className="btn" onClick={() => void save()}>Thêm world entry</button>
    </section>
  )
}

function LoreBlock({
  projectId,
  bundle,
  onSaved,
  onError,
}: {
  projectId: string
  bundle: StoryBundle
  onSaved: () => void
  onError: (message: string) => void
}) {
  const [title, setTitle] = useState('')
  const [body, setBody] = useState('')
  const save = async () => {
    const result = await window.asf!.story.saveLore({ projectId, title, body })
    if (!result.ok) return onError(result.error.message)
    setTitle('')
    setBody('')
    onSaved()
  }
  return (
    <section className="panel stack">
      <strong>Lore Manager</strong>
      {bundle.lore.map((entry) => (
        <p key={entry.id}><b>{entry.title}</b> — {entry.body}</p>
      ))}
      <Field label="Tiêu đề" value={title} onChange={setTitle} />
      <Field label="Nội dung" value={body} onChange={setBody} area />
      <button type="button" className="btn" onClick={() => void save()}>Thêm lore</button>
    </section>
  )
}

function EpisodeBlock({
  projectId,
  bundle,
  onSaved,
  onError,
}: {
  projectId: string
  bundle: StoryBundle
  onSaved: () => void
  onError: (message: string) => void
}) {
  const [number, setNumber] = useState('1')
  const [title, setTitle] = useState('')
  const [summary, setSummary] = useState('')
  const save = async () => {
    const result = await window.asf!.story.saveEpisode({
      projectId,
      number: Number(number),
      title,
      summary,
    })
    if (!result.ok) return onError(result.error.message)
    setTitle('')
    setSummary('')
    onSaved()
  }
  return (
    <section className="panel stack">
      <strong>Episode Planner</strong>
      {bundle.episodes.map((episode) => (
        <p key={episode.id}>Tập {episode.number}: {episode.title}</p>
      ))}
      <Field label="Số tập" value={number} onChange={setNumber} />
      <Field label="Tên tập" value={title} onChange={setTitle} />
      <Field label="Tóm tắt" value={summary} onChange={setSummary} area />
      <button type="button" className="btn" onClick={() => void save()}>Thêm tập</button>
    </section>
  )
}

function ChapterBlock({
  projectId,
  bundle,
  onSaved,
  onError,
}: {
  projectId: string
  bundle: StoryBundle
  onSaved: () => void
  onError: (message: string) => void
}) {
  const [episodeId, setEpisodeId] = useState(bundle.episodes[0]?.id ?? '')
  const [number, setNumber] = useState('1')
  const [title, setTitle] = useState('')
  const [summary, setSummary] = useState('')
  useEffect(() => {
    setEpisodeId((current) => current || bundle.episodes[0]?.id || '')
  }, [bundle.episodes])
  const save = async () => {
    const result = await window.asf!.story.saveChapter({
      projectId,
      episodeId,
      number: Number(number),
      title,
      summary,
    })
    if (!result.ok) return onError(result.error.message)
    setTitle('')
    setSummary('')
    onSaved()
  }
  return (
    <section className="panel stack">
      <strong>Chapter Planner</strong>
      {bundle.chapters.map((chapter) => (
        <p key={chapter.id}>Chương {chapter.number}: {chapter.title}</p>
      ))}
      <label className="field">
        <span>Tập</span>
        <select value={episodeId} onChange={(event) => setEpisodeId(event.target.value)}>
          {bundle.episodes.map((episode) => (
            <option key={episode.id} value={episode.id}>Tập {episode.number}: {episode.title}</option>
          ))}
        </select>
      </label>
      <Field label="Số chương" value={number} onChange={setNumber} />
      <Field label="Tên chương" value={title} onChange={setTitle} />
      <Field label="Tóm tắt" value={summary} onChange={setSummary} area />
      <button type="button" className="btn" onClick={() => void save()} disabled={bundle.episodes.length === 0}>
        Thêm chương
      </button>
    </section>
  )
}

function Field({
  label,
  value,
  onChange,
  area,
}: {
  label: string
  value: string
  onChange: (value: string) => void
  area?: boolean
}) {
  return (
    <label className="field">
      <span>{label}</span>
      {area ? (
        <textarea value={value} onChange={(event) => onChange(event.target.value)} />
      ) : (
        <input value={value} onChange={(event) => onChange(event.target.value)} />
      )}
    </label>
  )
}
