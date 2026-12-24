import { numberValue } from './http.js'
import { readProviders, siteKeyFor } from './config.js'
import { usageCost } from './pricing.js'

const SUBSCRIPTION_ROUTES = new Set([
  'kimi-coding', 'zai-coding', 'zai-coding-cn', 'opencode', 'opencode-go',
  'minimax', 'minimax-cn', 'minimax-token-plan', 'minimax-token-plan-cn',
  'anthropic', 'commandcode', 'tencent-token-plan',
])

function dayKey(time) {
  const date = new Date(Number(time) || Date.now())
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${date.getFullYear()}-${month}-${day}`
}

function addUsage(doc, event, provider, model, providers, pricing) {
  const usage = event?.data?.usage
  if (!usage || !provider || !model) return
  const day = dayKey(event.time)
  const site = siteKeyFor(provider, providers)
  const perDay = doc.byDayModelsSite[day] ||= {}
  const perModel = perDay[model] ||= {}
  const cell = perModel[site] ||= { calls: 0, cost: 0, input: 0, output: 0 }
  const cacheHit = numberValue(usage.cacheReadTokens) ?? 0
  const cacheWrite = numberValue(usage.cacheWriteTokens) ?? 0
  cell.calls += 1
  cell.input += (numberValue(usage.inputTokens) ?? 0) + cacheHit + cacheWrite
  cell.output += numberValue(usage.outputTokens) ?? 0
  if (site !== 'unknown') cell.cost += usageCost(model, usage, pricing, SUBSCRIPTION_ROUTES.has(provider))
}

function addSearchCall(doc, event) {
  const model = typeof event?.data?.body?.model === 'string' && event.data.body.model ? event.data.body.model : 'other'
  const day = dayKey(event.time)
  const perDay = doc.byDayModelsSite[day] ||= {}
  const perModel = perDay[model] ||= {}
  const cell = perModel['direct:deepseek'] ||= { calls: 0, cost: 0, input: 0, output: 0 }
  cell.calls += 1
  cell.cost += 0.02
}

export function foldEvents(events, providers, pricing, doc = { byDayModelsSite: {} }, context = {}) {
  for (const event of events) {
    if (event?.type === 'request/header') {
      const config = event?.data?.header?.config
      if (typeof config?.provider === 'string') context.provider = config.provider
      if (typeof config?.model === 'string') context.model = config.model
      continue
    }
    if (event?.type === 'compaction/summary') {
      const data = event.data || {}
      addUsage(doc, { ...event, data: { usage: data.usage } }, data.provider, data.model, providers, pricing)
      continue
    }
    if (event?.type === 'web/deepseek-search-llm-request') {
      addSearchCall(doc, event)
      continue
    }
    if (event?.type !== 'assistant/message') continue
    const source = event?.data?.message?.source
    if (source?.kind === 'model') {
      if (typeof source.provider === 'string') context.provider = source.provider
      if (typeof source.model === 'string') context.model = source.model
    }
    addUsage(doc, event, context.provider, context.model, providers, pricing)
  }
  return doc
}

async function readSession(host, id, providers, pricing, doc) {
  const handle = await host.open(id, 'read')
  try {
    const inherited = Number(handle.header?.inheritedEventCount) || 0
    let from = 0
    let skipRemaining = inherited
    const context = {}
    for (;;) {
      const result = await handle.read(from)
      const events = Array.isArray(result) ? result : result?.events || []
      if (!events.length) break
      foldEvents(skipRemaining ? events.slice(Math.min(skipRemaining, events.length)) : events, providers, pricing, doc, context)
      skipRemaining = Math.max(0, skipRemaining - events.length)
      const last = events[events.length - 1]
      const next = Number.isInteger(last?.seq) ? last.seq + 1 : from + events.length
      if (next <= from) break
      from = next
    }
  } finally {
    await handle[Symbol.asyncDispose]?.()
  }
}

export async function collectUsage(ctx, pricing) {
  const providers = await readProviders(ctx.settings)
  const doc = {
    version: 1,
    generatedAt: new Date().toISOString(),
    timezone: { name: Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Shanghai' },
    byDayModelsSite: {},
  }
  const host = ctx.sessionPersistence
  if (!host?.list || !host?.open) return doc
  const sessions = await host.list()
  for (const session of sessions) {
    const id = session?.header?.id || session?.id
    if (!id) continue
    try { await readSession(host, id, providers, pricing, doc) } catch (error) {
      console.warn('[model-balances] skip unreadable session', id, error instanceof Error ? error.message : error)
    }
  }
  return doc
}
