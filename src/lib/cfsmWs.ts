import type { LatencyWindowPoint, Server, SysConfig, WsMessage, WsSample } from '@/types/cfsm'
import { isProbeHiddenValue } from './cfsmAdapter'
import { getWsUrl, isSameOrigin } from './cfsmConfig'
import { getJwtToken } from './cfsmHttp'

const LIVE_WINDOW_LIMIT = 24
const DEFAULT_WINDOW_BUCKET_MS = 6 * 60_000

const WINDOW_PROBE_FIELDS: ReadonlyArray<{
  windowKey: keyof Omit<LatencyWindowPoint, 'ts'>
  pingField: keyof Server
  lossField: keyof Server
}> = [
  { windowKey: 'ct', pingField: 'ping_ct', lossField: 'loss_ct' },
  { windowKey: 'cu', pingField: 'ping_cu', lossField: 'loss_cu' },
  { windowKey: 'cm', pingField: 'ping_cm', lossField: 'loss_cm' },
  { windowKey: 'bd', pingField: 'ping_bd', lossField: 'loss_bd' },
  { windowKey: 'node_1', pingField: 'ping_node_1', lossField: 'loss_node_1' },
  { windowKey: 'node_2', pingField: 'ping_node_2', lossField: 'loss_node_2' },
  { windowKey: 'node_3', pingField: 'ping_node_3', lossField: 'loss_node_3' },
  { windowKey: 'node_4', pingField: 'ping_node_4', lossField: 'loss_node_4' },
]

type ProbeValue = number | null | false | undefined

export function normalizeTsMs(raw: unknown): number {
  const n = Number(raw || 0)
  if (!Number.isFinite(n) || n <= 0) return 0
  return n < 1e12 ? n * 1000 : n
}

function windowBucketMs(existingServer: Server, base: LatencyWindowPoint[]): number {
  if (existingServer.sysConfig?.show_three_net_details === false) return 0
  const lw = existingServer.sysConfig?.latency_window
  if (lw && Number.isFinite(lw.hours) && lw.hours > 0 && Number.isFinite(lw.points) && lw.points > 0) {
    return Math.max(60_000, Math.round((lw.hours * 3_600_000) / lw.points))
  }
  if (base.length >= 2) {
    const diffs: number[] = []
    for (let i = 1; i < base.length; i++) {
      const d = normalizeTsMs(base[i].ts) - normalizeTsMs(base[i - 1].ts)
      if (d > 0) diffs.push(d)
    }
    if (diffs.length) {
      diffs.sort((a, b) => a - b)
      const med = diffs[diffs.length >> 1]
      if (med >= 60_000) return med
    }
  }
  return DEFAULT_WINDOW_BUCKET_MS
}

function appendMetricWindowPoint(
  existingServer: Server,
  sampleData: Partial<Server>,
  ts: number,
  windowProp: 'ping' | 'loss',
  fieldProp: 'pingField' | 'lossField',
): LatencyWindowPoint[] | undefined {
  const hasUpdate = WINDOW_PROBE_FIELDS.some((entry) => sampleData[entry[fieldProp]] !== undefined)
  const existingWindow = existingServer[windowProp]
  if (!hasUpdate) return existingWindow

  const tsMs = normalizeTsMs(ts) || Date.now()
  let base = Array.isArray(existingWindow) ? existingWindow : []
  if (base.length === 0) {
    const seedTs = normalizeTsMs(existingServer.last_updated || existingServer.timestamp)
    if (seedTs > 0 && seedTs < tsMs) {
      const hasSeedVal = WINDOW_PROBE_FIELDS.some(
        (entry) => !isProbeHiddenValue(existingServer[entry[fieldProp]] as ProbeValue),
      )
      if (hasSeedVal) {
        const seedPt: LatencyWindowPoint = { ts: seedTs }
        for (const entry of WINDOW_PROBE_FIELDS) {
          const val = existingServer[entry[fieldProp]] as ProbeValue
          if (!isProbeHiddenValue(val)) {
            seedPt[entry.windowKey] = val as number | null
          }
        }
        base = [seedPt]
      }
    }
  }

  const lastTs = base.length ? normalizeTsMs(base[base.length - 1].ts) : 0
  const bucketMs = windowBucketMs(existingServer, base)
  if (base.length > 0 && (tsMs <= lastTs || (bucketMs > 0 && tsMs - lastTs < bucketMs))) {
    const updated = [...base]
    const last = { ...updated[updated.length - 1] }
    for (const entry of WINDOW_PROBE_FIELDS) {
      const val = sampleData[entry[fieldProp]] as ProbeValue
      if (val !== undefined) {
        last[entry.windowKey] = val as number | null | false
      }
    }
    updated[updated.length - 1] = last
    return updated
  }

  const nextPt: LatencyWindowPoint = { ts: tsMs }
  for (const entry of WINDOW_PROBE_FIELDS) {
    const sampleVal = sampleData[entry[fieldProp]] as ProbeValue
    if (sampleVal !== undefined) {
      nextPt[entry.windowKey] = sampleVal as number | null | false
    } else {
      const prevVal = existingServer[entry[fieldProp]] as ProbeValue
      if (!isProbeHiddenValue(prevVal)) {
        nextPt[entry.windowKey] = prevVal as number | null
      }
    }
  }
  return [...base, nextPt].slice(-LIVE_WINDOW_LIMIT)
}

