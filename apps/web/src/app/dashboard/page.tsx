"use client";

import { useMemo, useState } from "react";
import type { Trade } from "@pipntick/shared";
import { useTrades } from "../../lib/hooks";
import { useSelectedAccount } from "../../lib/account-context";
import { calendarWeeks, computeDashboardStats, computeMonthCalendar, isClosed, utcWallClock, weekTotal } from "../../lib/trade-utils";
import { ApiError } from "../../lib/api";
import { useTheme } from "../../lib/theme-context";
import EmptyAccountsState from "./EmptyAccountsState";
import Toast from "./Toast";
import { TradeForm } from "./_components/TradeForm";
import DayTradesModal from "./_components/DayTradesModal";
import { useLockBodyScroll } from "../../lib/use-lock-body-scroll";

function fmtPnl(pnl: number) {
  const str = `$${Math.abs(pnl).toFixed(2)}`;
  return pnl >= 0 ? `+${str}` : `-${str}`;
}

// ── Calendar ───────────────────────────────────────────────────────────────────

function MonthlyCalendar({
  calendar,
  offset,
  onOffsetChange,
  accountCreatedAt,
  onDayClick,
}: {
  calendar: Record<number, { trades: number; pnl: number }>;
  offset: number;
  onOffsetChange: (updater: (o: number) => number) => void;
  accountCreatedAt: string;
  /** Only called for days that actually have trades — empty days aren't clickable. */
  onDayClick: (year: number, month: number, day: number) => void;
}) {
  const { theme } = useTheme();
  const now = new Date();

  const viewed      = new Date(now.getFullYear(), now.getMonth() + offset, 1);
  const year        = viewed.getFullYear();
  const month       = viewed.getMonth();
  const monthName   = viewed.toLocaleString("default", { month: "long" });
  const firstDay    = viewed.getDay();
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const isCurrentMonth = offset === 0;
  const today       = isCurrentMonth ? now.getDate() : -1;

  // accountCreatedAt is stored as a UTC-midnight instant for a calendar day (see AccountSettingsModal),
  // so its calendar day must be read with UTC getters — local getters would shift it a day in
  // timezones behind UTC, since e.g. "2026-06-23T00:00:00Z" is still "2026-06-22" in local time there.
  const created      = new Date(accountCreatedAt);
  const createdYear  = created.getUTCFullYear();
  const createdMonth = created.getUTCMonth();
  const createdDay   = created.getUTCDate();
  const canGoPrev    = year > createdYear || (year === createdYear && month > createdMonth);

  // One row per week; an 8th column shows that week's total (its days inside this month).
  const weeks = calendarWeeks(firstDay, daysInMonth);
  const isBeforeCreationDay = (day: number) =>
    year < createdYear || (year === createdYear && (month < createdMonth || (month === createdMonth && day < createdDay)));
  const overlay = theme === "light" ? "0,0,0" : "255,255,255";

  return (
    <div className="rounded-xl p-3" style={{ backgroundColor: "var(--color-bg-surface)", border: "1px solid var(--color-border)" }}>
      {/* Header */}
      <div className="flex items-center justify-between mb-2">
        <div className="flex items-center gap-2">
          <button
            onClick={() => canGoPrev && onOffsetChange((o) => o - 1)}
            disabled={!canGoPrev}
            className="p-0.5 rounded hover:opacity-70 cursor-pointer disabled:cursor-not-allowed disabled:hover:opacity-100"
            style={{ color: canGoPrev ? "var(--color-text-secondary)" : "var(--color-text-disabled)" }}
          >
            <svg width="14" height="14" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M15 19l-7-7 7-7" />
            </svg>
          </button>
          <h2 className="text-xs font-semibold" style={{ color: "var(--color-text-primary)" }}>{monthName} {year}</h2>
          <button onClick={() => onOffsetChange((o) => o + 1)} className="p-0.5 rounded hover:opacity-70 cursor-pointer" style={{ color: "var(--color-text-secondary)" }}>
            <svg width="14" height="14" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
            </svg>
          </button>
        </div>
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-1">
            <span className="w-2 h-2 rounded-sm" style={{ backgroundColor: "var(--color-green-primary)" }} />
            <span className="text-[10px]" style={{ color: "var(--color-text-muted)" }}>Profit</span>
          </div>
          <div className="flex items-center gap-1">
            <span className="w-2 h-2 rounded-sm" style={{ backgroundColor: "var(--color-danger)" }} />
            <span className="text-[10px]" style={{ color: "var(--color-text-muted)" }}>Loss</span>
          </div>
        </div>
      </div>

      {/* Day headers */}
      <div className="grid grid-cols-8 gap-1 mb-1">
        {["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Week"].map((d) => (
          <div key={d} className="text-center text-[10px] font-medium pb-1" style={{ color: d === "Week" ? "var(--color-text-secondary)" : "var(--color-text-muted)" }}>{d}</div>
        ))}
      </div>

      {/* Cells: 7 days per row, then the week's total */}
      <div className="grid grid-cols-8 gap-1">
        {weeks.flatMap((week, w) => [
          ...week.map((day, i) => {
          if (!day) return <div key={`b-${w}-${i}`} />;

          const isBeforeCreation = isBeforeCreationDay(day);
          const data    = !isBeforeCreation ? calendar[day] : undefined;
          const isWin   = data && data.pnl > 0;
          const isLoss  = data && data.pnl < 0;
          const isToday = day === today;

          // Neutral/disabled cells were a low-opacity WHITE overlay — invisible by design against
          // a dark background, but that means literally invisible against light mode's light
          // background instead of faint. Flip the overlay color (not just opacity) per theme so
          // it stays a visible tint either way (see `overlay` above).
          const bg      = isWin  ? "rgba(123,193,59,0.18)" : isLoss ? "rgba(239,68,68,0.18)" : `rgba(${overlay},0.05)`;
          const border   = isWin  ? "1px solid rgba(123,193,59,0.55)" : isLoss ? "1px solid rgba(239,68,68,0.55)" : `1px solid rgba(${overlay},0.1)`;
          const pnlColor = isWin  ? "var(--color-green-neon)" : isLoss ? "var(--color-danger)" : "var(--color-text-muted)";

          const clickable = !!data;

          return (
            <button
              key={day}
              type="button"
              disabled={!clickable}
              onClick={() => clickable && onDayClick(year, month, day)}
              className={`flex flex-col px-1 pt-1 pb-1 rounded-md transition-opacity aspect-square text-left ${isBeforeCreation ? "cursor-not-allowed" : clickable ? "cursor-pointer hover:opacity-80" : "cursor-default"}`}
              style={{
                backgroundColor: isBeforeCreation ? `rgba(${overlay},0.03)` : bg,
                border: isBeforeCreation ? `1px solid rgba(${overlay},0.06)` : border,
                opacity: isBeforeCreation ? 0.4 : 1,
                outline: isToday ? "1.5px solid #00d4ff" : "none",
                boxShadow: isToday ? "0 0 8px rgba(0,212,255,0.4), inset 0 0 8px rgba(0,212,255,0.05)" : undefined,
                outlineOffset: "1px",
              }}
            >
              <span className="text-[11px] sm:text-sm font-bold leading-none" style={{ color: "var(--color-text-disabled)" }}>{day}</span>
              {data && (
                <>
                  <span className="text-[11px] sm:text-sm font-bold mt-auto leading-none truncate" style={{ color: pnlColor }}>{fmtPnl(data.pnl)}</span>
                  <span className="text-[9px] sm:text-[11px] font-semibold leading-none mt-1 truncate" style={{ color: "var(--color-text-primary)" }}>{data.trades} {data.trades === 1 ? "trade" : "trades"}</span>
                </>
              )}
            </button>
          );
          }),
          <WeekTotalCell key={`week-${w}`} total={weekTotal(week, calendar, (d) => !isBeforeCreationDay(d))} overlay={overlay} />,
        ])}
      </div>
    </div>
  );
}

