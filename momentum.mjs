import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";

const timeout = { timeoutMs: 10_000 };
const retryableReadCodes = new Set(["SERVICE_UNAVAILABLE", "NETWORK_ERROR", "TIMEOUT", "RATE_LIMITED", "TRANSIENT_FAILURE", "REQUEST_DEADLINE_EXCEEDED"]);
const terminalStatuses = new Set(["filled", "canceled", "rejected"]);

function trend(candles, start, [fastPeriod, slowPeriod]) {
  const closes = candles.slice(start, start + slowPeriod).map(({ close }) => Number(close));
  const fast = closes.slice(0, fastPeriod).reduce((sum, close) => sum + close, 0) / fastPeriod;
  const slow = closes.reduce((sum, close) => sum + close, 0) / slowPeriod;
  return Math.sign(fast - slow);
}

function remainingQuantity(position, fill) {
  const precision = Math.max(position.split(".")[1]?.length ?? 0, fill.split(".")[1]?.length ?? 0);
  const units = (value) => {
    const [whole, fraction = ""] = value.split(".");
    return BigInt(whole + fraction.padEnd(precision, "0"));
  };
  const remaining = units(position) - units(fill);
  if (remaining < 0n) throw new Error("Reported fill exceeds the session position. Reconcile before restarting.");
  if (remaining === 0n) return null;
  if (precision === 0) return remaining.toString();
  const digits = remaining.toString().padStart(precision + 1, "0");
  return `${digits.slice(0, -precision)}.${digits.slice(-precision)}`;
}

async function confirmedFill(client, order, orderId) {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const details = await client.orders.getDetails({
      account: order.account, orderId, includeExecutionHistory: false,
    }, timeout);
    if (terminalStatuses.has(details?.order.status)) {
      const quantity = details.order.cumQty;
      if (typeof quantity !== "string" || !/^\d+(?:\.\d+)?$/.test(quantity)) break;
      console.log({ orderId, status: details.order.status, filledQty: quantity });
      return quantity;
    }
    await delay(1000);
  }
  throw new Error(`Order ${orderId} has no confirmed final fill. Reconcile it before restarting.`);
}

export async function runMomentum(client, { pair, qty, slippageBps, timeframe = "1m", resumeQty = null, submit }) {
  const candleSeconds = timeframe === "1s" ? 1 : 60;
  const configuredPoll = process.env.POLYESTER_MOMENTUM_POLL_MS;
  const pollMilliseconds = configuredPoll === undefined
    ? (timeframe === "1s" ? 1000 : 10_000)
    : Number(configuredPoll);
  if (!Number.isInteger(pollMilliseconds) || pollMilliseconds < 250 || pollMilliseconds > 60_000) {
    throw new Error("POLYESTER_MOMENTUM_POLL_MS must be an integer between 250 and 60000.");
  }

  await client.catalog.ensureReady();
  const symbolId = client.catalog.market.requireSymbolIdByPairSymbol(pair);
  const movingAverages = timeframe === "1s" ? [3, 6] : [5, 12];
  console.log({ pair, qty, slippageBps, submit, timeframe, pollMilliseconds, movingAverages });

  let position = resumeQty;
  if (position) console.log({ resumedPosition: position });
  let retryDelayMs = 1000;
  let lastCandle;
  let lastTrend;
  for (;;) {
    let rows;
    try {
      rows = await client.candles.list({ symbolId, timeframe, limit: 16 }, timeout);
    } catch (error) {
      if (!retryableReadCodes.has(error?.code)) throw error;
      console.error(`Candle feed unavailable. Retrying in ${retryDelayMs / 1000}s.`);
      await delay(retryDelayMs);
      retryDelayMs = Math.min(retryDelayMs * 2, 30_000);
      continue;
    }
    retryDelayMs = 1000;
    const candles = rows.filter(({ isClosed, close }) => isClosed && Number.isFinite(Number(close)) && Number(close) > 0)
      .sort((a, b) => b.time - a.time);
    const latest = candles[0]?.time;

    if (candles.length > movingAverages[1] && (lastCandle === undefined || latest > lastCandle)) {
      const now = trend(candles, 0, movingAverages);
      const before = timeframe === "1s" ? lastTrend : trend(candles, 1, movingAverages);
      const fresh = Date.now() / 1000 - latest < candleSeconds * 3;
      const side = lastCandle === undefined || !fresh ? undefined
        : now > 0 && before <= 0 ? "buy"
        : now < 0 && before >= 0 ? "sell" : undefined;
      lastCandle = latest;
      lastTrend = now;
      console.log({ candle: new Date(latest * 1000).toISOString(), signal: side ?? "hold", position });

      if (side && (!submit || (side === "buy" ? !position : position))) {
        const order = {
          symbolId, account: "main", side,
          qty: side === "sell" && position ? position : qty,
          execution: { type: "market_ioc", maxSlippage: { kind: "bps", bps: slippageBps } },
          feeAsset: "quote",
          selfTradePreventionMode: "expire_taker",
          clientOrderId: randomUUID(),
        };
        const preview = await client.orders.preview(order, timeout);
        console.log(preview);
        if (submit && preview.admissible === true) {
          console.log("Client order ID:", order.clientOrderId);
          const receipt = await client.orders.create(order, timeout);
          console.log("Admission receipt:", receipt);
          const fill = await confirmedFill(client, order, receipt.orderId);
          position = side === "buy" ? remainingQuantity(fill, "0") : remainingQuantity(position, fill);
          console.log({ position });
        }
      }
    }
    await delay(pollMilliseconds);
  }
}
