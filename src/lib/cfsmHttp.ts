import { isSameOrigin } from './cfsmConfig'
import { tk } from './i18n'

export const STORAGE_KEYS = {
  JWT_TOKEN: 'jwt_token',
  TURNSTILE_TOKEN: 'turnstile_token',
  TURNSTILE_VERIFIED: 'turnstile_verified'
} as const

export interface HttpResponse<T = unknown> {
  data?: T
  error?: string
  status: number
  code?: number | string
  message?: string | null
  baseUrl: string
  timeout?: boolean
  corsError?: boolean
}

export interface RequestOptions {
  includeAuth?: boolean
  includeTurnstile?: boolean
  includeTurnstileToken?: boolean
  includeTurnstileVerified?: boolean
  baseUrl?: string
  timeoutMs?: number
  onUnauthorized?: (baseUrl: string) => void
  onForbidden?: (baseUrl: string) => void
}

export function getJwtToken(): string {
  if (typeof localStorage === 'undefined') return ''
  try {
    return localStorage.getItem(STORAGE_KEYS.JWT_TOKEN) || ''
  } catch {
    return ''
  }
}

export function clearJwtToken() {
  if (typeof localStorage === 'undefined') return
  try {
    localStorage.removeItem(STORAGE_KEYS.JWT_TOKEN)
  } catch {
    // ignore storage restriction
  }
}

export function getTurnstileToken(): string {
  if (typeof localStorage === 'undefined') return ''
  try {
    return localStorage.getItem(STORAGE_KEYS.TURNSTILE_TOKEN) || ''
  } catch {
    return ''
  }
}

export function setTurnstileToken(token: string) {
  if (typeof localStorage === 'undefined') return
  try {
    if (token) localStorage.setItem(STORAGE_KEYS.TURNSTILE_TOKEN, token)
  } catch {
    // ignore storage restriction
  }
}

export function clearTurnstileCache() {
  if (typeof localStorage === 'undefined') return
  try {
    localStorage.removeItem(STORAGE_KEYS.TURNSTILE_TOKEN)
    localStorage.removeItem(STORAGE_KEYS.TURNSTILE_VERIFIED)
  } catch {
    // ignore storage restriction
  }
}

export function getTurnstileVerified(): string {
  if (typeof localStorage === 'undefined') return ''
  try {
    return localStorage.getItem(STORAGE_KEYS.TURNSTILE_VERIFIED) || ''
  } catch {
    return ''
  }
}

export function setTurnstileVerified(verifiedToken: string) {
  if (typeof localStorage === 'undefined') return
  try {
    if (verifiedToken) {
      localStorage.setItem(STORAGE_KEYS.TURNSTILE_VERIFIED, verifiedToken)
      localStorage.removeItem(STORAGE_KEYS.TURNSTILE_TOKEN)
    }
  } catch {
    // ignore storage restriction
  }
}

/**
 * Request headers. No Content-Type unless there is a body (`withBody`): on a GET
 * it would make every cross-origin request non-simple and cost a CORS preflight.
 */
export function buildHeaders(options: RequestOptions = {}, withBody = false): Record<string, string> {
  const {
    includeAuth = true,
    includeTurnstile = true,
    includeTurnstileToken = includeTurnstile,
    includeTurnstileVerified = includeTurnstile
  } = options

  const headers: Record<string, string> = withBody ? { 'Content-Type': 'application/json' } : {}

  if (includeAuth) {
    const jwt = getJwtToken()
    if (jwt) {
      headers['Authorization'] = `Bearer ${jwt}`
    }
  }

  if (includeTurnstileToken) {
    const tsToken = getTurnstileToken()
    if (tsToken) {
      headers['X-Turnstile-Token'] = tsToken
    }
  }

  if (includeTurnstileVerified) {
    const tsVerified = getTurnstileVerified()
    if (tsVerified) {
      headers['X-Turnstile-Verified'] = tsVerified
    }
  }

  return headers
}

export async function parseAndHandleResponse<T = unknown>(
  res: Response,
  baseUrl: string,
  options: RequestOptions = {}
): Promise<HttpResponse<T>> {
  if (res.status === 401) {
    clearJwtToken()
    options.onUnauthorized?.(baseUrl)
    return { error: 'Unauthorized', status: 401, baseUrl }
  }

  if (res.status === 403) {
    clearTurnstileCache()
    options.onForbidden?.(baseUrl)
    return { error: 'Forbidden', status: 403, baseUrl }
  }

  if (!res.ok) {
    let errorMsg = res.statusText || 'Request failed'
    let code: number | string = res.status
    let message: string | null = null
    try {
      const errBody = await res.json()
      if (errBody?.message) message = String(errBody.message)
      if (errBody?.error) errorMsg = String(errBody.error)
      if (errBody?.code) code = errBody.code
    } catch {
      // ignore non-JSON error body
    }
    return { error: errorMsg, code, message, status: res.status, baseUrl }
  }

  try {
    const data = (await res.json()) as T & { turnstile_verified?: string | null }
    if (data && typeof data === 'object' && data.turnstile_verified) {
      setTurnstileVerified(data.turnstile_verified)
    }
    return { data, status: res.status, baseUrl }
  } catch {
    return { data: undefined, error: tk('响应格式异常'), status: res.status, baseUrl }
  }
}

export async function httpRequest<T = unknown>(
  method: 'GET' | 'POST',
  baseUrl: string,
  path: string,
  body?: unknown,
  options: RequestOptions = {}
): Promise<HttpResponse<T>> {
  const headers = buildHeaders(options, body !== undefined)
  const controller = options.timeoutMs ? new AbortController() : null
  const timer = controller && options.timeoutMs ? setTimeout(() => controller.abort(), options.timeoutMs) : null

  try {
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      credentials: 'include',
      signal: controller?.signal
    })
    return await parseAndHandleResponse<T>(res, baseUrl, options)
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      return { error: 'timeout', status: 0, baseUrl, timeout: true }
    }
    const msg = err instanceof Error ? err.message : 'Network error'
    // A fetch that fails outright looks the same whether CORS refused it or the
    // network is down; only a cross-origin request while online can be CORS.
    const online = typeof navigator === 'undefined' || navigator.onLine !== false
    const isCors = online && !isSameOrigin(baseUrl) && /failed to fetch|networkerror|load failed|cors/i.test(msg)
    return { error: msg, status: 0, baseUrl, corsError: isCors }
  } finally {
    if (timer) clearTimeout(timer)
  }
}
