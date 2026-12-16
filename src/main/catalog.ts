import type { AssetRecord, EpisodeRecord, SceneRecord } from '../shared/types'
import type { AppDatabase } from './db'

export interface CatalogService {
  episodes(): EpisodeRecord[]
  scenes(): SceneRecord[]
  assets(): AssetRecord[]
  count(table: 'projects' | 'episodes' | 'scenes'): number
  countAssets(kind: 'image' | 'video'): number
  countRunningJobs(): number
}

export function createCatalogService(db: AppDatabase): CatalogService {
  return {
    episodes() {
      return db
        .all<{
          id: string
          project_id: string
          number: number
          title: string
          created_at: string
          updated_at: string
        }>(
          `SELECT id, project_id, number, title, created_at, updated_at
           FROM episodes ORDER BY project_id, number`,
        )
        .map((row) => ({
          id: row.id,
          projectId: row.project_id,
          number: row.number,
          title: row.title,
          createdAt: row.created_at,
          updatedAt: row.updated_at,
        }))
    },
    scenes() {
      return db
        .all<{
          id: string
          project_id: string
          episode_id: string | null
          number: number
          title: string
          script: string
          status: string
          created_at: string
          updated_at: string
        }>(
          `SELECT id, project_id, episode_id, number, title, script, status, created_at, updated_at
           FROM scenes ORDER BY project_id, number`,
        )
        .map((row) => ({
          id: row.id,
          projectId: row.project_id,
          episodeId: row.episode_id,
          number: row.number,
          title: row.title,
          script: row.script,
          status: row.status,
          createdAt: row.created_at,
          updatedAt: row.updated_at,
        }))
    },
    assets() {
      return db
        .all<{
          id: string
          project_id: string
          scene_id: string | null
          kind: AssetRecord['kind']
          file_path: string
          created_at: string
        }>(
          `SELECT id, project_id, scene_id, kind, file_path, created_at
           FROM assets ORDER BY created_at DESC`,
        )
        .map((row) => ({
          id: row.id,
          projectId: row.project_id,
          sceneId: row.scene_id,
          kind: row.kind,
          filePath: row.file_path,
          createdAt: row.created_at,
        }))
    },
    count(table) {
      const sql = {
        projects: 'SELECT COUNT(*) AS total FROM projects',
        episodes: 'SELECT COUNT(*) AS total FROM episodes',
        scenes: 'SELECT COUNT(*) AS total FROM scenes',
      }[table]
      const row = db.get<{ total: number }>(sql)
      return Number(row?.total ?? 0)
    },
    countAssets(kind) {
      const row = db.get<{ total: number }>('SELECT COUNT(*) AS total FROM assets WHERE kind = ?', kind)
      const legacy = Number(row?.total ?? 0)
      if (kind !== 'video') return legacy
      const scenes = db.get<{ total: number }>("SELECT COUNT(*) AS total FROM scene_assets WHERE role = 'video'")
      const timelines = db.get<{ total: number }>('SELECT COUNT(*) AS total FROM render_outputs')
      return legacy + Number(scenes?.total ?? 0) + Number(timelines?.total ?? 0)
    },
    countRunningJobs() {
      const row = db.get<{ total: number }>(
        "SELECT COUNT(*) AS total FROM jobs WHERE status = 'running'",
      )
      return Number(row?.total ?? 0)
    },
  }
}
