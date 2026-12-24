const RETRYABLE = new Set([408, 425, 429, 500, 502, 503, 504])

export function numberValue(...values) {
  for (const value of values) {
    const parsed = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN
    if (Number.isFinite(parsed)) return parsed
  }
  return undefined
}

export function originOf(value, fallback) {
  try { return new URL(value || fallback).origin } catch { return fallback }
}

export function errorStatus(error, fallback = 'unavailable') {
  const status = error?.status
  if (status === 401 || status === 403) return 'unauthorized'
  if (status === 429) return 'rate-limited'
  return fallback
}

export async function requestJson(url, {
  apiKey,
  authorization,
  timeoutMs = 8000,
  retry = true,
  headers = {},
} = {}) {
  let response
  try {
    response = await fetch(url, {
      headers: {
        accept: 'application/json',
        ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}),
        ...(authorization ? { authorization } : {}),
        ...headers,
      },
      signal: AbortSignal.timeout(timeoutMs),
    })
  } catch (error) {
    if (retry) return requestJson(url, { apiKey, authorization, timeoutMs, retry: false, headers })
    throw error
  }
  if (!response.ok) {
    if (retry && RETRYABLE.has(response.status)) {
      return requestJson(url, { apiKey, authorization, timeoutMs, retry: false, headers })
    }
    const error = new Error(`HTTP ${response.status} from ${new URL(url).origin}`)
    error.status = response.status
    throw error
  }
  try { return await response.json() } catch (error) {
    error.status = response.status
    throw error
  }
}

export function windowOf(kind, usedPercent, resetsAt, remaining) {
  if (!Number.isFinite(usedPercent)) return undefined
  const used = Math.max(0, Math.min(100, usedPercent))
  return {
    kind,
    usedPercent: used,
    remainingPercent: 100 - used,
    ...(Number.isFinite(remaining) ? { remaining } : {}),
    ...(resetsAt ? { resetsAt } : {}),
  }
}