/** The calendar's 8th column: one week's net P&L and trade count, or a dash with no trades. */
function WeekTotalCell({ total, overlay }: { total: { trades: number; pnl: number } | null; overlay: string }) {
  const isWin = !!total && total.pnl > 0;
  const isLoss = !!total && total.pnl < 0;
  return (
    <div
      className="flex flex-col justify-center items-center gap-1 px-1 rounded-md text-center"
      style={{
        // A slightly firmer neutral panel than the day cells, so the column reads as a summary.
        backgroundColor: `rgba(${overlay},0.07)`,
        border: `1px dashed rgba(${overlay},0.16)`,
      }}
    >
      {total ? (
        <>
          <span
            className="text-[11px] sm:text-sm font-bold leading-none truncate max-w-full"
            style={{ color: isWin ? "var(--color-green-neon)" : isLoss ? "var(--color-danger)" : "var(--color-text-muted)" }}
          >
            {fmtPnl(total.pnl)}
          </span>
          <span className="text-[9px] sm:text-[11px] font-semibold leading-none truncate max-w-full" style={{ color: "var(--color-text-secondary)" }}>
            {total.trades} {total.trades === 1 ? "trade" : "trades"}
          </span>
        </>
      ) : (
        <span className="text-[11px]" style={{ color: "var(--color-text-disabled)" }}>—</span>
      )}
    </div>
  );
}

// ── Trade Entry Panel ──────────────────────────────────────────────────────────

