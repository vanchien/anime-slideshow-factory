import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { reserveBudget } from '../src/main/budget-reserve'
import { currentMonthStart } from '../src/main/budget'
import { createAppContext, type AppContext } from '../src/main/context'
import { openDatabase } from '../src/main/db'
import type { ImageDownloader } from '../src/main/image-files'
import type { ImageGenerator } from '../src/main/image-generator'
import { loadImageRouting } from '../src/main/load-routing'
import { createMemorySecretStore } from '../src/main/secrets'
import { storeOpenAiKey } from '../src/main/secret-actions'
import type { ImageRoutingConfig } from '../src/shared/image-routing'
import { nextOpenAiStep } from '../src/shared/image-routing'
import type { MuseLoginStatus } from '../src/shared/provider-rules'

const PNG = Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
])
const SECRET = 'sk-test-phase3-secret-9999'
const open: AppContext[] = []

function routing(museSupported: boolean): ImageRoutingConfig {
  const base = loadImageRouting(join(process.cwd(), 'config', 'image_routing.json'))
  return { ...base, muse: { imageGenerationSupported: museSupported } }
}

function generator(
  id: 'openai' | 'muse',
  supports: boolean,
  respond: ImageGenerator['generate'],
): ImageGenerator & { calls: number } {
  const state = { calls: 0 }
  return {
    id,
    calls: 0,
    supportsImageGeneration: () => supports,
    async generate(input) {
      state.calls += 1
      this.calls = state.calls
      return respond(input)
    },
  }
}

function writer(fail: boolean): ImageDownloader {
  return {
    async save(input) {
      if (fail) return { ok: false, message: 'Tải ảnh thất bại.' }
      const { writeFileSync, mkdirSync } = await import('node:fs')
      const { dirname } = await import('node:path')
      mkdirSync(dirname(input.targetPath), { recursive: true })
      writeFileSync(input.targetPath, Buffer.from(input.bytes ?? PNG))
      return { ok: true, size: input.bytes?.byteLength ?? PNG.byteLength }
    },
  }
}

async function app(options: {
  login?: MuseLoginStatus
  museSupported?: boolean
  museGeneratorSupports?: boolean
  openai?: ImageGenerator['generate']
  muse?: ImageGenerator['generate']
  downloadFails?: boolean
}) {
  const dir = mkdtempSync(join(tmpdir(), 'asf-image-'))
  const openai = generator('openai', true, options.openai ?? (async (input) => ({
    ok: true as const,
    image: { model: input.model, actualCost: input.estimatedCost, bytes: PNG },
  })))
  const museSupported = options.museGeneratorSupports ?? options.museSupported ?? false
  const muse = generator('muse', museSupported, options.muse ?? (async (input) => ({
    ok: true as const,
    image: { model: 'muse-test', actualCost: input.estimatedCost, bytes: PNG },
  })))
  const ctx = await createAppContext({
    databasePath: join(dir, 'asf.sqlite'),
    logFilePath: join(dir, 'logs', 'app.log'),
    dataDir: dir,
    secretStore: createMemorySecretStore(),
    probe: {
      run: async () => ({ ok: true, output: 'tool ok' }),
      httpGet: async () => ({ ok: false, output: 'offline' }),
    },
    locateTool: async () => null,
    detectTools: false,
    autoStartJobs: false,
    routing: routing(options.museSupported ?? false),
    openaiImages: openai,
    museImages: muse,
    downloadImage: writer(options.downloadFails ?? false),
    museSession: () => options.login ?? 'login_required',
  })
  open.push(ctx)
  return { dir, ctx, openai, muse }
}

function seed(ctx: AppContext) {
  const now = new Date().toISOString()
  ctx.db.run(
    `INSERT INTO projects (id, name, idea, status, created_at, updated_at) VALUES ('proj_img01', 'P', '', 'draft', ?, ?)`,
    now,
    now,
  )
  ctx.db.run(
    `INSERT INTO episodes (id, project_id, number, title, created_at, updated_at) VALUES ('episode01', 'proj_img01', 1, 'Tập', ?, ?)`,
    now,
    now,
  )
  ctx.db.run(
    `INSERT INTO scenes (id, project_id, episode_id, number, title, script, status, created_at, updated_at)
     VALUES ('scene_img01', 'proj_img01', 'episode01', 1, 'Cảnh', '', 'draft', ?, ?)`,
    now,
    now,
  )
}

