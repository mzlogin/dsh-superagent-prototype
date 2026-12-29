import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { SCHEMA_VERSION, Store } from '../src/app/store.ts'
import { KV } from '../src/kv.ts'
import { DEFAULT_PREPARE, LEGACY_DEFAULT_PREPARE, SettingsSchema } from '../src/policy.ts'

let directory: string
beforeEach(() => { directory = mkdtempSync(join(tmpdir(), 'orchestrator-migration13-')) })
afterEach(() => { rmSync(directory, { recursive: true, force: true }) })

it('replaces the exact earlier default prepare while keeping a custom command', () => {
  const path = join(directory, 'db.sqlite')
  const first = new Store(path)
  first.saveSettings(SettingsSchema.parse({ executor: { prepare: LEGACY_DEFAULT_PREPARE } }))
  first.set(KV.store.schema, 12)
  first.close()

  const migrated = new Store(path)
  expect(migrated.get(KV.store.schema)).toBe(SCHEMA_VERSION)
  expect(migrated.settings().executor.prepare).toBe(DEFAULT_PREPARE)
  migrated.close()

  const custom = 'git fetch origin && echo custom'
  const nextPath = join(directory, 'custom.sqlite')
  const second = new Store(nextPath)
  second.saveSettings(SettingsSchema.parse({ executor: { prepare: custom } }))
  second.set(KV.store.schema, 12)
  second.close()
  const unchanged = new Store(nextPath)
  expect(unchanged.settings().executor.prepare).toBe(custom)
  unchanged.close()
})
