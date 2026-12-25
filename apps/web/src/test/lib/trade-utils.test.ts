import { describe, expect, it, vi } from "vitest";
import type { Trade } from "@pipntick/shared";
import {
  balanceBefore,
  computeCumulativePnl,
  computeCharts,
  computeDashboardStats,
  computeDirectionRows,
  computeInstrumentRows,
  computeMonthCalendar,
  computePeriodStats,
  detectSession,
  filterByPeriod,
  formatDuration,
  formatLevels,
  inDateFilter,
  isClosed,
  mistakeCost,
  periodLabel,
  periodOffsetFor,
  periodRange,
  pnlOf,
  sizeUnitSuffix,
  toDatetimeLocal,
  toJournalRow,
  weekdayPnl,
  calendarWeeks,
  weekTotal,
  planAdherence,
} from "../../lib/trade-utils";

describe("plan adherence (Plan Followed card)", () => {
  it("counts only answered trades and reports the unanswered ones", () => {
    const trades = [
      makeTrade({ followedPlan: true }),
      makeTrade({ followedPlan: true }),
      makeTrade({ followedPlan: true }),
      makeTrade({ followedPlan: false }),
      makeTrade({ followedPlan: null }),
    ];
    expect(planAdherence(trades)).toEqual({ followed: 3, answered: 4, unanswered: 1 });
    const ps = computePeriodStats(trades, "monthly");
    expect([ps.planFollowed, ps.planFollowedSub, ps.planFollowedPct]).toEqual(["75%", "3 of 4 trades · 1 unanswered", 75]);
  });

  it("shows a dash when no trade in the period is answered", () => {
    const ps = computePeriodStats([makeTrade({ followedPlan: null })], "monthly");
    expect([ps.planFollowed, ps.planFollowedSub, ps.planFollowedPct]).toEqual(["—", "no answers yet · 1 unanswered", null]);
    expect(computePeriodStats([], "monthly").planFollowedSub).toBe("no answers yet");
  });

  it("carries the answer onto the Journal row", () => {
    expect(toJournalRow(makeTrade({ followedPlan: false })).followedPlan).toBe(false);
    expect(toJournalRow(makeTrade()).followedPlan).toBeNull();
  });
});

describe("calendar weeks", () => {
  it("lays the month out in Sunday-to-Saturday rows of 7, padded with null", () => {
    // December 2026: the 1st is a Tuesday (weekday 2), 31 days.
    const weeks = calendarWeeks(2, 31);
    expect(weeks).toHaveLength(5);
    expect(weeks[0]).toEqual([null, null, 1, 2, 3, 4, 5]);
    expect(weeks[4]).toEqual([27, 28, 29, 30, 31, null, null]);
    expect(weeks.every((w) => w.length === 7)).toBe(true);
  });

  it("totals a week's trades and P&L, or null when it has none", () => {
    const calendar = { 1: { trades: 2, pnl: 100 }, 3: { trades: 1, pnl: -30 }, 9: { trades: 1, pnl: 5 } };
    const [first, second] = calendarWeeks(2, 31);
    expect(weekTotal(first, calendar)).toEqual({ trades: 3, pnl: 70 });
    expect(weekTotal(second, calendar)).toEqual({ trades: 1, pnl: 5 });
    expect(weekTotal([null, null, null, null, null, null, null], calendar)).toBeNull();
    // Days the calendar hides (e.g. before the account started) are left out.
    expect(weekTotal(first, calendar, (d) => d !== 1)).toEqual({ trades: 1, pnl: -30 });
  });
});

