import { boolean, jsonb, numeric, pgEnum, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { tradingAccounts } from "./accounts";

export const tradeDirectionEnum = pgEnum("trade_direction", ["long", "short"]);
export const tradeStatusEnum = pgEnum("trade_status", ["open", "closed"]);
export const tradeSourceEnum = pgEnum("trade_source", ["manual", "screenshot", "mt4"]);

export const trades = pgTable("trades", {
  id: uuid("id").primaryKey().defaultRandom(),
  accountId: uuid("account_id")
    .notNull()
    .references(() => tradingAccounts.id, { onDelete: "cascade" }),
  symbol: text("symbol").notNull(),
  direction: tradeDirectionEnum("direction").notNull(),
  status: tradeStatusEnum("status").notNull().default("closed"),
  entryPrice: numeric("entry_price", { precision: 18, scale: 8 }).notNull(),
  exitPrice: numeric("exit_price", { precision: 18, scale: 8 }),
  lotSize: numeric("lot_size", { precision: 18, scale: 8 }).notNull(),
  pnl: numeric("pnl", { precision: 18, scale: 2 }),
  pnlManual: boolean("pnl_manual").notNull().default(false),
  // Flagged by the trader as a mistake; `notes` then holds what the mistake was. Feeds the
  // Performance page's "Cost of Mistakes" (losing mistake trades only — see mistakeCost in
  // apps/web/src/lib/trade-utils.ts).
  isMistake: boolean("is_mistake").notNull().default(false),
  // "Did you follow your plan?" — required in the trade form. Null = not answered (trades saved
  // before the question existed); those are left out of the Performance "Plan Followed" stat.
  followedPlan: boolean("followed_plan"),
  // Signed broker adjustments (negative = a cost, matching how brokers display them), folded
  // into pnl at write time — see computePnl in apps/api/src/routes/trades.ts.
  swap: numeric("swap", { precision: 18, scale: 2 }),
  commission: numeric("commission", { precision: 18, scale: 2 }),
  entryTime: timestamp("entry_time").notNull(),
  exitTime: timestamp("exit_time"),
  session: text("session"),
  source: tradeSourceEnum("source").notNull().default("manual"),
  screenshotUrl: text("screenshot_url"),
  notes: text("notes"),
  // Optional planned levels, both independent: a stop-loss price and up to 5 take-profit targets
  // (strings, like the other numeric prices; stored sorted nearest-to-entry first). Reference
  // levels for review only — P&L still comes from the single exit price.
  stopLoss: numeric("stop_loss", { precision: 18, scale: 8 }),
  takeProfits: jsonb("take_profits").$type<string[]>().notNull().default([]),
  // Optional chart screenshots before and after the trade, as TradingView snapshot links
  // (https://www.tradingview.com/x/<id>/), stored normalized — see parseTradingViewSnapshot in
  // @pipntick/shared. Only the link is stored, not the image.
  preTradeUrl: text("pre_trade_url"),
  postTradeUrl: text("post_trade_url"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});
