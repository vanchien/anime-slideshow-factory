import type { AsfApi } from '../../shared/types'

declare global {
  interface Window {
    asf?: AsfApi
  }
}

export {}