describe("weekdayPnl / best & worst day", () => {
  // 2026-10-05 is a Monday, 10-06 Tuesday, 10-07 Wednesday (broker wall-clock dates).
  const t = (date: string, pnl: string) => makeTrade({ entryTime: `${date}T10:00:00.000Z`, exitTime: `${date}T11:00:00.000Z`, pnl });

  it("sums P&L per entry weekday, best first", () => {
    const rows = weekdayPnl([t("2026-10-05", "100"), t("2026-10-06", "-80"), t("2026-10-12", "50"), t("2026-10-07", "-20")]);
    expect(rows.map((r) => [r.name, r.pnl, r.trades])).toEqual([
      ["Monday", 150, 2],
      ["Wednesday", -20, 1],
      ["Tuesday", -80, 1],
    ]);
  });

  it("feeds the Best Day / Worst Day cards", () => {
    const ps = computePeriodStats([t("2026-10-05", "100"), t("2026-10-06", "-80")], "monthly");
    expect([ps.bestDay, ps.bestDaySub, ps.bestDayPos]).toEqual(["Monday", "+$100.00 · 1 trade", true]);
    expect([ps.worstDay, ps.worstDaySub, ps.worstDayPos]).toEqual(["Tuesday", "-$80.00 · 1 trade", false]);
  });

  it("needs two weekdays for a worst day, and shows dashes with no trades", () => {
    const one = computePeriodStats([t("2026-10-05", "-40"), t("2026-10-12", "-10")], "monthly");
    expect([one.bestDay, one.bestDayPos, one.worstDay, one.worstDaySub]).toEqual(["Monday", false, "—", "needs trades on 2+ weekdays"]);
    const none = computePeriodStats([], "monthly");
    expect([none.bestDay, none.worstDay]).toEqual(["—", "—"]);
  });
});

describe("sizeUnitSuffix", () => {
  it("is null when the trade fits the account's class (the column header names the unit)", () => {
    expect(sizeUnitSuffix("MES", 5, "futures")).toBeNull();
    expect(sizeUnitSuffix("EUR/USD", 0.5, "forex")).toBeNull();
  });

  it("names a legacy trade's own unit when it doesn't fit", () => {
    expect(sizeUnitSuffix("EUR/USD", 0.5, "futures")).toBe("lots");
    expect(sizeUnitSuffix("XAU/USD", 1, "futures")).toBe("lot");
    expect(sizeUnitSuffix("MES", 2, "forex")).toBe("contracts");
  });
});
import { brokerWallClockToUtc } from "../../lib/time-format";

// Minimal builder — only the fields each test cares about need overriding.
function makeTrade(overrides: Partial<Trade> = {}): Trade {
  return {
    id: "trade-1",
    accountId: "acct-1",
    symbol: "EUR/USD",
    direction: "long",
    status: "closed",
    entryPrice: "1.1000",
    exitPrice: "1.1050",
    lotSize: "1",
    pnl: "50.00",
    pnlManual: false,
    isMistake: false,
    stopLoss: null,
    takeProfits: [],
    swap: null,
    commission: null,
    entryTime: "2026-03-15T10:00:00.000Z",
    exitTime: "2026-03-15T12:00:00.000Z",
    session: "London",
    source: "manual",
    screenshotUrl: null,
    preTradeUrl: null,
    postTradeUrl: null,
    followedPlan: null,
    notes: "",
    createdAt: "2026-03-15T10:00:00.000Z",
    updatedAt: "2026-03-15T10:00:00.000Z",
    ...overrides,
  };
}

describe("periodRange", () => {
  it("returns Sun-Sat for the week containing `from`", () => {
    // 2026-03-18 is a Wednesday.
    const { start, end } = periodRange("weekly", 0, new Date(2026, 2, 18));
    expect(start).toEqual(new Date(2026, 2, 15)); // Sunday
    expect(end).toEqual(new Date(2026, 2, 22)); // next Sunday (exclusive)
  });

  it("returns the 1st through the next month's 1st for monthly", () => {
    const { start, end } = periodRange("monthly", 0, new Date(2026, 2, 18));
    expect(start).toEqual(new Date(2026, 2, 1));
    expect(end).toEqual(new Date(2026, 3, 1));
  });

  it("returns Jan 1 - next Jan 1 for yearly", () => {
    const { start, end } = periodRange("yearly", 0, new Date(2026, 2, 18));
    expect(start).toEqual(new Date(2026, 0, 1));
    expect(end).toEqual(new Date(2027, 0, 1));
  });

  it("offset pages backward in whole periods", () => {
    const { start, end } = periodRange("monthly", 2, new Date(2026, 2, 18));
    expect(start).toEqual(new Date(2026, 0, 1)); // Jan
    expect(end).toEqual(new Date(2026, 1, 1)); // Feb
  });
});

