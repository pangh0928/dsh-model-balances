import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { errorStatus, numberValue, originOf, requestJson, windowOf } from './http.js'
import { readProviders } from './config.js'
import { resolveKey } from './providers.js'

const SUBSCRIPTIONS = {
  'kimi-coding': { name: 'Kimi Coding', origin: 'https://api.kimi.com', plan: 'Coding Plan' },
  'zai-coding-cn': { name: 'Z.ai 编程套餐', origin: 'https://open.bigmodel.cn', plan: 'Coding Plan' },
  'zai-coding': { name: 'Z.ai Coding Plan', origin: 'https://api.z.ai', plan: 'Coding Plan' },
  opencode: { name: 'OpenCode Go', origin: 'https://opencode.ai', plan: 'Go' },
  'opencode-go': { name: 'OpenCode Go', origin: 'https://opencode.ai', plan: 'Go' },
  minimax: { name: 'MiniMax', origin: 'https://www.minimaxi.com', plan: 'Token Plan' },
  'minimax-cn': { name: 'MiniMax', origin: 'https://api.minimaxi.com', plan: 'Token Plan' },
  'minimax-token-plan': { name: 'MiniMax', origin: 'https://www.minimaxi.com', plan: 'Token Plan' },
  'minimax-token-plan-cn': { name: 'MiniMax', origin: 'https://api.minimaxi.com', plan: 'Token Plan' },
  openrouter: { name: 'OpenRouter', origin: 'https://openrouter.ai' },
  anthropic: { name: 'Claude', origin: 'https://api.anthropic.com', plan: 'Pro / Max' },
  commandcode: { name: 'CommandCode', origin: 'https://api.commandcode.ai' },
}

function percentFrom(used, limit) {
  const numerator = numberValue(used)
  const denominator = numberValue(limit)
  return numerator !== undefined && denominator > 0 ? numerator / denominator * 100 : undefined
}

function recordWindow(kind, record) {
  if (!record || typeof record !== 'object') return undefined
  let used = numberValue(record.usagePercent, record.usedPercent, record.percentUsed, record.percentage)
  if (used !== undefined && used <= 1) used *= 100
  used ??= numberValue(record.utilization, record.percent)
  const limit = numberValue(record.limit, record.total, record.cap)
  const remaining = numberValue(record.remaining, record.remainingQuota, record.remaining_quota)
  used ??= percentFrom(record.used ?? record.currentValue ?? record.current_value, limit)
  if (used === undefined && remaining !== undefined && limit > 0) used = (limit - remaining) / limit * 100
  const resetSeconds = numberValue(record.resetInSec, record.reset_in_sec)
  const resetsAt = record.resetsAt || record.resetAt || record.resetTime || record.reset_time || record.resets_at
    || record.nextResetTime
    || (resetSeconds !== undefined ? new Date(Date.now() + resetSeconds * 1000).toISOString() : undefined)
  return windowOf(kind, used, resetsAt, remaining)
}

async function kimiQuota(origin, apiKey) {
  const body = await requestJson(`${origin}/coding/v1/usages`, { apiKey, timeoutMs: 15_000 })
  const windows = []
  const session = body?.limits?.[0]?.detail || body?.limits?.[0]
  const weekly = body?.usage
  for (const [kind, record] of [['session', session], ['weekly', weekly]]) {
    const parsed = recordWindow(kind, record)
    if (parsed) windows.push(parsed)
  }
  return windows
}

