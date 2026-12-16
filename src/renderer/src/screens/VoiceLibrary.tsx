import { useEffect, useState } from 'react'
import type { AudioInspection, VoiceProfileRecord, VoiceStudioDesk } from '../../../shared/voice-studio'

function readiness(profile: VoiceProfileRecord, desk: VoiceStudioDesk | null): string {
  if (!profile.permissionConfirmed) return 'Chưa xác nhận quyền'
  if (profile.samples.length === 0) return 'Chưa có mẫu giọng'
  if (!profile.approved) return 'Chưa duyệt làm người kể'
  const engine = desk?.engines.find((item) => item.id === profile.engine)
  if (engine?.status !== 'ready') return engine?.detail || 'Engine chưa sẵn sàng'
  return 'Sẵn sàng'
}

export function VoiceLibraryScreen() {
  const [desk, setDesk] = useState<VoiceStudioDesk | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const [sample, setSample] = useState<AudioInspection | null>(null)
  const [name, setName] = useState('Người kể nữ tiếng Nhật')
  const [licenseNotes, setLicenseNotes] = useState('')
  const [permission, setPermission] = useState(false)
  const [busy, setBusy] = useState(false)
  const [preview, setPreview] = useState<string | null>(null)

  const load = async () => {
    const result = await window.asf!.voiceStudio.desk()
    if (!result.ok) return setError(result.error.message)
    setError(null)
    setDesk(result.data)
  }

  useEffect(() => {
    void load()
  }, [])

  const onImport = async (file: File | undefined) => {
    if (!file) return
    setBusy(true)
    const bytes = new Uint8Array(await file.arrayBuffer())
    let binary = ''
    for (const byte of bytes) binary += String.fromCharCode(byte)
    const result = await window.asf!.voiceStudio.importSample({ fileName: file.name, base64: btoa(binary) })
    setBusy(false)
    if (!result.ok) return setNote(result.error.message)
    setSample(result.data)
    setNote(result.data.sampleRate ? 'Đã nhập mẫu giọng local.' : 'Đã lưu file. MP3/FLAC cần chuyển WAV trong bước sau nếu cần.')
  }

  const create = async () => {
    if (!sample?.filePath) return setNote('Hãy nhập một mẫu WAV bạn sở hữu hoặc được phép dùng.')
    setBusy(true)
    const result = await window.asf!.voiceStudio.createProfile({
      name,
      engine: 'openvoice_v2',
      language: 'ja-JP',
      licenseNotes,
      rights: 'owned',
      permissionConfirmed: permission,
      samplePaths: [sample.filePath],
    })
    setBusy(false)
    if (!result.ok) return setNote(result.error.message)
    setNote('Đã tạo hồ sơ. Hãy duyệt khi mẫu đúng và engine sẵn sàng.')
    await load()
  }

  const readyProfiles = desk?.profiles.filter((profile) => profile.samples.length > 0) ?? []
  const emptyTemplates = desk?.profiles.filter((profile) => profile.samples.length === 0) ?? []

  return (
    <div className="stack">
      <div className="page-head">
        <p>
          Chỉ hiện hồ sơ giọng đã lưu trên máy này. Không có danh mục giọng giả. Mẫu JP-F-NARRATOR-001
          chỉ là khung trống cho đến khi bạn thêm mẫu được phép dùng.
        </p>
      </div>
      {error ? <div className="banner">{error}</div> : null}
      {note ? <p>{note}</p> : null}

      <section className="panel stack">
        <strong>Engine trên máy</strong>
        {desk?.engines.map((engine) => (
          <p key={engine.id}>
            {engine.name}: {engine.status === 'ready' ? 'sẵn sàng' : engine.status === 'blocked' ? 'bị khóa' : 'chưa dùng được'} · {engine.detail}
          </p>
        ))}
        <p className="muted">{desk?.hardware.detail || 'Đang đọc phần cứng…'}</p>
      </section>

      <section className="panel stack">
        <strong>Giọng đã có mẫu</strong>
        {readyProfiles.length === 0 ? (
          <p className="muted">Chưa có giọng đọc nào. Hãy nhập mẫu WAV bên dưới.</p>
        ) : (
          readyProfiles.map((profile) => (
            <div key={profile.id} className="stack">
              <p>
                {profile.name}
                {desk?.config.defaultNarratorId === profile.id ? ' · người kể mặc định' : ''}
                {' · '}
                {readiness(profile, desk)}
              </p>
              <div className="row">
                <button
                  type="button"
                  className="btn"
                  onClick={() =>
                    void window.asf!.voiceStudio.preview({ filePath: profile.referenceAudioPaths[0] ?? '' }).then((result) => {
                      if (!result.ok) setNote(result.error.message)
                      else setPreview(result.data.base64 ? `data:audio/wav;base64,${result.data.base64}` : null)
                    })
                  }
                >
                  Nghe thử
                </button>
                {!profile.approved ? (
                  <button
                    type="button"
                    className="btn"
                    disabled={busy}
                    onClick={() =>
                      void window.asf!.voiceStudio.approveProfile(profile.id).then(async (result) => {
                        setNote(result.ok ? 'Đã duyệt làm người kể.' : result.error.message)
                        await load()
                      })
                    }
                  >
                    Duyệt làm người kể
                  </button>
                ) : null}
                <button
                  type="button"
                  className="btn-primary"
                  disabled={busy}
                  onClick={() =>
                    void window.asf!.voiceStudio
                      .saveConfig({ defaultNarratorId: profile.id })
                      .then(async (result) => {
                        setNote(result.ok ? 'Đã đặt làm người kể mặc định.' : result.error.message)
                        await load()
                      })
                  }
                >
                  Đặt làm người kể
                </button>
              </div>
            </div>
          ))
        )}
        {preview ? <audio controls src={preview} /> : null}
      </section>

      <section className="panel stack">
        <strong>Khung chưa có mẫu</strong>
        {emptyTemplates.length === 0 ? (
          <p className="muted">Không có khung trống.</p>
        ) : (
          emptyTemplates.map((profile) => (
            <p key={profile.id} className="muted">
              {profile.name} ({profile.id}) — chưa có mẫu, chưa dùng để tạo video.
            </p>
          ))
        )}
      </section>

      <section className="panel stack">
        <strong>Thêm giọng của bạn</strong>
        <input type="file" accept=".wav,.mp3,.flac,audio/wav,audio/mpeg,audio/flac" onChange={(event) => void onImport(event.target.files?.[0])} />
        {sample?.base64 ? <audio controls src={`data:audio/wav;base64,${sample.base64}`} /> : null}
        <label className="field">
          Tên hồ sơ
          <input value={name} onChange={(event) => setName(event.target.value)} />
        </label>
        <label className="field">
          Nguồn và giấy phép
          <textarea value={licenseNotes} onChange={(event) => setLicenseNotes(event.target.value)} />
        </label>
        <label className="row">
          <input type="checkbox" checked={permission} onChange={(event) => setPermission(event.target.checked)} />
          Tôi xác nhận sở hữu hoặc được phép dùng mẫu này để clone giọng.
        </label>
        <button type="button" className="btn-primary" disabled={busy || !sample} onClick={() => void create()}>
          Lưu hồ sơ giọng
        </button>
      </section>
    </div>
  )
}