describe("periodOffsetFor", () => {
  it("is 0 when the date falls in the same month as `from`", () => {
    expect(periodOffsetFor("monthly", new Date(2026, 2, 5), new Date(2026, 2, 20))).toBe(0);
  });

  it("counts whole months back for monthly", () => {
    expect(periodOffsetFor("monthly", new Date(2025, 11, 5), new Date(2026, 2, 20))).toBe(3);
  });

  it("counts whole years back for yearly", () => {
    expect(periodOffsetFor("yearly", new Date(2023, 5, 1), new Date(2026, 2, 20))).toBe(3);
  });

  it("never returns negative (a future date clamps to 0)", () => {
    expect(periodOffsetFor("monthly", new Date(2027, 0, 1), new Date(2026, 2, 20))).toBe(0);
  });
});

describe("periodLabel", () => {
  it("formats a monthly label as 'Month Year'", () => {
    expect(periodLabel("monthly", 0, new Date(2026, 2, 18))).toBe("March 2026");
  });

  it("formats a yearly label as just the year", () => {
    expect(periodLabel("yearly", 0, new Date(2026, 2, 18))).toBe("2026");
  });

  it("formats a weekly label spanning two months within the same year", () => {
    // Week of 2026-03-18 (Wed) is Mar 15 - Mar 21.
    expect(periodLabel("weekly", 0, new Date(2026, 2, 18))).toBe("Mar 15 - Mar 21, 2026");
  });
});

describe("daily period", () => {
  const now = new Date(2026, 9, 2, 15, 0); // Fri Oct 2 2026, local

  it("covers one calendar day, paged by offset", () => {
    const { start, end } = periodRange("daily", 0, now);
    expect([start.getDate(), end.getDate()]).toEqual([2, 3]);
    expect(periodRange("daily", 2, now).start.getDate()).toBe(30); // Sep 30
    expect(periodLabel("daily", 0, now)).toBe("Fri, Oct 2, 2026");
    expect(periodOffsetFor("daily", new Date(2026, 8, 28), now)).toBe(4);
  });
});

describe("formatLevels", () => {
  it("shows whichever planned levels exist", () => {
    expect(formatLevels("4200.00000000", ["4230.00000000", "4245.5"])).toBe("SL 4200 · TP 4230 / 4245.5");
    expect(formatLevels(null, ["4230"])).toBe("TP 4230");
    expect(formatLevels("4200", [])).toBe("SL 4200");
    expect(formatLevels(null, undefined)).toBe("");
  });

  it("gives the Journal's SL / TP columns numeric levels", () => {
    const base = toJournalRow({
      id: "t", accountId: "a", symbol: "MGC", direction: "long", status: "closed", entryPrice: "4210", exitPrice: "4220",
      lotSize: "1", pnl: "100", pnlManual: false, isMistake: false, stopLoss: "4200.00000000", takeProfits: ["4230", "4245.5"],
      swap: null, commission: null, entryTime: "2026-10-01T10:00:00.000Z", exitTime: "2026-10-01T11:00:00.000Z",
      session: "London", source: "manual", screenshotUrl: null, notes: null, createdAt: "", updatedAt: "",
    } as Trade);
    expect([base.stopLoss, base.takeProfits]).toEqual([4200, [4230, 4245.5]]);
  });

  it("carries the screenshot links onto the Journal row", () => {
    const row = toJournalRow(makeTrade({ preTradeUrl: "https://www.tradingview.com/x/aaa/" }));
    expect([row.preTradeUrl, row.postTradeUrl]).toEqual(["https://www.tradingview.com/x/aaa/", null]);
  });
});

describe("inDateFilter (Journal)", () => {
  const now = new Date(2026, 9, 2, 15, 0); // Fri Oct 2 2026

  it("passes everything for all time", () => {
    expect(inDateFilter("2020-01-01", { kind: "all" }, now)).toBe(true);
  });

  it("matches calendar day / week (Sun–Sat) / month periods", () => {
    expect(inDateFilter("2026-10-02", { kind: "period", period: "daily", offset: 0 }, now)).toBe(true);
    expect(inDateFilter("2026-10-01", { kind: "period", period: "daily", offset: 0 }, now)).toBe(false);
    expect(inDateFilter("2026-10-01", { kind: "period", period: "daily", offset: 1 }, now)).toBe(true);
    // Week of Sun Sep 27 – Sat Oct 3.
    expect(inDateFilter("2026-09-27", { kind: "period", period: "weekly", offset: 0 }, now)).toBe(true);
    expect(inDateFilter("2026-09-26", { kind: "period", period: "weekly", offset: 0 }, now)).toBe(false);
    expect(inDateFilter("2026-09-25", { kind: "period", period: "monthly", offset: 1 }, now)).toBe(true);
    expect(inDateFilter("2026-10-02", { kind: "period", period: "monthly", offset: 1 }, now)).toBe(false);
  });

  it("matches an inclusive custom range, open-ended or reversed", () => {
    const range = { kind: "custom" as const, from: "2026-09-22", to: "2026-09-25" };
    expect(["2026-09-21", "2026-09-22", "2026-09-25", "2026-09-26"].map((d) => inDateFilter(d, range, now))).toEqual([false, true, true, false]);
    expect(inDateFilter("2026-12-31", { kind: "custom", from: "2026-09-22", to: "" }, now)).toBe(true);
    expect(inDateFilter("2026-09-23", { kind: "custom", from: "2026-09-25", to: "2026-09-22" }, now)).toBe(true);
  });
});

