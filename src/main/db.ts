import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync, backup as backupDatabase, type SQLInputValue } from 'node:sqlite'

export interface AppDatabase {
  exec(sql: string): void
  all<T>(sql: string, ...params: SQLInputValue[]): T[]
  get<T>(sql: string, ...params: SQLInputValue[]): T | undefined
  run(sql: string, ...params: SQLInputValue[]): { changes: number }
  transaction<T>(fn: () => T): T
  backup(filePath: string): Promise<void>
  close(): void
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS schema_migrations (
  version INTEGER PRIMARY KEY,
  applied_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  idea TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'draft',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS episodes (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  number INTEGER NOT NULL,
  title TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS scenes (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  episode_id TEXT REFERENCES episodes(id) ON DELETE CASCADE,
  number INTEGER NOT NULL,
  title TEXT NOT NULL,
  script TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'draft',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS assets (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  scene_id TEXT REFERENCES scenes(id) ON DELETE SET NULL,
  kind TEXT NOT NULL,
  file_path TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS jobs (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL,
  status TEXT NOT NULL,
  project_id TEXT,
  payload_json TEXT NOT NULL DEFAULT '{}',
  result_json TEXT,
  error_code TEXT,
  error_message TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  started_at TEXT,
  finished_at TEXT
);

CREATE TABLE IF NOT EXISTS logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  level TEXT NOT NULL,
  scope TEXT NOT NULL,
  message TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS budget_ledger (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  direction TEXT NOT NULL,
  amount REAL NOT NULL,
  unit TEXT NOT NULL,
  reason TEXT NOT NULL,
  job_id TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_episodes_project ON episodes(project_id);
CREATE INDEX IF NOT EXISTS idx_scenes_project ON scenes(project_id);
CREATE INDEX IF NOT EXISTS idx_assets_kind ON assets(kind);
CREATE INDEX IF NOT EXISTS idx_jobs_status_created ON jobs(status, created_at);
CREATE INDEX IF NOT EXISTS idx_ledger_provider ON budget_ledger(provider);

CREATE TABLE IF NOT EXISTS provider_events (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  kind TEXT NOT NULL,
  ok INTEGER NOT NULL,
  code TEXT,
  message TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_provider_events_created ON provider_events(created_at);

CREATE TABLE IF NOT EXISTS budget_reservations (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  amount REAL NOT NULL,
  unit TEXT NOT NULL,
  status TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_reservations_job ON budget_reservations(job_id, status);

CREATE TABLE IF NOT EXISTS image_outputs (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  episode_id TEXT,
  chapter_id TEXT,
  scene_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  prompt TEXT NOT NULL,
  image_path TEXT NOT NULL,
  estimated_cost REAL NOT NULL,
  actual_cost REAL NOT NULL,
  created_at TEXT NOT NULL,
  status TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_image_outputs_scene ON image_outputs(scene_id, created_at);

CREATE TABLE IF NOT EXISTS image_attempts (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  attempt INTEGER NOT NULL,
  code TEXT NOT NULL,
  message TEXT NOT NULL,
  estimated_cost REAL,
  actual_cost REAL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_image_attempts_job ON image_attempts(job_id, created_at);

CREATE TABLE IF NOT EXISTS series_bibles (
  project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
  premise TEXT NOT NULL DEFAULT '',
  tone TEXT NOT NULL DEFAULT '',
  themes TEXT NOT NULL DEFAULT '',
  ending TEXT NOT NULL DEFAULT '',
  rules TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS world_entries (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  kind TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS characters (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  age TEXT NOT NULL DEFAULT '',
  gender TEXT NOT NULL DEFAULT '',
  appearance TEXT NOT NULL DEFAULT '',
  hair_color TEXT NOT NULL DEFAULT '',
  hair_style TEXT NOT NULL DEFAULT '',
  eyes TEXT NOT NULL DEFAULT '',
  outfit TEXT NOT NULL DEFAULT '',
  accessories TEXT NOT NULL DEFAULT '',
  personality TEXT NOT NULL DEFAULT '',
  voice TEXT NOT NULL DEFAULT '',
  reference_images TEXT NOT NULL DEFAULT '[]',
  negative_prompt TEXT NOT NULL DEFAULT '',
  character_lock INTEGER NOT NULL DEFAULT 0,
  debut_episode INTEGER,
  exit_episode INTEGER,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS character_relationships (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  from_id TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
  to_id TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS lore_entries (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS chapters (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  episode_id TEXT NOT NULL REFERENCES episodes(id) ON DELETE CASCADE,
  number INTEGER NOT NULL,
  title TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS scene_plans (
  scene_id TEXT PRIMARY KEY REFERENCES scenes(id) ON DELETE CASCADE,
  chapter_id TEXT,
  content TEXT NOT NULL DEFAULT '',
  setting_text TEXT NOT NULL DEFAULT '',
  place_id TEXT,
  time_label TEXT NOT NULL DEFAULT '',
  time_order INTEGER,
  cast_json TEXT NOT NULL DEFAULT '[]',
  action TEXT NOT NULL DEFAULT '',
  emotion TEXT NOT NULL DEFAULT '',
  camera TEXT NOT NULL DEFAULT '',
  lighting TEXT NOT NULL DEFAULT '',
  image_prompt TEXT NOT NULL DEFAULT '',
  negative_prompt TEXT NOT NULL DEFAULT '',
  narration TEXT NOT NULL DEFAULT '',
  continuity_json TEXT NOT NULL DEFAULT '[]',
  props_json TEXT NOT NULL DEFAULT '[]',
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_world_project ON world_entries(project_id);
CREATE INDEX IF NOT EXISTS idx_characters_project ON characters(project_id);
CREATE INDEX IF NOT EXISTS idx_chapters_episode ON chapters(episode_id, number);

CREATE TABLE IF NOT EXISTS voice_casts (
  project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
  style_id INTEGER NOT NULL,
  speaker_name TEXT NOT NULL,
  style_name TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS pronunciation_entries (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  surface TEXT NOT NULL,
  pronunciation TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(project_id, surface)
);

CREATE TABLE IF NOT EXISTS scene_narrations (
  scene_id TEXT PRIMARY KEY REFERENCES scenes(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  japanese_text TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS voice_takes (
  scene_id TEXT PRIMARY KEY REFERENCES scenes(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  job_id TEXT,
  style_id INTEGER NOT NULL,
  speaker_name TEXT NOT NULL,
  style_name TEXT NOT NULL,
  spoken_text TEXT NOT NULL DEFAULT '',
  wav_path TEXT NOT NULL DEFAULT '',
  duration_ms INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL,
  error_code TEXT,
  error_message TEXT,
  timing_source TEXT NOT NULL DEFAULT 'manual',
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS subtitle_cues (
  id TEXT PRIMARY KEY,
  scene_id TEXT NOT NULL REFERENCES scenes(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  cue_index INTEGER NOT NULL,
  start_ms INTEGER NOT NULL,
  end_ms INTEGER NOT NULL,
  text TEXT NOT NULL,
  timing_source TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_pronunciation_project ON pronunciation_entries(project_id);
CREATE INDEX IF NOT EXISTS idx_cues_scene ON subtitle_cues(scene_id, cue_index);

CREATE TABLE IF NOT EXISTS scene_assets (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  scene_id TEXT NOT NULL REFERENCES scenes(id) ON DELETE CASCADE,
  role TEXT NOT NULL,
  file_path TEXT NOT NULL,
  locked INTEGER NOT NULL DEFAULT 0,
  source TEXT NOT NULL DEFAULT 'generated',
  media_id TEXT,
  updated_at TEXT NOT NULL,
  UNIQUE(scene_id, role)
);

CREATE INDEX IF NOT EXISTS idx_scene_assets_project ON scene_assets(project_id, role);

CREATE TABLE IF NOT EXISTS render_outputs (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  scope TEXT NOT NULL,
  episode_id TEXT NOT NULL,
  chapter_id TEXT NOT NULL DEFAULT '',
  file_path TEXT NOT NULL,
  job_id TEXT,
  probe_json TEXT,
  updated_at TEXT NOT NULL,
  UNIQUE(scope, episode_id, chapter_id)
);

CREATE INDEX IF NOT EXISTS idx_render_outputs_project ON render_outputs(project_id, scope);

CREATE TABLE IF NOT EXISTS voice_profiles (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  engine TEXT NOT NULL,
  model_version TEXT NOT NULL DEFAULT '',
  language TEXT NOT NULL DEFAULT 'ja',
  sample_rate INTEGER NOT NULL DEFAULT 22050,
  embedding_path TEXT,
  license_notes TEXT NOT NULL DEFAULT '',
  rights TEXT NOT NULL DEFAULT '',
  permission_confirmed INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL,
  speaker_id INTEGER,
  speaker_name TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS voice_profile_samples (
  id TEXT PRIMARY KEY,
  profile_id TEXT NOT NULL REFERENCES voice_profiles(id) ON DELETE CASCADE,
  file_path TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  duration_ms INTEGER,
  sample_rate INTEGER,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_voice_samples_profile ON voice_profile_samples(profile_id);

CREATE TABLE IF NOT EXISTS character_voices (
  character_id TEXT PRIMARY KEY REFERENCES characters(id) ON DELETE CASCADE,
  profile_id TEXT NOT NULL REFERENCES voice_profiles(id),
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS narration_segments (
  id TEXT PRIMARY KEY,
  project_id TEXT,
  episode_id TEXT,
  chapter_id TEXT,
  scene_id TEXT,
  profile_id TEXT NOT NULL,
  text TEXT NOT NULL,
  emotion TEXT NOT NULL,
  speed REAL NOT NULL,
  pause_ms INTEGER NOT NULL,
  pitch REAL,
  wav_path TEXT,
  duration_ms INTEGER,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL,
  error_message TEXT,
  approved INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS voice_licenses (
  id TEXT PRIMARY KEY,
  profile_id TEXT REFERENCES voice_profiles(id) ON DELETE CASCADE,
  sample_source TEXT NOT NULL,
  license_owner TEXT NOT NULL,
  license_type TEXT NOT NULL,
  commercial_use_allowed INTEGER NOT NULL DEFAULT 0,
  voice_cloning_allowed INTEGER NOT NULL DEFAULT 0,
  derivative_audio_allowed INTEGER NOT NULL DEFAULT 0,
  redistribution_allowed INTEGER NOT NULL DEFAULT 0,
  attribution_required INTEGER NOT NULL DEFAULT 0,
  attribution_text TEXT NOT NULL DEFAULT '',
  license_document_path TEXT,
  acquisition_date TEXT NOT NULL,
  expiration_date TEXT,
  permission_verified INTEGER NOT NULL DEFAULT 0,
  verification_notes TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_segments_scene ON narration_segments(scene_id, created_at);

CREATE TABLE IF NOT EXISTS video_productions (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  episode_title TEXT NOT NULL,
  japanese_script TEXT NOT NULL DEFAULT '',
  narrator_profile_id TEXT,
  image_count INTEGER NOT NULL DEFAULT 100,
  subtitles_enabled INTEGER NOT NULL DEFAULT 1,
  subtitle_style TEXT NOT NULL DEFAULT 'cinematic_bold',
  status TEXT NOT NULL DEFAULT 'draft',
  message TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_video_productions_project ON video_productions(project_id, updated_at);

CREATE TABLE IF NOT EXISTS voice_bootstrap (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  stage TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '',
  progress INTEGER NOT NULL DEFAULT 0,
  installed INTEGER NOT NULL DEFAULT 0,
  ready INTEGER NOT NULL DEFAULT 0,
  engine_version TEXT NOT NULL DEFAULT '',
  install_dir TEXT NOT NULL DEFAULT '',
  owned_pid INTEGER,
  speaker_id INTEGER,
  speaker_uuid TEXT NOT NULL DEFAULT '',
  speaker_name TEXT NOT NULL DEFAULT '',
  style_id INTEGER,
  style_name TEXT NOT NULL DEFAULT '',
  preview_path TEXT,
  package_sha256 TEXT NOT NULL DEFAULT '',
  error_message TEXT,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS voice_libraries (
  id TEXT PRIMARY KEY,
  file_name TEXT NOT NULL,
  version TEXT NOT NULL DEFAULT '',
  sha256 TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'available',
  bytes INTEGER NOT NULL DEFAULT 0,
  file_path TEXT,
  download_url TEXT NOT NULL DEFAULT '',
  error_message TEXT,
  updated_at TEXT NOT NULL
);
`

function addColumn(
  sqlite: DatabaseSync,
  table: string,
  name: string,
  definition: string,
): void {
  const columns = sqlite.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>
  if (!columns.some((column) => column.name === name)) {
    sqlite.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${definition}`)
  }
}

export function openDatabase(filePath: string): AppDatabase {
  if (filePath !== ':memory:') mkdirSync(dirname(filePath), { recursive: true })
  const sqlite = new DatabaseSync(filePath)
  sqlite.exec('PRAGMA foreign_keys = ON')
  sqlite.exec('PRAGMA journal_mode = WAL')
  sqlite.exec('PRAGMA busy_timeout = 5000')
  sqlite.exec(SCHEMA)
  addColumn(sqlite, 'jobs', 'wait_code', 'TEXT')
  addColumn(sqlite, 'jobs', 'dedupe_key', 'TEXT')
  addColumn(sqlite, 'episodes', 'summary', "TEXT NOT NULL DEFAULT ''")
  addColumn(sqlite, 'voice_profiles', 'gender', "TEXT NOT NULL DEFAULT ''")
  addColumn(sqlite, 'voice_profiles', 'base_tts_model', "TEXT NOT NULL DEFAULT ''")
  addColumn(sqlite, 'voice_profiles', 'profile_version', 'INTEGER NOT NULL DEFAULT 1')
  addColumn(sqlite, 'voice_profiles', 'approved', 'INTEGER NOT NULL DEFAULT 0')
  addColumn(sqlite, 'voice_profiles', 'locked', 'INTEGER NOT NULL DEFAULT 0')
  addColumn(sqlite, 'narration_segments', 'approved', 'INTEGER NOT NULL DEFAULT 0')
  addColumn(sqlite, 'video_productions', 'subtitles_enabled', 'INTEGER NOT NULL DEFAULT 1')
  addColumn(sqlite, 'video_productions', 'subtitle_style', "TEXT NOT NULL DEFAULT 'cinematic_bold'")
  addColumn(sqlite, 'video_productions', 'image_count_mode', "TEXT NOT NULL DEFAULT 'auto'")
  addColumn(sqlite, 'video_productions', 'stage', 'TEXT')
  addColumn(sqlite, 'video_productions', 'progress', 'INTEGER NOT NULL DEFAULT 0')
  addColumn(sqlite, 'video_productions', 'total_scenes', 'INTEGER NOT NULL DEFAULT 0')
  addColumn(sqlite, 'video_productions', 'completed_scenes', 'INTEGER NOT NULL DEFAULT 0')
  addColumn(sqlite, 'video_productions', 'failed_scenes', 'INTEGER NOT NULL DEFAULT 0')
  addColumn(sqlite, 'video_productions', 'audio_duration_ms', 'INTEGER NOT NULL DEFAULT 0')
  addColumn(sqlite, 'video_productions', 'episode_id', 'TEXT')
  addColumn(sqlite, 'video_productions', 'output_path', 'TEXT')
  const existing = sqlite.prepare('SELECT version FROM schema_migrations WHERE version = 1').get()
  if (!existing) {
    sqlite
      .prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)')
      .run(1, new Date().toISOString())
  }

  return {
    exec(sql) {
      sqlite.exec(sql)
    },
    all(sql, ...params) {
      return sqlite.prepare(sql).all(...params) as never[]
    },
    get(sql, ...params) {
      return sqlite.prepare(sql).get(...params) as never
    },
    run(sql, ...params) {
      const result = sqlite.prepare(sql).run(...params)
      return { changes: Number(result.changes) }
    },
    transaction(fn) {
      sqlite.exec('BEGIN IMMEDIATE')
      try {
        const value = fn()
        sqlite.exec('COMMIT')
        return value
      } catch (error) {
        sqlite.exec('ROLLBACK')
        throw error
      }
    },
    backup(filePath) {
      mkdirSync(dirname(filePath), { recursive: true })
      return backupDatabase(sqlite, filePath).then(() => undefined)
    },
    close() {
      sqlite.close()
    },
  }
}
