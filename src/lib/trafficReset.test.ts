import { expect, test } from "vitest"
import { nextTrafficReset } from "./format"

test("traffic reset follows the Beijing (UTC+8) monthly calendar", () => {
  const at = (day: number, date: string) => nextTrafficReset(day, new Date(date))
  expect(at(9, "2026-12-11T11:21:00Z")).toEqual({ date: "2027-01-09", days: 29 })
  expect(at(23, "2026-12-11T11:21:00Z")).toEqual({ date: "2026-12-23", days: 12 })
  expect(at(31, "2027-02-01T00:00:00Z")).toEqual({ date: "2027-02-28", days: 27 })
  expect(at(31, "2028-02-01T00:00:00Z")).toEqual({ date: "2028-02-29", days: 28 })
  // Exactly 00:00 Beijing Time on the 9th (16:00 UTC on the 8th) rolls over to next month.
  expect(at(9, "2026-12-08T16:00:00Z")).toEqual({ date: "2027-01-09", days: 31 })
  // Just before 00:00 Beijing Time on the 9th (15:59 UTC on the 8th) resets in 1 day.
  expect(at(9, "2026-12-08T15:59:00Z")).toEqual({ date: "2026-12-09", days: 1 })
  expect(at(0, "2026-12-11T00:00:00Z")).toBeNull()
  expect(at(32, "2026-12-11T00:00:00Z")).toBeNull()
})
