import { afterEach, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import type { Agent, ModelSelection } from '@deepseek-ai/dsh-agent'
import { SessionId } from '@deepseek-ai/dsh-session'
import { ReasoningEffortId } from '@deepseek-ai/dsh-llm'
import { initializeRoleModel } from '../src/app/role-models.ts'

const contexts: Context[] = []
afterEach(async () => { await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose())); vi.restoreAllMocks() })

type Event = { type: string; seq: number; data: Record<string, unknown> }
type Listener = { name: string; run: (...args: unknown[]) => unknown }
type AgentContext = { effect: (run: () => () => void) => () => void; on: (name: string, run: (...args: unknown[]) => unknown,
  options?: { prepend?: boolean }) => () => void }

/** The test's own prompt and request waterfall, so the fixture does not depend on a particular DSH loop release. */
async function fixture() {
  const ctx = new Context(); contexts.push(ctx)
  const resolve = vi.fn(async value => value)
  const flush = vi.fn(async () => {})
  ctx.reflect.provide('llm', { resolveCallConfig: resolve })
  ctx.reflect.provide('sessionPersistence', { flush })
  const events: Event[] = []
  const session = {
    requestHeader: () => {
      const header = events.filter(event => event.type === 'request/header').at(-1)
      return header?.data.header
    },
    snapshotEvents: () => events,
    append: (type: string, data: Record<string, unknown>) => {
      const event = { type, seq: events.length + 1, data }
      events.push(event)
      return event
    },
  } as unknown as Agent['session']
  const listeners: Listener[] = []
  const agentCtx: AgentContext = {
    effect: run => run(),
    on: (name, run, options) => {
      const listener = { name, run }
      if (options?.prepend) listeners.unshift(listener); else listeners.push(listener)
      return () => { const at = listeners.indexOf(listener); if (at >= 0) listeners.splice(at, 1) }
    },
  }
  const agent = { ctx: agentCtx, session } as unknown as Agent
  const fallback = (): ModelSelection => ({ provider: 'host', model: 'default', reasoningEffort: ReasoningEffortId('high') })
  const current = (): ModelSelection => {
    const selected = events.filter(event => event.type === 'model/selection').at(-1)
    if (selected) return selected.data as unknown as ModelSelection
    const header = events.filter(event => event.type === 'request/header').at(-1)
    return ((header?.data.header as { config?: ModelSelection } | undefined)?.config) ?? fallback()
  }
  const waterfall = async (name: string, args: unknown[], base: unknown) => {
    let next = async () => base
    for (const listener of [...listeners].filter(listener => listener.name === name).reverse()) {
      const previous = next
      next = async () => listener.run(...args, previous)
    }
    return next()
  }
  const assemble = async () => {
    const result = await waterfall('system-prompt/assemble', [{}, undefined], { sections: [], variables: {}, contexts: [], tools: [],
      systemUpdates: () => [] }) as { variables: Record<string, unknown> }
    return result
  }
  const request = () => waterfall('agent/request', [{ turn: 1, step: 1, signal: new AbortController().signal }], current())
  const record = (selection: ModelSelection) => {
    const event = session.append('request/header', { header: { config: selection }, reason: 'initial' })
    ctx.emit('session/event', session, event as never)
  }
  return { ctx, agent, events, resolve, flush, assemble, request, record }
}

it('keeps prompt variables and initial routing on the role model without saving the host default', async () => {
  const { ctx, agent, events, request, record, flush, assemble } = await fixture()
  await initializeRoleModel(ctx, agent, { provider: 'worker-provider', model: 'worker-model' })
  expect((await assemble()).variables).toMatchObject({ provider: 'worker-provider', model: 'worker-model' })
  const selected = await request() as ModelSelection
  expect(selected).toEqual({ provider: 'worker-provider', model: 'worker-model' })
  expect(events.some(event => event.type === 'model/selection')).toBe(true)
  expect(flush).toHaveBeenCalledOnce()
  record(selected)
  expect(await request()).toEqual(selected)
  await assemble()
  expect(await request()).toEqual(selected)
})

it('lets a later explicit selection win without changing the in-flight assembled step', async () => {
  const { ctx, agent, events, request, assemble } = await fixture()
  await initializeRoleModel(ctx, agent, { provider: 'worker', model: 'one' })
  await assemble()
  const manual = { provider: 'manual', model: 'two', reasoningEffort: ReasoningEffortId('low') }
  const event = agent.session.append('model/selection', manual)
  events.push({ ...event, data: manual as unknown as Record<string, unknown> })
  ctx.emit('session/event', agent.session, event as never)
  expect(await request()).toEqual({ provider: 'worker', model: 'one' })
  await assemble()
  expect(await request()).toEqual(manual)
})

it.each(['header', 'selection'])('preserves a resumed Session with existing %s', async kind => {
  const { ctx, agent, resolve } = await fixture()
  const existing = { provider: 'existing', model: 'keep' }
  if (kind === 'header') agent.session.append('request/header', { header: { config: existing }, reason: 'initial' })
  else agent.session.append('model/selection', existing)
  await initializeRoleModel(ctx, agent, { provider: 'worker', model: 'new' })
  expect(resolve).not.toHaveBeenCalled()
})

it('inherits the host when unset and fails unavailable routes before recording a selection', async () => {
  const { ctx, agent, events, resolve, request, assemble } = await fixture()
  await initializeRoleModel(ctx, agent, null)
  await assemble()
  expect(await request()).toMatchObject({ provider: 'host', model: 'default' })
  resolve.mockRejectedValueOnce(new Error('unknown provider'))
  await expect(initializeRoleModel(ctx, agent, { provider: 'unknown', model: 'x' })).rejects.toThrow('unknown provider')
  expect(events.some(event => event.type === 'model/selection')).toBe(false)
})
