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

/**
 * Invoke a command that returns raw bytes (`tauri::ipc::Response`). Resolves to
 * an ArrayBuffer without a JSON round-trip — the transport for bulk Arrow
 * column payloads (see src/graph/graphIpc.ts).
 */
export async function invokeBinaryCommand(
  cmd: string,
  args?: Record<string, unknown>,
): Promise<ArrayBuffer> {
  if (!isTauri()) {
    throw new Error(`invokeBinaryCommand('${cmd}') requires the Tauri backend`)
  }
  const result = (await invoke(cmd, args)) as unknown
  if (result instanceof ArrayBuffer) return result
  if (result instanceof Uint8Array) {
    // Some Tauri versions deliver the raw payload as a Uint8Array view.
    return result.buffer.slice(
      result.byteOffset,
      result.byteOffset + result.byteLength,
    ) as ArrayBuffer
  }
  throw new Error(`Command '${cmd}' returned ${typeof result}, expected raw bytes`)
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
