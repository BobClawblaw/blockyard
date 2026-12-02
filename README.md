# BlockYard

A live, multi-user web monitor and forensic block explorer for
[Bitcoin Core](https://github.com/bitcoin/bitcoin), and the first-class companion to
[**Bitcoin Machine Code**](https://github.com/BobClawblaw/bitcoinmachinecode), an experimental,
Core-compatible Bitcoin node written in x86-64 assembly.

Point it at your node and open a browser: live charts, a 3D block-space viewer, a full block,
transaction, address, and mining-pool explorer, exchange prices with order-book depth, and a
kiosk view for a wall screen. There are zero npm dependencies to install, no CDN, no telemetry,
and no outbound connections out of the box. Everything runs read-only toward your node by default.

**[Project site &amp; Bitcoin explorer comparison ->](https://bobclawblaw.github.io/blockyard/)**

**This is 100% machine-generated code, directed by a human operator.** Every line of the
server, the browser app, the 3D engine, the tests, and these documents was written by an AI
under a human's direction. All auditing has also been performed by AI and is published openly in
this repository ([docs/SECURITY-AUDIT.md](docs/SECURITY-AUDIT.md),
[docs/SECURITY-AUDIT-2026-09-14.md](docs/SECURITY-AUDIT-2026-09-14.md),
[docs/SECURITY-AUDIT-2026-09-16.md](docs/SECURITY-AUDIT-2026-09-16.md),
[docs/SECURITY-AUDIT-2026-09-19b.md](docs/SECURITY-AUDIT-2026-09-19b.md),
[docs/DEFECTS.md](docs/DEFECTS.md), [docs/MEASUREMENTS.md](docs/MEASUREMENTS.md)). It is
**experimental pre-release software: expect bugs.**

![Overview](docs/images/overview.jpg)

## Built alongside Bitcoin Machine Code

[**Bitcoin Machine Code**](https://github.com/BobClawblaw/bitcoinmachinecode) (`bmc`) is a full
validating Bitcoin node for Linux x86-64, written in NASM assembly with a C orchestration layer.
Like BlockYard, every line of it is AI-authored. It verifies the chain from genesis, keeps a
UTXO set proven byte-identical to Bitcoin Core's (MuHash-exact), follows mainnet live, runs a
Core-policy mempool and relay, and serves Bitcoin Core's JSON-RPC surface.

Every method in Core's `help` answers to its name. Out of 18 calls compared field by field
against a Core node, 14 return Core's exact fields (`getblock`, `getblockstats`, and
`getmempoolentry` among them) and two more differ only by fields of Core's unreleased
development build ([MEASUREMENTS 41](docs/MEASUREMENTS.md)). That includes `getblocktemplate`,
`submitblock`, and `scantxoutset`, plus `txindex`, `coinstatsindex`, `blockfilterindex`, and an
address index of its own. The remaining differences are a short, stated list: a few methods it
refuses by design (no OpenRPC description, no asmap, no assumeutxo, no secure-allocator
statistics from `getmemoryinfo`, and what its separate download process owns) plus a handful of
`getpeerinfo` fields.

> **An academic, experimental development build, not ready for primetime.** `bmc` has had internal
> and external security review, but no independent human audit of its consensus and cryptographic
> assembly. Run it to study and evaluate on a machine you can afford to lose, with no funds near
> it. For a production node, run [Bitcoin Core](https://bitcoincore.org). It gets more solid
> every day, and BlockYard is how that progress is watched, measured, and shown.

BlockYard was built side by side with `bmc`, so `bmc` is a first-class citizen here rather than a
Core look-alike that happens to work:

- **Its log is read, not just its RPC.** Every line `bmc` writes is read or set aside by name
  (100% of every current log on the build box, syncing and synced;
  [MEASUREMENTS 42](docs/MEASUREMENTS.md)). The sync view shows the download window (in flight,
  landed, oldest gap), the index builders (`txindex`, `txospender`, address history), UTXO
  merges, the orphan pool and 1-parent-1-child relay, and which peer announced each block. None
  of those exist over RPC.
- **Its concurrency is used.** `bmc` serves RPC calls in parallel: 8 concurrent `getblockstats`
  calls ran at 4.9x single-call throughput, on a par with Core
  ([MEASUREMENTS 40](docs/MEASUREMENTS.md)). BlockYard's RPC lane keeps up to four calls in
  flight per node.
- **Its own indexes are asked first.** The explorer checks the node's native address index
  before falling back; `bmc` has one, while Core does not.
- **Side by side with Core.** Configure a `bmc` node and a Core node together to switch between
  them on the same pages, or click **compare nodes** on any block or transaction for a live
  consensus and RPC-latency parity check.
- **Findings go upstream.** Measuring `bmc` from here has turned into fixes there, including
  renamed log tags ([bmc PR #263](https://github.com/BobClawblaw/bitcoinmachinecode/pull/263))
  and ~77% fewer index log lines
  ([bmc PR #265](https://github.com/BobClawblaw/bitcoinmachinecode/pull/265)).

### mempool.space, out of the box

`bmc` is built to run [mempool.space](https://github.com/mempool/mempool) with **nothing else
beside it**: no Electrum server (`electrs`, `Fulcrum`), no separate indexer, no patch to
mempool, and no rebuild once the node is synced.

- **Everything mempool needs comes from the node process.** Mempool's backend expects a
  Core-compatible JSON-RPC server and, in `esplora` mode, an Esplora REST API for blocks,
  transactions, and addresses. On Core that REST API is a second program with its own index
  (hundreds of GB and days of building). `bmc` serves both itself: the RPC server and an
  Esplora-contract listener (`bmc.esploraport`) answering blocks, transactions with fees and
  prevouts, outspends, merkle proofs, the mempool, fee estimates, and address pages including
  unconfirmed activity.
- **Its indexes are built during the initial sync, not after it.** `txindex`,
  `txospenderindex`, `blockfilterindex`, `coinstatsindex`, and address history (`addrindex`,
  about 200 GB on mainnet) are sorted runs that trail the chain as it syncs. Undo data is kept
  for the whole chain, so every block's fees and prevouts are ready immediately when the node
  reaches the tip.
- **mempool is configured, not modified:** set `"BACKEND": "esplora"`, point `CORE_RPC` at the
  node, and point `ESPLORA.REST_API_URL` at the listener.

Two things to know: put the index options (`addrindex=1` above all) in the node's config
**before its first sync** (`bmc` will not enable `addrindex` on an already-synced chain without a
one-off whole-chain build), and `/scripthash` routes currently return 501. The full recipe is in
`bmc`'s [docs/MEMPOOL_SPACE.md](https://github.com/BobClawblaw/bitcoinmachinecode/blob/main/docs/MEMPOOL_SPACE.md).

Everything else in BlockYard works the same against Bitcoin Core; `bmc` is where it is proven
first.

## Highlights

| | |
|---|---|
| **Block space, in 3D.** The next block's worth of the mempool drawn as a board of glowing tiles where area is vbytes and colour is fee rate. Refreshes are choreographed (blocks lift, travel in collision-free lanes, and land under gravity), and the board comes alive at rest with **34 idle effects**, from ripples and light cycles to a plasma ball, ball lightning with forking bolts, a UFO tractor beam, Missile Command, fireworks, code rain, and demoscene plasma. Two viewer modes: **Simple** (the richest few hundred transactions as cubes) and **Detailed** (every transaction in the block). | ![Block space, Detailed mode](docs/images/block-space-mode2.jpg) |
| **A board you can tune.** Choose neon-tube blocks, metallic sheen, or a chrome finish that mirrors a horizon, plus a movable lamp, subtle perspective, a spiral galaxy behind the board, and an individual toggle for every one of the 34 effects in a tabbed settings panel. Shared display settings live on the server (`config/blockyard.json`) so every screen sees the same board. They change how data is *drawn*, never what is measured. | ![Neon blocks and the metallic sheen](docs/images/block-space-neon.jpg) |
| **An explorer built to rival and exceed mempool.space.** Unified Mempool -> Chain timeline (projected +2/+1 and live being-built cubes beside confirmed isometric blocks), smart search shortcuts (`tip`, `genesis`, `halving4`, `taproot`, pool names, `/` focus), and breadcrumbs. Block pages include a **SegWit weight composition bar**, **fee rate spectrum**, **local Template Match Block Audit** (unexpected & omitted high-fee txs), an embedded **3D / 2D Goggles Block X-Ray** with clickable stones and feature filters, and tx sort/filter controls. Transaction pages add an **unconfirmed mempool CPFP/ETA banner** (auto-refreshing), privacy/efficiency heuristics, a **bidirectional-hover Sankey flow** with inline labels, expandable script/witness/Taproot/`OP_RETURN` decoding, and Copy JSON. **Address pages** add scannable BIP21 QR codes, a **balance history chart**, received/sent filters, and CSV export, backed by BlockYard's native local address indexer (~124 GB). Dedicated **Mining Pool pages** and one-click **Multi-Node Parity Check** (Core vs. `bmc`) round it out. | ![Explorer transaction](docs/images/explorer-tx.jpg) |
| **Markets.** Six exchanges' public prices (Coinbase, Kraken, Bitstamp, Bitfinex, Gemini, OKX): a 3D candle chart with a neon price line, a crisp flat candlestick chart, an exchange spread table, and a bitcoinity-style order-book depth chart with change bars. Off until you tick **Enable market polling**, and fetched by the server only while someone is looking. | ![Markets](docs/images/markets.jpg) |
| **Local weather, opt-in.** A weather ribbon for up to three places on Overview and Kiosk showing current conditions, the next 24 hours, and a 7- or 10-day forecast under high-contrast skies. Behind it sits a Weather tab whose map opens on your town, zooms out to a turning globe, and layers observed radar or 48-hour forecasts over shipped Natural Earth coasts, borders, main roads, and place names. Press **Build street map** and BlockYard cuts streets, buildings, and labels for your area from an OpenStreetMap archive and serves them locally forever (no map-tile server, no API key). Off until you tick it; every host it contacts is named. | ![The Weather tab: conditions and local street map](docs/images/weather.jpg) |
| **Kiosk.** The 3D markets board, price panel, big block-being-built clock, and 3D block-space board side by side with weather across the top, full screen in one click. | ![Kiosk](docs/images/kiosk.jpg) |
| **Games & DOS Diversions.** Three playable games built on the 3D engine: **Tetrust** (Tetris on the block-space board with WebAudio music), **Blockout** (Breakout), and **Blockanoid** (Arkanoid with power-up capsules), plus **Scorched Yard** (Scorched Earth with 33 weapons, 11 accessories, and 8 AI personalities). And **Wolfenstein 3D**, **DOOM**, and **Quake**: the real unmodified shareware `WOLF3D.EXE` (1992, id Software, published by Apogee), `DOOM.EXE` (1993), and `QUAKE.EXE` (1996) running on a zero-dependency x86 PC emulator written from scratch in the browser (real and protected mode, FPU, DOS + extenders, VGA, Sound Blaster). So if anyone asks *"well, can it run DOOM?"*, the answer is an emphatic **"Naturally. What sort of AI slop generator do you take me for?"** | ![Tetrust](docs/images/tetrust.jpg) |

Also on board: a sync viewer with an honest ETA, Block flow (projected blocks, the block being
built, recent blocks), mempool and fee charts, a peer table, bandwidth graphs, the node's event
stream, a provenance table for every figure, a read-only RPC console behind a default-deny
allowlist, and a tabbed **Display settings** drawer (the gear icon) that tunes every board live
and switches themes (Light, Dark, System, Mono, Nous, GitHub, Catppuccin, or 9 custom colours).

### Three renderers & four procedural skies

The 3D boards draw on one of **three hand-written renderers**, chosen live in Display settings:

- **Simple (default):** Keeps the cubes, oblique camera, and hover readouts, but paints only
  when data or the pointer changes. A monitor left open all day costs your GPU zero idle frames.
- **Software:** Draws the full 3D boards, skies, and effects on the CPU via 2D Canvas. Works
  everywhere, even without WebGL2.
- **WebGL:** Hardware-accelerated rendering with bloom, neon/chrome/satin finishes, flight
  choreography, and 34 idle effects.

On Software and WebGL, four **skies** can run behind every board: **Galaxy** (a turning spiral
with gas along its arms), **Formation** (a galaxy assembling itself, inspired by TNG50), **Sun**
(modeled after Solar Dynamics Observatory 171 Å imagery with differential rotation, sunspots,
3D coronal loops, flares, and an activity slider), and **Earth** (a real-time globe with live
daylight, weather, and moon).

![The Sun behind Block space](docs/images/sky-sun.jpg)

![The Formation behind the Markets board](docs/images/sky-formation.jpg)

## Quick start

You need **Node.js 22.2 or newer** and a running **Bitcoin Core 25.0 or later** (or a
[Bitcoin Machine Code](https://github.com/BobClawblaw/bitcoinmachinecode) node) with `server=1`
and `txindex=1`, **on the same machine**. BlockYard reads the node's block files directly to
build the explorer's address index, so remote-only nodes are not supported. Without `txindex`,
confirmed transaction-by-id lookups are unavailable while everything else still works (see
[Requirements](docs/INSTALL.md#1-requirements)). Plan for about **124 GB** of disk space for the
address index on top of the node's ~875 GB of block files.

```bash
git clone https://github.com/BobClawblaw/blockyard.git
cd blockyard
npm test            # optional: 1606 unit tests, all built in
npm run setup       # reads the node's bitcoin.conf, checks the node, writes config/local.json
npm start           # builds the address index in the background (a few hours); open https://127.0.0.1:21000
                    # and sign in as admin with the password the first start prints once
```

**GitHub is the only place BlockYard is published.** The npm package is retired (it stops at
0.1.3 and gets no further releases). If you installed from npm earlier, your config and index in
`~/.blockyard` carry over untouched:

```bash
git clone https://github.com/BobClawblaw/blockyard.git
cd blockyard
node bin/blockyard.js start      # reads ~/.blockyard automatically
npm uninstall -g blockyard       # once the checkout is running
```

Details: [docs/INSTALL.md §2](docs/INSTALL.md#2-get-the-code).

`npm run setup` asks for your node's data directory, reads its `bitcoin.conf`, verifies
credentials, chain, `txindex`, block files, and RPC latency, writes `config/local.json`, and
offers to start BlockYard right away. The address index builds **automatically in the
background** on first start. Expect **a few hours** (~2 hours on 4 workers on NVMe, ~30 minutes
on 16 workers, longer on spinning disks). Every other page works immediately while it builds,
and address pages fill in live once it completes.

- Step-by-step guide for macOS and Linux: **[docs/GETTING-STARTED.md](docs/GETTING-STARTED.md)**
- Try it with no Bitcoin node: `npm run dev` launches an in-process fake node on port `18088`
- Re-check an existing setup anytime: `npm run check`
- Service install, network exposure, TLS, accounts, and reverse proxies: **[docs/INSTALL.md](docs/INSTALL.md)**

**Why must BlockYard run on the node's machine?** Running remotely over RPC alone was tested and
abandoned: charts worked, but Bitcoin Core has no address index, and `scantxoutset` blocks the
node's RPC thread for tens of seconds per query. Building a local index from the block files (as
`electrs` does for mempool.space) keeps address lookups fast without hammering your node. See
[It runs on the node's machine](docs/INSTALL.md#it-runs-on-the-nodes-machine).

## Documentation

| Document | What it covers |
|---|---|
| [Getting started](docs/GETTING-STARTED.md) | macOS or Linux from a terminal: Core settings, Node 22, `npm run setup`, background index build |
| [Install](docs/INSTALL.md) | Requirements, first run, systemd service, exposure, accounts, TLS, reverse proxy, updating |
| [Configuration](docs/CONFIGURATION.md) | Every config key and environment variable, with examples |
| [User guide](docs/USER-GUIDE.md) | Tour of every tab, explorer view, and chart, and how to read them |
| [API](docs/API.md) | JSON HTTP API and Server-Sent Events stream |
| [Architecture](docs/ARCHITECTURE.md) | Server, RPC lane, collectors, browser app, and 3D engine |
| [Security & privacy](docs/SECURITY.md) | Access model, hardening, and every outbound connection |
| [Troubleshooting](docs/TROUBLESHOOTING.md) | Common issues and how to fix them |
| [Contributing](CONTRIBUTING.md) | Development setup, tests, and project rules |
| [Changelog](CHANGELOG.md) | Release history |

Deeper reference material: [docs/RULES.md](docs/RULES.md) (engineering rules and the defects
behind them), [docs/MEASUREMENTS.md](docs/MEASUREMENTS.md) (live node measurements behind the
design), and [docs/DEFECTS.md](docs/DEFECTS.md) (known limits).

## Design principles

- **Read-only by default.** BlockYard never writes to your node unless you explicitly enable
  individual actions with accounts on and a typed confirmation per call.
- **A good guest.** Every RPC call travels through one prioritized, batched lane per node
  (at most `rpc.maxInFlight` concurrent calls, 4 by default; set `"rpc": {"maxInFlight": 1}` for
  strictly single-threaded nodes), with spaced starts and a calls-per-second cap. It skips a poll
  rather than slowing down your node.
- **Honest data.** Missing figures render as `-`, never zero. Stale data looks stale, heuristics
  are labeled as heuristics, and every metric's exact source is listed on the Node & RPC page.
- **Zero dependencies.** Pure Node.js built-ins on the server and vanilla ES modules + hand-drawn
  Canvas/WebGL in the browser. No build step, no CDN, nothing fetched from third parties.

## Security at a glance

- **Hardened out of the box:** Listens on `127.0.0.1` only and requires sign-in. First boot
  creates an `admin` account and prints its password once. Accounts, roles, sessions, CSRF
  protection, and a hash-chained audit trail are all on by default. Reach it remotely over SSH,
  or bind a LAN address (`BLOCKYARD_BIND`) when you choose. Open read-only mode
  (`BLOCKYARD_AUTH=0`) is an explicit opt-in announced at boot.
- **HTTPS by default:** First start generates its own X.509 certificate in pure JavaScript and
  serves every listener over TLS. Bring your own cert with `BLOCKYARD_TLS_CERT` /
  `BLOCKYARD_TLS_KEY`, or set `BLOCKYARD_TLS=0` behind a TLS-terminating reverse proxy.
- **Explicit network binding:** Bind `127.0.0.1`, a LAN address, a VPN address, or multiple
  addresses at once.
- **Zero outbound connections by default:** A fresh install talks only to your node.
  - **Markets** are opt-in (**Display settings -> Markets & Price -> Enable market polling**),
    polled only while someone is viewing; `BLOCKYARD_MARKETS=0` disables the feature completely.
  - **Weather** is opt-in (**Display settings -> Weather -> Enable weather**, using Open-Meteo
    and RainViewer with no keys); `BLOCKYARD_WEATHER=0` disables it completely.
  - **Offline street maps** are one click (**Build street map**): BlockYard extracts tiles
    within 60 km from Protomaps' planet archive into `data/map/` (~150-200 MB) and serves them
    locally with zero external tile requests afterwards.

Full details in [docs/SECURITY.md](docs/SECURITY.md). To report a vulnerability, see
[SECURITY.md](SECURITY.md).

## Development

```bash
npm run dev          # fake node doing a simulated sync, port 18088
npm run setup        # interactive install: read bitcoin.conf, check the node, write config/local.json
npm run check        # run timed node checks against every configured node; exits 1 on a FAIL
npm test             # 1606 unit tests (node:test, no dependencies)
npm run smoke        # boots the real server and verifies the HTTP contract
npm run counts:fix   # keep the documented test count in step with the suite
```

See [CONTRIBUTING.md](CONTRIBUTING.md) for the project's rules (CSP, canvas, privacy, RPC
etiquette) and [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for how it fits together.

## Status

Version **0.1.7** (2026-11-28) ships a ground-up **Block Explorer overhaul** (unified Mempool ->
Chain timeline, SegWit weight & fee-rate anatomy, local Template Match Block Audit, embedded
3D/2D Block X-Ray, unconfirmed mempool CPFP/ETA banner, bidirectional Sankey flow, script/witness
& `OP_RETURN` decoding, address QR codes & balance history charts, Mining Pool pages, and
one-click Core vs. `bmc` parity checks) on top of 0.1.6's Finder-style menu bar, opt-in local
weather + offline OpenStreetMap street maps, UI/chart polish, and GitHub Pages comparison site.

- **Pre-release software:** Expect bugs. Releases are published exclusively on GitHub
  ([releases](https://github.com/BobClawblaw/blockyard/releases); npm is retired) and discussed
  on [BitcoinTalk](https://bitcointalk.org/index.php?topic=5594141.msg67144312). Reports and
  reviews are welcome there and in [issues](https://github.com/BobClawblaw/blockyard/issues).
- **Address index:** Built automatically from your node's block and undo files (~124 GB on disk,
  a few hours on 4 workers or ~30 minutes on 16) and verified to the satoshi against
  `scantxoutset`. Lists unspent outputs for addresses with up to 100 transactions. Unconfirmed
  mempool transactions on address pages are not yet tracked.
- **Provenance & platforms:** 100% AI-authored under human direction, with AI security audits
  published in [docs/SECURITY-AUDIT.md](docs/SECURITY-AUDIT.md),
  [docs/SECURITY-AUDIT-2026-09-14.md](docs/SECURITY-AUDIT-2026-09-14.md),
  [docs/SECURITY-AUDIT-2026-09-16.md](docs/SECURITY-AUDIT-2026-09-16.md), and
  [docs/SECURITY-AUDIT-2026-09-19b.md](docs/SECURITY-AUDIT-2026-09-19b.md). Tested in CI on
  Ubuntu and macOS (Node 22 and 24; 1606 tests plus live smoke run). Windows is not supported.
  Read [docs/DEFECTS.md](docs/DEFECTS.md) before deploying to see the four documented limits.

## Acknowledgements

The block-space view and explorer are inspired by the look of
[mempool.space](https://mempool.space); the markets tab by
[bitcoinity.org](https://data.bitcoinity.org). Market data comes from the public APIs of
Coinbase, Kraken, Bitstamp, Bitfinex, Gemini, and OKX. The mining-pool labels shipped in
`config/pool-map.json` come from mempool.space's curated
[mining-pools](https://github.com/mempool/mining-pools) list (MIT, 151 pools).

## License

Apache License 2.0 (see [LICENSE](LICENSE) and [NOTICE](NOTICE)). The block-space packer and
feerate palette are an original implementation (`public/js/blockpack.js`,
`public/js/feepalette.js`), inspired by the look of mempool.space and containing none of its
code.

---

<sub>If BlockYard is useful to you: `bc1q249cv27lc2q7y0x53vkczgfvvgsjzhwxwv42gc`</sub>