/**
 * Preserves accumulated live latency points across /api/servers snapshot refreshes
 * when the backend disables `show_three_net_details` and returns empty `ping`/`loss` arrays.
 */
export function preserveLiveLatencyWindow(prev: Server | undefined, fresh: Server): Server {
  if (!prev) return fresh
  const needPing = (!fresh.ping || fresh.ping.length === 0) && Boolean(prev.ping?.length)
  const needLoss = (!fresh.loss || fresh.loss.length === 0) && Boolean(prev.loss?.length)
  if (!needPing && !needLoss) return fresh

  const carried: Server = {
    ...fresh,
    ...(needPing ? { ping: prev.ping } : {}),
    ...(needLoss ? { loss: prev.loss } : {}),
  }
  const ts = normalizeTsMs(fresh.last_updated || fresh.timestamp)
  if (ts <= 0) return carried

  const patch: Partial<Server> = { timestamp: ts }
  for (const entry of WINDOW_PROBE_FIELDS) {
    if (needPing && fresh[entry.pingField] !== undefined) {
      ;(patch as Record<string, unknown>)[entry.pingField] = fresh[entry.pingField]
    }
    if (needLoss && fresh[entry.lossField] !== undefined) {
      ;(patch as Record<string, unknown>)[entry.lossField] = fresh[entry.lossField]
    }
  }
  return {
    ...carried,
    ...(needPing ? { ping: appendMetricWindowPoint(carried, patch, ts, 'ping', 'pingField') } : {}),
    ...(needLoss ? { loss: appendMetricWindowPoint(carried, patch, ts, 'loss', 'lossField') } : {}),
  }
}

/**
 * Incremental sample merge per theme-develop.md:
 * High-frequency WS samples only contain CPU/RAM/Swap/Network; report-level fields
 * (disk, gpu_info, ping_*, loss_*, processes, etc.) only arrive on the last sample.
 * Merge known fields over existing server object without clearing missing fields.
 *
 * `receivedAt` (a live WS push) becomes `last_updated`, as the hub's own frontend
 * does: a sample's `last_updated` is the agent's clock, and an agent running five
 * minutes slow would otherwise read offline while it streams. The sample's own
 * time still places its latency point.
 */
