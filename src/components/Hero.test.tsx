// @vitest-environment jsdom
import { act } from "react"
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import type { HistoryMetricRow, Server } from "@/types/cfsm"

const raw = (id: string, over: Partial<Record<keyof Server, unknown>> = {}) =>
  ({
    id, name: `Node ${id}`, server_group: "", tags: "", region: "jp", os: "Debian GNU/Linux 12", cpu_cores: 2,
    is_online: true, last_updated: Date.now(), timestamp: Date.now(), boot_time: String(Math.floor(Date.now() / 1000) - 86400),
    cpu: 20, ram_total: 2048, ram_used: 512, disk_total: 20480, disk_used: 4096,
    traffic_limit: "1TB", traffic_calc_type: "both", net_rx_monthly: 1e11, net_tx_monthly: 1e11, reset_day: 9,
    price: "", billing_cycle: "", currency: "", expire_date: "",
    ping_ct: false, ping_cu: false, ping_cm: false, ping_bd: false, loss_ct: false, loss_cu: false, loss_cm: false, loss_bd: false,
    ...over,
  }) as unknown as Server

const hidden = { sysConfig: { show_tf: false } }

describe("Hero monthly traffic", () => {
  let mod: typeof import("@/components/Hero")
  let api: typeof import("@/lib/api")
  let adapter: typeof import("@/lib/cfsmAdapter")
  let format: typeof import("@/lib/format")
  let todayTraffic: typeof import("@/lib/todayTraffic")
  let dom: typeof import("react-dom/client")
  const fetchServerHistoryMock = vi.fn<
    (id: string, hours: number, baseUrl: string, turnstileEnabled: boolean) => Promise<{ status: number; data?: HistoryMetricRow[]; error?: string }>
  >()

  beforeAll(async () => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
    vi.doMock("@/lib/cfsmApi", async (importOriginal) => {
      const orig = await importOriginal<typeof import("@/lib/cfsmApi")>()
      return {
        ...orig,
        fetchServerHistory: fetchServerHistoryMock,
      }
    })
    ;[mod, api, adapter, format, todayTraffic, dom] = await Promise.all([
      import("@/components/Hero"),
      import("@/lib/api"),
      import("@/lib/cfsmAdapter"),
      import("@/lib/format"),
      import("@/lib/todayTraffic"),
      import("react-dom/client"),
    ])
  })
  beforeEach(() => {
    fetchServerHistoryMock.mockReset()
    todayTraffic.resetTodayTrafficStoreForTest()
  })
  afterEach(() => {
    todayTraffic.resetTodayTrafficStoreForTest()
  })
  afterAll(() => {
    vi.doUnmock("@/lib/cfsmApi")
    vi.unstubAllGlobals()
  })

  /** The traffic stat's text, or null when it is not drawn. */
  const traffic = (servers: Server[]) => {
    const host = document.createElement("div")
    document.body.append(host)
    const root = dom.createRoot(host)
    const nodes = servers.map((s) => adapter.serverToNode(s))
    act(() =>
      root.render(
        <mod.Hero
          nodes={nodes}
          scope={nodes}
          region={null}
          onRegion={() => {}}
          summary
          globe={false}
          cost={false}
          rates={{ cny: { CNY: 1, USD: 7 }, date: "", live: false }}
          primary="CNY"
        />,
      ),
    )
    const stat = [...host.querySelectorAll("dt")].find((dt) => dt.textContent === "本周期流量")?.parentElement
    const text = stat?.textContent ?? null
    act(() => root.unmount())
    return text
  }

  it("adds up only the sites that show traffic", () => {
    const one = traffic([raw("a")])
    expect(one).not.toBeNull()
    expect(traffic([raw("a"), raw("b", hidden)])).toBe(one)
    expect(traffic([raw("a"), raw("b")])).not.toBe(one)
  })

  it("drops the figure when no site shows traffic", () => {
    expect(traffic([raw("a", hidden), raw("b", hidden)])).toBeNull()
  })

  it("keeps it while there are no nodes yet", () => {
    expect(traffic([])).not.toBeNull()
  })

  it("maps speed units to tiered color classes", () => {
    expect(mod.speedTierClass("B/s")).toBe("text-speed-idle")
    expect(mod.speedTierClass("KB/s")).toBe("text-speed-low")
    expect(mod.speedTierClass("MB/s")).toBe("text-speed-high")
    expect(mod.speedTierClass("GB/s")).toBe("text-speed-max")
    expect(mod.speedTierClass("TB/s")).toBe("text-speed-max")
    expect(mod.speedTierClass("PB/s")).toBe("text-speed-max")
    expect(mod.speedTierClass("")).toBe("")
  })

  it("colors realtime speeds by tier, keeps size, and bolds overview stats", () => {
    const host = document.createElement("div")
    document.body.append(host)
    const root = dom.createRoot(host)
    const nodes = [
      adapter.serverToNode(
        raw("speed-test", {
          net_in_speed: 15 * 1024 * 1024,
          net_out_speed: 256 * 1024,
        }),
      ),
    ]
    api.sample(nodes)
    act(() =>
      root.render(
        <mod.Hero
          nodes={nodes}
          scope={nodes}
          region={null}
          onRegion={() => {}}
          summary
          globe={false}
          cost
          rates={{ cny: { CNY: 1, USD: 7 }, date: "", live: false }}
          primary="CNY"
        />,
      ),
    )

    const rxLabel = [...host.querySelectorAll("div")].find((el) => el.textContent === "实时下行")
    const rxFigure = rxLabel?.nextElementSibling
    expect(rxFigure?.className).toContain("text-speed-high")
    expect(rxFigure?.className).toContain("font-bold")
    expect(rxFigure?.className).toContain("text-3xl/none")
    expect(rxFigure?.className).toContain("sm:text-5xl/none")
    const rxUnit = rxFigure?.querySelector("span")
    expect(rxUnit?.textContent).toBe("MB/s")
    expect(rxUnit?.className).toContain("font-semibold")

    const txLabel = [...host.querySelectorAll("div")].find((el) => el.textContent === "实时上行")
    const txFigure = txLabel?.nextElementSibling
    expect(txFigure?.className).toContain("text-speed-low")
    expect(txFigure?.className).toContain("font-bold")
    expect(txFigure?.querySelector("span")?.textContent).toBe("KB/s")

    for (const label of ["本周期流量", "月均支出", "剩余价值", "最近到期"]) {
      const dt = [...host.querySelectorAll("dt")].find((el) => el.textContent === label)
      expect(dt, `missing dt for ${label}`).toBeTruthy()
      expect(dt?.className).toContain("font-bold")
      const dds = [...(dt?.parentElement?.querySelectorAll("dd") ?? [])]
      expect(dds.length).toBeGreaterThan(0)
      for (const dd of dds) {
        expect(dd.className).toContain("font-bold")
      }
      if (label === "本周期流量") {
        const foot = dds.find((dd) => dd.textContent?.includes("累计"))
        expect(foot?.className).toContain("font-bold")
      }
    }

    act(() => root.unmount())
    host.remove()
  })

  it("renders red-highlighted 当日流量 inline in the single overview row with matching total font", async () => {
    const GiB = 1024 ** 3
    const dayStart = format.beijingDayStartMs(Date.now())
    fetchServerHistoryMock.mockImplementation(async (id) => {
      if (id === "a") {
        return {
          status: 200,
          data: [
            { timestamp: dayStart, net_rx_monthly: 4 * GiB, net_tx_monthly: 1 * GiB },
            { timestamp: dayStart + 60_000, net_rx_monthly: 5 * GiB, net_tx_monthly: 1.5 * GiB },
          ],
        }
      }
      if (id === "b") {
        return {
          status: 200,
          data: [
            { timestamp: dayStart, net_rx_monthly: 10 * GiB, net_tx_monthly: 10 * GiB },
            { timestamp: dayStart + 60_000, net_rx_monthly: 15 * GiB, net_tx_monthly: 15 * GiB },
          ],
        }
      }
      return { status: 200, data: [] }
    })

    const servers = [
      // Live counter is +1 GiB rx and +0.5 GiB tx ahead of last history sample -> total today: 2 GiB down, 1 GiB up, sum 3 GiB.
      raw("a", { net_rx_monthly: 6 * GiB, net_tx_monthly: 2 * GiB }),
      // Hidden-traffic site must be excluded from both 当日流量 and fetch requests.
      raw("b", { ...hidden, net_rx_monthly: 20 * GiB, net_tx_monthly: 20 * GiB }),
    ]
    const nodes = servers.map((s) => adapter.serverToNode(s))
    const host = document.createElement("div")
    document.body.append(host)
    const root = dom.createRoot(host)

    await act(async () => {
      root.render(
        <todayTraffic.DailyTrafficConfig value={{ enabled: true, turnstileEnabled: false }}>
          <mod.Hero
            nodes={nodes}
            scope={nodes}
            region={null}
            onRegion={() => {}}
            summary
            globe={false}
            cost
            rates={{ cny: { CNY: 1, USD: 7 }, date: "", live: false }}
            primary="CNY"
          />
        </todayTraffic.DailyTrafficConfig>,
      )
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(fetchServerHistoryMock).toHaveBeenCalledTimes(1)
    expect(fetchServerHistoryMock.mock.calls[0]?.[0]).toBe("a")

    const dls = [...host.querySelectorAll("dl")]
    expect(dls.length).toBe(1)

    const labels = [...dls[0].querySelectorAll("dt")].map((dt) => dt.textContent)
    expect(labels).toEqual(["当日流量", "本周期流量", "月均支出", "剩余价值", "最近到期"])

    const dailyStat = dls[0].querySelectorAll("dt")[0]?.parentElement
    const dailyDt = dailyStat?.querySelector("dt")
    const dailyDds = [...(dailyStat?.querySelectorAll("dd") ?? [])]
    expect(dailyDt?.className).toContain("text-speed-max")
    expect(dailyDds[0]?.className).toContain("text-speed-max")
    expect(dailyDds[0]?.className).toContain("text-base/tight")
    expect(dailyDds[0]?.className).toContain("font-bold")
    expect(dailyDds[0]?.textContent).toContain("↓ 2.00 GB")
    expect(dailyDds[0]?.textContent).toContain("↑ 1.00 GB")
    expect(dailyDds[1]?.className).toContain("text-speed-max")
    expect(dailyDds[1]?.className).toContain("text-base/tight")
    expect(dailyDds[1]?.className).toContain("font-bold")
    expect(dailyDds[1]?.className).toContain("tnum")
    expect(dailyDds[1]?.className).not.toContain("text-xs")
    expect(dailyDds[1]?.className).not.toContain("text-speed-max/80")
    expect(dailyDds[1]?.textContent).toBe("合计 3.00 GB")

    act(() => root.unmount())
    host.remove()
  })

  it("hides 当日流量 when DailyTrafficConfig is disabled or when all nodes hide traffic", () => {
    const host = document.createElement("div")
    document.body.append(host)
    const root = dom.createRoot(host)

    const visibleNodes = [adapter.serverToNode(raw("a"))]
    act(() => {
      root.render(
        <todayTraffic.DailyTrafficConfig value={{ enabled: false, turnstileEnabled: false }}>
          <mod.Hero
            nodes={visibleNodes}
            scope={visibleNodes}
            region={null}
            onRegion={() => {}}
            summary
            globe={false}
            cost={false}
            rates={{ cny: { CNY: 1, USD: 7 }, date: "", live: false }}
            primary="CNY"
          />
        </todayTraffic.DailyTrafficConfig>,
      )
    })
    expect([...host.querySelectorAll("dt")].map((dt) => dt.textContent)).toEqual(["本周期流量", "最近到期"])
    expect(fetchServerHistoryMock).not.toHaveBeenCalled()

    const hiddenNodes = [adapter.serverToNode(raw("b", hidden))]
    act(() => {
      root.render(
        <todayTraffic.DailyTrafficConfig value={{ enabled: true, turnstileEnabled: false }}>
          <mod.Hero
            nodes={hiddenNodes}
            scope={hiddenNodes}
            region={null}
            onRegion={() => {}}
            summary
            globe={false}
            cost
            rates={{ cny: { CNY: 1, USD: 7 }, date: "", live: false }}
            primary="CNY"
          />
        </todayTraffic.DailyTrafficConfig>,
      )
    })
    expect([...host.querySelectorAll("dt")].map((dt) => dt.textContent)).toEqual(["月均支出", "剩余价值", "最近到期"])
    expect(fetchServerHistoryMock).not.toHaveBeenCalled()

    act(() => root.unmount())
    host.remove()
  })

  it("shows coverage while pending, marks partial failure, and shows full total only on recovery", async () => {
    const MiB = 1024 ** 2
    const dayStart = format.beijingDayStartMs(Date.now())
    let resolveSecond: ((res: { status: number; data?: HistoryMetricRow[]; error?: string }) => void) | null = null
    let failSecond = true

    fetchServerHistoryMock.mockImplementation((id) => {
      if (id === "a") {
        return Promise.resolve({
          status: 200,
          data: [
            { timestamp: dayStart, net_rx_monthly: 0, net_tx_monthly: 0 },
            { timestamp: dayStart + 60_000, net_rx_monthly: 100 * MiB, net_tx_monthly: 14 * MiB },
          ],
        })
      }
      if (failSecond) {
        return new Promise((resolve) => {
          resolveSecond = resolve
        })
      }
      return Promise.resolve({
        status: 200,
        data: [
          { timestamp: dayStart, net_rx_monthly: 0, net_tx_monthly: 0 },
          { timestamp: dayStart + 60_000, net_rx_monthly: 200 * MiB, net_tx_monthly: 36 * MiB },
        ],
      })
    })

    const servers = [
      raw("a", { net_rx_monthly: 100 * MiB, net_tx_monthly: 14 * MiB }),
      raw("b", { net_rx_monthly: 200 * MiB, net_tx_monthly: 36 * MiB }),
    ]
    const nodes = servers.map((s) => adapter.serverToNode(s))
    const host = document.createElement("div")
    document.body.append(host)
    const root = dom.createRoot(host)

    const renderHero = () =>
      root.render(
        <todayTraffic.DailyTrafficConfig value={{ enabled: true, turnstileEnabled: false }}>
          <mod.Hero
            nodes={nodes}
            scope={nodes}
            region={null}
            onRegion={() => {}}
            summary
            globe={false}
            cost={false}
            rates={{ cny: { CNY: 1, USD: 7 }, date: "", live: false }}
            primary="CNY"
          />
        </todayTraffic.DailyTrafficConfig>,
      )

    await act(async () => {
      renderHero()
      await Promise.resolve()
      await Promise.resolve()
    })

    let dailyStat = [...host.querySelectorAll("dt")].find((dt) => dt.textContent === "当日流量")?.parentElement
    let dds = [...(dailyStat?.querySelectorAll("dd") ?? [])]
    expect(dds[1]?.textContent).toBe("已汇总 1/2 台")
    expect(dds[1]?.className).toContain("text-xs")

    // Second node fails (HTTP 503)
    await act(async () => {
      resolveSecond?.({ status: 503, error: "Service Unavailable" })
      await Promise.resolve()
      await Promise.resolve()
    })

    dailyStat = [...host.querySelectorAll("dt")].find((dt) => dt.textContent === "当日流量")?.parentElement
    dds = [...(dailyStat?.querySelectorAll("dd") ?? [])]
    expect(dds[1]?.textContent).toBe("部分合计 114 MB · 1 台暂不可用")
    expect(dds[1]?.className).toContain("text-xs")

    // Full recovery
    todayTraffic.resetTodayTrafficStoreForTest()
    failSecond = false
    await act(async () => {
      root.unmount()
    })
    const root2 = dom.createRoot(host)
    await act(async () => {
      root2.render(
        <todayTraffic.DailyTrafficConfig value={{ enabled: true, turnstileEnabled: false }}>
          <mod.Hero
            nodes={nodes}
            scope={nodes}
            region={null}
            onRegion={() => {}}
            summary
            globe={false}
            cost={false}
            rates={{ cny: { CNY: 1, USD: 7 }, date: "", live: false }}
            primary="CNY"
          />
        </todayTraffic.DailyTrafficConfig>,
      )
      await Promise.resolve()
      await Promise.resolve()
    })
    dailyStat = [...host.querySelectorAll("dt")].find((dt) => dt.textContent === "当日流量")?.parentElement
    dds = [...(dailyStat?.querySelectorAll("dd") ?? [])]
    expect(dds[1]?.textContent).toBe("合计 350 MB")
    expect(dds[1]?.className).toContain("text-lg/tight")
    expect(dds[1]?.className).toContain("text-speed-max")
    act(() => root2.unmount())

    host.remove()
  })
})
