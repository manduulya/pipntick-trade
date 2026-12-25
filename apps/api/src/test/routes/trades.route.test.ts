import { beforeEach, describe, expect, it, vi } from "vitest";

// A minimal fake of drizzle's chainable query builder. Every chain method returns the same
// chain object so call order doesn't matter, and the chain resolves via `.then`/`.returning()`
// to whatever result the test configured — this lets route handlers run unmodified against a
// mocked `db` without a real Postgres connection.
const { mockDb, setSelectResult, setInsertResult, setUpdateResult, getLastInsertValues, getLastUpdateSet } =
  vi.hoisted(() => {
    function makeChain(getResult: () => unknown, onCapture?: (args: unknown) => void) {
      const chain: Record<string, unknown> = {};
      for (const method of ["from", "where", "orderBy", "innerJoin", "limit"]) {
        chain[method] = () => chain;
      }
      chain.values = (args: unknown) => {
        onCapture?.(args);
        return chain;
      };
      chain.set = (args: unknown) => {
        onCapture?.(args);
        return chain;
      };
      chain.returning = () => Promise.resolve(getResult());
      chain.then = (onFulfilled: (v: unknown) => unknown, onRejected?: (e: unknown) => unknown) =>
        Promise.resolve(getResult()).then(onFulfilled, onRejected);
      chain.catch = (onRejected: (e: unknown) => unknown) => Promise.resolve(getResult()).catch(onRejected);
      return chain;
    }

    let selectResult: unknown[] = [];
    let insertResult: unknown[] = [];
    let updateResult: unknown[] = [];
    let lastInsertValues: unknown;
    let lastUpdateSet: unknown;

    const mockDb = {
      select: () => makeChain(() => selectResult),
      insert: () =>
        makeChain(
          () => insertResult,
          (v) => (lastInsertValues = v),
        ),
      update: () =>
        makeChain(
          () => updateResult,
          (v) => (lastUpdateSet = v),
        ),
      delete: () => makeChain(() => undefined),
    };

    return {
      mockDb,
      setSelectResult: (r: unknown[]) => (selectResult = r),
      setInsertResult: (r: unknown[]) => (insertResult = r),
      setUpdateResult: (r: unknown[]) => (updateResult = r),
      getLastInsertValues: () => lastInsertValues,
      getLastUpdateSet: () => lastUpdateSet,
    };
  });

vi.mock("@pipntick/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@pipntick/db")>();
  return { ...actual, db: mockDb };
});
vi.mock("../../lib/auth", () => ({ getUserId: vi.fn() }));
vi.mock("../../lib/ensure-account", () => ({ getDefaultAccount: vi.fn(), ensureUser: vi.fn() }));

import Fastify from "fastify";
import { getUserId } from "../../lib/auth";
import { getDefaultAccount } from "../../lib/ensure-account";
import { tradeRoutes } from "../../routes/trades";

async function buildApp() {
  const app = Fastify();
  await app.register(tradeRoutes);
  await app.ready();
  return app;
}

const FAKE_ACCOUNT = {
  id: "acct-1",
  userId: "user-1",
  name: "Default",
  broker: null,
  currency: "USD",
  startingBalance: "0",
  isDefault: true,
  createdAt: new Date(),
  updatedAt: new Date(),
};

beforeEach(() => {
  vi.clearAllMocks();
  setSelectResult([]);
  setInsertResult([]);
  setUpdateResult([]);
  vi.mocked(getUserId).mockReturnValue("user-1");
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  vi.mocked(getDefaultAccount).mockResolvedValue(FAKE_ACCOUNT as any);
});

describe("GET /api/trades", () => {
  it("returns 401 when there is no authenticated user", async () => {
    vi.mocked(getUserId).mockReturnValue(null);
    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: "/api/trades" });
    expect(res.statusCode).toBe(401);
  });

  it("returns 404 when the caller has no resolvable account", async () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    vi.mocked(getDefaultAccount).mockResolvedValue(null as any);
    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: "/api/trades" });
    expect(res.statusCode).toBe(404);
  });

  it("returns the trades for the caller's default account", async () => {
    setSelectResult([{ id: "t1", symbol: "EUR/USD" }]);
    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: "/api/trades" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual([{ id: "t1", symbol: "EUR/USD" }]);
  });
});