export function mergeServerMetrics(existing: Server, sampleData: Partial<Server> | undefined, receivedAt?: number): Server {
  if (!sampleData || typeof sampleData !== 'object') return existing
  const next: Server = { ...existing }
  for (const [key, value] of Object.entries(sampleData)) {
    if ((key.startsWith('route_') || key === 'unlock_meta') && (value === undefined || value === null)) {
      continue
    }
    // `/api/server` sends its own `sysConfig` holding only `long_history_points`:
    // laid over the site's from `/api/servers`, not in place of it, or the
    // show_price / show_expire / show_tf switches are lost.
    if (key === 'sysConfig') {
      if (value && typeof value === 'object') next.sysConfig = { ...existing.sysConfig, ...(value as SysConfig) }
      continue
    }
    if (key === 'latestReportUpdates') continue
    if (value !== undefined) {
      ;(next as unknown as Record<string, unknown>)[key] = value
    }
  }
  // A report-level sample (the last of each report, or `/api/server`) carries
  // `disk_used`, and `disk` only while some disk I/O figure is non-zero: one
  // without it means the I/O has stopped, not that it is unchanged.
  if ('disk_used' in sampleData && !('disk' in sampleData)) delete next.disk
  const ts = normalizeTsMs(sampleData.timestamp || sampleData.last_updated) || Date.now()
  if (receivedAt) {
    next.last_updated = receivedAt
  } else if (next.last_updated) {
    next.last_updated = normalizeTsMs(next.last_updated)
  } else if (sampleData.timestamp) {
    next.last_updated = normalizeTsMs(sampleData.timestamp)
  }
  if (!Array.isArray(sampleData.ping)) {
    next.ping = appendMetricWindowPoint(existing, sampleData, ts, 'ping', 'pingField')
  }
  if (!Array.isArray(sampleData.loss)) {
    next.loss = appendMetricWindowPoint(existing, sampleData, ts, 'loss', 'lossField')
  }
  return next
}

export function extractSamplePayload(sample: WsSample): Partial<Server> | undefined {
  return sample.data || sample.payload || sample.metrics
}

export interface WsConnectionTarget {
  baseUrl: string
  scope: 'all' | 'single'
  ids: string[]
  serverId?: string
}

export interface WsManagerCallbacks {
  onBatchFlush: (baseUrl: string, latestByServerId: Map<string, Partial<Server>>) => void
  onTimeoutReached: () => void
  onVisibilityRestored: () => Promise<void> | void
  /**
   * `true` while a socket the page wants is not open: dropped, retrying or never
   * connected. Not while the tab is hidden, stopped or paused by the session limit,
   * where the sockets are closed on purpose.
   */
  onStatusChange?: (down: boolean) => void
  /**
   * Each throttle tick while some socket is open, so the caller can age nodes
   * that went quiet: online status is otherwise worked out only when a push
   * arrives, and with every agent silent none does. `live` says which servers an
   * open socket speaks for (its base, and on a node page its one server); the rest
   * are not aged, as their silence is the page's, not the nodes'.
   */
  onLiveTick?: (live: (baseUrl: string, serverId: string) => boolean) => void
  /** A socket came back after dropping: what changed in the gap was not pushed. */
  onReconnected?: () => void
}

const INITIAL_BACKOFF_MS = 1000
const MAX_BACKOFF_MS = 30000
/** Fast attempts before falling back to `SLOW_RETRY_MS`; going back online retries at once. */
const MAX_RECONNECT_ATTEMPTS = 10
const SLOW_RETRY_MS = 5 * 60_000
const RENDER_THROTTLE_MS = 1000
/** A socket down this long reloads the snapshot when it reopens. */
const RELOAD_AFTER_GAP_MS = 10_000
/**
 * A socket silent this long is asked for a pong. A dead connection (a phone that
 * changed networks, a laptop that slept) can stay OPEN for minutes with nothing
 * coming through, and the hub sends no heartbeat of its own; it answers
 * `{"type":"ping"}` itself without waking its Durable Object
 * (`setWebSocketAutoResponse`). A fleet reporting every minute pushes more often
 * than this, so a ping goes out only on a quiet socket.
 */
const PING_AFTER_MS = 30_000
/** A socket silent this long, two pings unanswered, is taken for dead and replaced. */
const DEAD_AFTER_MS = 75_000
/** Exactly the string the hub's auto-response matches. */
const PING_FRAME = JSON.stringify({ type: 'ping' })
const WS_CONNECTING = 0
const WS_OPEN = 1