function arm(ctx: AppContext, caps: { openai?: number; muse?: number; total?: number; images?: number; price?: number }) {
  const saved = ctx.settings.update({
    openaiMonthlyCapUsd: caps.openai ?? 5,
    museMonthlyCapCredits: caps.muse ?? 5,
    totalMonthlyCapUsd: caps.total ?? 0,
    globalImageCap: caps.images ?? 5,
    openaiImagePriceUsd: caps.price ?? 0.25,
    openaiImageQuality: 'high',
  })
  expect(saved.ok).toBe(true)
  expect(storeOpenAiKey(ctx.secrets, ctx.logger, SECRET).ok).toBe(true)
}

async function run(ctx: AppContext) {
  const queued = ctx.images.enqueue({ sceneId: 'scene_img01', prompt: 'neon alley in rain', chapterId: 'chap_0001' })
  expect(queued.ok).toBe(true)
  if (!queued.ok) throw new Error('enqueue')
  await ctx.jobs.settle()
  return queued.data.job.id
}

afterEach(() => {
  while (open.length > 0) open.pop()?.dispose()
})

describe('image routing config', () => {
  it('keeps OpenAI ahead of Muse and enables Muse browser image generation', () => {
    const config = loadImageRouting(join(process.cwd(), 'config', 'image_routing.json'))
    expect(config.priority).toEqual(['openai', 'muse'])
    expect(config.muse.imageGenerationSupported).toBe(true)
    expect(nextOpenAiStep('quota', 1, config)).toBe('failover')
    expect(nextOpenAiStep('network', 1, config)).toBe('retry')
    expect(nextOpenAiStep('download', 2, config)).toBe('stop')
  })
})