// Dashboard's Add Trade panel: just the shared TradeForm. (The screenshot-OCR tab was removed
// from the UI; the API's /api/screenshot route and useParseTradeScreenshot remain for later.)
function TradeEntryPanel({ onClose, onSaved }: { onClose: () => void; onSaved: (message: string) => void }) {
  return (
    <div className="flex flex-col h-full rounded-xl overflow-hidden" style={{ backgroundColor: "var(--color-bg-surface)", border: "1px solid var(--color-border)" }}>
      {/* Header */}
      <div className="shrink-0 px-3 py-3 flex items-center justify-between" style={{ borderBottom: "1px solid var(--color-border)" }}>
        <h2 className="text-sm font-bold" style={{ color: "var(--color-text-primary)" }}>Add Trade</h2>
        <button onClick={onClose} className="hover:opacity-60 transition-opacity" style={{ color: "var(--color-text-muted)" }}>
          <svg width="16" height="16" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
          </svg>
        </button>
      </div>

      {/* Content */}
      <div className="flex-1 overflow-y-auto p-3">
        <TradeForm onSaved={onSaved} onDone={onClose} />
      </div>
    </div>
  );
}

// Wraps TradeEntryPanel as a modal — same fade+scale transition shape as every other modal in
// the app (AddAccountModal etc.). Used at every breakpoint; there's no inline desktop variant.
function AddTradeModal({ onClose, onSaved }: { onClose: () => void; onSaved: (message: string) => void }) {
  const [visible, setVisible] = useState(false);
  useState(() => { requestAnimationFrame(() => setVisible(true)); });
  useLockBodyScroll();

  function handleClose() {
    setVisible(false);
    setTimeout(onClose, 300);
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{
        backgroundColor: visible ? "rgba(0,0,0,0.7)" : "rgba(0,0,0,0)",
        backdropFilter: visible ? "blur(4px)" : "blur(0px)",
        transition: "background-color 0.3s ease, backdrop-filter 0.3s ease",
      }}
      // Deliberately no click-outside-to-close here: this form holds a lot of manually entered
      // data, so an accidental backdrop click shouldn't discard it. Close is via the × button only.
    >
      <div
        className="w-full max-w-md"
        style={{
          height: "80vh",
          opacity: visible ? 1 : 0,
          transform: visible ? "translateY(0) scale(1)" : "translateY(16px) scale(0.97)",
          transition: "opacity 0.3s ease, transform 0.3s ease",
        }}
      >
        <TradeEntryPanel onClose={handleClose} onSaved={onSaved} />
      </div>
    </div>
  );
}

// ── Dashboard Page ─────────────────────────────────────────────────────────────

