import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import {
  PolyesterClient,
  POLYESTER_TESTNET_ENVIRONMENT,
  evmHexToBytes,
} from "@polyester/sdk";

const usage = [
  "Usage: status | watch | fees [PAIR]",
  "       preview/submit PAIR buy/sell QTY LIMIT_PRICE",
  "       market-preview/market-submit PAIR buy/sell QTY SLIPPAGE_BPS",
  "       auto-preview/auto-submit PAIR buy/sell QTY_PER_ORDER SLIPPAGE_BPS COUNT INTERVAL_SECONDS",
].join("\n");
const positiveDecimal = (value) =>
  /^\d+(?:\.\d+)?$/.test(value ?? "") && /[1-9]/.test(value);

async function main() {
  const [command, pair, side, qty, executionArg, ...extra] = process.argv.slice(2);
  const readOnlyCommand = ["status", "watch", "fees"].includes(command);
  const automatic = ["auto-preview", "auto-submit"].includes(command);
  const marketOrder = automatic || ["market-preview", "market-submit"].includes(command);
  const [countArg, intervalArg] = extra;
  const count = automatic ? Number(countArg) : 1;
  const intervalSeconds = Number(intervalArg);
  const sessionLimitSeconds = 2 * 60 * 60;
  const validSchedule = extra.length === 2 &&
    /^\d+$/.test(countArg ?? "") && /^\d+$/.test(intervalArg ?? "") &&
    count >= 1 && intervalSeconds >= 1 &&
    count * intervalSeconds <= sessionLimitSeconds;
  const submit = ["submit", "market-submit", "auto-submit"].includes(command);
  const slippageBps = Number(executionArg);
  const validMarketSlippage = /^\d{1,5}$/.test(executionArg ?? "") &&
    slippageBps >= 1 && slippageBps <= (side === "buy" ? 10_000 : 9_999);
  const valid = readOnlyCommand
    ? (command === "fees" ? side === undefined : pair === undefined)
    : (marketOrder || ["preview", "submit"].includes(command)) && pair &&
      ["buy", "sell"].includes(side) && positiveDecimal(qty) &&
      (marketOrder ? validMarketSlippage : positiveDecimal(executionArg)) &&
      (automatic ? validSchedule : extra.length === 0);
  if (!valid) throw new Error(usage);

  const keyId = process.env.POLYESTER_API_KEY_ID;
  const secret = process.env.POLYESTER_API_SECRET_HEX;
  if (!keyId || !/^0x[0-9a-f]{64}$/i.test(secret ?? "")) {
    throw new Error("Set the testnet API key ID and 0x-prefixed Ed25519 secret.");
  }

  const client = new PolyesterClient({
    environment: POLYESTER_TESTNET_ENVIRONMENT,
    auth: {
      kind: "api-key-ed25519",
      getKeyId: () => keyId,
      getSecretKey: () => evmHexToBytes(secret),
    },
  });

  if (command === "status") {
    const [status, catalog] = await Promise.all([
      client.vip.getStatus(),
      client.vip.listTiers(),
    ]);
    console.log({ status, vip4: catalog.tiers.find(({ tier }) => tier === 4) });
    return;
  }

  if (command === "watch") {
    const stopAt = performance.now() + 2 * 60 * 60 * 1000;
    while (performance.now() < stopAt) {
      try {
        const status = await client.vip.getStatus({
          timeoutMs: Math.max(1, Math.min(10_000, Math.ceil(stopAt - performance.now()))),
        });
        console.log({
          checkedAt: new Date().toISOString(),
          tier: status.tier,
          settledVolume30dUsd: status.settledVolume30dUsd,
          settledVolumeQuality: status.settledVolumeQuality,
          metricsAsOf: status.metricsAsOf
            ? new Date(status.metricsAsOf).toISOString()
            : undefined,
        });
        if (status.tier >= 4) return;
      } catch (error) {
        console.error("VIP status check failed:", error.message);
      }
      await delay(Math.min(60_000, Math.max(0, stopAt - performance.now())));
    }
    throw new Error("Two-hour watch ended without observing VIP 4.");
  }

  if (command === "fees") {
    await client.catalog.ensureReady();
    const market = pair ?? "BTC-USDT";
    const symbolId = client.catalog.market.requireSymbolIdByPairSymbol(market);
    const rates = await client.fees.getSpotRates({ symbolIds: [symbolId], account: "main" });
    if (!rates.length) throw new Error(`No fee rates returned for ${market}.`);
    console.log({ pair: market, rates });
    return;
  }

  await client.catalog.ensureReady();
  const order = {
    symbolId: client.catalog.market.requireSymbolIdByPairSymbol(pair),
    account: "main",
    side,
    qty,
    execution: marketOrder
      ? { type: "market_ioc", maxSlippage: { kind: "bps", bps: slippageBps } }
      : { type: "limit_ioc", price: executionArg },
    selfTradePreventionMode: "expire_taker",
  };

  const stopAt = performance.now() + sessionLimitSeconds * 1000;
  if (automatic) {
    console.log({ pair, side, qtyPerOrder: qty, count, intervalSeconds, submit });
  }

  // A schedule preview checks one slice against the current account and market.
  const ordersToCheck = submit ? count : 1;
  for (let index = 0; index < ordersToCheck; index += 1) {
    if (index > 0) {
      const waitMs = intervalSeconds * 1000;
      if (performance.now() + waitMs >= stopAt) break;
      await delay(waitMs);
    }
    if (performance.now() >= stopAt) break;

    const slice = { ...order, clientOrderId: randomUUID() };
    const preview = await client.orders.preview(slice, { timeoutMs: 10_000 });
    console.log(preview);
    if (preview.admissible !== true) {
      throw new Error("The exchange did not confirm that the order is admissible.");
    }

    if (submit) {
      if (performance.now() >= stopAt) break;
      console.log(`Order ${index + 1}/${count} client order ID:`, slice.clientOrderId);
      const receipt = await client.orders.create(slice, { timeoutMs: 10_000 });
      console.log("Admission receipt:", receipt);
    }

    if (index === ordersToCheck - 1) return;
  }
  throw new Error("Two-hour deadline reached before the schedule completed.");
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
