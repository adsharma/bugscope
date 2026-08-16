import { invoke, isTauri } from '@tauri-apps/api/core'
import type { LlmClusterNamingConfig } from '../types/graph.ts'

export function invokeCommand<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  if (!isTauri()) {
    // Browser fixture mode: `npm run dev:frontend` has no Rust backend, so serve
    // the fixtures instead. Imported lazily so it never lands in the prod chunk.
    return import('./devMockIpc.ts').then(module => module.mockInvoke<T>(cmd, args))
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
