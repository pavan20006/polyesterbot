import { randomUUID } from "node:crypto";
import {
  PolyesterClient,
  POLYESTER_TESTNET_ENVIRONMENT,
  evmHexToBytes,
} from "@polyester/sdk";

const usage = "Usage: status | preview/submit PAIR buy/sell QTY LIMIT_PRICE";
const positiveDecimal = (value) =>
  /^\d+(?:\.\d+)?$/.test(value ?? "") && /[1-9]/.test(value);

async function main() {
  const [command, pair, side, qty, price, ...extra] = process.argv.slice(2);
  if (command === "status" ? pair !== undefined :
    !["preview", "submit"].includes(command) || !pair ||
    !["buy", "sell"].includes(side) || !positiveDecimal(qty) ||
    !positiveDecimal(price) || extra.length) {
    throw new Error(usage);
  }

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

  await client.catalog.ensureReady();
  const order = {
    symbolId: client.catalog.market.requireSymbolIdByPairSymbol(pair),
    account: "main",
    side,
    qty,
    execution: { type: "limit_ioc", price },
    selfTradePreventionMode: "expire_taker",
    clientOrderId: randomUUID(),
  };

  const preview = await client.orders.preview(order);
  console.log(preview);
  if (preview.admissible !== true) {
    throw new Error("The exchange did not confirm that the order is admissible.");
  }

  if (command === "submit") {
    console.log("Client order ID:", order.clientOrderId);
    const receipt = await client.orders.create(order, { retries: 0 });
    console.log("Admission receipt:", receipt);
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
