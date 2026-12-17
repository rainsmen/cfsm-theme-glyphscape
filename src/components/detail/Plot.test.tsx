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
  })
})