describe("POST /api/trades", () => {
  it("returns 401 without an authenticated user", async () => {
    vi.mocked(getUserId).mockReturnValue(null);
    const app = await buildApp();
    const res = await app.inject({ method: "POST", url: "/api/trades", payload: {} });
    expect(res.statusCode).toBe(401);
  });

  it("returns 400 when required fields are missing", async () => {
    const app = await buildApp();
    const res = await app.inject({ method: "POST", url: "/api/trades", payload: { symbol: "EUR/USD" } });
    expect(res.statusCode).toBe(400);
  });

  it("returns 400 when exitTime is earlier than entryTime", async () => {
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/trades",
      payload: {
        symbol: "EUR/USD",
        direction: "long",
        entryPrice: 1.1,
        exitPrice: 1.105,
        lotSize: 1,
        entryTime: "2026-03-15T22:00:00.000Z", followedPlan: true,
        exitTime: "2026-03-15T02:00:00.000Z",
      },
    });
    expect(res.statusCode).toBe(400);
  });

  it("returns 400 when entryTime is in the future", async () => {
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/trades",
      payload: {
        symbol: "EUR/USD",
        direction: "long",
        entryPrice: 1.1,
        lotSize: 1,
        entryTime: new Date(Date.now() + 86_400_000).toISOString(),
      },
    });
    expect(res.statusCode).toBe(400);
  });

  it("returns 404 when the requested accountId isn't owned by the caller", async () => {
    setSelectResult([]); // account ownership lookup finds nothing
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/trades",
      payload: {
        accountId: "someone-elses-account",
        symbol: "EUR/USD",
        direction: "long",
        entryPrice: 1.1,
        lotSize: 1,
        entryTime: "2026-03-15T10:00:00.000Z", followedPlan: true,
      },
    });
    expect(res.statusCode).toBe(404);
  });

  it("computes and persists pnl + closed status for a trade with an exit price", async () => {
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/trades",
      payload: {
        symbol: "EUR/USD",
        direction: "long",
        entryPrice: 1.1,
        exitPrice: 1.105,
        lotSize: 1,
        entryTime: "2026-03-15T10:00:00.000Z", followedPlan: true,
      },
    });
    expect(res.statusCode).toBe(201);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const inserted = getLastInsertValues() as any;
    expect(inserted.status).toBe("closed");
    expect(Number(inserted.pnl)).toBeCloseTo(500);
    expect(inserted.pnlManual).toBe(false);
  });

  it("creates an open trade with a null pnl when no exit price is given", async () => {
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/trades",
      payload: {
        symbol: "EUR/USD",
        direction: "long",
        entryPrice: 1.1,
        lotSize: 1,
        entryTime: "2026-03-15T10:00:00.000Z", followedPlan: true,
      },
    });
    expect(res.statusCode).toBe(201);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const inserted = getLastInsertValues() as any;
    expect(inserted.status).toBe("open");
    expect(inserted.pnl).toBeNull();
  });

  it("respects a manual pnl override instead of computing one", async () => {
    const app = await buildApp();
    await app.inject({
      method: "POST",
      url: "/api/trades",
      payload: {
        symbol: "EUR/USD",
        direction: "long",
        entryPrice: 1.1,
        exitPrice: 1.105,
        lotSize: 1,
        entryTime: "2026-03-15T10:00:00.000Z", followedPlan: true,
        pnl: 999,
      },
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const inserted = getLastInsertValues() as any;
    expect(Number(inserted.pnl)).toBe(999);
    expect(inserted.pnlManual).toBe(true);
  });

  it("stores the mistake flag, defaulting to false", async () => {
    const app = await buildApp();
    const base = { symbol: "EUR/USD", direction: "long", entryPrice: 1.1, exitPrice: 1.09, lotSize: 1, entryTime: "2026-03-15T10:00:00.000Z", followedPlan: true };
    await app.inject({ method: "POST", url: "/api/trades", payload: base });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect((getLastInsertValues() as any).isMistake).toBe(false);
    await app.inject({ method: "POST", url: "/api/trades", payload: { ...base, isMistake: true, notes: "Chased the entry" } });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect((getLastInsertValues() as any).isMistake).toBe(true);
  });

  it("stores an optional stop and sorted, de-duplicated targets", async () => {
    const app = await buildApp();
    const base = { symbol: "MGC", direction: "long", entryPrice: 4210, exitPrice: 4204, lotSize: 2, entryTime: "2026-10-02T09:55:00.000Z", followedPlan: true };
    await app.inject({ method: "POST", url: "/api/trades", payload: base });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect(getLastInsertValues() as any).toMatchObject({ stopLoss: null, takeProfits: [] });
    await app.inject({ method: "POST", url: "/api/trades", payload: { ...base, stopLoss: 4200, takeProfits: [4245, 4230, 4230] } });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect(getLastInsertValues() as any).toMatchObject({ stopLoss: "4200", takeProfits: ["4230", "4245"] });
  });

  it("rejects a non-positive stop and more than 5 targets", async () => {
    const app = await buildApp();
    const base = { symbol: "MGC", direction: "long", entryPrice: 4210, lotSize: 2, entryTime: "2026-10-02T09:55:00.000Z", followedPlan: true };
    expect((await app.inject({ method: "POST", url: "/api/trades", payload: { ...base, stopLoss: -1 } })).statusCode).toBe(400);
    expect((await app.inject({ method: "POST", url: "/api/trades", payload: { ...base, takeProfits: [1, 2, 3, 4, 5, 6] } })).statusCode).toBe(400);
    expect((await app.inject({ method: "POST", url: "/api/trades", payload: { ...base, takeProfits: ["4230"] } })).statusCode).toBe(400);
  });

  it("rejects a non-boolean isMistake", async () => {
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/trades",
      payload: { symbol: "EUR/USD", direction: "long", entryPrice: 1.1, lotSize: 1, entryTime: "2026-03-15T10:00:00.000Z", followedPlan: true, isMistake: "yes" },
    });
    expect(res.statusCode).toBe(400);
  });
});