describe("filterByPeriod", () => {
  it("keeps only trades whose entryTime falls within the period", () => {
    const trades = [
      makeTrade({ id: "in", entryTime: new Date().toISOString() }),
      makeTrade({ id: "out", entryTime: "2000-01-01T00:00:00.000Z" }),
    ];
    const result = filterByPeriod(trades, "yearly", 0);
    expect(result.map((t) => t.id)).toEqual(["in"]);
  });

  it("includes a trade entered at UTC midnight on the 1st in that UTC month, even behind UTC", () => {
    const originalTZ = process.env.TZ;
    process.env.TZ = "America/New_York"; // UTC-4/-5
    vi.useFakeTimers();
    // Pinned mid-month so "now" isn't itself near a month boundary — this test is only about the
    // trade's own UTC wall-clock day, not about how "this month" is defined for the viewer.
    vi.setSystemTime(new Date("2026-08-15T12:00:00.000Z"));
    try {
      const trade = makeTrade({ entryTime: "2026-08-01T00:00:00.000Z", pnl: "10.00" });
      const result = filterByPeriod([trade], "monthly", 0);
      expect(result).toHaveLength(1);
    } finally {
      vi.useRealTimers();
      process.env.TZ = originalTZ;
    }
  });
});

describe("isClosed", () => {
  it("is true only for closed status with a non-null pnl", () => {
    expect(isClosed(makeTrade({ status: "closed", pnl: "10.00" }))).toBe(true);
    expect(isClosed(makeTrade({ status: "open", pnl: null }))).toBe(false);
    expect(isClosed(makeTrade({ status: "closed", pnl: null }))).toBe(false);
  });
});

describe("pnlOf", () => {
  it("parses the numeric string", () => {
    expect(pnlOf(makeTrade({ pnl: "-12.34" }))).toBeCloseTo(-12.34);
  });

  it("treats a null pnl as 0", () => {
    expect(pnlOf(makeTrade({ pnl: null }))).toBe(0);
  });
});

describe("formatDuration", () => {
  it("formats hours and zero-padded minutes", () => {
    expect(formatDuration("2026-03-15T10:00:00.000Z", "2026-03-15T12:05:00.000Z")).toBe("2h 05m");
  });

  it("returns an em dash when there's no exit time", () => {
    expect(formatDuration("2026-03-15T10:00:00.000Z", null)).toBe("—");
  });

  it("returns an em dash when exit is not after entry", () => {
    expect(formatDuration("2026-03-15T10:00:00.000Z", "2026-03-15T09:00:00.000Z")).toBe("—");
  });
});

describe("toJournalRow", () => {
  it("combines swap + commission into fees when either is present", () => {
    const row = toJournalRow(makeTrade({ swap: "-1.50", commission: "-2.00" }));
    expect(row.fees).toBeCloseTo(-3.5);
  });

  it("treats a missing swap as 0 when only commission is present", () => {
    const row = toJournalRow(makeTrade({ swap: null, commission: "-2.00" }));
    expect(row.fees).toBeCloseTo(-2);
  });

  it("leaves fees null when neither swap nor commission was recorded", () => {
    const row = toJournalRow(makeTrade({ swap: null, commission: null }));
    expect(row.fees).toBeNull();
  });

  it("falls back session to an em dash when unset", () => {
    const row = toJournalRow(makeTrade({ session: null }));
    expect(row.session).toBe("—");
  });
});

