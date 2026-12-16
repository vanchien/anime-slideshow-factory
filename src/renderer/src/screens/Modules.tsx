import { useEffect, useState } from 'react'
import type { DashboardSnapshot, SceneAssetRecord } from '../../../shared/types'
import { ImagesScreen } from './Images'
import { CharactersScreen } from './Characters'
import { SceneStudioScreen } from './SceneStudio'
import { StoryScreen } from './Story'
import { RenderScreen } from './Render'
import { VoiceScreen } from './Voice'
import { VoiceCloneScreen } from './VoiceClone'
export type LegacyView =
  | 'story'
  | 'characters'
  | 'scenes'
  | 'images'
  | 'voice'
  | 'cloning'
  | 'assets'
  | 'render'

export function ModuleScreen({ view }: { view: LegacyView }) {
  const [dashboard, setDashboard] = useState<DashboardSnapshot | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let ignore = false
    const load = async () => {
      const api = window.asf
      if (!api) return
      if (view === 'images') {
        const result = await api.dashboard.get()
        if (ignore) return
        if (!result.ok) setError(result.error.message)
        else setDashboard(result.data)
      }
    }
    void load()
    return () => {
      ignore = true
    }
  }, [view])

  return (
    <div className="stack">
      {error ? <div className="banner">{error}</div> : null}
      {view === 'story' ? <StoryScreen /> : null}
      {view === 'characters' ? <CharactersScreen /> : null}
      {view === 'scenes' ? <SceneStudioScreen /> : null}
      {view === 'images' ? <ImagesScreen /> : null}
      {view === 'voice' ? <VoiceScreen /> : null}
      {view === 'cloning' ? <VoiceCloneScreen /> : null}
      {view === 'assets' ? <Assets /> : null}
      {view === 'render' ? <RenderScreen /> : null}
    </div>
  )
}

function Assets() {
  const [rows, setRows] = useState<SceneAssetRecord[]>([])
  useEffect(() => {
    void window.asf?.scenes.list().then((result) => {
      if (result.ok) setRows(result.data)
    })
  }, [])
  return (
    <>
      <div className="page-head">
        <p>Mỗi tài nguyên cảnh có ID trong SQLite. Tên file chỉ là vị trí hiện tại trong thư mục EP/CH/SC.</p>
      </div>
      <RecordTable
        headers={['ID', 'Vai trò', 'File', 'Có mặt', 'Khóa']}
        rows={rows.map((asset) => [asset.id, asset.role, asset.fileName, asset.exists ? 'có' : 'thiếu', asset.locked ? 'khóa' : ''])}
        empty="Chưa có tài nguyên cảnh. Mở một cảnh trong Phân cảnh để tạo scene.json."
      />
    </>
  )
}

function RecordTable({
  headers,
  rows,
  empty,
}: {
  headers: string[]
  rows: string[][]
  empty: string
}) {
  if (rows.length === 0) return <p className="muted">{empty}</p>
  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            {headers.map((header) => (
              <th key={header}>{header}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, index) => (
            <tr key={index}>
              {row.map((cell, cellIndex) => (
                <td key={cellIndex}>{cell}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