describe("PATCH /api/trades/:id", () => {
  it("returns 401 without an authenticated user", async () => {
    vi.mocked(getUserId).mockReturnValue(null);
    const app = await buildApp();
    const res = await app.inject({ method: "PATCH", url: "/api/trades/t1", payload: {} });
    expect(res.statusCode).toBe(401);
  });

  it("returns 404 when the trade isn't found or not owned by the caller", async () => {
    setSelectResult([]);
    const app = await buildApp();
    const res = await app.inject({ method: "PATCH", url: "/api/trades/missing-id", payload: { exitPrice: 1.2 } });
    expect(res.statusCode).toBe(404);
  });

  it("recomputes pnl from the merged existing + patched fields", async () => {
    setSelectResult([
      {
        trade: {
          id: "t1",
          symbol: "EUR/USD",
          direction: "long",
          entryPrice: "1.1000",
          exitPrice: null,
          lotSize: "1",
          swap: null,
          commission: null,
          entryTime: new Date("2026-03-15T10:00:00.000Z"),
          exitTime: null,
          session: "London",
          notes: null,
          screenshotUrl: null,
        },
      },
    ]);
    const app = await buildApp();
    const res = await app.inject({
      method: "PATCH",
      url: "/api/trades/t1",
      payload: { exitPrice: 1.105 },
    });
    expect(res.statusCode).toBe(200);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const updated = getLastUpdateSet() as any;
    expect(updated.status).toBe("closed");
    expect(Number(updated.pnl)).toBeCloseTo(500);
  });

  it("clears swap/commission when the patch sends them as null", async () => {
    setSelectResult([
      {
        trade: {
          id: "t1",
          symbol: "EUR/USD",
          direction: "long",
          entryPrice: "1.1000",
          exitPrice: "1.1050",
          lotSize: "1",
          swap: "-2.00",
          commission: "-3.00",
          pnl: "495.00",
          pnlManual: false,
          entryTime: new Date("2026-03-15T10:00:00.000Z"),
          exitTime: new Date("2026-03-15T12:00:00.000Z"),
          session: "London",
          notes: null,
          screenshotUrl: null,
        },
      },
    ]);
    const app = await buildApp();
    const res = await app.inject({ method: "PATCH", url: "/api/trades/t1", payload: { swap: null, commission: null } });
    expect(res.statusCode).toBe(200);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const updated = getLastUpdateSet() as any;
    expect(updated.swap).toBeNull();
    expect(updated.commission).toBeNull();
    expect(Number(updated.pnl)).toBeCloseTo(500); // recomputed without the -2/-3 adjustments
  });

  it("keeps the stop/targets when omitted and clears them with null / []", async () => {
    setSelectResult([
      {
        trade: {
          id: "t1", symbol: "MGC", direction: "long", entryPrice: "4210", exitPrice: "4204", lotSize: "2",
          swap: null, commission: null, pnl: "-120.00", pnlManual: false, isMistake: false,
          stopLoss: "4200", takeProfits: ["4230", "4245"],
          entryTime: new Date("2026-10-02T09:55:00.000Z"), exitTime: null, session: "New York", notes: null, screenshotUrl: null,
        },
      },
    ]);
    const app = await buildApp();
    await app.inject({ method: "PATCH", url: "/api/trades/t1", payload: { notes: "x" } });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect(getLastUpdateSet() as any).toMatchObject({ stopLoss: "4200", takeProfits: ["4230", "4245"] });
    await app.inject({ method: "PATCH", url: "/api/trades/t1", payload: { stopLoss: null, takeProfits: [] } });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect(getLastUpdateSet() as any).toMatchObject({ stopLoss: null, takeProfits: [] });
  });

  it("keeps the mistake flag when omitted and changes it when sent", async () => {
    const stored = {
      trade: {
        id: "t1", symbol: "EUR/USD", direction: "long", entryPrice: "1.1000", exitPrice: "1.0900", lotSize: "1",
        swap: null, commission: null, pnl: "-1000.00", pnlManual: false, isMistake: true,
        entryTime: new Date("2026-03-15T10:00:00.000Z"), exitTime: null, session: "London", notes: "Oversized", screenshotUrl: null,
      },
    };
    setSelectResult([stored]);
    const app = await buildApp();
    await app.inject({ method: "PATCH", url: "/api/trades/t1", payload: { notes: "Oversized, no stop" } });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect((getLastUpdateSet() as any).isMistake).toBe(true);
    await app.inject({ method: "PATCH", url: "/api/trades/t1", payload: { isMistake: false } });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect((getLastUpdateSet() as any).isMistake).toBe(false);
  });

  it("keeps the stored swap when the patch omits it entirely", async () => {
    setSelectResult([
      {
        trade: {
          id: "t1",
          symbol: "EUR/USD",
          direction: "long",
          entryPrice: "1.1000",
          exitPrice: "1.1050",
          lotSize: "1",
          swap: "-2.00",
          commission: null,
          pnl: "498.00",
          pnlManual: false,
          entryTime: new Date("2026-03-15T10:00:00.000Z"),
          exitTime: new Date("2026-03-15T12:00:00.000Z"),
          session: "London",
          notes: null,
          screenshotUrl: null,
        },
      },
    ]);
    const app = await buildApp();
    const res = await app.inject({ method: "PATCH", url: "/api/trades/t1", payload: { notes: "reviewed" } });
    expect(res.statusCode).toBe(200);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const updated = getLastUpdateSet() as any;
    expect(updated.swap).toBe("-2");
    expect(updated.notes).toBe("reviewed");
  });

  it("drops a manual pnl override and recomputes when the patch sends pnl: null", async () => {
    setSelectResult([
      {
        trade: {
          id: "t1",
          symbol: "EUR/USD",
          direction: "long",
          entryPrice: "1.1000",
          exitPrice: "1.1050",
          lotSize: "1",
          swap: null,
          commission: null,
          pnl: "999.00",
          pnlManual: true,
          entryTime: new Date("2026-03-15T10:00:00.000Z"),
          exitTime: new Date("2026-03-15T12:00:00.000Z"),
          session: "London",
          notes: null,
          screenshotUrl: null,
        },
      },
    ]);
    const app = await buildApp();
    const res = await app.inject({ method: "PATCH", url: "/api/trades/t1", payload: { pnl: null } });
    expect(res.statusCode).toBe(200);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const updated = getLastUpdateSet() as any;
    expect(updated.pnlManual).toBe(false);
    expect(Number(updated.pnl)).toBeCloseTo(500);
  });

  it("returns 400 when a patched exitTime predates the existing entryTime", async () => {
    setSelectResult([
      {
        trade: {
          id: "t1",
          symbol: "EUR/USD",
          direction: "long",
          entryPrice: "1.1000",
          exitPrice: null,
          lotSize: "1",
          swap: null,
          commission: null,
          entryTime: new Date("2026-03-15T22:00:00.000Z"),
          exitTime: null,
          session: "London",
          notes: null,
          screenshotUrl: null,
        },
      },
    ]);
    const app = await buildApp();
    const res = await app.inject({
      method: "PATCH",
      url: "/api/trades/t1",
      payload: { exitPrice: 1.105, exitTime: "2026-03-15T02:00:00.000Z" },
    });
    expect(res.statusCode).toBe(400);
  });

  it("returns 400 when a patched entryTime is in the future", async () => {
    setSelectResult([
      {
        trade: {
          id: "t1",
          symbol: "EUR/USD",
          direction: "long",
          entryPrice: "1.1000",
          exitPrice: null,
          lotSize: "1",
          swap: null,
          commission: null,
          entryTime: new Date("2026-03-15T10:00:00.000Z"),
          exitTime: null,
          session: "London",
          notes: null,
          screenshotUrl: null,
        },
      },
    ]);
    const app = await buildApp();
    const res = await app.inject({
      method: "PATCH",
      url: "/api/trades/t1",
      payload: { entryTime: new Date(Date.now() + 86_400_000).toISOString() },
    });
    expect(res.statusCode).toBe(400);
  });
});

