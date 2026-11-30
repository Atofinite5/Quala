# Bolo Bill — Voice-first billing counter for Indian shopkeepers

**One-line pitch:** Bolo Bill lets a busy kirana / hardware / paint / electrical shopkeeper make a full bill just by speaking Hinglish — no typing, no paper slip, no maths mistakes.

**Theme:** Livelihoods and small business (Build for Bharat, Scaler × Wispr Flow, Round 2).
**Team:** Team Quala.

## The problem

1. At rush hour a shop serves 25–35 customers an hour, but typing a bill takes 45–60 seconds each.
2. So shopkeepers fall back to paper slips ("kachha parchi") — calculation errors, untracked stock, and 4–7% daily revenue leakage.
3. Their hands are busy (weighing goods, lifting paint buckets, dusty/greasy), and they speak fast code-mixed Hinglish with local units ("dabba", "patti", "nag", "kilo").

## How voice is used

The shopkeeper taps one big mic button (or holds Space) and speaks naturally, e.g. *"Asian Paint ek dabba, do packet M-Seal"*. The browser Web Speech API (hi-IN, with an en-IN toggle) turns speech into text; a hand-written Hinglish parser extracts items, Hindi/English number words, units and rates; a fuzzy matcher finds the item in the shop's catalogue; the bill appears live with a huge total. Corrections are also by voice — *"brush hata do"*, *"tape teen kar do"*, *"rate 25 karo"*, *"nahi, teen"* — and *"bill bana do"* finalises the bill with a UPI QR code and a printable receipt. Typing is only a fallback (manual search box + clickable demo phrases that run through the exact same code path as speech).

## Quick start

```bash
docker compose up --build
```

Then open **http://localhost:3000 in Chrome** and allow microphone access. No `.env` file and no API key is needed — the full flow works with zero keys. No mic? Click the **Demo phrases** at the bottom of the page; they drive the same voice code path.

To create a public Cloudflare Quick Tunnel link, run:

```bash
docker compose up --build -d
docker compose logs -f cloudflare-tunnel
```

Open the `https://....trycloudflare.com` URL printed in the tunnel logs. Quick Tunnel links are temporary and can change when the tunnel container restarts.

Without Docker:

```bash
npm install
npm test
npm start   # then open http://localhost:3000
```

## Environment variables

| Variable | Default | Without it |
|---|---|---|
| `PORT` | `3000` | App listens on 3000 |
| `SHOP_NAME` | `Bolo Bill Store` | Default shop name is used |
| `SHOP_UPI_ID` | `bolobill@upi` | Demo VPA is used in the UPI QR |
| `OPENAI_API_KEY` | *(empty)* | No server STT; browser voice + offline parser are used. UI shows "AI key not set — using offline parser" |
| `SARVAM_API_KEY` | *(empty)* | Same as above; if set, server STT is offered as an option |

Copy `.env.example` to `.env` to change any of these. Never commit a real `.env` or real keys (`.env` is gitignored). `docker-compose.yml` uses `env_file: required: false` and `${VAR:-default}` so it starts fine with no `.env` at all.

## Demo script — 5 sentences to speak (or click)

1. `Asian Paint ek dabba, do packet M-Seal` — two items in one breath (Apex vs Tractor is ambiguous on purpose; answer "ek" or "do").
2. `nahi, teen` — changes the last item's quantity to 3.
3. `twenty meter wire, paanch switch` — English numbers + meter unit.
4. `M-Seal hatao` — removes an item by voice.
5. `bill bana do` — shows the UPI QR for the exact total; then tap **Cash mila** / **UPI mila** to save the bill and print the receipt.

More commands: `last wala hatao` · `tape teen kar do` · `rate 25 karo` · `chawal kitne ka?` (price only, adds nothing) · `sab cancel` (asks "Pakka?" then say `haan`).

## Tech stack

- **Server:** Node 20 + Express, one container, serves the static frontend and a small JSON API (`/api/health`, `/api/catalogue`, `/api/bills`, `/api/export`, `/api/qr`, `/api/stt`).
- **Frontend:** Plain HTML/CSS + vanilla JS modules (no framework, no build step). Big touch targets, readable from 1 metre.
- **Storage:** JSON files in `/app/data` (Docker volume) — `catalogue.json` seed (~40 items), `bills.json` sales log. No external database.
- **Money:** Integer paise everywhere, never floats. GST is computed per item and rounded to the paise.
- **Speech:** Browser Web Speech API (default, no key) + optional server STT proxy (Sarvam / OpenAI Whisper) when a key is set. TTS via `speechSynthesis` (hi-IN voice if present).
- **QR:** `qrcode` npm package, generated server-side from a standard `upi://pay?pa=…&pn=Bolo Bill&am=…&cu=INR` string.
- **Excel:** `xlsx` npm package, served locally at `/vendor/xlsx.full.min.js` (no CDN). Export is CSV and `.xlsx`.

## Architecture (5 lines)

1. Mic / demo phrase → `speech.js` (Web Speech, interim + final, auto-restart) → `app.js` dispatcher.
2. `parser.js` splits segments and extracts product text, qty, unit and rate (Hindi + English number words).
3. `matcher.js` normalises + transliterates Devanagari and fuzzy-matches aliases (token Levenshtein ≤ 2, score 0–1); ambiguous matches pause for a spoken "ek / do / teen".
4. `billing.js` keeps the cart and computes subtotal / GST / total in integer paise; `upi.js` builds the UPI string.
5. `server/index.js` persists bills, decrements stock, serves the QR data URL and the CSV/XLSX export.

## Third-party dependencies and their risks

| Dependency | Risk |
|---|---|
| `express` 4.21.2 | Mature, low risk. Pinned. |
| `qrcode` 1.5.4 | Local generation, no network. Low risk. |
| `xlsx` 0.18.5 | Pinned. Known prototype-pollution history in older versions; here it only reads files the shopkeeper uploads and writes exports, and it is never fed untrusted network data. |
| Web Speech API (browser) | Sends audio to Google, needs internet, hi-IN accuracy varies with accent and noise. Mitigated by the noise gate, demo phrases, and manual fallback. |
| Sarvam / OpenAI (optional) | Only used if the shopkeeper sets a key. Keys are never committed; without one the app works fully offline-parser mode. |

No CDN scripts are used at runtime — every library is installed via npm and served locally.

## Known limitations

- Web Speech works best in Chrome/Edge; other browsers show a clear banner and the demo phrases + manual entry still work.
- Speech recognition needs internet (audio is sent to Google's servers); the parser itself is fully offline.
- Fuzzy matching can confuse near-duplicates — that is why ambiguous rows ask "Apex ya Tractor?" instead of guessing.
- The catalogue seed is a demo list (~40 items); a real shop should import its own `.csv` / `.xlsx` inventory.
- Receipt printing assumes a 58mm/80mm thermal printer via the browser's print dialog; layout may vary by printer.
- Server STT (Sarvam/OpenAI) is a thin proxy and has not been load-tested; it is optional and off by default.

## Tests

```bash
npm test   # node:test — parser (20 tests) + matcher/billing (13 tests)
```

## License

MIT — see `LICENSE`.
