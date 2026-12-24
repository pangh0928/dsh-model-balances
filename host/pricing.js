import { numberValue, requestJson } from './http.js'

const DEEPSEEK_PRICES = {
  'deepseek-chat': { input: 2, cacheHit: 0.04, output: 8 },
  'deepseek-flash': { input: 2, cacheHit: 0.04, output: 8 },
  'deepseek-v4-flash': { input: 2, cacheHit: 0.04, output: 8 },
  'deepseek-pro': { input: 9, cacheHit: 0.3, output: 27 },
  'deepseek-v4-pro': { input: 9, cacheHit: 0.3, output: 27 },
}

let cache = { at: 0, value: undefined }
let inflight

async function fetchText(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(8000) })
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  return response.text()
}

async function exchangeRate(currency) {
  try {
    const text = await fetchText(`https://qt.gtimg.cn/q=wh${currency}CNY`)
    const rate = numberValue(text.split('~')[3])
    if (rate > 0) return rate
  } catch {}
  for (const url of [
    `https://open.er-api.com/v6/latest/${currency}`,
    `https://allratestoday.com/api/open/latest/${currency}`,
  ]) {
    try {
      const body = await requestJson(url, { retry: false })
      const rate = numberValue(body?.rates?.CNY)
      if (rate > 0) return rate
    } catch {}
  }
  return undefined
}

function putPrice(target, model, input, output, cacheRead, cacheWrite, multiplier) {
  if (!model || !(input >= 0) || !(output >= 0)) return
  const key = String(model).toLowerCase()
  target[key] = {
    input: input * multiplier,
    cacheHit: (cacheRead ?? input * 0.1) * multiplier,
    output: output * multiplier,
    ...(cacheWrite >= 0 ? { cacheWrite: cacheWrite * multiplier } : {}),
  }
}

async function fetchLive() {
  const [rate, rateEur] = await Promise.all([exchangeRate('USD'), exchangeRate('EUR')])
  if (!rate) throw new Error('USD/CNY rate unavailable')
  const [modelsDoc, openRouterDoc] = await Promise.all([
    requestJson('https://models.dev/api.json'),
    requestJson('https://openrouter.ai/api/v1/models').catch(() => undefined),
  ])
  const prices = {}
  for (const provider of Object.values(modelsDoc || {})) {
    for (const [model, doc] of Object.entries(provider?.models || {})) {
      const cost = doc?.cost
      if (!cost || typeof cost !== 'object') continue
      putPrice(prices, model,
        numberValue(cost.input), numberValue(cost.output),
        numberValue(cost.cache_read), numberValue(cost.cache_write), rate)
    }
  }
  for (const doc of openRouterDoc?.data || []) {
    const pricing = doc?.pricing
    const input = numberValue(pricing?.prompt)
    const output = numberValue(pricing?.completion)
    if (input === undefined || output === undefined) continue
    const cacheRead = numberValue(pricing?.input_cache_read)
    const cacheWrite = numberValue(pricing?.input_cache_write)
    putPrice(prices, doc.id, input * 1e6, output * 1e6,
      cacheRead === undefined ? undefined : cacheRead * 1e6,
      cacheWrite === undefined ? undefined : cacheWrite * 1e6, rate)
  }
  for (const [model, price] of Object.entries(DEEPSEEK_PRICES)) prices[model] ||= price
  return {
    source: 'live', rate, ...(rateEur ? { rateEur } : {}), prices,
    aliases: {}, catalog: {}, syncedAt: new Date().toISOString(),
  }
}

export async function getPricing() {
  if (cache.value && Date.now() - cache.at < 5 * 60_000) return cache.value
  if (inflight) return inflight
  inflight = fetchLive().then((value) => {
    cache = { at: Date.now(), value }
    return value
  }).catch(() => cache.value || {
    source: 'builtin', prices: { ...DEEPSEEK_PRICES }, aliases: {}, catalog: {},
    syncedAt: new Date().toISOString(),
  }).finally(() => { inflight = undefined })
  return inflight
}

export function priceFor(model, pricing) {
  if (!model) return undefined
  const key = String(model).toLowerCase()
  const prices = pricing?.prices || {}
  if (prices[key]) return prices[key]
  const tail = key.includes('/') ? key.slice(key.lastIndexOf('/') + 1) : key
  if (prices[tail]) return prices[tail]
  const match = Object.keys(prices).find((candidate) => candidate.endsWith(`/${key}`))
  return match ? prices[match] : undefined
}

export function usageCost(model, usage, pricing, subscription = false) {
  if (subscription) return 0
  const price = priceFor(model, pricing)
  if (!price) return 0
  const cacheHit = numberValue(usage.cacheReadTokens) ?? 0
  const cacheWrite = numberValue(usage.cacheWriteTokens) ?? 0
  const input = numberValue(usage.inputTokens) ?? 0
  const output = numberValue(usage.outputTokens) ?? 0
  return (cacheHit * price.cacheHit + input * price.input
    + cacheWrite * (price.cacheWrite ?? price.input) + output * price.output) / 1e6
}
