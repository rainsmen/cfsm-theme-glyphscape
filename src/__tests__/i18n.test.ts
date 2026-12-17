import { afterEach, describe, expect, it } from "vitest"

import { buildNodeProbeLines, pingBlockHeight } from "@/components/CardPing"
import { serverToNode } from "@/lib/cfsmAdapter"
import type { Server } from "@/types/cfsm"
import { browserLang, resolveLang, setLang, t } from "@/lib/i18n"
import { carrierName, shortRouteLabel } from "@/lib/routeType"
import en from "@/locales/en"
import zhTW from "@/locales/zh-TW"
import { scan } from "./i18nScan"

describe("i18n", () => {
  afterEach(() => setLang("zh"))

  const { keys, leftovers } = scan()

  it("leaves no Chinese UI text outside t() / tk()", () => {
    expect(leftovers).toEqual([])
  })

  it.each([
    ["en", en],
    ["zh-TW", zhTW],
  ] as const)("%s translates every key in use, and no key that is not", (_name, table) => {
    expect(keys.filter((k) => !(k in table))).toEqual([])
    expect(Object.keys(table).filter((k) => !keys.includes(k))).toEqual([])
    // Placeholders survive translation (a plural form may drop `{n}` only from neither side).
    for (const key of keys) {
      const want = [...key.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort()
      for (const form of table[key].split("||")) {
        expect([...new Set([...form.matchAll(/\{(\w+)\}/g)].map((m) => m[1]))].sort(), `${key} → ${form}`).toEqual([...new Set(want)])
      }
    }
  })

  it("follows the admin panel: visitor preference, then site default, then browser", () => {
    expect(resolveLang("zh-TW", "en", ["en-US"])).toBe("zh-TW")
    expect(resolveLang(null, "zh", ["en-US"])).toBe("zh")
    expect(resolveLang(null, "auto", ["zh-HK", "en"])).toBe("zh-TW")
    expect(resolveLang(null, "auto", ["zh-CN"])).toBe("zh")
    expect(resolveLang("bogus", undefined, ["de-DE"])).toBe("en")
    // Admin languages without a table here show English.
    expect(resolveLang("ja", "zh", [])).toBe("en")
    expect(browserLang(["zh-Hant-TW"])).toBe("zh-TW")
    expect(browserLang(["fr-CA"])).toBe("en")
  })

  it("shows the admin panel's seeded carrier names as CT / CU / CM outside Simplified Chinese", () => {
    expect(carrierName("ct", "电信")).toBe("电信")
    expect(carrierName("ct", "電信")).toBe("电信")
    for (const lang of ["en", "zh-TW"] as const) {
      setLang(lang)
      expect([carrierName("ct", "电信"), carrierName("cu", "聯通"), carrierName("cm", "")]).toEqual(["CT", "CU", "CM"])
      // A name the operator typed is theirs.
      expect(carrierName("ct", "CN2 电信")).toBe("CN2 电信")
    }
    // A probe filter typed with the seeded names keeps matching under CT / CU / CM.
    setLang("en")
    const node = serverToNode(
      { id: "a", ping_ct: 30, ping_cu: 40, ping_cm: 50, ping_bd: false, loss_ct: 0, loss_cu: 0, loss_cm: 0, loss_bd: false } as unknown as Server,
      { custom_ct_name: "电信", custom_cu_name: "联通", custom_cm_name: "移动" },
    )
    expect(buildNodeProbeLines(node, "移动,电信").map((l) => l.name)).toEqual(["CM", "CT"])
  })

  it("fills placeholders and picks plural forms", () => {
    expect(t("{n} 天", { n: 3 })).toBe("3 天")
    setLang("en")
    expect(t("{n} 天", { n: 1 })).toBe("1 day")
    expect(t("{n} 天", { n: 4 })).toBe("4 days")
    expect(t("内存")).toBe("Memory")
    expect(t("not a key")).toBe("not a key")
    setLang("zh-TW")
    expect(t("内存")).toBe("記憶體")
  })
})

describe("compact latency cells", () => {
  it("shortens routes for the 2 × 2 grid", () => {
    expect(shortRouteLabel("CN2 GIA")).toBe("GIA")
    expect(shortRouteLabel("CN2 GT")).toBe("GT")
    expect(shortRouteLabel("AS4837")).toBe("4837")
    expect(shortRouteLabel("CMIN2")).toBe("CMIN2")
    expect(shortRouteLabel("CN2")).toBe("CN2")
  })

  it("sizes the no-latency fill to the latency block it stands beside", () => {
    // Values, 2 × 2, four carriers: two 18 px rows and a 6 px gap.
    expect(pingBlockHeight("compact", "grid", 4)).toBe(42)
    expect(pingBlockHeight("compact", "rows", 4)).toBe(90)
    expect(pingBlockHeight("blocks", "grid", 4)).toBe(144)
    // A lone carrier never goes to the grid.
    expect(pingBlockHeight("blocks", "grid", 1)).toBe(pingBlockHeight("blocks", "rows", 1))
  })
})
