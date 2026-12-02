# The 0.1.7 announcement

For the BitcoinTalk thread (https://bitcointalk.org/index.php?topic=5594141): the release post for
**0.1.7** (2026-11-28), also covering **0.1.6** which did not have its own thread post.

- `blockyard-0.1.7-announcement.bbcode` - ready-to-post BitcoinTalk SMF BBCode.
- `blockyard-0.1.7-announcement.txt` - Markdown mirror of the same post.
- `talkimg/` - all **12 new graphics**, numbered `01`-`12` in post order, ready to drag-and-drop onto
  [talkimg.com](https://www.talkimg.com) in one batch.

## Images in `talkimg/`

| # | File | Where it appears | Source |
|---|---|---|---|
| 01 | `01-hero-banner.jpg` | Top hero banner | Custom BlockYard v0.1.7 release graphic |
| 02 | `02-explorer-block.jpg` | §1 Block Anatomy, Audit & Multi-Node Parity | Live mainnet Block #977,953 (Core vs. bmc parity + 97.4% Template Match) |
| 03 | `03-explorer-block-xray.jpg` | §2 Embedded 3D & 2D Goggles Block X-Ray | Live mainnet Block #977,953 (400 template-matched txs in 3D Simple mode) |
| 04 | `04-explorer-tx.jpg` | §3 Transaction Forensics & Bidirectional Sankey | Live mainnet tx `5a8ce1…f6c3b7` (heuristics, synced hover, expanded witness) |
| 05 | `05-explorer-address.jpg` | §4 Address QR & Balance History | Live mainnet Satoshi Genesis address (`1A1zP1…`, 67 checkpoints, BIP21 QR) |
| 06 | `06-explorer-home.jpg` | §5 Unified Timeline & Explorer Home | Live mainnet Explorer Home (quick-jump bar, isometric cubes, pool pills) |
| 07 | `07-explorer-pool.jpg` | §5 Mining Pool Page | Live mainnet Foundry USA pool stats & recent attributed blocks |
| 08 | `08-overview.jpg` | §6 v0.1.6 Highlights - Overview | Sanitized Boulder/Berlin overview (`docs/images/overview.jpg`) |
| 09 | `09-weather.jpg` | §6 v0.1.6 Highlights - Local Weather & OSM Map | Sanitized weather tab (`docs/images/weather.jpg`) |
| 10 | `10-kiosk.jpg` | §6 v0.1.6 Highlights - Wall Kiosk | Sanitized kiosk view (`docs/images/kiosk.jpg`) |
| 11 | `11-markets.jpg` | §6 v0.1.6 Highlights - Markets & Depth | Sanitized markets view (`docs/images/markets.jpg`) |
| 12 | `12-settings.jpg` | §6 v0.1.6 Highlights - Display Settings | Sanitized settings drawer (`docs/images/settings.jpg`) |
| 13 | `13-comparison-table.jpg` | Comparison Matrix | High-DPI render of `site/index.html#compare` (`adAMgl.jpg`) |

The four WebGL showcase images at the end of §6 reuse 0.1.3's existing TalkImg links
(`U02Krw.jpg`, `U02bO9.jpg`, `U024iG.jpg`, `U029Nf.jpg`), so they need no re-upload.

## Uploading to TalkImg & filling in the URLs

1. Open [talkimg.com](https://www.talkimg.com) and drag all 12 files from `docs/announcement/0.1.7/talkimg/` onto the uploader in one batch.
2. Copy the 12 direct image URLs (`https://talkimg.com/images/...`) in `01`-`12` order.
3. Replace the 12 `IMAGE-URL-FOR:01-hero-banner.jpg` … `IMAGE-URL-FOR:12-settings.jpg` placeholders in
   `blockyard-0.1.7-announcement.bbcode` (and `.txt`) - or run:

```bash
node -e '
import fs from "node:fs";
const files = [
  "01-hero-banner.jpg","02-explorer-block.jpg","03-explorer-block-xray.jpg","04-explorer-tx.jpg",
  "05-explorer-address.jpg","06-explorer-home.jpg","07-explorer-pool.jpg","08-overview.jpg",
  "09-weather.jpg","10-kiosk.jpg","11-markets.jpg","12-settings.jpg"
];
const urls = process.argv.slice(1);
if (urls.length !== files.length) throw new Error(`Expected ${files.length} URLs, got ${urls.length}`);
for (const p of ["docs/announcement/0.1.7/blockyard-0.1.7-announcement.bbcode", "docs/announcement/0.1.7/blockyard-0.1.7-announcement.txt"]) {
  let s = fs.readFileSync(p, "utf8");
  files.forEach((f, i) => { s = s.replaceAll(`IMAGE-URL-FOR:${f}`, urls[i]); });
  fs.writeFileSync(p, s);
}
console.log("Updated all 12 TalkImg URLs.");
' <url01> <url02> ... <url12>
```

4. Paste `blockyard-0.1.7-announcement.bbcode` into a reply on topic `5594141` and preview before posting.
