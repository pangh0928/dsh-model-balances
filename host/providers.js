import { credentialRef } from '@deepseek-ai/dsh-credentials'

export function keyCandidates(route, explicit) {
  const normalized = route.toUpperCase().replace(/[^A-Z0-9]+/g, '_')
  return [...new Set([
    explicit,
    `${normalized}_API_KEY`,
    route,
    `${route}-api-key`,
    `${normalized}_KEY`,
  ].filter(Boolean))]
}

export async function resolveKey(credentials, route, explicit) {
  if (!credentials?.resolve) return undefined
  for (const candidate of keyCandidates(route, explicit)) {
    try {
      const secret = await credentials.resolve(credentialRef(candidate))
      const value = secret?.value
      if (typeof value === 'string' && value.trim()) return value.trim()
    } catch {}
  }
  return undefined
}