export default function DashboardPage() {
  const { data: trades, isLoading, isError, error } = useTrades();
  const { accounts, selectedAccount, readOnly } = useSelectedAccount();
  const startingBalance = selectedAccount ? Number(selectedAccount.startingBalance) : 0;

  const [calendarOffset, setCalendarOffset] = useState(0);
  const [showAddTrade, setShowAddTrade] = useState(false);
  const [selectedDay, setSelectedDay] = useState<{ year: number; month: number; day: number } | null>(null);
  // Owned here rather than inside AddTradeModal/TradeEntryPanel: the modal closes itself the
  // moment a trade is saved now, so a toast living inside it would unmount along with it before
  // its own 3s auto-dismiss timer ever finished — same "lift state to survive the modal" pattern
  // Journal already uses.
  const [toast, setToast] = useState<string | null>(null);

  const closed = useMemo(() => (trades ?? []).filter(isClosed), [trades]);
  const dashboardStats = useMemo(() => computeDashboardStats(closed), [closed]);
  const portfolioValue = startingBalance + dashboardStats.totalPnl;

  const now = new Date();
  const viewed = new Date(now.getFullYear(), now.getMonth() + calendarOffset, 1);
  const calendar = useMemo(
    () => computeMonthCalendar(trades ?? [], viewed.getFullYear(), viewed.getMonth()),
    [trades, viewed],
  );

  // Same bucketing rule as computeMonthCalendar (UTC wall-clock day, closed trades only) so this
  // list always matches the count shown on the calendar tile that opened it.
  const selectedDayTrades = useMemo<Trade[]>(() => {
    if (!selectedDay) return [];
    return (trades ?? []).filter((t) => {
      if (t.pnl === null) return false;
      const d = utcWallClock(t.entryTime);
      return d.getFullYear() === selectedDay.year && d.getMonth() === selectedDay.month && d.getDate() === selectedDay.day;
    });
  }, [trades, selectedDay]);

  const stats = [
    { label: "Total Portfolio", value: `$${portfolioValue.toFixed(2)}`, sub: "starting balance + all-time P&L", positive: dashboardStats.totalPnl >= 0 },
    { label: "Total P&L",       value: `${dashboardStats.totalPnl >= 0 ? "+" : ""}$${Math.abs(dashboardStats.totalPnl).toFixed(2)}`, sub: "all time", positive: dashboardStats.totalPnl >= 0 },
    { label: "Win Rate",        value: `${dashboardStats.winRate}%`, sub: `${closed.length} closed trades`, positive: dashboardStats.winRate >= 50 },
    { label: "Total Trades",    value: String(dashboardStats.totalTrades), sub: `${dashboardStats.tradesThisMonth} this month`, positive: null as boolean | null },
  ];

  if (isLoading) {
    return <div className="h-full flex items-center justify-center text-xs" style={{ color: "var(--color-text-muted)" }}>Loading dashboard...</div>;
  }
  if (isError) {
    return (
      <div className="h-full flex items-center justify-center text-xs" style={{ color: "var(--color-danger)" }}>
        {error instanceof ApiError ? error.message : "Failed to load dashboard data."}
      </div>
    );
  }
  if (accounts.length === 0) {
    return <EmptyAccountsState />;
  }

  return (
    <div className="h-full flex flex-col gap-3 p-4 overflow-y-auto">
      {/* Header. QuoteBar floats top-right at lg+ (dashboard/layout.tsx) and owns that corner, so
          Add Trade can't sit flush against the page's right edge there — instead it's inline
          right after the title at lg+, and only moves to the row's right side (opposite the
          title+date block) below lg, where QuoteBar doesn't float and there's no collision. */}
      <div className="shrink-0">
        <div className="flex items-center justify-between gap-3 lg:justify-start">
          <div className="flex items-center gap-3">
            <h1 className="text-base font-bold" style={{ color: "var(--color-text-primary)" }}>Dashboard</h1>
            {!readOnly && <button
              type="button"
              onClick={() => setShowAddTrade(true)}
              className="neon-btn hidden lg:flex shrink-0 items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg text-[11px] font-semibold"
            >
              <svg width="11" height="11" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M12 4v16m8-8H4" />
              </svg>
              Add Trade
            </button>}
          </div>
          {/* Hidden for archived accounts, which are read-only. */}
          {!readOnly && (
            <button
              type="button"
              onClick={() => setShowAddTrade(true)}
              className="neon-btn lg:hidden shrink-0 flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-lg text-xs font-semibold"
            >
              <svg width="12" height="12" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M12 4v16m8-8H4" />
              </svg>
              Add Trade
            </button>
          )}
        </div>
        <p className="text-xs mt-0.5" style={{ color: "var(--color-text-muted)" }}>
          {new Date().toLocaleDateString("en-US", { weekday: "long", year: "numeric", month: "long", day: "numeric" })}
        </p>
      </div>

      {/* Stats */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 shrink-0">
        {stats.map((s) => (
          <div key={s.label} className="rounded-xl px-4 py-3" style={{ backgroundColor: "var(--color-bg-surface)", border: "1px solid var(--color-border)" }}>
            <p className="text-[10px] font-medium mb-1" style={{ color: "var(--color-text-muted)" }}>{s.label}</p>
            <p className="text-lg font-bold leading-tight" style={{ color: s.positive === true ? "var(--color-green-primary)" : s.positive === false ? "var(--color-danger)" : "var(--color-text-primary)" }}>
              {s.value}
            </p>
            <p className="text-[10px] mt-0.5" style={{ color: "var(--color-text-muted)" }}>{s.sub}</p>
          </div>
        ))}
      </div>

      {/* Calendar — Add Trade (header, above) now opens as a modal at every breakpoint, rather
          than eating half this row as a permanently inline panel. 960px fits 8 columns (7 days +
          the Week total) with day cells slightly larger than the old 7-column, 800px board. */}
      <div className="w-full lg:max-w-[960px] shrink-0">
        <MonthlyCalendar
          calendar={calendar}
          offset={calendarOffset}
          onOffsetChange={setCalendarOffset}
          accountCreatedAt={selectedAccount?.createdAt ?? new Date(0).toISOString()}
          onDayClick={(year, month, day) => setSelectedDay({ year, month, day })}
        />
      </div>

      <Toast message={toast} onDismiss={() => setToast(null)} />
      {showAddTrade && <AddTradeModal onClose={() => setShowAddTrade(false)} onSaved={setToast} />}
      {selectedDay && (
        <DayTradesModal
          trades={selectedDayTrades}
          year={selectedDay.year}
          month={selectedDay.month}
          day={selectedDay.day}
          onClose={() => setSelectedDay(null)}
        />
      )}

    </div>
  );
}
