import { useEffect, useRef, useState } from 'react'
import {
  IMAGE_PROVIDER_MODE_LABEL,
  MUSE_STATUS_HINT,
  MUSE_STATUS_LABEL,
  type ImageProviderMode,
  type MuseAccountView,
  type OpenAiAccountView,
  type OpenAiCheck,
  type ProviderDesk,
} from '../../../shared/provider-rules'
import { formatUsd, formatWhen } from '../format'

const PROVIDER_MODE_OPTIONS = Object.entries(IMAGE_PROVIDER_MODE_LABEL) as [ImageProviderMode, string][]

const STORE_LABEL: Record<OpenAiAccountView['store'], string> = {
  'credential-manager': 'Windows Credential Manager',
  dpapi: 'DPAPI (dự phòng)',
  memory: 'bộ nhớ tạm',
  none: 'chưa lưu',
}

export function ProvidersScreen() {
  const [desk, setDesk] = useState<ProviderDesk | null>(null)
  const [key, setKey] = useState('')
  const [model, setModel] = useState('gpt-image-1')
  const [quality, setQuality] = useState<'high' | 'medium' | 'low'>('high')
  const [price, setPrice] = useState('0')
  const [loginUrl, setLoginUrl] = useState('https://muse.ai')
  const [loggedInText, setLoggedInText] = useState('')
  const [loggedOutText, setLoggedOutText] = useState('')
  const [providerMode, setProviderMode] = useState<ImageProviderMode>('openai_then_muse')
  const [modeNote, setModeNote] = useState<string | null>(null)
  const [openaiNote, setOpenaiNote] = useState<string | null>(null)
  const [museNote, setMuseNote] = useState<string | null>(null)
  const [museChecking, setMuseChecking] = useState(false)
  const [museWatching, setMuseWatching] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const museStatusRef = useRef<MuseAccountView['status']>('login_required')
  const museCheckingRef = useRef(false)

  const apply = (next: ProviderDesk) => {
    setDesk(next)
    setModel(next.openai.model)
    setQuality(next.openai.quality)
    setPrice(String(next.openai.unitPriceUsd))
    setLoginUrl(next.muse.loginUrl)
    setLoggedInText(next.muse.loggedInText)
    setLoggedOutText(next.muse.loggedOutText)
    setProviderMode(next.imageProviderMode ?? 'openai_then_muse')
    museStatusRef.current = next.muse.status
  }

  const applyMuse = (account: MuseAccountView) => {
    museStatusRef.current = account.status
    setDesk((prev) => (prev ? { ...prev, muse: account } : prev))
    setLoginUrl(account.loginUrl)
    setLoggedInText(account.loggedInText)
    setLoggedOutText(account.loggedOutText)
    setMuseNote(account.detail)
    // Only stop watching after a confirmed Connected hit, not a sticky/inconclusive hold.
    const confirmed =
      account.status === 'logged_in' &&
      !account.detail.includes('Giữ phiên') &&
      !account.detail.includes('đang tải')
    if (confirmed) setMuseWatching(false)
    if (account.status === 'session_expired') setMuseWatching(true)
  }

  const load = async () => {
    const result = await window.asf!.providers.get()
    if (!result.ok) {
      setError(result.error.message)
      return
    }
    setError(null)
    apply(result.data)
  }

  const autoCheckMuse = async (reason: 'boot' | 'poll' | 'manual') => {
    if (museCheckingRef.current && reason === 'poll') return
    museCheckingRef.current = true
    setMuseChecking(true)
    try {
      const result = await window.asf!.providers.checkMuseLogin({ show: reason === 'manual' })
      if (!result.ok) {
        if (reason === 'boot') setMuseWatching(false)
        if (reason !== 'poll') setError(result.error.message)
        return
      }
      setError(null)
      applyMuse(result.data)
      if (result.data.status === 'logged_in' && !result.data.detail.includes('Giữ phiên')) {
        setMuseNote(
          reason === 'boot'
            ? `${result.data.detail} (tự nhận khi mở trang Providers)`
            : result.data.detail,
        )
      } else if (reason === 'boot' && result.data.status !== 'logged_in') {
        // Soft watch only after a successful IPC round-trip; user can still open Muse manually.
        setMuseWatching(true)
      }
    } catch (error) {
      setMuseWatching(false)
      if (reason !== 'poll') {
        setError(error instanceof Error ? error.message : 'Không kiểm tra được Muse.')
      }
    } finally {
      museCheckingRef.current = false
      setMuseChecking(false)
    }
  }

  useEffect(() => {
    // Load desk only on mount. Do NOT auto-open Muse here — that raced Electron
    // windows on startup and left a zombie process holding the single-instance lock.
    void load()
  }, [])

  useEffect(() => {
    if (!museWatching) return
    const timer = window.setInterval(() => {
      if (museStatusRef.current === 'logged_in' && !(museNote ?? '').includes('Giữ phiên')) {
        setMuseWatching(false)
        return
      }
      void autoCheckMuse('poll')
    }, 4000)
    return () => window.clearInterval(timer)
  }, [museWatching, museNote])

  const fail = (message: string) => {
    setError(message)
  }

  const saveKey = async () => {
    const result = await window.asf!.providers.setOpenAiKey(key)
    if (!result.ok) return fail(result.error.message)
    setKey('')
    setError(null)
    setOpenaiNote(`Đã lưu key ${result.data.keyMask}. Ứng dụng không hiện lại key đầy đủ.`)
    await load()
  }

  const clearKey = async () => {
    const result = await window.asf!.providers.clearOpenAiKey()
    if (!result.ok) return fail(result.error.message)
    setError(null)
    setOpenaiNote('Đã xóa API key.')
    await load()
  }

  const saveOpenAi = async () => {
    const result = await window.asf!.providers.saveOpenAiConfig({
      openaiImageModel: model,
      openaiImageQuality: quality,
      openaiImagePriceUsd: Number(price),
    })
    if (!result.ok) return fail(result.error.message)
    setError(null)
    setOpenaiNote(`Đã lưu model ${result.data.model}, chất lượng ${result.data.quality}.`)
    await load()
  }

  const saveProviderMode = async () => {
    const result = await window.asf!.providers.saveImageProviderMode(providerMode)
    if (!result.ok) return fail(result.error.message)
    setError(null)
    setModeNote(`Đã lưu: ${IMAGE_PROVIDER_MODE_LABEL[result.data.imageProviderMode]}`)
    apply(result.data)
  }

  const showCheck = (check: OpenAiCheck) => {
    setOpenaiNote(`${check.code}: ${check.message}`)
  }

  const testConnection = async () => {
    const result = await window.asf!.providers.testOpenAiConnection()
    if (!result.ok) return fail(result.error.message)
    setError(null)
    showCheck(result.data)
    await load()
  }

  const testImage = async () => {
    const result = await window.asf!.providers.testOpenAiImageApi()
    if (!result.ok) return fail(result.error.message)
    setError(null)
    showCheck(result.data)
    await load()
  }

  const testImageGeneration = async () => {
    const result = await window.asf!.providers.testOpenAiImageGeneration()
    if (!result.ok) return fail(result.error.message)
    setError(null)
    showCheck(result.data)
    setOpenaiNote(
      result.data.imageSaved
        ? `Ảnh thử đã lưu: ${result.data.imagePath ?? ''} (${result.data.imageBytes ?? 0} bytes)`
        : result.data.message,
    )
    await load()
  }

  const openKeyPage = async () => {
    const result = await window.asf!.providers.openOpenAiKeyPage()
    if (!result.ok) return fail(result.error.message)
    setError(null)
    setOpenaiNote(
      'Đã mở platform.openai.com/api-keys. Đăng nhập → Create new secret key → Copy → bấm «Dán key từ clipboard».',
    )
  }

  const pasteKeyFromClipboard = async () => {
    const result = await window.asf!.providers.importOpenAiKeyFromClipboard()
    if (!result.ok) return fail(result.error.message)
    setKey('')
    setError(null)
    setOpenaiNote(`Đã lưu key từ clipboard ${result.data.keyMask}. Key được giữ trong Windows Credential Manager.`)
    await load()
  }

  const saveMuse = async () => {
    const result = await window.asf!.providers.saveMuseSignals({
      museLoginUrl: loginUrl,
      museLoggedInText: loggedInText,
      museLoggedOutText: loggedOutText,
    })
    if (!result.ok) return fail(result.error.message)
    setError(null)
    setMuseNote(result.data.detail)
    await load()
  }

  const runMuse = async (action: 'open' | 'reopen' | 'check' | 'clear') => {
    setMuseChecking(true)
    try {
      const call = {
        open: () => window.asf!.providers.openMuseLogin(),
        reopen: () => window.asf!.providers.reopenMuseLogin(),
        check: () => window.asf!.providers.checkMuseLogin({ show: true }),
        clear: () => window.asf!.providers.clearMuseSession(),
      }[action]
      const result = await call()
      if (!result.ok) return fail(result.error.message)
      setError(null)
      applyMuse(result.data)
      if (action === 'open' || action === 'reopen') {
        setMuseWatching(result.data.status !== 'logged_in')
        setMuseNote(
          result.data.status === 'logged_in'
            ? result.data.detail
            : `${result.data.detail} Đang tự theo dõi đăng nhập…`,
        )
      } else if (action === 'clear') {
        setMuseWatching(false)
      }
    } finally {
      setMuseChecking(false)
    }
  }

  if (!desk) return <p className="muted">{error ?? 'Đang đọc tài khoản provider…'}</p>

  return (
    <div className="stack">
      <div className="page-head">
        <p>
          Hai provider độc lập. OpenAI dùng API key và billing riêng. Muse dùng cửa sổ đăng nhập của
          ứng dụng. Chọn chế độ ưu tiên bên dưới để pipeline tạo ảnh biết dùng cái nào trước.
        </p>
      </div>
      {error ? <div className="banner">{error}</div> : null}
      <section className="panel stack">
        <strong>Ưu tiên tạo ảnh</strong>
        <p className="muted">
          Mặc định: OpenAI trước, Muse dự phòng. Chế độ này áp dụng cho mọi job tạo ảnh trong Create
          Video.
        </p>
        <label className="field">
          <span>Chế độ mặc định</span>
          <select
            value={providerMode}
            onChange={(event) => setProviderMode(event.target.value as ImageProviderMode)}
          >
            {PROVIDER_MODE_OPTIONS.map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <div className="row">
          <button type="button" className="btn-primary" onClick={() => void saveProviderMode()}>
            Lưu chế độ ưu tiên
          </button>
        </div>
        {modeNote ? <p className="muted">{modeNote}</p> : null}
      </section>
      <div className="grid-2">
        <OpenAiPanel
          account={desk.openai}
          apiKey={key}
          model={model}
          quality={quality}
          price={price}
          note={openaiNote}
          onKey={setKey}
          onModel={setModel}
          onQuality={setQuality}
          onPrice={setPrice}
          onSaveKey={() => void saveKey()}
          onClearKey={() => void clearKey()}
          onOpenKeyPage={() => void openKeyPage()}
          onPasteFromClipboard={() => void pasteKeyFromClipboard()}
          onSaveConfig={() => void saveOpenAi()}
          onTestConnection={() => void testConnection()}
          onTestImage={() => void testImage()}
          onTestImageGeneration={() => void testImageGeneration()}
        />
        <MusePanel
          account={desk.muse}
          loginUrl={loginUrl}
          loggedInText={loggedInText}
          loggedOutText={loggedOutText}
          note={museNote}
          checking={museChecking}
          watching={museWatching}
          onLoginUrl={setLoginUrl}
          onLoggedInText={setLoggedInText}
          onLoggedOutText={setLoggedOutText}
          onSave={() => void saveMuse()}
          onOpen={() => void runMuse('open')}
          onReopen={() => void runMuse('reopen')}
          onCheck={() => void runMuse('check')}
          onClear={() => void runMuse('clear')}
        />
      </div>
      <h2 className="section-title">Chi phí và lịch sử</h2>
      <p className="muted">
        Đã ghi nhận OpenAI: {formatUsd(desk.openai.spentUsd)}. Đơn giá mỗi ảnh đang cấu hình:{' '}
        {formatUsd(desk.openai.unitPriceUsd)}. Ứng dụng không tự bịa giá của OpenAI; để 0 nếu chưa nhập.
      </p>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Thời điểm</th>
              <th>Provider</th>
              <th>Việc</th>
              <th>Mã</th>
              <th>Chi tiết</th>
            </tr>
          </thead>
          <tbody>
            {desk.history.length === 0 ? (
              <tr>
                <td colSpan={5}>Chưa có lần kiểm tra hay khoản chi nào.</td>
              </tr>
            ) : (
              desk.history.map((item) => (
                <tr key={item.id}>
                  <td>{formatWhen(item.createdAt)}</td>
                  <td>{item.provider}</td>
                  <td>
                    {item.kind}
                    {item.amount !== null ? ` · ${item.amount} ${item.unit ?? ''}` : ''}
                  </td>
                  <td>{item.code ?? '—'}</td>
                  <td>{item.message}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  )
}

function OpenAiPanel({
  account,
  apiKey,
  model,
  quality,
  price,
  note,
  onKey,
  onModel,
  onQuality,
  onPrice,
  onSaveKey,
  onClearKey,
  onOpenKeyPage,
  onPasteFromClipboard,
  onSaveConfig,
  onTestConnection,
  onTestImage,
  onTestImageGeneration,
}: {
  account: OpenAiAccountView
  apiKey: string
  model: string
  quality: 'high' | 'medium' | 'low'
  price: string
  note: string | null
  onKey: (value: string) => void
  onModel: (value: string) => void
  onQuality: (value: 'high' | 'medium' | 'low') => void
  onPrice: (value: string) => void
  onSaveKey: () => void
  onClearKey: () => void
  onOpenKeyPage: () => void
  onPasteFromClipboard: () => void
  onSaveConfig: () => void
  onTestConnection: () => void
  onTestImage: () => void
  onTestImageGeneration: () => void
}) {
  const openaiTone = account.keyStored ? 'ok' : 'bad'
  return (
    <section className="panel stack">
      <strong>OpenAI</strong>
      <div className={`conn-status ${openaiTone}`} role="status">
        <div className="conn-status-title">
          {account.keyStored ? 'API key đã lưu' : 'Chưa có API key'}
        </div>
        <p>
          {account.keyStored
            ? `Key ${account.keyMask} · Kho: ${STORE_LABEL[account.store]}. Bấm Test connection để xác nhận mạng.`
            : 'Cần key từ platform.openai.com rồi Lưu / Dán từ clipboard.'}
        </p>
      </div>
      <p className="muted">
        API key lấy từ platform.openai.com (billing API). Đăng nhập ChatGPT chat không tạo được key
        này.
      </p>
      <div className="row">
        <button type="button" className="btn-primary" onClick={onOpenKeyPage}>
          Đăng nhập / tạo API key
        </button>
        <button type="button" className="btn" onClick={onPasteFromClipboard}>
          Dán key từ clipboard
        </button>
      </div>
      <label className="field">
        <span>API key</span>
        <input
          type="password"
          autoComplete="off"
          spellCheck={false}
          value={apiKey}
          onChange={(event) => onKey(event.target.value)}
          placeholder="hoặc dán thủ công sk-…"
        />
      </label>
      <div className="row">
        <button type="button" className="btn-primary" onClick={onSaveKey}>
          Lưu API key
        </button>
        <button type="button" className="btn-danger" onClick={onClearKey} disabled={!account.keyStored}>
          Xóa key
        </button>
      </div>
      <label className="field">
        <span>Model</span>
        <input value={model} onChange={(event) => onModel(event.target.value)} spellCheck={false} />
      </label>
      <label className="field">
        <span>Chất lượng</span>
        <select value={quality} onChange={(event) => onQuality(event.target.value as 'high' | 'medium' | 'low')}>
          <option value="high">high</option>
          <option value="medium">medium</option>
          <option value="low">low</option>
        </select>
      </label>
      <label className="field">
        <span>Đơn giá mỗi ảnh (USD, do bạn nhập)</span>
        <input value={price} onChange={(event) => onPrice(event.target.value)} inputMode="decimal" />
      </label>
      <div className="row">
        <button type="button" className="btn" onClick={onSaveConfig}>
          Lưu cấu hình model
        </button>
        <button type="button" className="btn" onClick={onTestConnection}>
          Test OpenAI connection
        </button>
        <button type="button" className="btn" onClick={onTestImage}>
          Test model access
        </button>
        <button type="button" className="btn-primary" onClick={onTestImageGeneration}>
          Test OpenAI image generation
        </button>
      </div>
      <p className="muted">
        Connection/model access không thay thế tạo ảnh. Nút image generation gọi thật `/v1/images/generations` và lưu file thử.
      </p>
      {note ? <p className="muted">{note}</p> : null}
    </section>
  )
}

function MusePanel({
  account,
  loginUrl,
  loggedInText,
  loggedOutText,
  note,
  checking,
  watching,
  onLoginUrl,
  onLoggedInText,
  onLoggedOutText,
  onSave,
  onOpen,
  onReopen,
  onCheck,
  onClear,
}: {
  account: MuseAccountView
  loginUrl: string
  loggedInText: string
  loggedOutText: string
  note: string | null
  checking: boolean
  watching: boolean
  onLoginUrl: (value: string) => void
  onLoggedInText: (value: string) => void
  onLoggedOutText: (value: string) => void
  onSave: () => void
  onOpen: () => void
  onReopen: () => void
  onCheck: () => void
  onClear: () => void
}) {
  const holding =
    account.status === 'logged_in' &&
    (account.detail.includes('Giữ phiên') || (note ?? '').includes('Giữ phiên'))
  const tone =
    account.status === 'logged_in' && !holding
      ? 'ok'
      : account.status === 'session_expired' || holding
        ? 'warn'
        : 'bad'
  const title = checking
    ? 'Đang kiểm tra kết nối…'
    : holding
      ? 'Đang xác nhận lại…'
      : MUSE_STATUS_LABEL[account.status]
  return (
    <section className="panel stack">
      <strong>Muse AI</strong>
      <div className={`conn-status ${tone}`} role="status" aria-live="polite">
        <div className="conn-status-title">
          {title}
          {watching || holding ? ' · tự theo dõi' : ''}
        </div>
        <p>{note || account.detail}</p>
        <p className="conn-status-hint">
          {holding
            ? 'Trang Muse chưa hiện chữ Connected rõ — giữ phiên cũ, không báo mất kết nối.'
            : MUSE_STATUS_HINT[account.status]}
        </p>
      </div>
      <label className="field">
        <span>Trang đăng nhập công khai</span>
        <input value={loginUrl} onChange={(event) => onLoginUrl(event.target.value)} spellCheck={false} />
      </label>
      <label className="field">
        <span>Chữ hiện khi đã đăng nhập</span>
        <input
          value={loggedInText}
          onChange={(event) => onLoggedInText(event.target.value)}
          placeholder="Connected"
        />
      </label>
      <label className="field">
        <span>Chữ hiện khi cần đăng nhập</span>
        <input
          value={loggedOutText}
          onChange={(event) => onLoggedOutText(event.target.value)}
          placeholder="Log in or create an account"
        />
      </label>
      <p className="muted">
        Mặc định nhận chữ <code>Connected</code>. Sau khi đăng nhập, Create Video (chế độ Muse) sẽ gửi
        prompt tuần tự trên cửa sổ Muse, download ảnh về đúng thứ tự cảnh.
      </p>
      <div className="row">
        <button type="button" className="btn" onClick={onSave}>
          Lưu tín hiệu UI
        </button>
        <button type="button" className="btn-primary" onClick={onOpen} disabled={checking}>
          Mở trang đăng nhập Muse
        </button>
        <button type="button" className="btn" onClick={onReopen} disabled={checking}>
          Mở lại phiên đăng nhập
        </button>
        <button type="button" className="btn" onClick={onCheck} disabled={checking}>
          {checking ? 'Đang kiểm tra…' : 'Kiểm tra đăng nhập'}
        </button>
        <button type="button" className="btn-danger" onClick={onClear} disabled={checking}>
          Xóa session cục bộ
        </button>
      </div>
      <p className="muted">
        Cửa sổ dùng profile riêng của ứng dụng. Bạn tự đăng nhập. Ứng dụng không lấy cookie trình duyệt
        cá nhân, không đọc token và không vượt CAPTCHA.
      </p>
    </section>
  )
}
