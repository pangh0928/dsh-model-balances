import { errorStatus, numberValue, requestJson } from './http.js'
import { readProviders } from './config.js'
import { resolveKey } from './providers.js'

const SPECS = {
  deepseek: {
    name: 'DeepSeek', url: 'https://api.deepseek.com/user/balance',
    parse(body) {
      const info = body?.balance_infos?.[0]
      return {
        currency: info?.currency,
        totalBalance: numberValue(info?.total_balance),
        grantedBalance: numberValue(info?.granted_balance) ?? 0,
        toppedUpBalance: numberValue(info?.topped_up_balance) ?? 0,
        isAvailable: info?.is_available !== false,
      }
    },
  },
  'deepseek-official': {
    name: 'DeepSeek API', url: 'https://api.deepseek.com/user/balance',
    parse: (body) => SPECS.deepseek.parse(body),
  },
  moonshot: {
    name: 'Moonshot / Kimi', url: 'https://api.moonshot.cn/v1/users/me/balance',
    parse: (body) => ({
      currency: 'CNY', totalBalance: numberValue(body?.data?.available_balance),
      grantedBalance: numberValue(body?.data?.voucher_balance) ?? 0,
      toppedUpBalance: numberValue(body?.data?.cash_balance) ?? 0,
    }),
  },
  stepfun: {
    name: '阶跃星辰', url: 'https://api.stepfun.com/v1/accounts',
    parse: (body) => ({
      currency: 'CNY', totalBalance: numberValue(body?.balance),
      grantedBalance: numberValue(body?.total_voucher_balance, body?.total_voucher) ?? 0,
      toppedUpBalance: numberValue(body?.total_cash_balance, body?.total_cash) ?? 0,
    }),
  },
  siliconflow: {
    name: '硅基流动', url: 'https://api.siliconflow.cn/v1/user/info',
    parse: (body) => ({ currency: 'CNY', totalBalance: numberValue(body?.data?.balance, body?.data?.balance_cny) }),
  },
  xai: {
    name: 'xAI', url: 'https://api.x.ai/v1/billing/credits',
    parse: (body) => {
      const cents = numberValue(body?.total?.val)
      return { currency: 'USD', totalBalance: cents === undefined ? undefined : Math.abs(cents) / 100 }
    },
  },
  zhipu: {
    name: '智谱 GLM', url: 'https://open.bigmodel.cn/api/paas/v4/balance',
    parse: (body) => ({
      currency: 'CNY', totalBalance: numberValue(body?.balance?.available, body?.balance?.total),
      grantedBalance: numberValue(body?.balance?.granted) ?? 0,
      toppedUpBalance: numberValue(body?.balance?.toppedUp) ?? 0,
    }),
  },
  'zai-coding-cn': {
    name: 'Z.ai 编程套餐', url: 'https://open.bigmodel.cn/api/paas/v4/balance',
    parse: (body) => SPECS.zhipu.parse(body),
  },
  tokendance: {
    name: 'TokenDance', url: 'https://tokendance.space/portal/api/v1/user/balance',
    parse: (body) => {
      const data = body?.balance || body?.data || body
      const micro = numberValue(data?.balance)
      const credits = numberValue(data?.credits)
      const used = numberValue(data?.credits_used)
      const totalBalance = micro !== undefined ? micro / 1e6
        : credits !== undefined && used !== undefined ? (credits - used) / 1e6 : undefined
      return { currency: 'CNY', totalBalance }
    },
  },
  'tokendance-space': {
    name: 'TokenDance', url: 'https://tokendance.space/portal/api/v1/user/balance',
    parse: (body) => SPECS.tokendance.parse(body),
  },
}