describe('smart image orchestrator', () => {
  it('saves an OpenAI image and does not call Muse', async () => {
    const { dir, ctx, openai, muse } = await app({})
    seed(ctx)
    arm(ctx, {})
    const first = await run(ctx)
    const again = ctx.images.enqueue({ sceneId: 'scene_img01', prompt: 'neon alley in rain', chapterId: 'chap_0001' })
    const job = ctx.jobs.get(first)
    const output = ctx.images.listOutputs()[0]
    expect(job?.status).toBe('succeeded')
    expect(openai.calls).toBe(1)
    expect(muse.calls).toBe(0)
    expect(output?.provider).toBe('openai')
    expect(output?.model).toBe('gpt-image-1')
    expect(output?.prompt).toBe('neon alley in rain')
    expect(output?.chapterId).toBe('chap_0001')
    expect(output?.sceneId).toBe('scene_img01')
    expect(output?.projectId).toBe('proj_img01')
    expect(output?.episodeId).toBe('episode01')
    expect(output?.estimatedCost).toBe(0.25)
    expect(output?.actualCost).toBe(0.25)
    expect(output?.status).toBe('saved')
    expect(readFileSync(output!.imagePath)[0]).toBe(0x89)
    expect(ctx.ledger()[0]?.amount).toBe(0.25)
    expect(again.ok && again.data.deduped).toBe(true)
    expect(again.ok && again.data.job.id).toBe(first)
    expect(readFileSync(join(dir, 'logs', 'app.log'), 'utf8')).not.toContain(SECRET)
  })

  it('fails over to Muse when OpenAI is out of quota and Muse is logged in and supported', async () => {
    const { ctx, openai, muse } = await app({
      login: 'logged_in',
      museSupported: true,
      museGeneratorSupports: true,
      openai: async () => ({ ok: false, code: 'quota', message: 'OpenAI báo hết quota.' }),
    })
    seed(ctx)
    arm(ctx, {})
    const id = await run(ctx)
    expect(ctx.jobs.get(id)?.status).toBe('succeeded')
    expect(openai.calls).toBe(1)
    expect(muse.calls).toBe(1)
    expect(ctx.images.listOutputs()[0]?.provider).toBe('muse')
    expect(ctx.ledger().some((entry) => entry.provider === 'openai')).toBe(false)
    expect(ctx.ledger()[0]?.provider).toBe('muse')
  })

  it('parks on budget_unconfigured without calling OpenAI or Muse', async () => {
    const { ctx, openai, muse } = await app({
      login: 'login_required',
      museSupported: true,
      museGeneratorSupports: true,
    })
    seed(ctx)
    expect(storeOpenAiKey(ctx.secrets, ctx.logger, SECRET).ok).toBe(true)
    // Caps left at defaults (0) → budget_unconfigured before any image API call.
    const id = await run(ctx)
    const job = ctx.jobs.get(id)
    expect(job?.status).toBe('queued')
    expect(job?.waitCode).toBe('budget_unconfigured')
    expect(openai.calls).toBe(0)
    expect(muse.calls).toBe(0)
    expect(ctx.images.listAttempts()[0]?.code).toBe('budget_unconfigured')
  })

  it('keeps the job queued when OpenAI fails and Muse is not logged in', async () => {
    const { ctx, muse } = await app({
      login: 'login_required',
      museSupported: true,
      museGeneratorSupports: true,
      openai: async () => ({ ok: false, code: 'quota', message: 'OpenAI báo hết quota.' }),
    })
    seed(ctx)
    arm(ctx, {})
    const id = await run(ctx)
    const job = ctx.jobs.get(id)
    expect(job?.status).toBe('queued')
    expect(job?.waitCode).toBe('muse_login')
    expect(muse.calls).toBe(0)
    expect(ctx.images.listOutputs()).toHaveLength(0)
    expect(ctx.ledger()).toHaveLength(0)
  })

  it('keeps the job queued when Muse has no remaining budget', async () => {
    const { ctx, muse } = await app({
      login: 'logged_in',
      museSupported: true,
      museGeneratorSupports: true,
      openai: async () => ({ ok: false, code: 'billing', message: 'OpenAI báo lỗi thanh toán.' }),
    })
    seed(ctx)
    arm(ctx, { muse: 1 })
    ctx.db.run(
      `INSERT INTO budget_ledger (id, provider, direction, amount, unit, reason, job_id, created_at)
       VALUES ('led_muse', 'muse', 'debit', 1, 'credit', 'prior', NULL, ?)`,
      new Date().toISOString(),
    )
    const id = await run(ctx)
    expect(ctx.jobs.get(id)?.status).toBe('queued')
    expect(ctx.jobs.get(id)?.waitCode).toBe('muse_budget')
    expect(muse.calls).toBe(0)
  })

  it('does not call a provider when the total monthly budget is already spent', async () => {
    const { ctx, openai, muse } = await app({})
    seed(ctx)
    arm(ctx, { total: 1, price: 0.25 })
    ctx.db.run(
      `INSERT INTO budget_ledger (id, provider, direction, amount, unit, reason, job_id, created_at)
       VALUES ('led_total', 'openai', 'debit', 1, 'USD', 'prior', NULL, ?)`,
      new Date().toISOString(),
    )
    const id = await run(ctx)
    expect(ctx.jobs.get(id)?.status).toBe('queued')
    expect(ctx.jobs.get(id)?.waitCode).toBe('total_budget')
    expect(openai.calls).toBe(0)
    expect(muse.calls).toBe(0)
  })

  it('does not call Muse when the task is not supported', async () => {
    const { ctx, muse } = await app({
      login: 'logged_in',
      museSupported: false,
      openai: async () => ({ ok: false, code: 'quota', message: 'OpenAI báo hết quota.' }),
    })
    seed(ctx)
    arm(ctx, {})
    const id = await run(ctx)
    expect(ctx.jobs.get(id)?.waitCode).toBe('muse_unsupported')
    expect(ctx.jobs.get(id)?.status).toBe('queued')
    expect(muse.calls).toBe(0)
    expect(ctx.images.health().find((item) => item.provider === 'muse')?.supports).toBe(false)
  })

  it('retries a failed download and does not charge for an unsaved image', async () => {
    const { ctx, openai } = await app({
      downloadFails: true,
      openai: async (input) => ({
        ok: true,
        image: { model: input.model, actualCost: input.estimatedCost, url: 'https://example.com/a.png' },
      }),
    })
    seed(ctx)
    arm(ctx, {})
    const id = await run(ctx)
    expect(openai.calls).toBe(2)
    expect(ctx.jobs.get(id)?.status).toBe('queued')
    expect(ctx.jobs.get(id)?.waitCode).toBe('download_failed')
    expect(ctx.images.listOutputs()).toHaveLength(0)
    expect(ctx.ledger()).toHaveLength(0)
    expect(ctx.images.listAttempts().some((item) => item.code === 'download')).toBe(true)
  })

  it('uses Muse first when imageProviderMode is muse_then_openai', async () => {
    const { ctx, openai, muse } = await app({
      login: 'logged_in',
      museSupported: true,
      museGeneratorSupports: true,
    })
    seed(ctx)
    arm(ctx, {})
    expect(ctx.settings.update({ imageProviderMode: 'muse_then_openai' }).ok).toBe(true)
    const id = await run(ctx)
    expect(ctx.jobs.get(id)?.status).toBe('succeeded')
    expect(muse.calls).toBe(1)
    expect(openai.calls).toBe(0)
    expect(ctx.images.listOutputs()[0]?.provider).toBe('muse')
  })

  it('falls back to OpenAI when Muse is preferred but not logged in', async () => {
    const { ctx, openai, muse } = await app({
      login: 'login_required',
      museSupported: true,
      museGeneratorSupports: true,
    })
    seed(ctx)
    arm(ctx, {})
    expect(ctx.settings.update({ imageProviderMode: 'muse_then_openai' }).ok).toBe(true)
    const id = await run(ctx)
    expect(ctx.jobs.get(id)?.status).toBe('succeeded')
    expect(muse.calls).toBe(0)
    expect(openai.calls).toBe(1)
    expect(ctx.images.listOutputs()[0]?.provider).toBe('openai')
  })

  it('returns an interrupted job to the queue and releases its reservation', async () => {
    const { ctx } = await app({})
    const now = new Date().toISOString()
    ctx.db.run(
      `INSERT INTO jobs (
        id, type, status, project_id, payload_json, result_json, error_code, error_message,
        created_at, updated_at, started_at, finished_at, wait_code, dedupe_key
      ) VALUES ('job_stopped1', 'image.generate', 'running', NULL, '{}', NULL, NULL, NULL, ?, ?, ?, NULL, NULL, NULL)`,
      now,
      now,
      now,
    )
    const held = reserveBudget(ctx.db, {
      jobId: 'job_stopped1',
      provider: 'openai',
      amount: 0.25,
      unit: 'USD',
      monthStart: currentMonthStart(),
      providerCap: 5,
      totalCapUsd: 0,
      imageCap: 5,
      museCreditUsd: 0,
      warningRatio: 0.8,
    })
    expect(held.ok).toBe(true)
    expect(ctx.images.recoverInterrupted()).toBe(1)
    expect(ctx.jobs.get('job_stopped1')?.status).toBe('queued')
    expect(ctx.jobs.get('job_stopped1')?.errorCode).toBe('worker_stopped')
    const stillHeld = ctx.db.get<{ total: number }>(
      "SELECT COUNT(*) AS total FROM budget_reservations WHERE status = 'held'",
    )
    expect(Number(stillHeld?.total ?? 0)).toBe(0)
    expect(ctx.ledger()).toHaveLength(0)
  })

  it('stops a second worker from reserving past the provider budget', () => {
    const dir = mkdtempSync(join(tmpdir(), 'asf-budget-'))
    const path = join(dir, 'asf.sqlite')
    const first = openDatabase(path)
    const second = openDatabase(path)
    const request = {
      provider: 'openai' as const,
      amount: 0.6,
      unit: 'USD' as const,
      monthStart: currentMonthStart(),
      providerCap: 1,
      totalCapUsd: 0,
      imageCap: 5,
      museCreditUsd: 0,
      warningRatio: 0.8,
    }
    expect(reserveBudget(first, { ...request, jobId: 'job_worker_a' }).ok).toBe(true)
    expect(reserveBudget(second, { ...request, jobId: 'job_worker_b' }).ok).toBe(false)
    first.close()
    second.close()
  })
})
