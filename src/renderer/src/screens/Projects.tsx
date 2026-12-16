import { useEffect, useState } from 'react'
import type { ProjectRecord } from '../../../shared/types'
import { formatWhen } from '../format'

export function ProjectsScreen({ onChanged }: { onChanged: () => void }) {
  const [projects, setProjects] = useState<ProjectRecord[]>([])
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [name, setName] = useState('')
  const [idea, setIdea] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [saving, setSaving] = useState(false)

  const load = async () => {
    const result = await window.asf!.projects.list()
    if (!result.ok) {
      setError(result.error.message)
      return
    }
    setProjects(result.data)
  }

  useEffect(() => {
    void load()
  }, [])

  const select = (project: ProjectRecord) => {
    setSelectedId(project.id)
    setName(project.name)
    setIdea(project.idea)
    setConfirmDelete(false)
    setError(null)
  }

  const startNew = () => {
    setSelectedId(null)
    setName('')
    setIdea('')
    setConfirmDelete(false)
    setError(null)
  }

  const save = async () => {
    setSaving(true)
    const payload = { name, idea }
    const result = selectedId
      ? await window.asf!.projects.update({ id: selectedId, ...payload })
      : await window.asf!.projects.create(payload)
    setSaving(false)
    if (!result.ok) {
      setError(result.error.message)
      return
    }
    setError(null)
    setSelectedId(result.data.id)
    setName(result.data.name)
    setIdea(result.data.idea)
    await load()
    onChanged()
  }

  const remove = async () => {
    if (!selectedId) return
    if (!confirmDelete) {
      setConfirmDelete(true)
      return
    }
    const result = await window.asf!.projects.remove(selectedId)
    if (!result.ok) {
      setError(result.error.message)
      return
    }
    startNew()
    await load()
    onChanged()
  }

  return (
    <div className="stack">
      <div className="page-head">
        <p>Tạo và sửa project được ghi vào SQLite. Xóa project sẽ xóa tập, cảnh và asset thuộc project đó.</p>
      </div>
      {error ? <div className="banner">{error}</div> : null}
      <div className="split">
        <div className="stack">
          <button type="button" className="btn-primary" onClick={startNew}>
            Dự án mới
          </button>
          <div className="list">
            {projects.length === 0 ? <p className="muted">Chưa có project.</p> : null}
            {projects.map((project) => (
              <button
                key={project.id}
                type="button"
                aria-pressed={project.id === selectedId}
                onClick={() => select(project)}
              >
                {project.name}
                <small>{formatWhen(project.updatedAt)}</small>
              </button>
            ))}
          </div>
        </div>
        <form
          className="panel stack"
          onSubmit={(event) => {
            event.preventDefault()
            void save()
          }}
        >
          <label className="field">
            <span>Tên</span>
            <input value={name} onChange={(event) => setName(event.target.value)} maxLength={80} />
          </label>
          <label className="field">
            <span>Ý tưởng</span>
            <textarea value={idea} onChange={(event) => setIdea(event.target.value)} maxLength={4000} />
          </label>
          <div className="row">
            <button type="submit" className="btn-primary" disabled={saving}>
              {selectedId ? 'Lưu dự án' : 'Tạo dự án'}
            </button>
            {selectedId ? (
              <button type="button" className="btn-danger" onClick={() => void remove()}>
                {confirmDelete ? 'Xác nhận xóa' : 'Xóa'}
              </button>
            ) : null}
          </div>
        </form>
      </div>
    </div>
  )
}
