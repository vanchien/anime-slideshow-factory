import { useEffect, useState } from 'react'
import type { AppSettings, LogRecord, ThemeName } from '../../../shared/types'
import { formatWhen } from '../format'
import { NarratorSetupScreen } from './NarratorSetup'
import { ProvidersScreen } from './Providers'
import { VoiceLibraryScreen } from './VoiceLibrary'

const TABS = [
  { id: 'tools', label: 'Công cụ' },
  { id: 'accounts', label: 'Tài khoản AI' },
  { id: 'narrator', label: 'Người kể' },
  { id: 'logs', label: 'Nhật ký' },
] as const

type SettingsTab = (typeof TABS)[number]['id']

export function SettingsScreen({
  onChanged,
  onTheme,
  initialTab = 'tools',
}: {
  onChanged: () => void
  onTheme: (theme: ThemeName) => void
  initialTab?: SettingsTab
}) {
  const [tab, setTab] = useState<SettingsTab>(initialTab)
  const [settings, setSettings] = useState<AppSettings | null>(null)
  const [logs, setLogs] = useState<LogRecord[]>([])
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  const load = async () => {
    const [settingsResult, logResult] = await Promise.all([
      window.asf!.settings.get(),
      window.asf!.logs.list(),
    ])
    if (!settingsResult.ok) return setError(settingsResult.error.message)
    if (!logResult.ok) return setError(logResult.error.message)
    setError(null)
    setSettings(settingsResult.data.settings)
    setLogs(logResult.data)
    onTheme(settingsResult.data.settings.theme)
  }

  useEffect(() => {
    void load()
  }, [])

  useEffect(() => {
    setTab(initialTab)
  }, [initialTab])

  const save = async () => {
    if (!settings) return
    const result = await window.asf!.settings.update({
      ffmpegPath: settings.ffmpegPath,
      ffprobePath: settings.ffprobePath,
      pythonPath: settings.pythonPath,
      voicevoxUrl: settings.voicevoxUrl,
    })
    if (!result.ok) {
      setNotice(null)
      setError(result.error.message)
      return
    }
    setError(null)
    setNotice('Đã lưu cấu hình cục bộ.')
    setSettings(result.data.settings)
    onTheme(result.data.settings.theme)
    onChanged()
    const logResult = await window.asf!.logs.list()
    if (logResult.ok) setLogs(logResult.data)
  }

  const detect = async () => {
    const result = await window.asf!.settings.detectTools()
    if (!result.ok) {
      setError(result.error.message)
      return
    }
    setSettings(result.data.settings)
    setNotice('Đã dò đường dẫn FFmpeg, FFprobe và Python bằng where.exe.')
    onChanged()
  }

  return (
    <div className="stack settings-page">
      <div className="page-head">
        <p>Chọn tab bên dưới. Mỗi tab một việc: công cụ máy, tài khoản AI, người kể, hoặc nhật ký.</p>
      </div>
      <div className="settings-tabs" role="tablist" aria-label="Cài đặt">
        {TABS.map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={tab === item.id}
            className={tab === item.id ? 'settings-tab is-active' : 'settings-tab'}
            onClick={() => {
              setError(null)
              setNotice(null)
              setTab(item.id)
            }}
          >
            {item.label}
          </button>
        ))}
      </div>

      {error && tab === 'tools' ? <div className="banner">{error}</div> : null}
      {notice && tab === 'tools' ? <div className="notice">{notice}</div> : null}

      {tab === 'tools' ? (
        !settings ? (
          <p className="muted">{error ?? 'Đang đọc cấu hình…'}</p>
        ) : (
          <form
            className="panel stack"
            onSubmit={(event) => {
              event.preventDefault()
              void save()
            }}
          >
            <p className="muted">Giao diện sáng/tối dùng nút trên thanh tiêu đề và được lưu vào SQLite.</p>
            <label className="field">
              <span>FFmpeg</span>
              <input
                value={settings.ffmpegPath}
                onChange={(event) => setSettings({ ...settings, ffmpegPath: event.target.value })}
              />
            </label>
            <label className="field">
              <span>FFprobe</span>
              <input
                value={settings.ffprobePath}
                onChange={(event) => setSettings({ ...settings, ffprobePath: event.target.value })}
              />
            </label>
            <label className="field">
              <span>Python</span>
              <input
                value={settings.pythonPath}
                onChange={(event) => setSettings({ ...settings, pythonPath: event.target.value })}
              />
            </label>
            <label className="field">
              <span>VOICEVOX</span>
              <input
                value={settings.voicevoxUrl}
                onChange={(event) => setSettings({ ...settings, voicevoxUrl: event.target.value })}
              />
            </label>
            <p className="muted">Thư mục dữ liệu: {settings.dataDir}</p>
            <div className="row">
              <button type="submit" className="btn-primary">
                Lưu cấu hình
              </button>
              <button type="button" className="btn" onClick={() => void detect()}>
                Dò lại công cụ
              </button>
            </div>
          </form>
        )
      ) : null}

      {tab === 'accounts' ? <ProvidersScreen /> : null}
      {tab === 'narrator' ? (
        <div className="stack">
          <NarratorSetupScreen />
          <details className="panel">
            <summary>OpenVoice / mẫu clone (tùy chọn)</summary>
            <VoiceLibraryScreen />
          </details>
        </div>
      ) : null}

      {tab === 'logs' ? (
        <div className="panel stack">
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Thời điểm</th>
                  <th>Mức</th>
                  <th>Phạm vi</th>
                  <th>Nội dung</th>
                </tr>
              </thead>
              <tbody>
                {logs.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="muted">
                      Chưa có nhật ký.
                    </td>
                  </tr>
                ) : (
                  logs.map((entry) => (
                    <tr key={entry.id}>
                      <td>{formatWhen(entry.createdAt)}</td>
                      <td>{entry.level}</td>
                      <td>{entry.scope}</td>
                      <td>{entry.message}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      ) : null}
    </div>
  )
}