export class CfsmWsManager {
  private targets: WsConnectionTarget[] = []
  private sockets = new Map<string, WebSocket>()
  private reconnectTimers = new Map<string, number>()
  private attempts = new Map<string, number>()
  private sampleBuffer = new Map<string, Map<string, Partial<Server>>>()
  private flushTimer: number | null = null
  private sessionTimeoutTimer: number | null = null
  private timeoutMinutes = 0
  private stopped = true
  private timedOutByUserLimit = false
  private callbacks: WsManagerCallbacks
  private visibilityListener: (() => void) | null = null
  private onlineListener: (() => void) | null = null
  /** When each base's socket last closed unexpectedly, until it opens again. */
  private closedAt = new Map<string, number>()
  private reportedDown = false
  /** When each base's open socket last brought a message, or opened. */
  private heardAt = new Map<string, number>()
  /** When each base's socket was last pinged. */
  private pingedAt = new Map<string, number>()

  constructor(callbacks: WsManagerCallbacks) {
    this.callbacks = callbacks
  }

  start(targets: WsConnectionTarget[], timeoutMinutes = 0) {
    this.stop()
    this.targets = targets
    this.timeoutMinutes = Math.max(0, Number(timeoutMinutes || 0))
    this.stopped = false
    this.timedOutByUserLimit = false

    this.bindListeners()
    this.startFlushLoop()
    this.armSessionTimeout()

    if (!this.idle()) {
      for (const target of this.targets) {
        this.connectTarget(target)
      }
    }
  }

  resumeAfterTimeout() {
    if (!this.targets.length) return
    this.timedOutByUserLimit = false
    this.stopped = false
    this.attempts.clear()
    this.closedAt.clear()
    this.armSessionTimeout()
    for (const target of this.targets) {
      this.connectTarget(target)
    }
  }

  /** Retries every socket that is not open now, skipping any backoff wait. */
  reconnectNow() {
    if (this.idle()) return
    this.attempts.clear()
    for (const target of this.targets) {
      const timer = this.reconnectTimers.get(target.baseUrl)
      if (timer !== undefined) {
        clearTimeout(timer)
        this.reconnectTimers.delete(target.baseUrl)
      }
      this.connectTarget(target)
    }
  }

  stop() {
    this.stopped = true
    this.unbindListeners()
    this.closeAllSockets()
    this.clearFlushLoop()
    this.clearSessionTimeout()
    this.sampleBuffer.clear()
    this.attempts.clear()
    this.closedAt.clear()
  }

  /** Sockets are closed on purpose: stopped, paused by the session limit, or the tab hidden. */
  private idle() {
    return (
      this.stopped ||
      this.timedOutByUserLimit ||
      (typeof document !== 'undefined' && document.visibilityState === 'hidden')
    )
  }

  /** A homepage target with no servers never connects, so it is not waited on. */
  private wantedTargets() {
    return this.targets.filter((t) => !(t.scope === 'all' && t.ids.length === 0))
  }

  private isOpen(target: WsConnectionTarget) {
    return this.sockets.get(target.baseUrl)?.readyState === WS_OPEN
  }

  private allOpen() {
    const wanted = this.wantedTargets()
    return wanted.length > 0 && wanted.every((t) => this.isOpen(t))
  }

  /**
   * Pings a quiet socket, and replaces one quiet past `DEAD_AFTER_MS` as if it had
   * closed: the browser would otherwise keep it, and the page its frozen figures,
   * until the connection timed out minutes later.
   */
  private checkAlive(now: number) {
    for (const target of this.wantedTargets()) {
      const ws = this.sockets.get(target.baseUrl)
      if (!ws || ws.readyState !== WS_OPEN) continue
      const heard = this.heardAt.get(target.baseUrl) ?? now
      const silent = now - heard
      if (silent >= DEAD_AFTER_MS) {
        // Down since it went quiet, not since now: after a long silence (a laptop
        // that slept) the reopened socket then reloads the snapshot for the gap.
        if (!this.closedAt.has(target.baseUrl)) this.closedAt.set(target.baseUrl, heard)
        ws.onopen = null
        ws.onmessage = null
        ws.onclose = null
        ws.onerror = null
        try {
          ws.close()
        } catch {
          // ignore
        }
        this.lost(target, ws, 4000)
      } else if (silent >= PING_AFTER_MS && now - (this.pingedAt.get(target.baseUrl) ?? 0) >= PING_AFTER_MS) {
        this.pingedAt.set(target.baseUrl, now)
        try {
          ws.send(PING_FRAME)
        } catch {
          // a failing send means the socket is closing: its close handles it
        }
      }
    }
  }

