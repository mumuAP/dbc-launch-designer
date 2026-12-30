# DBC Launch Designer

Describe a token launch in plain language and get a [Meteora Dynamic Bonding Curve](https://docs.meteora.ag/core-products/dbc/what-is-dbc) design: a 16-segment curve, a Fee Scheduler for anti-sniper protection, a preview of how the first buys move the price, and a config export for the official SDK.

**Live site:** https://mumuap.github.io/dbc-launch-designer/

![DBC Launch Designer](screenshot.png)

Built for Meteora **#Shipmas**, Day 5 "Ship it", by [@mumu1419456](https://x.com/mumu1419456). It continues the idea from my Day 2 post (custom bonding curves, up to 16 segments that soften early price spikes) and Day 3 post (the DBC Fee Scheduler as anti-sniper protection).

This is an independent community tool. It is not affiliated with or endorsed by Meteora.

## What it does

- **Plain-language goal → DBC config.** A keyword and rule parser (English and Chinese) reads goals such as `fair launch for my community, raise ~80 SOL, stop snipers, migrate to DAMM v2` and picks the quote token (SOL or USDC), raise target, curve shape, Fee Scheduler mode, cliff and floor fee, decay duration, creator fee share and migrated LP split. It explains the reasoning for each choice.
- **Raise target fitting.** If you name a raise (for example `~80 SOL`), the initial and migration market caps are scaled together until the migration quote threshold matches.
- **Sliders.** Quote token, initial and migration market cap, curve shape (soft start to steep start), scheduler mode, cliff fee, floor fee, duration, periods, slot or timestamp clock, creator fee share, and migrated LP split.
- **Charts.**
  - Bonding curve: price vs tokens sold, with the 16 segment boundaries.
  - Market cap progress toward migration, with the migration threshold.
  - Fee Scheduler decay (linear, exponential or fixed), with the simulated buys marked.
  - Liquidity weights of the 16 segments.
- **Early-buy simulation.** A sniper buying at the launch moment compared with later buyers after the fee decays: fee paid, tokens received, average price and price impact.
- **Export.** A TypeScript snippet that calls `buildCurveWithLiquidityWeights`, or the resulting `ConfigParameters` JSON. The export is checked with the SDK's `validateConfigParameters`.
- **Live devnet example.** A real DBC config and pool on Solana devnet, created from the default preset, with Explorer links.

## How it is built

Static site, no backend, no wallet connection, no keys. Curve configs are produced in the browser by [`@meteora-ag/dynamic-bonding-curve-sdk`](https://github.com/MeteoraAg/dynamic-bonding-curve-sdk) v3.0.1, bundled in `vendor/dbc-sdk.js` (MIT).

## Simplifications

- Only `buildCurveWithLiquidityWeights` is used (exactly 16 segments).
- SPL Token, 6 decimals, immutable authority, no locked vesting, no Token-2022 transfer fees or hooks.
- Migration is always DAMM v2 (DAMM v1 is deprecated for new configs), with the fixed 1% migration fee option.
- The multi-buy simulation walks the curve segments in floating point. Single buys match the SDK quote to many decimals.
- The optional dynamic (volatility) fee is off by default and is not simulated.
- The goal parser is rule based, not an AI model.
- Nothing is sent on-chain from the page. Review any config before using it.

## Devnet example

| Item | Address |
| --- | --- |
| Config | [`AAkr27FinZEzJaKXo4LNonrcEdZyRqUgFCLwDxADGxXQ`](https://explorer.solana.com/address/AAkr27FinZEzJaKXo4LNonrcEdZyRqUgFCLwDxADGxXQ?cluster=devnet) |
| Create config tx | [`4v8jxDCW...PY32TXfD`](https://explorer.solana.com/tx/4v8jxDCWjS3j2DtYhbE5ZN5FrpWFmfkwCDEHNAR4fAzNUVi7wFgDUTzgEHCfqaJVeiTDv882T8VjZnAtPY32TXfD?cluster=devnet) |
| Pool | [`H3V9XbSq3atg7EqaMmwUV2NdEn9xsFK9xrt182e7z8j1`](https://explorer.solana.com/address/H3V9XbSq3atg7EqaMmwUV2NdEn9xsFK9xrt182e7z8j1?cluster=devnet) |
| Base mint | [`EYxK8R339AQ4mmxZTJpvU2yzPkSTS6eV62XSnu7chNEi`](https://explorer.solana.com/address/EYxK8R339AQ4mmxZTJpvU2yzPkSTS6eV62XSnu7chNEi?cluster=devnet) |
| Create pool tx | [`26vGPJYr...YF8G259ojkGCp9`](https://explorer.solana.com/tx/26vGPJYrbGmDe8vYRvZ8BSGGfRP2aQusReAAFoi6VtA2DVhTzV2x9dGoZPtYfAcTj8gPuACqxpYF8G259ojkGCp9?cluster=devnet) |
| Example buy tx | [`4bs89xuN...JHXVj15mtB4kqb`](https://explorer.solana.com/tx/4bs89xuNUAg13BqiYGzUC8VuwrNfVqjstYcxXucH126BXffJzawftLP9ipASgzEgZXnjP994vQJHXVj15mtB4kqb?cluster=devnet) |

## Run locally

```bash
python3 -m http.server 8000
# open http://localhost:8000
```

## License

MIT. The bundled Meteora SDK is MIT licensed by Meteora; see `vendor/METEORA-SDK-LICENSE.txt`.