describe("account asset class", () => {
  const post = (symbol: string, extra: Record<string, unknown> = {}) => ({
    method: "POST" as const,
    url: "/api/trades",
    payload: { symbol, direction: "long", entryPrice: 10, exitPrice: 12, lotSize: 3, entryTime: "2026-01-01T10:00:00.000Z", followedPlan: true, ...extra },
  });
  const legacyTrade = {
    id: "t1", symbol: "EUR/USD", direction: "long", entryPrice: "1.1", exitPrice: null, lotSize: "1",
    swap: null, commission: null, entryTime: new Date("2026-03-15T10:00:00.000Z"), exitTime: null,
    session: "London", notes: null, screenshotUrl: null, takeProfits: [],
  };

  it("rejects a symbol outside the account's class", async () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    vi.mocked(getDefaultAccount).mockResolvedValue({ ...FAKE_ACCOUNT, status: "active", assetClass: "futures" } as any);
    const app = await buildApp();
    const res = await app.inject(post("EUR/USD"));
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toMatch(/futures/i);
  });

  it("sizes a colliding ticker by the account's class (ES as a stock = ×1)", async () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    vi.mocked(getDefaultAccount).mockResolvedValue({ ...FAKE_ACCOUNT, status: "active", assetClass: "stocks" } as any);
    setInsertResult([{ id: "t1" }]);
    const app = await buildApp();
    expect((await app.inject(post("ES"))).statusCode).toBe(201);
    expect(Number((getLastInsertValues() as { pnl: string }).pnl)).toBe(6); // (12-10) × 3 shares
  });

  it("requires the 'followed your plan' answer on create and stores it", async () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    vi.mocked(getDefaultAccount).mockResolvedValue({ ...FAKE_ACCOUNT, status: "active", assetClass: "futures" } as any);
    setInsertResult([{ id: "t1" }]);
    const app = await buildApp();
    const missing = await app.inject(post("MNQ", { followedPlan: undefined }));
    expect(missing.statusCode).toBe(400);
    expect(missing.json().error).toMatch(/followed your plan/i);
    expect((await app.inject(post("MNQ", { followedPlan: "yes" }))).statusCode).toBe(400);
    expect((await app.inject(post("MNQ", { followedPlan: false }))).statusCode).toBe(201);
    expect(getLastInsertValues()).toMatchObject({ followedPlan: false });
  });

  it("keeps the plan answer on PATCH unless sent", async () => {
    setSelectResult([{ trade: { ...legacyTrade, symbol: "MNQ", followedPlan: null }, accountStatus: "active", assetClass: "futures" }]);
    const app = await buildApp();
    await app.inject({ method: "PATCH", url: "/api/trades/t1", payload: { notes: "x" } });
    expect(getLastUpdateSet()).toMatchObject({ followedPlan: null });
    await app.inject({ method: "PATCH", url: "/api/trades/t1", payload: { followedPlan: true } });
    expect(getLastUpdateSet()).toMatchObject({ followedPlan: true });
    expect((await app.inject({ method: "PATCH", url: "/api/trades/t1", payload: { followedPlan: 1 } })).statusCode).toBe(400);
  });

  it("stores a positive commission as a cost and deducts it from P&L", async () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    vi.mocked(getDefaultAccount).mockResolvedValue({ ...FAKE_ACCOUNT, status: "active", assetClass: "futures" } as any);
    setInsertResult([{ id: "t1" }]);
    const app = await buildApp();
    const res = await app.inject(post("MNQ", { entryPrice: 29908, exitPrice: 29858.25, lotSize: 1, commission: 1.2 }));
    expect(res.statusCode).toBe(201);
    const values = getLastInsertValues() as { pnl: string; commission: string };
    expect(Number(values.commission)).toBe(-1.2);
    expect(Number(values.pnl)).toBeCloseTo(-100.7);
  });

  it("stores screenshot links normalized and rejects non-TradingView links", async () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    vi.mocked(getDefaultAccount).mockResolvedValue({ ...FAKE_ACCOUNT, status: "active", assetClass: "futures" } as any);
    setInsertResult([{ id: "t1" }]);
    const app = await buildApp();
    const ok = await app.inject(post("MNQ", { preTradeUrl: "tradingview.com/x/k1tz0owS", postTradeUrl: null }));
    expect(ok.statusCode).toBe(201);
    expect(getLastInsertValues()).toMatchObject({ preTradeUrl: "https://www.tradingview.com/x/k1tz0owS/", postTradeUrl: null });
    const bad = await app.inject(post("MNQ", { postTradeUrl: "https://imgur.com/abc" }));
    expect(bad.statusCode).toBe(400);
  });

  it("keeps screenshot links on PATCH unless sent, and clears them with null", async () => {
    const stored = { ...legacyTrade, symbol: "MNQ", preTradeUrl: "https://www.tradingview.com/x/aaa/", postTradeUrl: "https://www.tradingview.com/x/bbb/" };
    setSelectResult([{ trade: stored, accountStatus: "active", assetClass: "futures" }]);
    const app = await buildApp();
    await app.inject({ method: "PATCH", url: "/api/trades/t1", payload: { notes: "x" } });
    expect(getLastUpdateSet()).toMatchObject({ preTradeUrl: stored.preTradeUrl, postTradeUrl: stored.postTradeUrl });
    await app.inject({ method: "PATCH", url: "/api/trades/t1", payload: { postTradeUrl: null } });
    expect(getLastUpdateSet()).toMatchObject({ preTradeUrl: stored.preTradeUrl, postTradeUrl: null });
  });

  it("keeps a legacy trade editable but checks a changed symbol", async () => {
    setSelectResult([{ trade: legacyTrade, accountStatus: "active", assetClass: "futures" }]);
    const app = await buildApp();
    // Untouched legacy symbol: fine.
    expect((await app.inject({ method: "PATCH", url: "/api/trades/t1", payload: { notes: "x" } })).statusCode).toBe(200);
    // Switching to another out-of-class symbol: rejected.
    const res = await app.inject({ method: "PATCH", url: "/api/trades/t1", payload: { symbol: "GBP/USD" } });
    expect(res.statusCode).toBe(400);
  });
});

