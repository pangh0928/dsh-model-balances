export async function readProviders(settings) {
  const entries = await settings.describe({ redactSecrets: true })
  const value = entries.find((entry) => entry.ns === 'llm-pi-ai')?.value
  return value?.providers && typeof value.providers === 'object' ? value.providers : {}
}

export function siteKeyFor(route, providers) {
  const baseURL = providers[route]?.baseURL
  if (baseURL) {
    try { return `site:${new URL(baseURL).origin}` } catch {}
  }
  if (route === 'deepseek' || route.startsWith('deepseek-')) return `direct:${route}`
  return providers[route] ? `direct:${route}` : 'unknown'
}