describe("mistakes and reward:risk", () => {
  it("counts only losing mistakes toward the cost", () => {
    const trades = [
      makeTrade({ id: "m-loss1", pnl: "-120.00", isMistake: true }),
      makeTrade({ id: "m-loss2", pnl: "-80.00", isMistake: true }),
      makeTrade({ id: "m-win", pnl: "300.00", isMistake: true }),
      makeTrade({ id: "clean-loss", pnl: "-50.00" }),
    ];
    expect(mistakeCost(trades)).toEqual({ cost: -200, mistakes: 3, lost: 2 });
    const stats = computePeriodStats(trades, "monthly", 0);
    expect(stats.mistakeCost).toBe("-$200.00");
    expect(stats.mistakeCostZero).toBe(false);
    expect(stats.mistakeSub).toBe("3 mistakes · 2 lost");
  });

  it("handles a single winning mistake and no mistakes", () => {
    const one = computePeriodStats([makeTrade({ pnl: "40.00", isMistake: true })], "monthly", 0);
    expect(one.mistakeCost).toBe("$0.00");
    expect(one.mistakeCostZero).toBe(true);
    expect(one.mistakeSub).toBe("1 mistake · 0 lost");
    expect(computePeriodStats([makeTrade({ pnl: "-10.00" })], "monthly", 0).mistakeSub).toBe("no mistakes");
  });

  it("reports average reward:risk as avg win ÷ avg loss", () => {
    const trades = [
      makeTrade({ id: "w1", pnl: "300.00" }),
      makeTrade({ id: "w2", pnl: "193.50" }), // avg win 246.75
      makeTrade({ id: "l1", pnl: "-119.80" }), // avg loss 119.80
    ];
    expect(computePeriodStats(trades, "monthly", 0).rr).toBe("2.06");
  });

  it("shows no reward:risk without both wins and losses", () => {
    expect(computePeriodStats([makeTrade({ pnl: "50.00" })], "monthly", 0).rr).toBe("—");
    expect(computePeriodStats([makeTrade({ pnl: "-50.00" })], "monthly", 0).rr).toBe("—");
  });

  it("carries the mistake flag onto journal rows", () => {
    expect(toJournalRow(makeTrade({ isMistake: true })).isMistake).toBe(true);
    // An older API response without the field reads as not-a-mistake.
    const legacy = { ...makeTrade(), isMistake: undefined } as unknown as Trade;
    expect(toJournalRow(legacy).isMistake).toBe(false);
  });
});

describe("computePeriodStats", () => {
  it("returns zeroed placeholders for an empty trade list", () => {
    const stats = computePeriodStats([], "monthly", 0);
    expect(stats.pnl).toBe("+$0.00");
    expect(stats.winRate).toBe("0%");
    expect(stats.profitFactor).toBe("—"); // no losses -> division-by-zero guard
    expect(stats.avgWin).toBe("$0.00");
    expect(stats.avgLoss).toBe("$0.00");
    expect(stats.trades).toBe("0");
    expect(stats.avgDuration).toBe("—");
  });

  it("computes win rate, profit factor, and averages over a mixed set", () => {
    const trades = [
      makeTrade({ id: "w1", pnl: "100.00" }),
      makeTrade({ id: "w2", pnl: "50.00" }),
      makeTrade({ id: "l1", pnl: "-50.00" }),
    ];
    const stats = computePeriodStats(trades, "monthly", 0);
    expect(stats.pnl).toBe("+$100.00");
    expect(stats.pnlPos).toBe(true);
    expect(stats.winRate).toBe("67%"); // 2/3 rounded
    expect(stats.winRateSub).toBe("2 wins / 1 losses");
    expect(stats.profitFactor).toBe("3.00"); // 150 gross profit / 50 gross loss
    expect(stats.avgWin).toBe("+$75.00");
    expect(stats.avgLoss).toBe("-$50.00");
    expect(stats.trades).toBe("3");
  });

  it("guards profit factor against division by zero when there are no losses", () => {
    const trades = [makeTrade({ pnl: "10.00" })];
    expect(computePeriodStats(trades, "monthly", 0).profitFactor).toBe("—");
  });
});

describe("computeInstrumentRows", () => {
  it("groups by symbol and computes per-symbol win rate", () => {
    const trades = [
      makeTrade({ symbol: "EUR/USD", pnl: "10.00" }),
      makeTrade({ symbol: "EUR/USD", pnl: "-5.00" }),
      makeTrade({ symbol: "GBP/USD", pnl: "20.00" }),
    ];
    const rows = computeInstrumentRows(trades);
    const eurusd = rows.find((r) => r.symbol === "EUR/USD")!;
    expect(eurusd.trades).toBe(2);
    expect(eurusd.pnl).toBeCloseTo(5);
    expect(eurusd.winRate).toBe(50);

    const gbpusd = rows.find((r) => r.symbol === "GBP/USD")!;
    expect(gbpusd.trades).toBe(1);
    expect(gbpusd.winRate).toBe(100);
  });
});

