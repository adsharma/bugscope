// Characterization tests for buildLlmClusterConfig. invokeCommand is deliberately
// not covered here: it is a thin wrapper over the Tauri bridge.

import { describe, it, expect } from 'vitest'
import { buildLlmClusterConfig } from './ipc.ts'

describe('buildLlmClusterConfig', () => {
  it('returns null when the access token is empty', () => {
    expect(buildLlmClusterConfig({ accessToken: '', sampleSize: 15 })).toBeNull()
  })

  it('returns null when the access token is only whitespace', () => {
    expect(buildLlmClusterConfig({ accessToken: '   \t ', sampleSize: 15 })).toBeNull()
  })

  it('trims the access token', () => {
    expect(buildLlmClusterConfig({ accessToken: '  sk-abc  ', sampleSize: 15 })?.accessToken).toBe('sk-abc')
  })

  it('trims the endpoint and the model', () => {
    const config = buildLlmClusterConfig({
      accessToken: 'sk-abc',
      endpoint: '  https://openrouter.ai  ',
      model: '  deepseek-v4-flash  ',
      sampleSize: 15,
    })

    expect(config?.endpoint).toBe('https://openrouter.ai')
    expect(config?.model).toBe('deepseek-v4-flash')
  })

  it('omits the endpoint and model keys entirely when they are blank', () => {
    const config = buildLlmClusterConfig({
      accessToken: 'sk-abc',
      endpoint: '   ',
      model: '',
      sampleSize: 15,
    })

    expect(config).not.toBeNull()
    expect(Object.keys(config ?? {}).sort()).toEqual(['accessToken', 'sampleSize'])
  })

  it('omits the endpoint and model keys when they are undefined', () => {
    const config = buildLlmClusterConfig({ accessToken: 'sk-abc', sampleSize: 15 })

    expect(Object.keys(config ?? {}).sort()).toEqual(['accessToken', 'sampleSize'])
  })

  it('passes sampleSize through untouched, including nonsensical values', () => {
    expect(buildLlmClusterConfig({ accessToken: 'sk-abc', sampleSize: 0 })?.sampleSize).toBe(0)
    expect(buildLlmClusterConfig({ accessToken: 'sk-abc', sampleSize: -3 })?.sampleSize).toBe(-3)
  })

  it('does not mutate the config it was given', () => {
    const input = { accessToken: '  sk-abc  ', endpoint: '  https://x  ', sampleSize: 15 }
    buildLlmClusterConfig(input)

    expect(input.accessToken).toBe('  sk-abc  ')
    expect(input.endpoint).toBe('  https://x  ')
  })
})
