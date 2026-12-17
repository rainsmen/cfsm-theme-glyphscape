// @vitest-environment jsdom
import { act } from "react"
import { createRoot } from "react-dom/client"
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest"
import { TipLayer } from "@/components/Tip"

describe("page hints", () => {
  beforeAll(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  })
  afterEach(() => vi.useRealTimers())

  const mount = () => {
    vi.useFakeTimers()
    const host = document.createElement("div")
    document.body.append(host)
    const root = createRoot(host)
    act(() => root.render(<TipLayer />))
    const hinted = (tip: string, label?: string) => {
      const el = document.createElement("span")
      el.dataset.tip = tip
      if (label) el.setAttribute("aria-label", label)
      document.body.append(el)
      return el
    }
    const hover = (el: HTMLElement) => {
      el.dispatchEvent(new Event("pointerover", { bubbles: true }))
      vi.advanceTimersByTime(400)
    }
    const box = () => document.getElementById("page-tip")!
    return { hinted, hover, box, done: () => act(() => root.unmount()) }
  }

  it("ties the hint to the element as its description", () => {
    const { hinted, hover, box, done } = mount()
    const el = hinted("2027-01-09 (北京时间)")
    hover(el)
    expect(box().hidden).toBe(false)
    expect(box().textContent).toBe("2027-01-09 (北京时间)")
    expect(el.getAttribute("aria-describedby")).toBe("page-tip")
    window.dispatchEvent(new Event("pointerdown"))
    expect(box().hidden).toBe(true)
    expect(el.hasAttribute("aria-describedby")).toBe(false)
    done()
  })

  it("does not describe an element with the label it already has, so it is not read twice", () => {
    const { hinted, hover, box, done } = mount()
    const el = hinted("29 天后重置 · 2027-01-09 (北京时间)", "29 天后重置 · 2027-01-09 (北京时间)")
    el.setAttribute("aria-describedby", "own-note")
    hover(el)
    expect(box().hidden).toBe(false)
    expect(el.getAttribute("aria-describedby")).toBe("own-note")
    window.dispatchEvent(new Event("pointerdown"))
    // Its own description stays once the hint goes.
    expect(el.getAttribute("aria-describedby")).toBe("own-note")
    done()
  })
})