describe("computeDirectionRows", () => {
  it("always includes both long and short, even with zero trades", () => {
    const rows = computeDirectionRows([makeTrade({ direction: "long", pnl: "10.00" })]);
    expect(rows).toHaveLength(2);
    const short = rows.find((r) => r.direction === "Short")!;
    expect(short.trades).toBe(0);
    expect(short.winRate).toBe(0);
    expect(short.avgPnl).toBe(0);
  });
});

describe("computeDashboardStats", () => {
  it("counts trades in the current calendar month", () => {
    const now = new Date();
    const thisMonth = new Date(now.getFullYear(), now.getMonth(), 5).toISOString();
    const trades = [
      makeTrade({ id: "a", entryTime: thisMonth, pnl: "10.00" }),
      makeTrade({ id: "b", entryTime: "2000-01-01T00:00:00.000Z", pnl: "-5.00" }),
    ];
    const stats = computeDashboardStats(trades);
    expect(stats.totalPnl).toBeCloseTo(5);
    expect(stats.winRate).toBe(50);
    expect(stats.totalTrades).toBe(2);
    expect(stats.tradesThisMonth).toBe(1);
  });
});

describe("computeMonthCalendar", () => {
  it("buckets trades by day-of-month and skips trades without a pnl", () => {
    const trades = [
      makeTrade({ entryTime: "2026-03-05T10:00:00.000Z", pnl: "10.00" }),
      makeTrade({ entryTime: "2026-03-05T14:00:00.000Z", pnl: "5.00" }),
      makeTrade({ entryTime: "2026-03-06T10:00:00.000Z", pnl: null }), // open, excluded
      makeTrade({ entryTime: "2026-04-05T10:00:00.000Z", pnl: "99.00" }), // wrong month, excluded
    ];
    const calendar = computeMonthCalendar(trades, 2026, 2); // March = month index 2
    expect(calendar[5]).toEqual({ trades: 2, pnl: 15 });
    expect(calendar[6]).toBeUndefined();
  });

  // entryTime is entered and stored as literal UTC wall-clock digits (TradeForm appends "Z" to
  // whatever was typed, regardless of the trader's real timezone), not a timezone-aware instant.
  // A trade entered as midnight UTC on the 4th is 8pm on the 3rd in any timezone behind UTC, so
  // reading it with plain local Date getters used to silently shift it back a day for most of the
  // Americas. Runs under a real timezone offset (not just UTC, which is this machine's default and
  // wouldn't have caught the bug) to prove the fix actually corrects for it.
  it("buckets a trade by its UTC wall-clock day even in a timezone behind UTC", () => {
    const originalTZ = process.env.TZ;
    process.env.TZ = "America/New_York"; // UTC-4/-5
    try {
      const trade = makeTrade({ entryTime: "2026-08-04T00:00:00.000Z", pnl: "15.00" });
      const calendar = computeMonthCalendar([trade], 2026, 7); // August = month index 7
      expect(calendar[4]).toEqual({ trades: 1, pnl: 15 });
      expect(calendar[3]).toBeUndefined();
    } finally {
      process.env.TZ = originalTZ;
    }
  });
});

