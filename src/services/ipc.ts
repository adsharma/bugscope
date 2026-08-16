import { invoke, isTauri } from '@tauri-apps/api/core'
import type { LlmClusterNamingConfig } from '../types/graph.ts'

export function invokeCommand<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  if (!isTauri()) {
    return Promise.reject(new Error('Native app bridge is unavailable. Open this screen through the Tauri desktop app.'))
  }
  return invoke<T>(cmd, args)
}

export function buildLlmClusterConfig(config: LlmClusterNamingConfig): LlmClusterNamingConfig | null {
  const accessToken = config.accessToken.trim()
  if (!accessToken) return null
  const endpoint = config.endpoint?.trim()
  const model = config.model?.trim()
  return {
    accessToken,
    sampleSize: config.sampleSize,
    ...(endpoint ? { endpoint } : {}),
    ...(model ? { model } : {}),
  }
}