describe("archived accounts", () => {
  it("refuses to add a trade to an archived account", async () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    vi.mocked(getDefaultAccount).mockResolvedValue({ ...FAKE_ACCOUNT, status: "archived" } as any);
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/trades",
      payload: { symbol: "EUR/USD", direction: "long", entryPrice: 1.1, lotSize: 1, entryTime: "2026-01-01T10:00:00.000Z", followedPlan: true },
    });
    expect(res.statusCode).toBe(409);
  });

  it("refuses to edit or delete a trade in an archived account", async () => {
    setSelectResult([{ trade: { id: "t1" }, id: "t1", accountStatus: "archived" }]);
    const app = await buildApp();
    const edit = await app.inject({ method: "PATCH", url: "/api/trades/t1", payload: { notes: "x" } });
    const del = await app.inject({ method: "DELETE", url: "/api/trades/t1" });
    expect(edit.statusCode).toBe(409);
    expect(del.statusCode).toBe(409);
  });
});

describe("DELETE /api/trades/:id", () => {
  it("returns 401 without an authenticated user", async () => {
    vi.mocked(getUserId).mockReturnValue(null);
    const app = await buildApp();
    const res = await app.inject({ method: "DELETE", url: "/api/trades/t1" });
    expect(res.statusCode).toBe(401);
  });

  it("returns 404 when the trade isn't found or not owned by the caller", async () => {
    setSelectResult([]);
    const app = await buildApp();
    const res = await app.inject({ method: "DELETE", url: "/api/trades/missing-id" });
    expect(res.statusCode).toBe(404);
  });

  it("returns 204 on successful delete", async () => {
    setSelectResult([{ id: "t1" }]);
    const app = await buildApp();
    const res = await app.inject({ method: "DELETE", url: "/api/trades/t1" });
    expect(res.statusCode).toBe(204);
  });
});
