import { useEffect, useState } from 'react'
import { NARRATION_STYLES } from '../../../shared/voice-studio'
import type { AudioInspection, QcFinding, SimilarityReport, VoiceStudioDesk } from '../../../shared/voice-studio'

export function VoiceCloneScreen() {
  const [desk, setDesk] = useState<VoiceStudioDesk | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const [sample, setSample] = useState<AudioInspection | null>(null)
  const [name, setName] = useState('Giọng của tôi')
  const [engine, setEngine] = useState<'openvoice_v2' | 'voicevox' | 'xtts_v2'>('openvoice_v2')
  const [rights, setRights] = useState<'owned' | 'licensed'>('owned')
  const [licenseNotes, setLicenseNotes] = useState('')
  const [permission, setPermission] = useState(false)
  const [speakerId, setSpeakerId] = useState('')
  const [profileId, setProfileId] = useState('')
  const [characterId, setCharacterId] = useState('')
  const [sceneId, setSceneId] = useState('')
  const [text, setText] = useState('雨が降る。葵は傘を差す。')
  const [emotion, setEmotion] = useState('anime')
  const [speed, setSpeed] = useState('1')
  const [pauseMs, setPauseMs] = useState('200')
  const [pitch, setPitch] = useState('')
  const [checkpoint, setCheckpoint] = useState('')
  const [vram, setVram] = useState('8192')
  const [device, setDevice] = useState<'auto' | 'cpu' | 'cuda'>('auto')
  const [trimStart, setTrimStart] = useState('0')
  const [trimEnd, setTrimEnd] = useState('1000')
  const [findings, setFindings] = useState<QcFinding[] | null>(null)
  const [comparison, setComparison] = useState<SimilarityReport | null>(null)
  const [busy, setBusy] = useState(false)

  const load = async () => {
    const result = await window.asf?.voiceStudio.desk()
    if (!result) return
    if (!result.ok) {
      setError(result.error.message)
      return
    }
    setError(null)
    setDesk(result.data)
    setCheckpoint(result.data.config.openVoiceCheckpoint)
    setVram(String(result.data.config.vramLimitMb))
    setDevice(result.data.config.device)
    if (!profileId && result.data.profiles[0]) setProfileId(result.data.profiles[0].id)
  }

  useEffect(() => {
    void load()
  }, [])

  const selected = desk?.profiles.find((profile) => profile.id === profileId) ?? null
  const selectedEngine = desk?.engines.find((item) => item.id === engine)
  const pitchEnabled = selected ? selected.engine === 'voicevox' : engine === 'voicevox'

  async function onImport(file: File | undefined) {
    if (!file || !window.asf) return
    setBusy(true)
    const bytes = new Uint8Array(await file.arrayBuffer())
    let binary = ''
    for (const byte of bytes) binary += String.fromCharCode(byte)
    const result = await window.asf.voiceStudio.importSample({ fileName: file.name, base64: btoa(binary) })
    setBusy(false)
    if (!result.ok) {
      setNote(result.error.message)
      return
    }
    setSample(result.data)
    setNote(result.data.sampleRate ? 'Đã nhập mẫu giọng local.' : 'Đã lưu file. MP3 hoặc FLAC cần chuyển sang WAV trước khi tạo profile.')
  }

  async function prepare(action: 'denoise' | 'silence' | 'normalize' | 'trim' | 'transcode') {
    if (!window.asf || !sample?.filePath) return
    setBusy(true)
    const result = await window.asf.voiceStudio.prepare({
      filePath: sample.filePath,
      action,
      startMs: Number(trimStart),
      endMs: Number(trimEnd),
    })
    setBusy(false)
    if (!result.ok) {
      setNote(result.error.message)
      return
    }
    setSample(result.data)
    setNote(action === 'denoise' ? 'Đã lọc nhiễu bằng FFmpeg afftdn.' : 'Đã xử lý audio local.')
  }

  async function createProfile() {
    if (!window.asf) return
    setBusy(true)
    const result = await window.asf.voiceStudio.createProfile({
      name,
      engine,
      language: 'ja',
      licenseNotes,
      rights,
      permissionConfirmed: permission,
      samplePaths: sample?.filePath ? [sample.filePath] : [],
      speakerId: speakerId ? Number(speakerId) : undefined,
    })
    setBusy(false)
    if (!result.ok) {
      setNote(result.error.message)
      return
    }
    setProfileId(result.data.id)
    setNote(
      result.data.status === 'ready'
        ? 'Profile đã lưu và engine sẵn sàng.'
        : 'Profile đã lưu trên máy. Engine chưa sẵn sàng nên chưa clone được.',
    )
    await load()
  }

  async function generate() {
    if (!window.asf || !profileId) return
    setBusy(true)
    const result = await window.asf.voiceStudio.generate({
      profileId,
      sceneId: sceneId || undefined,
      text,
      emotion,
      speed: Number(speed),
      pauseMs: Number(pauseMs),
      pitch: pitch === '' ? null : Number(pitch),
    })
    setBusy(false)
    if (!result.ok) {
      setNote(result.error.message)
      await load()
      return
    }
    const cloned = result.data.some((segment) => segment.metadata.cloned)
    setNote(cloned ? 'Đã tạo WAV bằng engine local.' : 'Đã tạo WAV. Kết quả không được tính là clone nếu metadata ghi cloned = false.')
    await load()
  }

  return (
    <div className="stack">
      {error ? <div className="banner">{error}</div> : null}
      {note ? <p>{note}</p> : null}
      <section className="stack">
        <h2 className="section-title">Máy và engine</h2>
        <p className="muted">
          {desk ? `${desk.hardware.detail} Thiết bị chọn: ${desk.hardware.selectedDevice}.` : 'Đang đọc phần cứng…'}
        </p>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Engine</th>
                <th>Trạng thái</th>
                <th>Chi tiết</th>
              </tr>
            </thead>
            <tbody>
              {desk?.engines.map((item) => (
                <tr key={item.id}>
                  <td>{item.name}</td>
                  <td>{item.status}</td>
                  <td>{item.detail}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="row">
          <label className="field">
            Checkpoint OpenVoice
            <input value={checkpoint} onChange={(event) => setCheckpoint(event.target.value)} />
          </label>
          <label className="field">
            Giới hạn VRAM (MB)
            <input value={vram} onChange={(event) => setVram(event.target.value)} />
          </label>
          <label className="field">
            Thiết bị
            <select value={device} onChange={(event) => setDevice(event.target.value as 'auto' | 'cpu' | 'cuda')}>
              <option value="auto">Tự chọn</option>
              <option value="cpu">CPU</option>
              <option value="cuda">CUDA</option>
            </select>
          </label>
          <button
            type="button"
            className="btn"
            disabled={busy}
            onClick={() =>
              void window.asf?.voiceStudio
                .saveConfig({ openVoiceCheckpoint: checkpoint, vramLimitMb: Number(vram), device })
                .then((result) => setNote(result.ok ? 'Đã lưu cấu hình local.' : result.error.message))
                .then(load)
            }
          >
            Lưu cấu hình
          </button>
        </div>
      </section>

      <section className="stack">
        <h2 className="section-title">Nhập mẫu giọng</h2>
        <input
          type="file"
          accept=".wav,.mp3,.flac,audio/wav,audio/mpeg,audio/flac"
          onChange={(event) => void onImport(event.target.files?.[0])}
        />
        {sample?.base64 ? <audio controls src={`data:audio/wav;base64,${sample.base64}`} /> : null}
        {sample && sample.peaks.length > 0 ? (
          <div className="waveform" aria-label="Waveform">
            {sample.peaks.map((peak, index) => (
              <span key={index} style={{ height: `${Math.max(4, peak * 100)}%` }} />
            ))}
          </div>
        ) : null}
        <div className="row">
          <button type="button" className="btn" disabled={busy || !sample} onClick={() => void prepare('transcode')}>
            Chuyển WAV
          </button>
          <button type="button" className="btn" disabled={busy || !sample} onClick={() => void prepare('denoise')}>
            Giảm nhiễu
          </button>
          <button type="button" className="btn" disabled={busy || !sample} onClick={() => void prepare('silence')}>
            Cắt khoảng lặng
          </button>
          <button type="button" className="btn" disabled={busy || !sample} onClick={() => void prepare('normalize')}>
            Chuẩn hóa âm lượng
          </button>
          <label className="field">
            Cắt từ ms
            <input value={trimStart} onChange={(event) => setTrimStart(event.target.value)} />
          </label>
          <label className="field">
            đến ms
            <input value={trimEnd} onChange={(event) => setTrimEnd(event.target.value)} />
          </label>
          <button type="button" className="btn" disabled={busy || !sample} onClick={() => void prepare('trim')}>
            Cắt mẫu giọng
          </button>
        </div>
      </section>

      <section className="stack">
        <h2 className="section-title">Tạo hồ sơ giọng</h2>
        <p className="muted">
          Chỉ dùng giọng bạn sở hữu hoặc được phép dùng. Ứng dụng không tải dataset giọng và không gửi mẫu ra ngoài.
          {selectedEngine ? ` ${selectedEngine.detail}` : ''}
        </p>
        <div className="row">
          <label className="field">
            Tên
            <input value={name} onChange={(event) => setName(event.target.value)} />
          </label>
          <label className="field">
            Công cụ
            <select value={engine} onChange={(event) => setEngine(event.target.value as typeof engine)}>
              <option value="openvoice_v2">OpenVoice V2</option>
              <option value="voicevox">VOICEVOX (dự phòng)</option>
              <option value="xtts_v2">XTTS-v2 (bị khóa)</option>
            </select>
          </label>
          <label className="field">
            Quyền
            <select value={rights} onChange={(event) => setRights(event.target.value as 'owned' | 'licensed')}>
              <option value="owned">Tôi sở hữu giọng này</option>
              <option value="licensed">Tôi được cấp phép</option>
            </select>
          </label>
          {engine === 'voicevox' ? (
            <label className="field">
              Mã giọng
              <input value={speakerId} onChange={(event) => setSpeakerId(event.target.value)} />
            </label>
          ) : null}
        </div>
        <label className="field">
          Nguồn và giấy phép
          <textarea value={licenseNotes} onChange={(event) => setLicenseNotes(event.target.value)} />
        </label>
        <label className="row">
          <input type="checkbox" checked={permission} onChange={(event) => setPermission(event.target.checked)} />
          Tôi xác nhận không clone giọng người khác khi chưa được phép.
        </label>
        <button type="button" className="btn-primary" disabled={busy} onClick={() => void createProfile()}>
          Tạo hồ sơ giọng
        </button>
      </section>

      <section className="stack">
        <h2 className="section-title">Thư viện hồ sơ giọng</h2>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>ID</th>
                <th>Tên</th>
                <th>Engine</th>
                <th>Trạng thái</th>
                <th>Mẫu</th>
              </tr>
            </thead>
            <tbody>
              {desk?.profiles.map((profile) => (
                <tr key={profile.id}>
                  <td>{profile.id}</td>
                  <td>{profile.name}</td>
                  <td>{profile.engine}</td>
                  <td>{profile.status}</td>
                  <td>{profile.referenceAudioHashes.length}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="row">
          <label className="field">
            Hồ sơ giọng
            <select value={profileId} onChange={(event) => setProfileId(event.target.value)}>
              <option value="">Chọn profile</option>
              {desk?.profiles.map((profile) => (
                <option key={profile.id} value={profile.id}>
                  {profile.name}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            className="btn"
            disabled={!selected?.referenceAudioPaths[0]}
            onClick={() =>
              void window.asf?.voiceStudio.preview({ filePath: selected?.referenceAudioPaths[0] ?? '' }).then((result) => {
                if (!result.ok) setNote(result.error.message)
                else setSample({ filePath: selected?.referenceAudioPaths[0] ?? '', durationMs: result.data.durationMs, sampleRate: selected?.sampleRate ?? 0, peaks: result.data.peaks, base64: result.data.base64 })
              })
            }
          >
            Nghe thử giọng
          </button>
        </div>
      </section>

      <section className="stack">
        <h2 className="section-title">Gán giọng cho nhân vật</h2>
        <div className="row">
          <label className="field">
            Nhân vật
            <select value={characterId} onChange={(event) => setCharacterId(event.target.value)}>
              <option value="">Chọn nhân vật</option>
              {desk?.characters.map((character) => (
                <option key={character.id} value={character.id}>
                  {character.project_name} / {character.name}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            className="btn"
            disabled={!characterId || !profileId}
            onClick={() =>
              void window.asf?.voiceStudio.assignCharacter({ characterId, profileId }).then(async (result) => {
                setNote(result.ok ? 'Đã gán voice_id cho nhân vật.' : result.error.message)
                await load()
              })
            }
          >
            Gán giọng
          </button>
        </div>
        <ul>
          {desk?.assignments.map((item) => (
            <li key={item.characterId}>
              {item.characterName}: {item.profileId ?? 'chưa gán'}
            </li>
          ))}
        </ul>
      </section>

      <section className="stack">
        <h2 className="section-title">Nhập lời thoại tiếng Nhật</h2>
        <div className="row">
          <label className="field">
            Cảnh
            <select value={sceneId} onChange={(event) => setSceneId(event.target.value)}>
              <option value="">Không gắn cảnh</option>
              {desk?.scenes.map((scene) => (
                <option key={scene.id} value={scene.id}>
                  EP{scene.episode_number ?? 0} CH{scene.chapter_number ?? 0} SC{scene.number} {scene.title}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            Cảm xúc
            <select value={emotion} onChange={(event) => setEmotion(event.target.value)}>
              {NARRATION_STYLES.map((style) => (
                <option key={style.id} value={style.id}>
                  {style.label}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            Tốc độ đọc
            <input value={speed} onChange={(event) => setSpeed(event.target.value)} />
          </label>
          <label className="field">
            Khoảng nghỉ ms
            <input value={pauseMs} onChange={(event) => setPauseMs(event.target.value)} />
          </label>
          <label className="field">
            Cao độ
            <input value={pitch} disabled={!pitchEnabled} onChange={(event) => setPitch(event.target.value)} />
          </label>
        </div>
        <label className="field">
          Lời thoại
          <textarea value={text} onChange={(event) => setText(event.target.value)} />
        </label>
        <div className="row">
          <button type="button" className="btn-primary" disabled={busy || !profileId} onClick={() => void generate()}>
            Tạo file WAV
          </button>
          <button
            type="button"
            className="btn"
            disabled={!sceneId}
            onClick={() =>
              void window.asf?.voiceStudio.concat(sceneId).then((result) => setNote(result.ok ? `Đã ghép ${result.data.filePath}` : result.error.message))
            }
          >
            Ghép audio cảnh
          </button>
        </div>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Đoạn</th>
                <th>Cảnh</th>
                <th>Trạng thái</th>
                <th>Thời lượng</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {desk?.segments.map((segment) => (
                <tr key={segment.id}>
                  <td>{segment.text}</td>
                  <td>{segment.sceneId ?? ''}</td>
                  <td>{segment.status}</td>
                  <td>{segment.durationMs ?? ''}</td>
                  <td>
                    <button
                      type="button"
                      className="btn"
                      onClick={() =>
                        void window.asf?.voiceStudio.approve(segment.id).then(async (result) => {
                          setNote(result.ok ? 'Đã giữ đoạn này. Không tạo lại.' : result.error.message)
                          await load()
                        })
                      }
                    >
                      Giữ
                    </button>
                    <button
                      type="button"
                      className="btn"
                      onClick={() =>
                        void window.asf?.voiceStudio.retry(segment.id).then(async (result) => {
                          setNote(result.ok ? 'Đã tạo lại đoạn.' : result.error.message)
                          await load()
                        })
                      }
                    >
                      Tạo lại
                    </button>
                    <button
                      type="button"
                      className="btn"
                      onClick={() =>
                        void window.asf?.voiceStudio.quality(segment.id).then((result) => {
                          if (!result.ok) setNote(result.error.message)
                          else setFindings(result.data)
                        })
                      }
                    >
                      Kiểm tra chất lượng
                    </button>
                    <button
                      type="button"
                      className="btn"
                      onClick={() =>
                        void window.asf?.voiceStudio
                          .compare({ referencePath: selected?.referenceAudioPaths[0] ?? null, generatedPath: segment.wavPath })
                          .then((result) => {
                            if (!result.ok) setNote(result.error.message)
                            else setComparison(result.data)
                          })
                      }
                    >
                      So sánh
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {findings ? (
          <ul>
            {findings.map((item) => (
              <li key={item.id}>
                {item.id}: {item.status}. {item.detail}
              </li>
            ))}
          </ul>
        ) : null}
        {comparison ? (
          <p>
            Clone Similarity Evaluation: {comparison.detail} {comparison.observations.join(' ')}
          </p>
        ) : null}
      </section>
    </div>
  )
}