async function loginWallet(ctx, metadata) {
  const service = ctx.deepseekAccount || ctx.get?.('deepseekAccount')
  if (!service?.getBalance) return undefined
  const balance = await service.getBalance(metadata)
  if (balance?.status !== 'ready') return {
    provider: 'deepseek', sourceRoute: 'deepseek', walletKind: 'account',
    attributedRoutes: ['deepseek-account'], displayName: 'DeepSeek 登录账号',
    isAvailable: false, error: balance ? 'unreachable' : 'signed-out',
  }
  const groups = new Map()
  for (const wallet of [...(balance.value || []), ...(balance.bonusWallets || [])]) {
    const amount = numberValue(wallet?.balance)
    if (amount === undefined || !['CNY', 'USD'].includes(wallet?.currency)) continue
    groups.set(wallet.currency, (groups.get(wallet.currency) || 0) + amount)
  }
  const currency = groups.has('CNY') ? 'CNY' : groups.has('USD') ? 'USD' : undefined
  if (!currency) return undefined
  const otherBalances = [...groups].filter(([code]) => code !== currency)
    .map(([code, totalBalance]) => ({ currency: code, totalBalance }))
  return {
    provider: 'deepseek', sourceRoute: 'deepseek', walletKind: 'account',
    attributedRoutes: ['deepseek-account'], displayName: 'DeepSeek 登录账号',
    currency, totalBalance: groups.get(currency), grantedBalance: 0,
    toppedUpBalance: groups.get(currency), otherBalances, isAvailable: true,
  }
}

export async function collectBalances(ctx, metadata) {
  const providers = await readProviders(ctx.settings)
  const rows = []
  try {
    const account = await loginWallet(ctx, metadata)
    if (account) rows.push(account)
  } catch {
    rows.push({
      provider: 'deepseek', sourceRoute: 'deepseek', walletKind: 'account',
      attributedRoutes: ['deepseek-account'], displayName: 'DeepSeek 登录账号',
      isAvailable: false, error: 'unreachable',
    })
  }

  const officialHosts = {
    'api.deepseek.com': 'deepseek',
    'api.moonshot.cn': 'moonshot',
    'api.stepfun.com': 'stepfun',
    'api.siliconflow.cn': 'siliconflow',
    'api.x.ai': 'xai',
    'open.bigmodel.cn': 'zhipu',
    'tokendance.space': 'tokendance',
  }
  const aliases = Object.fromEntries(Object.keys(providers).map((route) => {
    const entry = providers[route]
    let canonical = SPECS[route]
      ? Object.keys(officialHosts).find((host) => SPECS[route].url.includes(host))
      : undefined
    try { canonical = officialHosts[new URL(entry?.baseURL).hostname] || canonical } catch {}
    canonical = officialHosts[canonical] || canonical
    return [route, canonical]
  }).filter(([, canonical]) => canonical))

  const queried = await Promise.all(Object.keys(officialHosts).map((host) => officialHosts[host]).filter((route, index, all) => all.indexOf(route) === index).map(async (route) => {
    const spec = SPECS[route]
    const routeAliases = [route, ...Object.entries(aliases)
      .filter(([alias, canonical]) => alias !== route && canonical === route)
      .map(([alias]) => alias)]
    let apiKey
    for (const alias of routeAliases) {
      apiKey = await resolveKey(ctx.credentials, alias, providers[alias]?.apiKeyEnv)
      if (apiKey) break
    }
    const base = {
      provider: route, sourceRoute: route, walletKind: 'api-key',
      attributedRoutes: routeAliases, displayName: spec.name,
    }
    if (!apiKey) return { ...base, isAvailable: false, error: 'unconfigured', _group: `unconfigured\0${route}` }
    try {
      const body = await requestJson(spec.url, { apiKey })
      const parsed = spec.parse(body)
      if (!Number.isFinite(parsed.totalBalance) || !['CNY', 'USD', 'EUR'].includes(parsed.currency)) {
        return { ...base, isAvailable: false, error: 'invalid' }
      }
      return { ...base, isAvailable: true, ...parsed, _group: `${spec.url}\0${apiKey}` }
    } catch (error) {
      return {
        ...base, isAvailable: false,
        error: errorStatus(error, 'unreachable') === 'unauthorized' ? 'unauthorized' : 'unreachable',
        _group: `${spec.url}\0${apiKey}`,
      }
    }
  }))

  const groups = new Map()
  for (const row of queried.filter(Boolean)) {
    const group = row._group
    delete row._group
    const previous = groups.get(group)
    if (previous) previous.attributedRoutes.push(...row.attributedRoutes)
    else groups.set(group, row)
  }
  rows.push(...groups.values())
  return { balances: rows }
}
