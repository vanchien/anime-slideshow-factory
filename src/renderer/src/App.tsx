import { Component, lazy, Suspense, useCallback, useEffect, useState, type ErrorInfo, type ReactNode } from 'react'
import { APP_VERSION } from '../../shared/types'
import type { ThemeName, VoiceBootstrapStatus } from '../../shared/types'
import { NAV, VIEW_TITLE, type ViewId } from './nav'
import { CreateVideoScreen } from './screens/CreateVideo'
import { JapaneseVoiceTtsScreen } from './screens/JapaneseVoiceTts'
import { SoundEffectsScreen } from './screens/SoundEffects'
import { ProjectsScreen } from './screens/Projects'
import { SettingsScreen } from './screens/Settings'

const ExportVideoScreen = lazy(async () => {
  const mod = await import('./screens/ExportVideo')
  return { default: mod.ExportVideoScreen }
})

class ScreenErrorBoundary extends Component<{ children: ReactNode }, { message: string | null }> {
  state = { message: null as string | null }
  static getDerivedStateFromError(error: Error) {
    return { message: error.message || 'Lỗi giao diện.' }
  }
  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('screen crash', error, info.componentStack)
  }
  render() {
    if (this.state.message) {
      return (
        <div className="banner" role="alert">
          {this.state.message}
        </div>
      )
    }
    return this.props.children
  }
}

export function App() {
  const [view, setView] = useState<ViewId>('create')
  const [theme, setTheme] = useState<ThemeName>('dark')
  const [ready, setReady] = useState(false)
  const [bootError, setBootError] = useState<string | null>(null)
  const [revision, setRevision] = useState(0)
  const [voiceStatus, setVoiceStatus] = useState<VoiceBootstrapStatus | null>(null)
  const [settingsTab, setSettingsTab] = useState<'tools' | 'accounts' | 'narrator' | 'logs'>('tools')
  const bump = useCallback(() => setRevision((value) => value + 1), [])

  useEffect(() => {
    document.documentElement.dataset.theme = theme
  }, [theme])

  useEffect(() => {
    if (!window.asf) {
      setBootError('Không thấy preload API. Hãy mở ứng dụng bằng Electron, không mở file HTML trực tiếp.')
      return
    }
    void window.asf.settings.get().then((result) => {
      if (!result.ok) {
        setBootError(result.error.message)
        return
      }
      setTheme(result.data.settings.theme)
      setReady(true)
    })
  }, [])

  useEffect(() => {
    if (!ready || !window.asf) return
    let ignore = false
    const poll = async () => {
      const result = await window.asf!.voiceBootstrap.status()
      if (ignore || !result.ok) return
      setVoiceStatus(result.data)
    }
    void poll()
    const timer = window.setInterval(() => {
      void poll()
    }, 1500)
    return () => {
      ignore = true
      window.clearInterval(timer)
    }
  }, [ready, revision])

  const switchTheme = async () => {
    if (!window.asf) return
    const next: ThemeName = theme === 'dark' ? 'light' : 'dark'
    const result = await window.asf.settings.update({ theme: next })
    if (result.ok) setTheme(result.data.settings.theme)
  }

  if (bootError) {
    return (
      <div className="boot">
        <section className="panel">
          <h1>Anime Slideshow Factory</h1>
          <p>{bootError}</p>
        </section>
      </div>
    )
  }

  if (!ready) {
    return (
      <div className="boot">
        <section className="panel">Đang mở cơ sở dữ liệu…</section>
      </div>
    )
  }

  return (
    <div className="app">
      <aside className="sidebar">
        <div className="brand">
          <div className="brand-mark">ASF</div>
          <div>
            <strong>Anime Slideshow Factory</strong>
            <small>Kể chuyện anime tiếng Nhật</small>
          </div>
        </div>
        <nav className="nav">
          <div>
            <div className="nav-group">Làm phim</div>
            {NAV.map((item) => (
              <button
                key={item.id}
                type="button"
                aria-current={view === item.id ? 'page' : undefined}
                onClick={() => setView(item.id)}
              >
                {item.label}
              </button>
            ))}
          </div>
        </nav>
        <div className="foot">SQLite cục bộ · v{APP_VERSION}</div>
      </aside>
      <section className="main">
        <header className="topbar">
          <h1>{VIEW_TITLE[view]}</h1>
          <button type="button" className="btn" onClick={() => void switchTheme()}>
            {theme === 'dark' ? 'Chuyển sang sáng' : 'Chuyển sang tối'}
          </button>
        </header>
        <div className="content">
          {voiceStatus &&
          !['idle', 'ready', 'error'].includes(voiceStatus.stage) &&
          voiceStatus.stage !== 'generating_preview' ? (
            <div className="notice stack" role="status">
              <strong>Đang chuẩn bị engine VOICEVOX</strong>
              <p>{voiceStatus.detail}</p>
              <div className="meter" aria-label="Tiến trình cài engine">
                <span style={{ width: `${Math.max(0, Math.min(100, voiceStatus.progress))}%` }} />
              </div>
            </div>
          ) : null}
          {voiceStatus?.stage === 'error' && voiceStatus.errorMessage ? (
            <div className="banner stack" role="alert">
              <p>{voiceStatus.errorMessage}</p>
              <button
                type="button"
                className="btn"
                onClick={() => {
                  setSettingsTab('narrator')
                  setView('settings')
                }}
              >
                Mở Cài đặt → Người kể
              </button>
            </div>
          ) : null}
          {view === 'projects' ? <ProjectsScreen onChanged={bump} /> : null}
          {view === 'create' ? (
            <CreateVideoScreen
              onOpenSettings={() => {
                setSettingsTab('narrator')
                setView('settings')
              }}
            />
          ) : null}
          {view === 'japaneseVoice' ? <JapaneseVoiceTtsScreen /> : null}
          {view === 'soundEffects' ? <SoundEffectsScreen /> : null}
          {view === 'exportVideo' ? (
            <ScreenErrorBoundary>
              <Suspense fallback={<p className="muted">Đang mở Xuất video…</p>}>
                <ExportVideoScreen />
              </Suspense>
            </ScreenErrorBoundary>
          ) : null}
          {view === 'settings' ? (
            <SettingsScreen
              key={`${revision}-${settingsTab}`}
              onChanged={bump}
              onTheme={(next) => setTheme(next)}
              initialTab={settingsTab}
            />
          ) : null}
        </div>
      </section>
    </div>
  )
}
