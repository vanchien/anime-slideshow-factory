import { DatabaseSync } from 'node:sqlite'

const dbPath = 'C:/Users/Hello/AppData/Roaming/Anime Slideshow Factory/asf.sqlite'
const db = new DatabaseSync(dbPath)
const productionId = 'prd_2eddd989-b271-4bc4-bb4a-032d6799877c'
const projectId = 'prj_be8e5bf7-0f6e-41cb-8111-083f81ce2489'
const episodeId = 'eps_77150933-b999-429f-b426-55a4efabc896'

const settings = db.prepare(`SELECT value_json FROM settings WHERE key = 'app'`).get()
const parsed = JSON.parse(settings.value_json)
console.log('BEFORE', {
  price: parsed.openaiImagePriceUsd,
  imageCap: parsed.globalImageCap,
  openaiCap: parsed.openaiMonthlyCapUsd,
})
parsed.openaiImagePriceUsd = parsed.openaiImagePriceUsd > 0 ? parsed.openaiImagePriceUsd : 0.04
parsed.globalImageCap = parsed.globalImageCap > 0 ? parsed.globalImageCap : 100
if (!parsed.openaiMonthlyCapUsd || parsed.openaiMonthlyCapUsd <= 0) parsed.openaiMonthlyCapUsd = 8
db.prepare(`UPDATE settings SET value_json = ?, updated_at = ? WHERE key = 'app'`).run(
  JSON.stringify(parsed),
  new Date().toISOString(),
)
console.log('AFTER', {
  price: parsed.openaiImagePriceUsd,
  imageCap: parsed.globalImageCap,
  openaiCap: parsed.openaiMonthlyCapUsd,
})

const now = new Date().toISOString()
db.prepare(
  `UPDATE video_productions
   SET status = 'waiting_budget', stage = 'WAITING_BUDGET', progress = 55,
       message = ?, episode_id = ?, updated_at = ?
   WHERE id = ?`,
).run(
  'Budget đã được đặt lại. Mở app → Tạo video → Continue after login để tiếp tục ảnh (giữ 3 WAV).',
  episodeId,
  now,
  productionId,
)

// Keep only current-episode image jobs; clear wait so Continue can resume them.
const scenes = db
  .prepare(`SELECT id FROM scenes WHERE episode_id = ? ORDER BY number`)
  .all(episodeId)
  .map((row) => row.id)
console.log('SCENES', scenes)

for (const sceneId of scenes) {
  const voice = db.prepare(`SELECT status, duration_ms, wav_path FROM voice_takes WHERE scene_id = ?`).get(sceneId)
  console.log('VOICE', sceneId, voice)
}

const jobs = db
  .prepare(
    `SELECT id, status, wait_code, payload_json FROM jobs
     WHERE project_id = ? AND type = 'image.generate' AND status = 'queued'`,
  )
  .all(projectId)

let kept = 0
for (const job of jobs) {
  const payload = String(job.payload_json)
  const keep = scenes.some((sceneId) => payload.includes(sceneId))
  if (keep) {
    db.prepare(
      `UPDATE jobs SET wait_code = 'budget_unconfigured', error_code = 'budget_unconfigured',
       error_message = ?, updated_at = ? WHERE id = ?`,
    ).run(
      'Chờ Continue sau khi ngân sách đã cấu hình. OpenAI image API chưa được gọi vì đơn giá/hạn mức ảnh trước đó = 0.',
      now,
      job.id,
    )
    kept += 1
  }
}
console.log('KEPT_WAITING_IMAGE_JOBS', kept)

const prod = db
  .prepare(`SELECT id, status, stage, progress, message, episode_id, audio_duration_ms FROM video_productions WHERE id = ?`)
  .get(productionId)
console.log('PROD', prod)
