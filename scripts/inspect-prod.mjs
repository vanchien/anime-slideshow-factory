import { DatabaseSync } from 'node:sqlite'

const db = new DatabaseSync('C:/Users/Hello/AppData/Roaming/Anime Slideshow Factory/asf.sqlite')
const prod = db
  .prepare(
    `SELECT id, status, stage, progress, message, total_scenes, completed_scenes, failed_scenes,
            audio_duration_ms, episode_id, output_path, image_count
     FROM video_productions WHERE id = ?`,
  )
  .get('prd_2eddd989-b271-4bc4-bb4a-032d6799877c')
console.log('PROD', JSON.stringify(prod, null, 2))

const jobs = db
  .prepare(
    `SELECT id, type, status, wait_code, error_code, error_message, payload_json
     FROM jobs WHERE project_id = ? ORDER BY created_at DESC LIMIT 25`,
  )
  .all('prj_be8e5bf7-0f6e-41cb-8111-083f81ce2489')
console.log(
  'JOBS',
  JSON.stringify(
    jobs.map((j) => ({
      ...j,
      payload_json: String(j.payload_json).slice(0, 180),
      error_message: j.error_message ? String(j.error_message).slice(0, 250) : null,
    })),
    null,
    2,
  ),
)

const attempts = db
  .prepare(
    `SELECT id, job_id, provider, attempt, code, message, created_at
     FROM image_attempts ORDER BY created_at DESC LIMIT 25`,
  )
  .all()
console.log('ATTEMPTS', JSON.stringify(attempts, null, 2))

const voices = db
  .prepare(`SELECT scene_id, status, duration_ms, wav_path FROM voice_takes WHERE project_id = ?`)
  .all('prj_be8e5bf7-0f6e-41cb-8111-083f81ce2489')
console.log('VOICE', JSON.stringify(voices, null, 2))

const settings = db.prepare(`SELECT value_json FROM settings WHERE key = 'app'`).get()
const s = JSON.parse(settings.value_json)
console.log('SETTINGS', {
  model: s.openaiImageModel,
  quality: s.openaiImageQuality,
  price: s.openaiImagePriceUsd,
  openaiCap: s.openaiMonthlyCapUsd,
  imageCap: s.globalImageCap,
  totalCap: s.totalMonthlyCapUsd,
})

const scenes = db
  .prepare(
    `SELECT s.id, s.number, sp.image_prompt
     FROM scenes s
     LEFT JOIN scene_plans sp ON sp.scene_id = s.id
     WHERE s.episode_id = ?
     ORDER BY s.number`,
  )
  .all('eps_77150933-b999-429f-b426-55a4efabc896')
console.log(
  'SCENES',
  JSON.stringify(
    scenes.map((row) => ({
      id: row.id,
      number: row.number,
      prompt: String(row.image_prompt || '').slice(0, 120),
    })),
    null,
    2,
  ),
)
