// @vitest-environment jsdom
import { act } from "react"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import type { Server } from "@/types/cfsm"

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

describe("NodeTable traffic column", () => {
  let mod: typeof import("@/components/NodeTable")
  let adapter: typeof import("@/lib/cfsmAdapter")
  let dom: typeof import("react-dom/client")

  beforeAll(async () => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
    vi.useFakeTimers({ toFake: ["Date"] })
    vi.setSystemTime(new Date("2026-12-11T12:00:00Z"))
    ;[mod, adapter, dom] = await Promise.all([
      import("@/components/NodeTable"),
      import("@/lib/cfsmAdapter"),
      import("react-dom/client"),
    ])
  })
  afterAll(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  const draw = (servers: Server[]) => {
    const host = document.createElement("div")
    document.body.append(host)
    const root = dom.createRoot(host)
    act(() =>
      root.render(
        <mod.NodeTable
          nodes={servers.map((s) => adapter.serverToNode(s))}
          price={false}
          ping={false}
          rates={{ cny: { CNY: 1, USD: 7 }, date: "", live: false }}
          primary="CNY"
          onOpen={() => {}}
        />,
      ),
    )
    const rows = [...host.querySelectorAll("[data-node]")]
    return { host, rows, done: () => act(() => root.unmount()) }
  }

  it("shows traffic and the reset day where the admin allows it", () => {
    const { host, rows, done } = draw([raw("a")])
    expect(host.textContent).toContain("本期流量")
    expect(rows[0].querySelector('[data-cell="traffic"]')?.textContent).toContain("29 天后重置")
    expect(rows[0].querySelector('[data-cell="traffic"] [data-tip]')?.getAttribute("data-tip")).toBe("2027-01-09 (北京时间)")
    expect(host.querySelector("[title]")).toBeNull()
    done()
  })

  it("drops the column when no site shows traffic", () => {
    const { host, rows, done } = draw([raw("a", hidden), raw("b", hidden)])
    expect(host.textContent).not.toContain("本期流量")
    expect(host.textContent).not.toContain("重置")
    expect(rows.every((row) => !row.querySelector('[data-cell="traffic"]'))).toBe(true)
    done()
  })

  it("leaves a blank in the column for a site that hides traffic beside one that shows it", () => {
    const { rows, done } = draw([raw("a"), raw("b", hidden)])
    expect(rows[0].querySelector('[data-cell="traffic"]')?.textContent).toContain("29 天后重置")
    expect(rows[1].querySelector('[data-cell="traffic"]')?.textContent).toBe("—")
    done()
  })
})
