import { useEffect, useState } from 'react'
import type { JobRecord, ProjectRecord, RenderMix, RenderOutputRecord, StoryBundle } from '../../../shared/types'
import { renderStatusLabel } from '../../../shared/video-render'

const initialMix: RenderMix = {
  fadeSeconds: 0.35,
  transitionSeconds: 0,
  voiceVolume: 1,
  musicVolume: 0.25,
  sfxVolume: 0.25,
}

export function RenderScreen() {
  const [projects, setProjects] = useState<ProjectRecord[]>([])
  const [projectId, setProjectId] = useState('')
  const [bundle, setBundle] = useState<StoryBundle | null>(null)
  const [jobs, setJobs] = useState<JobRecord[]>([])
  const [outputs, setOutputs] = useState<RenderOutputRecord[]>([])
  const [mix, setMix] = useState<RenderMix>(initialMix)
  const [ffmpeg, setFfmpeg] = useState('…')
  const [ffprobe, setFfprobe] = useState('…')
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [now, setNow] = useState(Date.now())

  const load = async (id = projectId) => {
    const [projectResult, jobResult, settingsResult] = await Promise.all([
      window.asf!.projects.list(),
      window.asf!.jobs.list(),
      window.asf!.settings.get(),
    ])
    if (!projectResult.ok) return setError(projectResult.error.message)
    setProjects(projectResult.data)
    const selected = id || projectResult.data[0]?.id || ''
    if (!id) setProjectId(selected)
    if (jobResult.ok) setJobs(jobResult.data)
    if (settingsResult.ok) {
      setFfmpeg(settingsResult.data.settings.ffmpegPath)
      setFfprobe(settingsResult.data.settings.ffprobePath)
    }
    if (!selected) {
      setBundle(null)
      setOutputs([])
      return
    }
    const [storyResult, outputResult] = await Promise.all([
      window.asf!.story.get(selected),
      window.asf!.renders.outputs(selected),
    ])
    if (storyResult.ok) setBundle(storyResult.data)
    if (outputResult.ok) setOutputs(outputResult.data)
  }

  useEffect(() => {
    void load()
    const timer = setInterval(() => {
      setNow(Date.now())
      void load(projectId)
    }, 1000)
    return () => clearInterval(timer)
  }, [projectId])

  const enqueue = async (scope: 'scene' | 'chapter' | 'episode' | 'concat', id: string) => {
    setError(null)
    const result = await window.asf!.renders.enqueue({ scope, id, mix })
    if (!result.ok) return setError(result.error.message)
    setNotice(result.data.deduped ? 'Render này đang chờ.' : 'Đã xếp render. Ảnh tĩnh được pan/zoom bằng FFmpeg, không tạo video AI.')
    await load()
  }

  const cancel = async (id: string) => {
    const result = await window.asf!.jobs.cancel(id)
    if (!result.ok) return setError(result.error.message)
    setNotice('Đã hủy render.')
    await load()
  }

  const renderJobs = jobs.filter(
    (job) => job.projectId === projectId && (job.type.endsWith('.render') || job.type === 'chapter.concat'),
  )

  return (
    <div className="stack">
      {error ? <div className="banner">{error}</div> : null}
      {notice ? <div className="notice">{notice}</div> : null}
      <p className="muted">
        MP4 1920x1080, 16:9, 30 FPS, H.264, AAC. FFmpeg: {ffmpeg}. FFprobe: {ffprobe}. Pan and zoom chỉ chạy trên ảnh tĩnh.
      </p>
      <label className="field">
        <span>Project</span>
        <select value={projectId} onChange={(event) => setProjectId(event.target.value)}>
          {projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
        </select>
      </label>
      <section className="panel stack">
        <strong>Âm lượng, fade và chuyển cảnh</strong>
        <div className="row">
          <MixField label="Narration" value={mix.voiceVolume} onChange={(voiceVolume) => setMix({ ...mix, voiceVolume })} />
          <MixField label="Background music" value={mix.musicVolume} onChange={(musicVolume) => setMix({ ...mix, musicVolume })} />
          <MixField label="Sound effects" value={mix.sfxVolume} onChange={(sfxVolume) => setMix({ ...mix, sfxVolume })} />
          <MixField label="Fade" value={mix.fadeSeconds} onChange={(fadeSeconds) => setMix({ ...mix, fadeSeconds })} />
          <MixField label="Transition" value={mix.transitionSeconds} onChange={(transitionSeconds) => setMix({ ...mix, transitionSeconds })} />
        </div>
      </section>
      {bundle?.episodes.map((episode) => (
        <section className="panel stack" key={episode.id}>
          <strong>EP{String(episode.number).padStart(2, '0')} {episode.title}</strong>
          <div className="row">
            <button type="button" className="btn" onClick={() => void enqueue('episode', episode.id)}>Dựng tập</button>
            <button type="button" className="btn" onClick={() => void enqueue('concat', episode.id)}>Ghép chương</button>
          </div>
          {bundle.chapters.filter((chapter) => chapter.episodeId === episode.id).map((chapter) => (
            <div key={chapter.id} className="stack">
              <div className="row">
                <span>CH{String(chapter.number).padStart(2, '0')} {chapter.title}</span>
                <button type="button" className="btn" onClick={() => void enqueue('chapter', chapter.id)}>Dựng chương</button>
              </div>
              {bundle.scenes.filter((scene) => scene.chapterId === chapter.id).map((scene) => (
                <div className="row" key={scene.id}>
                  <span>SC{String(scene.number).padStart(3, '0')} {scene.title}</span>
                  <button type="button" className="btn" onClick={() => void enqueue('scene', scene.id)}>Dựng cảnh</button>
                </div>
              ))}
            </div>
          ))}
        </section>
      ))}
      <section className="panel stack">
        <strong>Tiến trình render</strong>
        {renderJobs.length === 0 ? <p className="muted">Chưa có job render của project này.</p> : renderJobs.map((job) => {
          const state = job.render?.state ?? renderStatusLabel(job.status)
          const progress = job.status === 'succeeded' ? 1 : job.render?.progress ?? 0
          return (
            <article key={job.id} className="stack">
              <div className="row">
                <strong>{state}</strong>
                <span>{job.type}</span>
                <span>Đã chạy {elapsed(job, now)}</span>
                {job.status === 'queued' || job.status === 'running' ? (
                  <button type="button" className="btn-danger" onClick={() => void cancel(job.id)}>Hủy</button>
                ) : null}
              </div>
              <div className="meter" aria-label="Tiến độ"><span style={{ width: `${Math.round(progress * 100)}%` }} /></div>
              <p>Scene đang xử lý: {job.render?.sceneLabel || '—'}</p>
              <p>Output: {job.render?.outputPath || '—'}</p>
              {job.render?.keptScenes.length ? <p>Giữ scene đã xong: {job.render.keptScenes.join(', ')}</p> : null}
              {job.render?.failedScenes.length ? <p>Scene lỗi: {job.render.failedScenes.join(', ')}</p> : null}
              {job.render?.ffmpegError ? <p>Lỗi FFmpeg: {job.render.ffmpegError}</p> : null}
              {job.errorMessage && job.errorMessage !== job.render?.ffmpegError ? <p>{job.errorMessage}</p> : null}
            </article>
          )
        })}
      </section>
      <section className="panel stack">
        <strong>Video đã kiểm tra bằng FFprobe</strong>
        {outputs.length === 0 ? <p className="muted">Chưa có chapter.mp4 hoặc episode.mp4.</p> : outputs.map((output) => (
          <p key={output.id}>{output.scope} · {output.id} · {output.filePath}</p>
        ))}
      </section>
    </div>
  )
}

function MixField({ label, value, onChange }: { label: string; value: number; onChange: (value: number) => void }) {
  return (
    <label className="field compact">
      <span>{label}</span>
      <input
        type="number"
        min={0}
        max={2}
        step={0.05}
        value={value}
        onChange={(event) => onChange(Number(event.target.value))}
      />
    </label>
  )
}

function elapsed(job: JobRecord, now: number): string {
  const start = job.startedAt ? Date.parse(job.startedAt) : Number.NaN
  if (!Number.isFinite(start)) return '0:00'
  const end = job.finishedAt ? Date.parse(job.finishedAt) : now
  const seconds = Math.max(0, Math.round((end - start) / 1000))
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
}
