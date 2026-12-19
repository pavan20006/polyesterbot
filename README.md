# Polyester testnet bot
<img width="1752" height="587" alt="image" src="https://github.com/user-attachments/assets/e93e1936-52be-444c-910c-11908585be90" />

A Node.js CLI for reading VIP status, previewing a spot trade, and explicitly submitting one immediate-or-cancel market or limit order on Polyester testnet.

## Setup

1. Install Node.js 22 or later and run `npm ci`.
2. Create a scoped testnet Ed25519 API key. Store its ID and 32-byte secret locally as `POLYESTER_API_KEY_ID` and `POLYESTER_API_SECRET_HEX`. Prefix the secret with `0x`.
3. Grant the Main Account key `READ_VIP_STATUS` for the status command and spot trading permission for the chosen pair for order commands.

## Commands

```bash
node polyester.mjs status
node polyester.mjs fees BTC-USDT
node polyester.mjs watch
node polyester.mjs preview BTC-USDT buy 0.001 YOUR_LIMIT_PRICE
node polyester.mjs submit BTC-USDT buy 0.001 YOUR_LIMIT_PRICE
```

The fee check requires `READ_SPOT`. The read-only `watch` command requires `READ_VIP_STATUS` and polls once per minute for up to two hours, exiting early when it sees VIP 4 or higher.

Replace the limit-price placeholder with a decimal price. Quantity is in base-asset units. For a buy, the limit is the highest execution price. For a sell, it is the lowest. Unfilled quantity expires. The order uses the exchange's `expire_taker` self-trade prevention.

The receipt confirms order admission. Check Trade History for actual fills and VIP status for settled 30-day USD volume. If submission gives an ambiguous result, reconcile the printed client order ID before sending another order.

[SDK quickstart](https://testnet.polyester.com/docs/sdk/typescript/get-started/quickstart) · [Order reference](https://testnet.polyester.com/docs/sdk/typescript/reference/orders) · [Fees and VIP tiers](https://testnet.polyester.com/docs/developer-docs/account/fees-and-vip)

## Market orders

Use the commands below with your local `.env`. The last argument is the maximum slippage in basis points. For example, 25 bps is 0.25%. Quantity is in BTC for BTC-USDT.

```powershell
node --env-file=.env polyester.mjs market-preview BTC-USDT buy 0.001 25
node --env-file=.env polyester.mjs market-preview BTC-USDT sell 0.001 25
```

To place a single market IOC order, replace `market-preview` with `market-submit` on the command for the side you intend to trade. Submission runs a fresh preview first. The exchange can fill part of the order or let it expire without a fill if there is insufficient liquidity within its price protection. A sell requires available BTC.

## Scheduled market orders

Split a planned buy or sell into same-side slices. For example, the preview below checks the first slice of a buy schedule for at most 0.003 BTC, with 0.001 BTC per order, a 25 bps slippage cap, three orders, and 60 seconds of waiting between orders.

```powershell
node --env-file=.env polyester.mjs auto-preview BTC-USDT buy 0.001 25 3 60
```

To start the schedule, use `auto-submit` in place of `auto-preview`. Use `sell` instead of `buy` for a separately planned sell and check your available BTC. The bot previews every slice before sending it. It stops on an error or after two hours. An unfilled or partially filled slice is never topped up, so actual filled quantity can be lower than the planned quantity. Admission receipts do not confirm fills.

Press Ctrl+C to stop future submissions. If a submission times out or you interrupt it, check the printed client order ID in Polyester before rerunning the schedule.

## Continuous buy and sell signals

Choose a buy threshold below your sell threshold. The numbers below are examples in USDT per BTC. The bot checks the best ask for a buy and the best bid for a sell.

```powershell
node --env-file=.env polyester.mjs signal-preview BTC-USDT 0.001 60000 61000 25 10
```

This watches until Ctrl+C or an API error. It previews once when the market enters a signal zone, including a signal present at startup. It can act again after the signal changes. Replace `signal-preview` with `signal-submit` to submit admissible market IOC orders on Polyester Testnet. Each order is for 0.001 BTC in this example, with a 25 bps slippage cap based on the observed quote. The thresholds trigger the order and are not guaranteed execution prices. A sell requires available BTC. A rejected preview is printed and skipped until the signal changes. A submission exception stops the bot so the printed client order ID can be reconciled before restarting.

The final argument is the wait in seconds after each check and accepts decimals down to 0.01 (10 ms). Requests run sequentially, so actual time between checks also includes API response time. If the exchange rate-limits the bot, increase the interval.

## Continuous momentum trading

```powershell
node --env-file=.env polyester.mjs momentum-preview BTC-USDT 0.001 25
```

The strategy checks one-minute candles every 10 seconds. A 5-period moving average crossing above a 12-period average triggers a buy signal. Crossing below triggers a sell signal. It starts watching from the latest closed candle and waits for a new crossing. The last argument is maximum slippage in basis points.

Use `momentum-submit` to submit market IOC orders on testnet. This mode requires spot write permission for execution and spot read permission to confirm the final order and its filled quantity. It tracks one position per process and sizes sells from confirmed fills. It previews every trade against the available balance. It runs until Ctrl+C or an order error. Temporary market-data errors retry with backoff, with no fixed number of trades. Check Trade History and reconcile any remaining position or uncertain order before restarting. By default a new process starts with an empty session position. The strategy does not target trading volume or guarantee a return.

Pass `1s` as the last argument to check one-second candles about once per second. Fast mode compares 3- and 6-candle averages. It compares the latest trend with the last observed trend so a change can be detected even when a poll spans several candles. Omitting the argument keeps the one-minute timeframe. A qualifying crossover still controls when a trade is attempted.

```powershell
node --env-file=.env polyester.mjs momentum-preview BTC-USDT 0.001 25 1s
```

To resume a previously confirmed position after an exit, verify the remaining BTC in Trade History and available balance, then pass that quantity after the timeframe, for example `momentum-submit BTC-USDT 0.01 25 1s 0.01`. The last number is the remaining position from the previous run. The bot waits for a new sell signal before selling it.

### Faster candle polling

Set `POLYESTER_MOMENTUM_POLL_MS` to shorten the wait between completed candle checks. The default in one-second mode is 1,000 milliseconds. This example uses 250 milliseconds.

```powershell
$env:POLYESTER_MOMENTUM_POLL_MS = "250"
node --env-file=.env polyester.mjs momentum-preview BNB-USDT 0.03 25 1s
```

The strategy acts on newly closed candles, and each request still takes time to complete. Temporary feed errors retry with backoff. Run `Remove-Item Env:POLYESTER_MOMENTUM_POLL_MS` to restore the default in that PowerShell window.
