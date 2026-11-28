# BlockYard

A live, multi-user web monitor and block explorer for
[Bitcoin Core](https://github.com/bitcoin/bitcoin) — and the first-class companion to
[**Bitcoin Machine Code**](https://github.com/BobClawblaw/bitcoinmachinecode), an experimental,
Core-compatible Bitcoin node written in x86-64 assembly.

Point it at your node and open a browser: live charts, a 3D block-space viewer,
a block / transaction / address explorer, exchange prices with order-book depth, and a
kiosk view for a wall screen. No dependencies to install, no CDN, no telemetry, no outbound
connection but to your node out of the box, and read-only toward your node by default.

**[Project site &amp; Bitcoin explorer comparison →](https://bobclawblaw.github.io/blockyard/)**

**This is 100% machine-generated code, directed by a human operator.** Every line of the
server, the browser app, the 3D engine, the tests and these documents was written by an AI
under a human's direction, and all auditing has been performed by AI and is published in this
repository ([docs/SECURITY-AUDIT.md](docs/SECURITY-AUDIT.md), [docs/SECURITY-AUDIT-2026-09-14.md](docs/SECURITY-AUDIT-2026-09-14.md), [docs/SECURITY-AUDIT-2026-09-16.md](docs/SECURITY-AUDIT-2026-09-16.md), [docs/SECURITY-AUDIT-2026-09-19b.md](docs/SECURITY-AUDIT-2026-09-19b.md), [docs/DEFECTS.md](docs/DEFECTS.md),
[docs/MEASUREMENTS.md](docs/MEASUREMENTS.md)). It is **experimental pre-release software: expect
bugs.**

![Overview](docs/images/overview.jpg)

## Built alongside Bitcoin Machine Code

[**Bitcoin Machine Code**](https://github.com/BobClawblaw/bitcoinmachinecode) (`bmc`) is a full
validating Bitcoin node for Linux x86-64, written in NASM assembly with a C orchestration layer —
and, like BlockYard, every line of it is AI-authored. It verifies the chain from genesis, keeps a
UTXO set proven byte-identical to Bitcoin Core's (MuHash-exact), follows mainnet live, runs a
Core-policy mempool and relay, and serves Bitcoin Core's JSON-RPC surface — every method in
Core's `help` answers to its name, and of 18 calls compared field by field against a Core node,
14 return exactly Core's fields (`getblock`, `getblockstats` and `getmempoolentry` among them) and
two more differ only by fields of Core's unreleased development build
([MEASUREMENTS 41](docs/MEASUREMENTS.md)) — including `getblocktemplate`, `submitblock` and
`scantxoutset`, plus `txindex`, `coinstatsindex`, `blockfilterindex` and an address index of its
own. What is left is a short, stated list: a few methods it refuses by design (no OpenRPC
description, no asmap, no assumeutxo, no secure-allocator statistics from `getmemoryinfo`, and
what its separate download process owns) and a
handful of `getpeerinfo` fields.

> **An academic, experimental development build — not ready for primetime.** bmc has had internal
> and external security review but no independent human audit of its consensus and cryptographic
> assembly. Run it to study and evaluate, on a machine you can afford to lose, with no funds near
> it; for a production node, run [Bitcoin Core](https://bitcoincore.org). It is getting more solid
> every day — and BlockYard is how that is watched, measured and shown.

BlockYard was built side by side with it, and bmc is a first-class citizen here, not a Core
look-alike that happens to work:

- **Its log is read, not just its RPC.** Every line bmc writes is read or set aside by name —
  100% of every current log on the box it is built on, syncing and synced
  ([MEASUREMENTS 42](docs/MEASUREMENTS.md)) — so the sync view shows the
  download window (in flight, landed, the oldest gap), the index builders (`txindex`,
  `txospender`, the address history), UTXO merges, the orphan pool and 1-parent-1-child relay,
  and which peer announced each block: things no RPC call returns.
- **Its concurrency is used.** bmc serves RPC calls in parallel — 8 `getblockstats` at once ran at
  4.9× the throughput of one at a time, on a par with Core ([MEASUREMENTS 40](docs/MEASUREMENTS.md))
  — and the RPC lane keeps up to four in flight per node.
- **Its own indexes are asked first.** The explorer tries the node's address index before
  anything else; bmc has one, Core does not.
- **Side by side with Core.** Configure a bmc node and a Core node together and switch between
  them from the header; the same pages, the same figures, the same chain — the quickest way to see
  where the new node matches Core and where it does not yet.
- **Findings go upstream.** Measuring bmc from here has turned into fixes there — renamed log tags
  ([bmc PR #263](https://github.com/BobClawblaw/bitcoinmachinecode/pull/263)) and ~77% fewer index
  log lines ([bmc PR #265](https://github.com/BobClawblaw/bitcoinmachinecode/pull/265)).

### mempool.space, out of the box

bmc is built to run [mempool.space](https://github.com/mempool/mempool) with **nothing else
beside it**: no Electrum server (electrs, Fulcrum), no separate indexer, no patch to mempool, and
no rebuild once the node is synced.

- **Everything mempool needs comes from the node process.** mempool's backend wants a
  Core-compatible JSON-RPC server and, in its `esplora` mode, an Esplora REST API for blocks,
  transactions and addresses. On Core that REST API is a second program with an index of its own —
  hundreds of GB and days of building. bmc serves both itself: the RPC server, and an
  Esplora-contract listener (`bmc.esploraport`) answering from the same dispatch — blocks,
  transactions with fees and prevouts, outspends, merkle proofs, the mempool, fee estimates, and
  address pages including unconfirmed activity.
- **Its indexes are built during the initial sync, not after it.** `txindex`,
  `txospenderindex`, `blockfilterindex`, `coinstatsindex` and the address history (`addrindex`,
  about 200 GB on mainnet) are sorted runs that trail the chain as it syncs. A node that reaches
  the tip has them all and is ready for mempool.space that minute. Undo data is kept for the whole
  chain, so every block's fees and prevouts are there for mempool's block indexer too.
- **mempool is configured, not modified**: `"BACKEND": "esplora"`, `CORE_RPC` pointed at the node,
  `ESPLORA.REST_API_URL` at the listener. On the box BlockYard is developed on, mempool.space runs
  against bmc this way today.

Two things to know: the index options (`addrindex=1` above all) go in the node's config **before
its first sync** — bmc will not switch the address index on for an already-synced chain, because
the spends it would need are gone, and offers a one-off whole-chain build instead — and
`/scripthash` routes are refused (501) for now. The full recipe is bmc's
[docs/MEMPOOL_SPACE.md](https://github.com/BobClawblaw/bitcoinmachinecode/blob/main/docs/MEMPOOL_SPACE.md).

Everything else in BlockYard works the same against Bitcoin Core; bmc is where it is proven first.

## Highlights

| | |
|---|---|
| **Block space, in 3D.** The next block's worth of the mempool as a board of glowing tiles: area is vbytes, colour is feerate. Refreshes are choreographed — blocks lift, travel in collision-free lanes and land under gravity — and the board comes alive at rest with **34 idle effects**, from ripples and light cycles to a plasma ball, ball lightning with real forking bolts, a UFO's tractor beam, Missile Command, fireworks, code rain and a demoscene plasma. Two viewer modes: **Simple** (the richest few hundred transactions as cubes) and **Detailed** (every transaction in the block). | ![Block space, Detailed mode](docs/images/block-space-mode2.jpg) |
| **A board you can tune.** Neon-tube blocks, a metallic sheen or a chrome finish that mirrors a horizon, a movable lamp, a touch of perspective, a spiral galaxy behind the board, and a switch for every one of the 34 effects — in a tabbed settings panel. Stored on the server (`config/blockyard.json`), so every screen sees the same board; they change how things are *drawn*, never what is measured. | ![Neon blocks and the metallic sheen](docs/images/block-space-neon.jpg) |
| **An explorer built to rival and exceed mempool.space.** Unified Mempool → Chain timeline (projected +2/+1 and live being-built cubes beside confirmed isometric blocks), smart search shortcuts (`tip`, `genesis`, `halving4`, `taproot`, pool names, `/` focus), and breadcrumbs. Block pages feature a **SegWit weight composition bar**, **fee rate spectrum**, **local Template Match Block Audit** (unexpected & omitted high-fee txs), an embedded **3D / 2D Goggles Block X-Ray** with clickable stones and feature filters, and transaction sort/filter controls. Transaction pages add an **unconfirmed mempool CPFP/ETA banner** (auto-refreshing), privacy/efficiency heuristics, a **bidirectional-hover Sankey flow** with inline labels, expandable script/witness/Taproot/`OP_RETURN` decoding, and Copy JSON. **Address pages** add scannable BIP21 QR codes, a **balance history chart**, received/sent filters, and CSV export — backed by BlockYard's native local address indexer (~124 GB). Plus dedicated **Mining Pool pages** and a one-click **Multi-Node Parity Check** (Core vs. `bmc`). | ![Explorer transaction](docs/images/explorer-tx.jpg) |
| **Markets.** Five exchanges' public prices: a 3D candle chart with a neon price line, a precise flat candlestick chart, an exchange table, and a bitcoinity-style order-book depth chart with change bars. Off until you tick **Enable market polling** — it is the one thing that talks to anyone but your node — and, once on, fetched by the server only while someone is looking. | ![Markets](docs/images/markets.jpg) |
| **Local weather, opt-in.** A ribbon of the conditions, the next 24 hours and the days ahead on Overview and the Kiosk (up to three places), under skies deep enough to read across the room, and a Weather tab whose map opens on your town, zooms out to a globe you can turn, and carries observed radar or the next 48 hours of forecast over the world's coasts, borders, main roads and place names -- all shipped. Press **Build street map** and the monitor cuts the streets, buildings and names of your place out of an OpenStreetMap archive and keeps them for itself: no map-tile server, no key, nothing fetched afterwards. Off until you tick it; every host it would contact is named. | ![The Weather tab: the conditions and the street map of the place](docs/images/weather.jpg) |
| **Kiosk.** The 3D markets board, a price panel and the block-space board side by side, the weather across the top, full screen with one click. | ![Kiosk](docs/images/kiosk.jpg) |
| **Tetrust, Blockout and Blockanoid.** Three playable games built on the same 3D engine — trust, but verify. Tetrust is Tetris: the well is the block-space board and the music is synthesised in the browser. Blockout is Breakout, where the wall is made of block-space stones and the bat follows your mouse. Blockanoid is Arkanoid: a different wall every level, silver bricks that take more than one hit, gold that takes none, and capsules that fall out of what you break — laser, wide, catch, slow, three balls, a life. All three pause when you look away and keep high scores per browser. **Scorched Yard** is Scorched Earth on the same engine: a landscape of dirt cubes that craters and falls, the original's thirty-three weapons and eleven accessories at the manual's prices, its eight computer personalities, cash and a shop between rounds, and the wind you can see. And **Wolfenstein 3D**, **DOOM** and **Quake**: the real shareware `WOLF3D.EXE` (1992, id Software, published by Apogee), `DOOM.EXE` (1993) and `QUAKE.EXE` (1996), unmodified, on a PC emulated in the browser — processor in real and protected mode, FPU, DOS and both extenders, VGA and Sound Blaster written from scratch, still with no dependencies. So if anyone asks *"well, can it run DOOM?"*, the answer is an emphatic **"Naturally. What sort of AI slop generator do you take me for?"** | ![Tetrust](docs/images/tetrust.jpg) |

Also on board: a sync viewer with an honest ETA, Block flow (projected blocks, the block
being built, recent blocks), mempool and fee charts, a peer table, bandwidth, the node's
event stream, a provenance table for every figure, a read-only RPC console behind a
default-deny allowlist, and a tabbed **Display settings** panel (the gear) that tunes every
board without a reload and picks the layout's colours — light or dark, the shipped look, Mono,
Nous, GitHub, Catppuccin, or nine colours of your own.

The 3D boards draw on one of **three renderers**, picked in the same panel. BlockYard ships on
**Simple**: the same cubes under the same camera, flat and still, painting a frame only when the
data or the pointer changes, so a monitor left open all day costs your graphics card nothing.
**But there is a lot of visual fun to discover** if you switch to **Software** (the 2D canvas, on
the processor; it works everywhere) or **WebGL** (the same picture on the graphics card, with a
glow of its own): the skies below, thirty-odd idle effects, blocks that fly, fall and bounce into
place when the board is laid out again, neon, chrome and satin finishes, and the price board's
black hole, supernova and ball lightning. A browser without WebGL2 stays on Software by itself.
All three are hand-written here, like everything else: no library.

On Software and WebGL, behind every board stands a **sky**: the **Galaxy** (a turning spiral of stars with gas along its
arms), the **Formation** (a galaxy assembling itself, after the TNG50 film), the **Sun** (our sun
as the Solar Dynamics Observatory sees it at 171 Å — differential rotation, sunspots, true 3D
coronal loops, flares, filament eruptions, prominences, coronal rain, an activity-cycle slider —
drawn as a model, not a picture), or the **Earth** (a real day from the clock, weather and moon
included).

![The Sun behind Block space](docs/images/sky-sun.jpg)

![The Formation behind the Markets board](docs/images/sky-formation.jpg)

## Quick start

You need **Node.js 22.2 or newer** and a running **Bitcoin Core 25.0 or later** (or a
[Bitcoin Machine Code](https://github.com/BobClawblaw/bitcoinmachinecode) node — experimental, see
above) with `server=1`
and `txindex=1`, **on the same machine** — BlockYard reads the node's block files to build the
explorer's address index, and a node on another machine is not supported. Without `txindex` the
explorer cannot look a confirmed transaction up by id; everything else works without it (see
[Requirements](docs/INSTALL.md#1-requirements)). Plan for disk: the index is about **125 GB**, on
top of the node's own ~875 GB of block files.

```bash
git clone https://github.com/BobClawblaw/blockyard.git
cd blockyard
npm test            # optional: 1606 unit tests, all built in
npm run setup       # reads the node's bitcoin.conf, checks the node, writes config/local.json
npm start           # builds the address index in the background (a few hours); open https://127.0.0.1:21000
                    # and sign in as admin with the password the first start prints once
```

**GitHub is the only place BlockYard is published.** The npm package is retired as of 0.1.5: it
stops at 0.1.3 and gets no further releases. Installed it from npm? Your config and index in
`~/.blockyard` carry over to a checkout untouched:

```bash
git clone https://github.com/BobClawblaw/blockyard.git
cd blockyard
node bin/blockyard.js start      # the same command, from the checkout: it still reads ~/.blockyard
npm uninstall -g blockyard       # once the checkout is running
```

Details: [docs/INSTALL.md §2](docs/INSTALL.md#2-get-the-code).

`npm run setup` asks for the node's data directory, reads its `bitcoin.conf` for the rest,
proves the credentials, the chain, `txindex`, the block files and how fast the node answers,
writes `config/local.json`, and offers to start BlockYard there and then. The address index is
built **by BlockYard itself, in the background**, the first time it starts, and **it takes a few
hours** — about two on the default four workers on NVMe, longer on spinning disks (30 minutes on
16 workers) — with progress on the Overview and a notification when it is done; every other page
works meanwhile, and address pages fill in once it finishes. Step by step for macOS and Linux: **[docs/GETTING-STARTED.md](docs/GETTING-STARTED.md)**.
To try it first without a node: `npm run dev` runs against a built-in fake one on port 18088.
To check a setup again later: `npm run check`.

**Why the same machine?** Running BlockYard elsewhere and reading a node over RPC alone was
tried (2026-09-13) and abandoned: the charts filled in, but the explorer could not be made to
work in real time over RPC — Core has no address index, and the one RPC that can answer a
balance holds the node's RPC thread for tens of seconds per query. The address data has to be
rebuilt from the block files and stored locally, the way mempool.space's `electrs` does it, so
BlockYard lives next to the node. See
[It runs on the node's machine](docs/INSTALL.md#it-runs-on-the-nodes-machine).

The full walkthrough — service install, network exposure, accounts, TLS, a reverse proxy —
is in **[docs/INSTALL.md](docs/INSTALL.md)**.

## Documentation

| document | what it covers |
|---|---|
| [Getting started](docs/GETTING-STARTED.md) | macOS or Linux, from a command prompt: Core settings, Node 22, `npm run setup`, the background index build, running it |
| [Install](docs/INSTALL.md) | requirements, first run, systemd service, exposure, accounts, TLS, reverse proxy, updating |
| [Configuration](docs/CONFIGURATION.md) | every config key and environment variable, with examples |
| [User guide](docs/USER-GUIDE.md) | a tour of every tab and panel, and how to read them |
| [API](docs/API.md) | the JSON HTTP API and the Server-Sent Events stream |
| [Architecture](docs/ARCHITECTURE.md) | server, RPC lane, collectors, browser app and the 3D engine |
| [Security & privacy](docs/SECURITY.md) | the access model, hardening, and every outbound connection |
| [Troubleshooting](docs/TROUBLESHOOTING.md) | the problems people actually hit, and the fixes |
| [Contributing](CONTRIBUTING.md) | development setup, tests, and the project's rules |
| [Changelog](CHANGELOG.md) | release history |

Deeper reference material: [docs/RULES.md](docs/RULES.md) (the rules, each with the defect
that produced it), [docs/MEASUREMENTS.md](docs/MEASUREMENTS.md) (the node measurements the
design rests on) and [docs/DEFECTS.md](docs/DEFECTS.md) (known limits).

## Design principles

- **Read-only by default.** The monitor never writes to your node unless you enable
  individual actions, with accounts on and a typed confirmation per call.
- **A good guest.** Every request goes through one prioritised, batched lane per node. It
  keeps at most `rpc.maxInFlight` calls in flight (four by default; set
  `"rpc": {"maxInFlight": 1}` on a node that really is single-threaded), with their starts
  spaced and a calls-per-second ceiling, so the monitor never floods your node's RPC threads.
  It would rather skip a poll than slow your node down.
- **Honest data.** A missing figure is shown as missing, never as zero; stale data looks
  stale; inferred numbers are labelled as inferences; every figure's source is listed on
  the Node & RPC page.
- **Zero dependencies.** Node built-ins on the server; vanilla ES modules and hand-written
  canvas rendering in the browser. No build step, no CDN, nothing fetched from third
  parties by your browser.

## Security at a glance

- **Hardened out of the box** — it listens on `127.0.0.1` only and requires sign-in: the
  first start creates an `admin` account and prints its password once. Accounts, roles,
  sessions, CSRF protection and a per-user audit trail are on. Reach it from another machine
  over an SSH tunnel, or bind a LAN address (`BLOCKYARD_BIND`) when you decide the LAN may
  see it; open, read-only access with no account is a choice (`BLOCKYARD_AUTH=0`), announced
  at boot.
- **HTTPS by default** — the first start makes the monitor its own certificate (no
  dependencies: the X.509 is written by hand), and every listener serves it; a certificate of
  your own with `BLOCKYARD_TLS_CERT` / `BLOCKYARD_TLS_KEY`, or `BLOCKYARD_TLS=0` behind a
  proxy that terminates TLS.
- **Where it listens is your decision** — `127.0.0.1`, a LAN address, a VPN address, or
  several.
- **No outbound connections out of the box**: a fresh install talks to nothing but your node.
  The one exception is opt-in — a checkbox, **Display settings → Markets & Price → Enable
  market polling**, turns on the exchange feed for the Markets and Kiosk tabs, Overview's price
  line and the explorer's dollar figures, and even then the server asks the exchanges only while
  someone is looking. `BLOCKYARD_MARKETS=0` removes the feed so that no checkbox can turn it on.
  The weather ribbon on Overview and Kiosk is opt-in the same way (**Display settings → Weather →
  Enable weather**, forecasts from Open-Meteo, radar from RainViewer, no keys); `BLOCKYARD_WEATHER=0`
  removes it. A street map of your place is one click, once: **Display settings → Weather → Build
  street map** has the server cut the OpenStreetMap tiles within 60 km out of Protomaps' planet
  archive into `data/map/` (about 150-200 MB for a city at zoom 15, a minute or two; the same as
  `node scripts/map-extract.mjs --lat <lat> --lon <lon>`), and the Weather tab's map draws streets,
  buildings and names from that file ever after -- no map-tile server, no key, nothing fetched. A
  **fetch streets** button on the map (or, if you tick **Auto-fetch streets**, a five-second rest on
  an uncovered area) adds the area on screen the same way.

Details in [docs/SECURITY.md](docs/SECURITY.md). To report a vulnerability, see
[SECURITY.md](SECURITY.md).

## Development

```bash
npm run dev          # fake node doing a simulated sync, port 18088
npm run setup        # interactive install: read bitcoin.conf, check the node, write config/local.json
npm run check        # the same checks (every call timed) against every configured node; exits 1 on a FAIL
npm test             # 1606 unit tests (node:test, no dependencies)
npm run smoke        # boots the real server and checks the HTTP contract
npm run counts:fix   # keep the documented test count in step with the suite
```

See [CONTRIBUTING.md](CONTRIBUTING.md) for the project's rules (CSP, canvas, privacy,
RPC etiquette) and [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for how it fits together.

## Status

Version **0.1.6** (2026-11-28) — local weather, opt-in: a ribbon on Overview and the Kiosk, and a
Weather tab whose map opens on your town, zooms out to a globe, carries radar and forecast over the
world's coasts, borders and main roads, and -- once you press **Build street map** -- the streets of
your place from an OpenStreetMap extract the monitor keeps for itself; the top bar is a Finder-style
menu bar, 28 px. Still on the **Simple** renderer by default, with Software and WebGL one click away;
the mempool pushed to the browser as it changes; quality flags that clear when their cause does. Pre-release software: the
word is meant literally. Releases are published on GitHub only — the repository and its
[releases](https://github.com/BobClawblaw/blockyard/releases); the npm package is retired — and announced on
[bitcointalk](https://bitcointalk.org/index.php?topic=5594141.msg67144312) — questions, bug
reports and reviews are welcome there and in [issues](https://github.com/BobClawblaw/blockyard/issues).
It ships **hardened**: bound to this machine, sign-in on, HTTPS with a certificate it makes itself,
and **zero telemetry** — no outbound connection to anyone but your node until you tick the market
polling switch yourself.
The test suite is
comprehensive (1606 tests, plus a live smoke run), the monitoring side is solid, and the
explorer's biggest gap is closed: **address history and balances**, which Bitcoin Core cannot
answer at any setting, now come from an **address index BlockYard builds itself** from the
node's block and undo files and keeps current as blocks arrive. It is checked against the node
(every balance equal to `scantxoutset`, to the satoshi) and costs a few hours on the default four
workers (~30 minutes on 16) and 124 GB of disk, built in the background the first time BlockYard starts and paced so the node's
RPC stays responsive; without one, the address page says *not indexed* rather than showing a
zero. An address's unspent outputs are listed too (for a history of up to 100 transactions).
What it does not yet have: an address's mempool transactions.

Everything here was written by an AI directed by a human, and audited by AI:
[docs/SECURITY-AUDIT.md](docs/SECURITY-AUDIT.md),
[docs/SECURITY-AUDIT-2026-09-14.md](docs/SECURITY-AUDIT-2026-09-14.md),
[docs/SECURITY-AUDIT-2026-09-16.md](docs/SECURITY-AUDIT-2026-09-16.md) and
[docs/SECURITY-AUDIT-2026-09-19b.md](docs/SECURITY-AUDIT-2026-09-19b.md) are the audits, findings
and remediation included. The test suite runs in CI on Ubuntu and macOS (Node 22 and 24);
a real install has been done on macOS (Core 29.1) and Linux. Windows is not supported.
[docs/DEFECTS.md](docs/DEFECTS.md) lists four open items, honestly stated, with the
measurements behind each. Read it before deploying: several are node-capability limits
rather than bugs, and knowing which is which matters.

## Acknowledgements

The block-space view and the explorer are inspired by the look of
[mempool.space](https://mempool.space); the markets tab by
[bitcoinity.org](https://data.bitcoinity.org). Market data comes from the public APIs of
Coinbase, Kraken, Bitstamp, Bitfinex, Gemini and OKX. The mining-pool labels shipped in
`config/pool-map.json` are mempool.space's curated
[mining-pools](https://github.com/mempool/mining-pools) list (MIT, 151 pools).

## License

Apache License 2.0 — see [LICENSE](LICENSE) and [NOTICE](NOTICE). The block-space packer and feerate palette are an original implementation (public/js/blockpack.js, public/js/feepalette.js), inspired by the look of mempool.space but containing none of its code.

---

<sub>If BlockYard is useful to you: `bc1q249cv27lc2q7y0x53vkczgfvvgsjzhwxwv42gc`</sub>