  /** Which servers an open socket speaks for: see `onLiveTick`. */
  private liveFilter(): ((baseUrl: string, serverId: string) => boolean) | null {
    const open = this.wantedTargets().filter((t) => this.isOpen(t))
    if (!open.length) return null
    return (baseUrl, serverId) =>
      open.some((t) => t.baseUrl === baseUrl && (t.scope === 'all' || t.serverId === serverId))
  }

  private emitStatus() {
    const down = !this.idle() && this.wantedTargets().length > 0 && !this.allOpen()
    if (down === this.reportedDown) return
    this.reportedDown = down
    this.callbacks.onStatusChange?.(down)
  }

  private closeAllSockets() {
    for (const timer of this.reconnectTimers.values()) {
      clearTimeout(timer)
    }
    this.reconnectTimers.clear()
    for (const ws of this.sockets.values()) {
      try {
        ws.onopen = null
        ws.onmessage = null
        ws.onclose = null
        ws.onerror = null
        ws.close()
      } catch {
        // ignore
      }
    }
    this.sockets.clear()
    this.heardAt.clear()
    this.pingedAt.clear()
    this.emitStatus()
  }

  private startFlushLoop() {
    this.clearFlushLoop()
    if (typeof window === 'undefined') return
    this.flushTimer = window.setInterval(() => {
      for (const [baseUrl, serverMap] of this.sampleBuffer.entries()) {
        if (serverMap.size === 0) continue
        const snapshot = new Map(serverMap)
        serverMap.clear()
        this.callbacks.onBatchFlush(baseUrl, snapshot)
      }
      if (this.idle()) return
      this.checkAlive(Date.now())
      const live = this.liveFilter()
      if (live) this.callbacks.onLiveTick?.(live)
    }, RENDER_THROTTLE_MS)
  }

  private clearFlushLoop() {
    if (this.flushTimer !== null) {
      clearInterval(this.flushTimer)
      this.flushTimer = null
    }
  }

  private armSessionTimeout() {
    this.clearSessionTimeout()
    if (this.timeoutMinutes <= 0 || typeof window === 'undefined') return
    this.sessionTimeoutTimer = window.setTimeout(() => {
      this.timedOutByUserLimit = true
      this.closeAllSockets()
      this.callbacks.onTimeoutReached()
    }, this.timeoutMinutes * 60 * 1000)
  }

  private clearSessionTimeout() {
    if (this.sessionTimeoutTimer !== null) {
      clearTimeout(this.sessionTimeoutTimer)
      this.sessionTimeoutTimer = null
    }
  }

  private bindListeners() {
    this.unbindListeners()
    if (typeof document !== 'undefined') {
      this.visibilityListener = () => {
        if (this.stopped || this.timedOutByUserLimit) return
        if (document.visibilityState === 'hidden') {
          this.closeAllSockets()
        } else if (document.visibilityState === 'visible') {
          void Promise.resolve(this.callbacks.onVisibilityRestored()).finally(() => {
            if (this.stopped || this.timedOutByUserLimit) return
            // The snapshot just reloaded covers the time away.
            this.closedAt.clear()
            this.attempts.clear()
            for (const target of this.targets) {
              this.connectTarget(target)
            }
          })
        }
      }
      document.addEventListener('visibilitychange', this.visibilityListener)
    }
    if (typeof window !== 'undefined') {
      // Back online after the fast attempts ran out: no need to wait out the slow retry.
      this.onlineListener = () => this.reconnectNow()
      window.addEventListener('online', this.onlineListener)
    }
  }

