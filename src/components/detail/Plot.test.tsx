// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { Plot } from '@/components/detail/Plot'

describe('Plot dual Y-axis support', () => {
  beforeAll(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    vi.stubGlobal(
      'ResizeObserver',
      class {
        private cb: ResizeObserverCallback
        constructor(cb: ResizeObserverCallback) {
          this.cb = cb
        }
        observe(el: Element) {
          Object.defineProperty(el, 'clientWidth', { configurable: true, value: 600 })
          Object.defineProperty(el, 'clientHeight', { configurable: true, value: 240 })
          this.cb([], this as unknown as ResizeObserver)
        }
        unobserve() {}
        disconnect() {}
      },
    )
  })

  afterAll(() => {
    document.body.innerHTML = ''
    vi.unstubAllGlobals()
  })

  it('renders both left and right axis ticks and plots series against their assigned axis', () => {
    const t0 = 1_700_000_000_000
    const rows = [
      { ts: t0, lat: 20, loss: 0 },
      { ts: t0 + 60_000, lat: 40, loss: 5 },
    ]
    const host = document.createElement('div')
    host.style.width = '600px'
    host.style.height = '240px'
    document.body.append(host)
    const root = createRoot(host)

    act(() => {
      root.render(
        <Plot
          rows={rows}
          time={{ domain: [t0, t0 + 60_000], ticks: [t0, t0 + 60_000], format: () => '12:00' }}
          value={{ domain: [0, 50], ticks: [0, 25, 50], format: (v) => `${v} ms`, width: 48 }}
          rightAxis={{ domain: [0, 10], ticks: [0, 5, 10], format: (v) => `${v}%`, width: 40 }}
          series={[
            { kind: 'line', key: 'lat', stroke: 'var(--color-chart-1)' },
            { kind: 'line', key: 'loss', axis: 'right', stroke: 'var(--color-chart-1)', dash: '3 3' },
          ]}
          label="Latency & loss"
        />,
      )
    })

    const texts = [...host.querySelectorAll('svg text')].map((el) => el.textContent)
    expect(texts).toContain('25 ms')
    expect(texts).toContain('5%')
    expect(texts).toContain('10%')
    const paths = [...host.querySelectorAll('svg path')]
    expect(paths).toHaveLength(2)
    expect(paths[1].getAttribute('stroke-dasharray')).toBe('3 3')
    act(() => root.unmount())
    host.remove()
  })

  it('renders grouped side-by-side loss bars behind lines, skips 0/null bars, and enforces minHeight for tiny loss', () => {
    const t0 = 1_700_000_000_000
    const rows = [
      { ts: t0, lat1: 20, lat2: 30, l1: 0, l2: 1, l3: 0 },
      { ts: t0 + 60_000, lat1: 25, lat2: 35, l1: 12, l2: null, l3: 0 },
      { ts: t0 + 120_000, lat1: 22, lat2: 32, l1: 15, l2: 80, l3: 0 },
    ]
    const host = document.createElement('div')
    host.style.width = '600px'
    host.style.height = '240px'
    document.body.append(host)
    const root = createRoot(host)

    act(() => {
      root.render(
        <Plot
          rows={rows}
          time={{ domain: [t0, t0 + 120_000], ticks: [t0, t0 + 60_000, t0 + 120_000], format: () => '12:00' }}
          value={{ domain: [0, 50], ticks: [0, 25, 50], format: (v) => `${v} ms`, width: 48 }}
          rightAxis={{ domain: [0, 100], ticks: [0, 25, 50, 75, 100], format: (v) => `${v}%`, width: 44 }}
          series={[
            { kind: 'bar', key: 'l1', axis: 'right', fill: 'var(--color-chart-1)', minHeight: 2.5, groupIndex: 0, groupCount: 2, active: false },
            { kind: 'bar', key: 'l2', axis: 'right', fill: 'var(--color-chart-2)', minHeight: 2.5, groupIndex: 1, groupCount: 2, active: false },
            { kind: 'bar', key: 'l3', axis: 'right', fill: 'var(--color-chart-3)', minHeight: 2.5, groupIndex: 2, groupCount: 3, active: false },
            { kind: 'line', key: 'lat1', stroke: 'var(--color-chart-1)' },
            { kind: 'line', key: 'lat2', stroke: 'var(--color-chart-2)' },
          ]}
          label="Latency & loss bars"
        />,
      )
    })

    const barGroups = [...host.querySelectorAll('svg [data-series-kind="bar"]')]
    // l3 has only 0 values so it must not render any bar group
    expect(barGroups.map((el) => el.getAttribute('data-series-key'))).toEqual(['l1', 'l2'])

    // Bars appear before latency lines in SVG DOM order (layering: bars behind lines)
    const clipChildren = [...(barGroups[0]?.parentElement?.children ?? [])]
    const barIndexes = clipChildren
      .map((el, i) => (el.getAttribute('data-series-kind') === 'bar' ? i : -1))
      .filter((i) => i >= 0)
    const lineIndexes = clipChildren
      .map((el, i) => (!el.getAttribute('data-series-kind') ? i : -1))
      .filter((i) => i >= 0)
    expect(Math.max(...barIndexes)).toBeLessThan(Math.min(...lineIndexes))

    // Grouped bars at t0 + 120_000 occupy distinct non-overlapping x coordinates
    const l1Path = barGroups[0].querySelector('path')?.getAttribute('d') ?? ''
    const l2Path = barGroups[1].querySelector('path')?.getAttribute('d') ?? ''
    const lastSubpathStartX = (d: string) => {
      const matches = [...d.matchAll(/M([\d.]+),([\d.]+)/g)]
      const last = matches[matches.length - 1]
      return { x: Number(last[1]), bottomY: Number(last[2]) }
    }
    expect(lastSubpathStartX(l1Path).x).toBeLessThan(lastSubpathStartX(l2Path).x)

    // Tiny non-zero loss (l2=1 on 0-100 axis at t0) renders at least minHeight (2.5px) at the top edge
    const firstL2Match = /M[\d.]+,([\d.]+)L[\d.]+,[\d.]+Q[\d.]+,([\d.]+)/.exec(l2Path)
    expect(firstL2Match).toBeTruthy()
    const bottomY = Number(firstL2Match![1])
    const topY = Number(firstL2Match![2])
    expect(bottomY - topY).toBeGreaterThanOrEqual(2.4)

    act(() => root.unmount())
    host.remove()
  })
})