async function zaiQuota(origin, apiKey) {
  const [quota, plan] = await Promise.all([
    requestJson(`${origin}/api/monitor/usage/quota/limit`, { authorization: apiKey, timeoutMs: 15_000 }),
    requestJson(`${origin}/api/biz/subscription/list`, { authorization: apiKey, timeoutMs: 15_000 }).catch(() => undefined),
  ])
  if (quota?.success === false && [401, 403].includes(Number(quota?.code))) {
    const error = new Error('Unauthorized')
    error.status = Number(quota.code)
    throw error
  }
  const windows = []
  for (const limit of quota?.data?.limits || []) {
    const type = limit?.type || limit?.unit
    if (type === 'TIME_LIMIT') {
      const duration = numberValue(limit?.number, limit?.duration)
      const kind = duration >= 20 * 24 * 60 ? 'monthly' : duration >= 6 * 24 * 60 ? 'weekly' : 'session'
      const used = percentFrom(limit?.usage ?? limit?.currentValue, limit?.number ?? limit?.total)
      const parsed = windowOf(kind, used, limit?.nextResetTime)
      if (parsed) windows.push(parsed)
      continue
    }
    const hours = numberValue(limit?.number, limit?.duration)
    const kind = type === 'CREDIT_LIMIT' ? 'monthly' : hours >= 6 * 24 ? 'weekly' : 'session'
    const parsed = recordWindow(kind, {
      used: limit?.usage ?? limit?.currentValue ?? limit?.current_value,
      total: limit?.total ?? limit?.number,
      remaining: limit?.remaining,
      nextResetTime: limit?.nextResetTime,
    })
    if (parsed) windows.push(parsed)
  }
  const product = plan?.data?.productList?.[0]
  return { windows, plan: product?.name || 'Coding Plan', planType: 'code' }
}

async function openCodeQuota(origin, apiKey) {
  const body = await requestJson(`${origin}/zen/go/v1/usage`, { apiKey, timeoutMs: 15_000 })
  const usage = body?.usage || body || {}
  const windows = []
  for (const [key, kind] of [['rolling', 'session'], ['weekly', 'weekly'], ['monthly', 'monthly']]) {
    const parsed = recordWindow(kind, usage[key])
    if (parsed) windows.push(parsed)
  }
  return windows
}

async function minimaxQuota(origin, apiKey) {
  const body = await requestJson(`${origin}/v1/token_plan/remains`, { apiKey, timeoutMs: 15_000 })
  const row = (body?.data?.model_remains || []).find((item) =>
    item?.status !== 3 && /general|MiniMax-M/i.test(String(item?.model_name || item?.model || '')))
  if (!row) return []
  const windows = []
  const session = numberValue(row.current_interval_remaining_percent)
  const weekly = numberValue(row.current_weekly_remaining_percent)
  if (session !== undefined) windows.push(windowOf('session', 100 - session, row.current_interval_end_time))
  if (weekly !== undefined) windows.push(windowOf('weekly', 100 - weekly, row.current_weekly_end_time))
  return windows.filter(Boolean)
}

async function openRouterQuota(origin, apiKey) {
  const body = await requestJson(`${origin}/api/v1/credits`, { apiKey, timeoutMs: 15_000 })
  const used = numberValue(body?.data?.total_usage, body?.data?.usage)
  const total = numberValue(body?.data?.total_credits, body?.data?.credits)
  const parsed = windowOf('billing', percentFrom(used, total))
  return parsed ? [parsed] : []
}

async function anthropicQuota(origin, apiKey) {
  const body = await requestJson(`${origin}/api/oauth/usage`, { apiKey, timeoutMs: 15_000 })
  return [
    recordWindow('session', body?.five_hour),
    recordWindow('weekly', body?.seven_day),
  ].filter(Boolean)
}

async function commandCodeQuota(origin, apiKey) {
  const body = await requestJson(`${origin}/alpha/billing/credits`, { apiKey, timeoutMs: 15_000 })
  const windows = body?.windowLimits || body?.data?.windowLimits || {}
  return [
    recordWindow('session', windows.fiveHour),
    recordWindow('weekly', windows.weekly),
  ].filter(Boolean)
}

async function fileToken(path, pick) {
  try { return pick(JSON.parse(await readFile(path, 'utf8'))) } catch { return undefined }
}

async function subscriptionKey(ctx, route, entry) {
  const configured = await resolveKey(ctx.credentials, route, entry?.apiKeyEnv)
  if (configured) return configured
  if (route === 'anthropic') {
    return fileToken(join(homedir(), '.claude', '.credentials.json'), (body) => body?.claudeAiOauth?.accessToken)
  }
  if (route === 'opencode' || route === 'opencode-go') {
    return fileToken(join(homedir(), '.local', 'share', 'opencode', 'auth.json'), (body) => body?.opencode?.access)
  }
  return undefined
}