  private unbindListeners() {
    if (this.visibilityListener && typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.visibilityListener)
    }
    if (this.onlineListener && typeof window !== 'undefined') {
      window.removeEventListener('online', this.onlineListener)
    }
    this.visibilityListener = null
    this.onlineListener = null
  }

  private connectTarget(target: WsConnectionTarget) {
    if (this.stopped || this.timedOutByUserLimit) return
    if (target.scope === 'all' && target.ids.length === 0) return
    if (typeof WebSocket === 'undefined') return
    const current = this.sockets.get(target.baseUrl)
    if (current && (current.readyState === WS_CONNECTING || current.readyState === WS_OPEN)) return

    const subscribeParam = target.scope === 'single' ? target.serverId : 'all'
    const token = !isSameOrigin(target.baseUrl) ? getJwtToken() : ''
    const wsUrl = getWsUrl(target.baseUrl, {
      subscribe: subscribeParam,
      token: token || undefined
    })

    const ws = new WebSocket(wsUrl)
    this.sockets.set(target.baseUrl, ws)
    this.emitStatus()

    ws.onopen = () => {
      this.attempts.set(target.baseUrl, 0)
      this.heardAt.set(target.baseUrl, Date.now())
      const closedAt = this.closedAt.get(target.baseUrl)
      this.closedAt.delete(target.baseUrl)
      this.emitStatus()
      // A blip loses little; after a longer gap the held servers are out of date
      // (and their `last_updated` old enough to read offline until they next push).
      if (closedAt !== undefined && Date.now() - closedAt >= RELOAD_AFTER_GAP_MS) {
        this.callbacks.onReconnected?.()
      }
      if (target.scope === 'all') {
        const ids = target.ids.slice(0, 500)
        ws.send(JSON.stringify({ type: 'subscribe', scope: 'all', ids }))
      }
    }

    ws.onmessage = (ev) => {
      // Any frame, a pong included, says the connection is alive.
      if (this.sockets.get(target.baseUrl) === ws) this.heardAt.set(target.baseUrl, Date.now())
      try {
        const msg = JSON.parse(String(ev.data)) as WsMessage
        if (msg.type === 'ping') {
          ws.send(JSON.stringify({ type: 'pong', ts: Date.now() }))
          return
        }
        if (msg.type === 'batchUpdate' && Array.isArray(msg.updates)) {
          let buf = this.sampleBuffer.get(target.baseUrl)
          if (!buf) {
            buf = new Map()
            this.sampleBuffer.set(target.baseUrl, buf)
          }
          for (const upd of msg.updates) {
            if (!upd.serverId || !Array.isArray(upd.samples)) continue
            for (const s of upd.samples) {
              const payload = extractSamplePayload(s)
              if (!payload) continue
              const withTs = !payload.timestamp && s.ts ? { ...payload, timestamp: s.ts } : payload
              const prev = buf.get(upd.serverId)
              buf.set(upd.serverId, prev ? { ...prev, ...withTs } : { ...withTs })
            }
          }
        }
      } catch {
        // ignore malformed frames
      }
    }

    ws.onclose = (ev) => this.lost(target, ws, ev.code)

    ws.onerror = () => {
      // onclose handles reconnect
    }
  }

  /** `ws`, the socket for `target`, closed (or was taken for dead): mark it down and retry. */
  private lost(target: WsConnectionTarget, ws: WebSocket, code: number) {
    // A socket already replaced (it was closing when a retry opened another)
    // speaks for nothing: its close must not count an attempt or arm a second timer.
    if (this.sockets.get(target.baseUrl) !== ws) return
    this.sockets.delete(target.baseUrl)
    this.heardAt.delete(target.baseUrl)
    this.pingedAt.delete(target.baseUrl)
    this.emitStatus()
    if (this.idle()) return
    if (!this.closedAt.has(target.baseUrl)) this.closedAt.set(target.baseUrl, Date.now())
    // Refused by policy (auth): retrying alone would only be refused again.
    if (code === 1008) return

    const attempt = (this.attempts.get(target.baseUrl) || 0) + 1
    this.attempts.set(target.baseUrl, attempt)
    const delay =
      attempt > MAX_RECONNECT_ATTEMPTS
        ? SLOW_RETRY_MS
        : Math.min(MAX_BACKOFF_MS, INITIAL_BACKOFF_MS * Math.pow(2, attempt - 1))
    const timer = window.setTimeout(() => {
      this.reconnectTimers.delete(target.baseUrl)
      this.connectTarget(target)
    }, delay)
    this.reconnectTimers.set(target.baseUrl, timer)
  }
}
