import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './styles.css'

const root = document.getElementById('root')
if (!root) throw new Error('Thiếu #root')

function showBootError(error: unknown) {
  const message = error instanceof Error ? `${error.message}\n${error.stack ?? ''}` : String(error)
  root.innerHTML = `<section class="panel" style="margin:24px;white-space:pre-wrap">Không mở được giao diện.\n\n${message.replaceAll('<', '&lt;')}</section>`
}

void import('./App')
  .then(({ App }) => {
    createRoot(root).render(
      <StrictMode>
        <App />
      </StrictMode>,
    )
  })
  .catch(showBootError)