export async function collectSubscriptions(ctx) {
  const providers = await readProviders(ctx.settings)
  const quotas = await Promise.all(Object.entries(SUBSCRIPTIONS).map(async ([route, spec]) => {
    const entry = providers[route]
    const apiKey = await subscriptionKey(ctx, route, entry)
    if (!apiKey) return undefined
    const origin = originOf(entry?.baseURL, spec.origin)
    const base = { provider: route, displayName: spec.name, ...(spec.plan ? { plan: spec.plan } : {}) }
    try {
      let result
      if (route === 'kimi-coding') result = await kimiQuota(origin, apiKey)
      else if (route.startsWith('zai-coding')) result = await zaiQuota(origin, apiKey)
      else if (route.startsWith('opencode')) result = await openCodeQuota(origin, apiKey)
      else if (route.startsWith('minimax')) result = await minimaxQuota(origin, apiKey)
      else if (route === 'openrouter') result = await openRouterQuota(origin, apiKey)
      else if (route === 'anthropic') result = await anthropicQuota(origin, apiKey)
      else result = await commandCodeQuota(origin, apiKey)
      const extra = Array.isArray(result) ? { windows: result } : result
      return { ...base, ...extra, status: 'ok', windows: extra.windows || [] }
    } catch (error) {
      return { ...base, status: errorStatus(error), windows: [] }
    }
  }))
  return { quotas: quotas.filter(Boolean) }
}

const OFFICIAL_HOSTS = new Set([
  'api.deepseek.com', 'api.moonshot.cn', 'api.stepfun.com', 'api.siliconflow.cn',
  'api.x.ai', 'open.bigmodel.cn', 'api.z.ai', 'tokendance.space', 'api.kimi.com',
  'opencode.ai', 'www.minimaxi.com', 'api.minimaxi.com', 'openrouter.ai',
  'api.anthropic.com', 'api.commandcode.ai',
])

function sub2Api(body) {
  const data = body?.data || body || {}
  const balance = numberValue(data.balance)
  const total = numberValue(data.quota, data.total_quota, data.limit)
  const used = numberValue(data.used_quota, data.usage)
  const parsed = windowOf('weekly', percentFrom(used, total))
  if (balance === undefined && !parsed) return undefined
  return { kind: 'sub2api', ...(balance !== undefined ? { balance } : {}), windows: parsed ? [parsed] : [] }
}

function newApi(body) {
  const data = body?.data || body || {}
  let used = numberValue(data.ratio)
  if (used !== undefined) used *= 100
  used ??= percentFrom(data.used_quota, data.total_quota ?? data.quota)
  const parsed = windowOf('billing', used)
  return parsed ? { kind: 'new-api', windows: [parsed] } : undefined
}

async function queryRelay(origin, apiKey) {
  let lastError
  for (const [path, parse] of [['/v1/usage', sub2Api], ['/api/status', newApi]]) {
    try {
      const body = await requestJson(`${origin}${path}`, { apiKey })
      const parsed = parse(body)
      if (parsed) return { ...parsed, status: 'ok' }
    } catch (error) {
      lastError = error
      if (error?.status === 401 || error?.status === 403) break
    }
  }
  return { kind: 'unknown', status: errorStatus(lastError, 'invalid-response'), windows: [] }
}

export async function collectRelayQuotas(ctx) {
  const providers = await readProviders(ctx.settings)
  const candidates = Object.entries(providers).filter(([, entry]) => {
    if (!entry?.baseURL) return false
    try { return !OFFICIAL_HOSTS.has(new URL(entry.baseURL).hostname) } catch { return false }
  })
  const quotas = await Promise.all(candidates.map(async ([route, entry]) => {
    const origin = new URL(entry.baseURL).origin
    const apiKey = await resolveKey(ctx.credentials, route, entry.apiKeyEnv)
    if (!apiKey) return undefined
    const result = await queryRelay(origin, apiKey)
    return { route, origin, displayName: entry.displayName || route, ...result }
  }))
  return { quotas: quotas.filter(Boolean), diagnostics: [] }
}
