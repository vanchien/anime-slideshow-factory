import { budgetBucket, currentMonthStart, spentFor } from './budget'
import type { CatalogService } from './catalog'
import type { AppDatabase } from './db'
import type { JobService } from './jobs'
import type { Logger } from './logger'
import type { SettingsService } from './settings'
import type { DashboardSnapshot } from '../shared/types'

export interface DashboardService {
  get(): DashboardSnapshot
}

export function createDashboardService(input: {
  db: AppDatabase
  settings: SettingsService
  jobs: JobService
  logger: Logger
  catalog: CatalogService
  warningRatio: number
}): DashboardService {
  const { db, settings, jobs, logger, catalog, warningRatio } = input
  return {
    get() {
      const current = settings.get()
      const month = currentMonthStart()
      return {
        counts: {
          projects: catalog.count('projects'),
          episodes: catalog.count('episodes'),
          scenes: catalog.count('scenes'),
          images: catalog.countAssets('image'),
          runningJobs: catalog.countRunningJobs(),
          videos: catalog.countAssets('video'),
        },
        openai: budgetBucket({
          provider: 'openai',
          unit: 'USD',
          cap: current.openaiMonthlyCapUsd,
          spent: spentFor(db, 'openai', month),
          warningRatio,
        }),
        muse: budgetBucket({
          provider: 'muse',
          unit: 'credit',
          cap: current.museMonthlyCapCredits,
          spent: spentFor(db, 'muse', month),
          warningRatio,
        }),
        recentJobs: jobs.list().slice(0, 6),
        recentLogs: logger.list(8),
      }
    },
  }
}
