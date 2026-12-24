import { collectBalances } from './host/balances.js'
import { getPricing } from './host/pricing.js'
import { collectRelayQuotas, collectSubscriptions } from './host/quotas.js'
import { collectUsage } from './host/usage.js'

export const name = 'dsh-model-balances'
export const inject = ['webServer', 'sessionPersistence', 'credentials', 'settings', 'deepseekAccount']

function loopbackHostname(value) {
  const hostname = String(value || '').replace(/^\[|\]$/g, '').toLowerCase()
  return hostname === 'localhost' || hostname === '::1' || hostname.startsWith('127.')
}

function allowed(req) {
  const peer = req.socket?.remoteAddress || ''
  if (!(loopbackHostname(peer) || peer.endsWith('::1') || peer.startsWith('::ffff:127.'))) return false
  try {
    if (!loopbackHostname(new URL(`http://${req.headers.host}`).hostname)) return false
    const origin = req.headers.origin
    if (origin && !loopbackHostname(new URL(origin).hostname)) return false
  } catch { return false }
  return req.headers['sec-fetch-site'] !== 'cross-site'
}

function send(res, status, body) {
  res.statusCode = status
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.setHeader('cache-control', 'no-store')
  res.end(JSON.stringify(body))
}

function cached(refresh, ttl) {
  let at = 0
  let value
  let inflight
  return async (...args) => {
    if (value && Date.now() - at < ttl) return value
    if (inflight) return inflight
    inflight = refresh(...args).then((next) => {
      value = next
      at = Date.now()
      return next
    }).catch((error) => {
      if (value) return { ...value, stale: true }
      throw error
    }).finally(() => { inflight = undefined })
    return inflight
  }
}

export function apply(ctx) {
  const routes = {
    '/api/model-balances/balance': cached((metadata) => collectBalances(ctx, metadata), 5 * 60_000),
    '/api/model-balances/usage-stats': cached(async () => collectUsage(ctx, await getPricing()), 30_000),
    '/api/model-balances/pricing': cached(() => getPricing(), 5 * 60_000),
    '/api/model-balances/subscriptions': cached(() => collectSubscriptions(ctx), 5 * 60_000),
    '/api/model-balances/relay-quotas': cached(() => collectRelayQuotas(ctx), 5 * 60_000),
  }
  for (const [path, load] of Object.entries(routes)) {
    const register = () => ctx.webServer.register({
      kind: 'exact', path, auth: 'anonymous',
      handler: async (req, res) => {
        if (req.method !== 'GET' || !allowed(req)) return send(res, 403, { error: 'Forbidden' })
        try {
          return send(res, 200, await load({
            version: String(req.headers['x-dsh-billing-client-version'] || '0.3.0'),
            locale: String(req.headers['x-dsh-billing-client-locale'] || 'zh-CN'),
            timezoneOffsetSeconds: Number(req.headers['x-dsh-billing-client-timezone-offset'])
              || -new Date().getTimezoneOffset() * 60,
          }))
        } catch (error) {
          console.warn(`[model-balances] ${path} failed:`, error instanceof Error ? error.message : error)
          return send(res, 503, { error: 'Temporarily unavailable' })
        }
      },
    })
    if (ctx.effect) ctx.effect(register)
    else ctx.on('dispose', register())
  }
}
