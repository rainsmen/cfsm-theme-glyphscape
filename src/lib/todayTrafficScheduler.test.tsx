// @vitest-environment jsdom
import { act, useRef } from 'react'
import { createRoot } from 'react-dom/client'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import type { HistoryMetricRow } from '@/types/cfsm'
import type { TodayTrafficNodeInput } from './todayTraffic'

describe('todayTraffic scheduler, queue, visibility and midnight rollover', () => {
  let mod: typeof import('./todayTraffic')
  let format: typeof import('./format')

  const fetchServerHistoryMock = vi.fn<
    (id: string, hours: number, baseUrl: string, turnstileEnabled: boolean) => Promise<{ status: number; data?: HistoryMetricRow[]; error?: string }>
  >()

  const makeNode = (id: string, over: Partial<TodayTrafficNodeInput> = {}): TodayTrafficNodeInput => ({
    rawId: id,
    apiBase: '',
    month_tx: 1000,
    month_rx: 2000,
    total_tx: 5000,
    total_rx: 8000,
    ...over,
  })

  function setHidden(hidden: boolean) {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden })
    document.dispatchEvent(new Event('visibilitychange'))
  }

  beforeAll(async () => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    vi.doMock('@/lib/cfsmApi', async (importOriginal) => {
      const orig = await importOriginal<typeof import('@/lib/cfsmApi')>()
      return {
        ...orig,
        fetchServerHistory: fetchServerHistoryMock,
      }
    })
    ;[mod, format] = await Promise.all([import('./todayTraffic'), import('./format')])
  })

  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-17T15:50:00Z')) // 23:50:00 Beijing Time
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => false })
    fetchServerHistoryMock.mockReset()
    mod.resetTodayTrafficStoreForTest()
  })

  afterEach(() => {
    mod.resetTodayTrafficStoreForTest()
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  afterAll(() => {
    vi.doUnmock('@/lib/cfsmApi')
  })

  it('issues 0 requests when disabled or when native daily totals are provided', async () => {
    const host = document.createElement('div')
    const root = createRoot(host)
    let latest: ReturnType<typeof mod.useNodesTodayTraffic> | null = null

    function Probe({ enabled, nodes }: { enabled: boolean; nodes: TodayTrafficNodeInput[] }) {
      latest = mod.useNodesTodayTraffic({ nodes, enabled, turnstileEnabled: false })
      return null
    }

    await act(async () => {
      root.render(<Probe enabled={false} nodes={[makeNode('n1')]} />)
    })
    expect(fetchServerHistoryMock).not.toHaveBeenCalled()

    await act(async () => {
      root.render(
        <Probe
          enabled
          nodes={[makeNode('n1', { hasNativeDailyTraffic: true, day_tx: 120, day_rx: 340 })]}
        />,
      )
    })
    expect(fetchServerHistoryMock).not.toHaveBeenCalled()
    expect(latest).toMatchObject({ up: 120, down: 340, complete: true, readyCount: 1, totalCount: 1 })

    act(() => root.unmount())
  })

  it('does not poll every 10m in exact mode, refreshes at Beijing midnight, and refreshes every 10m in estimated fallback', async () => {
    const host = document.createElement('div')
    const root = createRoot(host)

    function Probe({ nodes }: { nodes: TodayTrafficNodeInput[] }) {
      mod.useNodesTodayTraffic({ nodes, enabled: true, turnstileEnabled: false })
      return null
    }

    // Exact mode: fetches once initially, stays 1 after 10 min, then refreshes after 23:50 -> 00:00:01 Beijing Time
    const dayStart = format.beijingDayStartMs(Date.now())
    fetchServerHistoryMock.mockImplementation(async () => ({
      status: 200,
      data: [
        { timestamp: dayStart + 60_000, net_tx_monthly: 100, net_rx_monthly: 200 },
        { timestamp: dayStart + 120_000, net_tx_monthly: 300, net_rx_monthly: 500 },
      ],
    }))

    await act(async () => {
      root.render(<Probe nodes={[makeNode('exact-1')]} />)
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(fetchServerHistoryMock).toHaveBeenCalledTimes(1)

    // 9m59s later (23:59:59 Beijing Time) — no extra poll in exact mode
    await act(async () => {
      await vi.advanceTimersByTimeAsync(9 * 60_000 + 59_000)
    })
    expect(fetchServerHistoryMock).toHaveBeenCalledTimes(1)

    // Cross midnight -> triggers midnight refresh automatically
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000)
    })
    expect(fetchServerHistoryMock).toHaveBeenCalledTimes(2)

    act(() => root.unmount())
    mod.resetTodayTrafficStoreForTest()
    fetchServerHistoryMock.mockReset()
    vi.setSystemTime(new Date('2026-12-17T04:00:00Z')) // 12:00:00 Beijing Time

    // Estimated fallback mode: fetches initially and again after 10m
    fetchServerHistoryMock.mockImplementation(async () => {
      const s = format.beijingDayStartMs(Date.now())
      return {
        status: 200,
        data: [
          { timestamp: s + 60_000, net_out_speed: 100, net_in_speed: 200 },
          { timestamp: s + 120_000, net_out_speed: 100, net_in_speed: 200 },
        ],
      }
    })

    const root2 = createRoot(host)
    await act(async () => {
      root2.render(<Probe nodes={[makeNode('est-1')]} />)
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(fetchServerHistoryMock).toHaveBeenCalledTimes(1)

    await act(async () => {
      await vi.advanceTimersByTimeAsync(10 * 60_000 + 50)
    })
    expect(fetchServerHistoryMock).toHaveBeenCalledTimes(2)

    act(() => root2.unmount())
  })

  it('does not busy-spin zero-delay timers while slow requests are pending and pauses queue drain when hidden', async () => {
    const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout')
    const resolvers: Array<(res: { status: number; data: HistoryMetricRow[] }) => void> = []

    fetchServerHistoryMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolvers.push(resolve)
        }),
    )

    const nodes = Array.from({ length: 12 }, (_, i) => makeNode(`n${i + 1}`))
    const host = document.createElement('div')
    const root = createRoot(host)

    function Probe() {
      mod.useNodesTodayTraffic({ nodes, enabled: true, turnstileEnabled: false })
      return null
    }

    await act(async () => {
      root.render(<Probe />)
      await Promise.resolve()
    })

    // Concurrency cap 4 started
    expect(fetchServerHistoryMock).toHaveBeenCalledTimes(4)
    const zeroDelayBeforeWait = setTimeoutSpy.mock.calls.filter(([, delay]) => (delay ?? 0) === 0).length

    // Advance 600ms while first 4 requests are still pending: zero-delay timers must not spin
    await act(async () => {
      await vi.advanceTimersByTimeAsync(600)
    })
    const zeroDelayAfterWait = setTimeoutSpy.mock.calls.filter(([, delay]) => (delay ?? 0) === 0).length
    expect(zeroDelayAfterWait).toBe(zeroDelayBeforeWait)
    expect(fetchServerHistoryMock).toHaveBeenCalledTimes(4)

    // Switch tab to hidden and resolve the first 4 requests -> remaining 8 must NOT start while hidden
    act(() => setHidden(true))
    const dayStart = format.beijingDayStartMs(Date.now())
    await act(async () => {
      for (const r of resolvers.splice(0, 4)) {
        r({
          status: 200,
          data: [
            { timestamp: dayStart + 60_000, net_tx_monthly: 100, net_rx_monthly: 100 },
            { timestamp: dayStart + 120_000, net_tx_monthly: 200, net_rx_monthly: 200 },
          ],
        })
      }
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(fetchServerHistoryMock).toHaveBeenCalledTimes(4)

    // Return to foreground -> remaining 8 start in batches of 4 and complete (12 total)
    await act(async () => {
      setHidden(false)
      await Promise.resolve()
    })
    expect(fetchServerHistoryMock).toHaveBeenCalledTimes(8)
    await act(async () => {
      for (const r of resolvers.splice(0, 4)) {
        r({ status: 200, data: [{ timestamp: dayStart + 60_000, net_tx_monthly: 100, net_rx_monthly: 100 }] })
      }
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(fetchServerHistoryMock).toHaveBeenCalledTimes(12)

    await act(async () => {
      for (const r of resolvers.splice(0, 4)) {
        r({ status: 200, data: [{ timestamp: dayStart + 60_000, net_tx_monthly: 100, net_rx_monthly: 100 }] })
      }
      await Promise.resolve()
    })

    act(() => root.unmount())
  })

  it('unsubscribes card observer when leaving viewport and re-enqueues late pre-midnight empty responses', async () => {
    let observerCb: IntersectionObserverCallback | null = null
    class MockObserver {
      constructor(cb: IntersectionObserverCallback) {
        observerCb = cb
      }
      observe() {}
      disconnect() {}
      unobserve() {}
    }
    vi.stubGlobal('IntersectionObserver', MockObserver)

    // Start at 23:59:50 Beijing Time; first response arrives at 00:00:02 with empty today rows
    vi.setSystemTime(new Date('2026-12-17T15:59:50Z'))
    let callNum = 0
    fetchServerHistoryMock.mockImplementation(async () => {
      callNum += 1
      if (callNum === 1) {
        // Simulate request crossing midnight while in flight
        vi.setSystemTime(new Date('2026-12-17T16:00:02Z'))
        return { status: 200, data: [{ timestamp: Date.parse('2026-12-17T15:58:00Z'), net_out_speed: 100, net_in_speed: 100 }] }
      }
      return {
        status: 200,
        data: [
          { timestamp: Date.parse('2026-12-17T16:00:01Z'), net_out_speed: 100, net_in_speed: 100 },
          { timestamp: Date.parse('2026-12-17T16:01:00Z'), net_out_speed: 200, net_in_speed: 200 },
        ],
      }
    })

    const host = document.createElement('div')
    const root = createRoot(host)
    function CardProbe() {
      const ref = useRef<HTMLDivElement>(null)
      mod.useNodeTodayTraffic({ rawId: 'c1', apiBase: '', enabled: true, turnstileEnabled: false, cardRef: ref })
      return <div ref={ref} />
    }

    await act(async () => {
      root.render(<CardProbe />)
    })
    // Enter viewport -> triggers fetch 1 (crosses midnight), immediately re-enqueues fetch 2
    await act(async () => {
      observerCb?.([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver)
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(fetchServerHistoryMock).toHaveBeenCalledTimes(2)

    // Leave viewport -> unsubscribes so advancing 10m does NOT renew
    await act(async () => {
      observerCb?.([{ isIntersecting: false } as IntersectionObserverEntry], {} as IntersectionObserver)
      await Promise.resolve()
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15 * 60_000)
    })
    expect(fetchServerHistoryMock).toHaveBeenCalledTimes(2)

    act(() => root.unmount())
    vi.unstubAllGlobals()
  })
})