describe("computeCumulativePnl", () => {
  it("plots one point per trade from $0, in entry order", () => {
    const trades = [
      makeTrade({ id: "b", symbol: "MCL", entryTime: "2026-09-25T10:00:00.000Z", pnl: "-50.00" }),
      makeTrade({ id: "a", symbol: "MGC", entryTime: "2026-09-22T10:00:00.000Z", pnl: "100.00" }),
      makeTrade({ id: "c", symbol: "MES", entryTime: "2026-09-28T10:00:00.000Z", pnl: "30.00" }),
    ];
    const { points, net } = computeCumulativePnl(trades);
    expect(points.map((p) => [p.index, p.symbol, p.cumulative])).toEqual([
      [0, null, 0],
      [1, "MGC", 100],
      [2, "MCL", 50],
      [3, "MES", 80],
    ]);
    expect(points[1].label).toBe("9/22");
    expect(net).toBe(80);
  });

  it("measures the largest run-up and drawdown on the running P&L", () => {
    // 0 → -200 → +300 → +100 → -150 → -50
    const pnls = ["-200", "500", "-200", "-250", "100"];
    const trades = pnls.map((pnl, i) => makeTrade({ id: `t${i}`, entryTime: `2026-09-0${i + 1}T10:00:00.000Z`, pnl }));
    const { maxRunUp, maxDrawdown } = computeCumulativePnl(trades);
    expect(maxRunUp).toBe(500); // -200 → +300
    expect(maxDrawdown).toBe(450); // +300 → -150
  });

  it("is just the starting point with no trades", () => {
    expect(computeCumulativePnl([])).toEqual({ points: [{ index: 0, label: "Start", symbol: null, pnl: 0, cumulative: 0 }], net: 0, maxRunUp: 0, maxDrawdown: 0 });
  });
});

describe("balanceBefore", () => {
  it("adds trades before the period to the starting balance", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 9, 2, 12, 0));
    const trades = [
      makeTrade({ id: "sep", entryTime: "2026-09-20T10:00:00.000Z", pnl: "250.00" }),
      makeTrade({ id: "oct", entryTime: "2026-10-01T10:00:00.000Z", pnl: "-40.00" }),
    ];
    expect(balanceBefore(trades, "monthly", 0, 50_000)).toBe(50_250); // October view starts after September's trade
    vi.useRealTimers();
  });
});

describe("computeCharts", () => {
  it("carries prior pnl into the baseline and leaves future buckets null", () => {
    const now = new Date();
    const thisMonthStart = new Date(now.getFullYear(), now.getMonth(), 1);
    const priorTrade = makeTrade({
      id: "prior",
      entryTime: new Date(thisMonthStart.getTime() - 86400000).toISOString(), // last day of prior month
      pnl: "100.00",
    });
    const { growthData } = computeCharts([priorTrade], "monthly", 1000, 0);

    // Baseline should include the prior trade's pnl even though it's outside this period.
    const firstRealValue = growthData.find((p) => p.value !== null)!;
    expect(firstRealValue.value).toBeGreaterThanOrEqual(1100);

    // Any bucket dated after "today" within the current month should be null.
    const daysInMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
    if (now.getDate() < daysInMonth) {
      expect(growthData[growthData.length - 1].value).toBeNull();
    }
  });

  it("produces one bucket per day for a monthly view and one per month for a yearly view", () => {
    const { growthData: monthly } = computeCharts([], "monthly", 0, 1);
    const { growthData: yearly } = computeCharts([], "yearly", 0, 1);
    expect(yearly).toHaveLength(12);
    expect(monthly.length).toBeGreaterThanOrEqual(28);
    expect(monthly.length).toBeLessThanOrEqual(31);
  });
});

describe("toDatetimeLocal", () => {
  it("trims an ISO string to the datetime-local shape", () => {
    expect(toDatetimeLocal("2026-09-02T15:21:00.000Z")).toBe("2026-09-02T15:21");
    expect(toDatetimeLocal("2026-09-02T15:21:00")).toBe("2026-09-02T15:21");
  });

  it("returns an empty string for nullish input", () => {
    expect(toDatetimeLocal(null)).toBe("");
    expect(toDatetimeLocal(undefined)).toBe("");
    expect(toDatetimeLocal("")).toBe("");
  });
});

describe("detectSession", () => {
  it("maps UTC hours to the forex session", () => {
    expect(detectSession("")).toBe("");
    expect(detectSession("03:00")).toBe("Tokyo");
    expect(detectSession("09:30")).toBe("London");
    expect(detectSession("14:00")).toBe("London / New York");
    expect(detectSession("18:00")).toBe("New York");
    expect(detectSession("23:00")).toBe("Sydney");
  });

  it("must be fed the UTC time, not the raw broker wall-clock", () => {
    // 09:00 on a UTC+2 broker clock is 07:00 UTC — still Tokyo, not London
    const utc = brokerWallClockToUtc("2026-09-02T09:00", 120).toISOString().slice(11, 16);
    expect(utc).toBe("07:00");
    expect(detectSession(utc)).toBe("Tokyo");
    expect(detectSession("09:00")).toBe("London"); // what reading the raw digits would wrongly give
  });
});
