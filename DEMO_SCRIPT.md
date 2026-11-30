# Bolo Bill — 2:45 YouTube Demo Script

**Setup before recording:** `docker compose up --build`, open http://localhost:3000 in Chrome, allow the mic, keep the Demo phrases panel visible as a backup. Shop: Bolo Bill Store, UPI `bolobill@upi`.

## 0:00–0:15 — The problem (15s)

- **[Visual]** Busy kirana counter, hands full, paper slips ("kachha parchi") piling up.
- **[Voiceover]** "Rush hour: 30 customers an hour. Typing a bill takes a minute. So the slip is paper, the maths is wrong, and 4 to 7 percent of the day's money quietly leaks away. The shopkeeper's hands are busy — and his language is Hinglish, not a keyboard."
- **[On screen]** "Bolo Bill — bas bolo, bill ban gaya."

## 0:15–1:45 — Live voice billing, with a correction and an ambiguity (90s)

- **[0:15]** Tap the big green mic. Say clearly: *"Asian Paint ek dabba, do packet M-Seal."*
- **[0:30]** The bill appears live. Point out the catch: "Asian Paint" is ambiguous on purpose — Apex vs Tractor. The row turns amber and the app asks: *"Apex ya Tractor? Ek ya do boliye."* Answer **"ek"**. (If the mic mishears, click the numbered suggestion card — same path.)
- **[0:55]** Correction, by voice only: *"nahi, teen"* — the last item's quantity becomes 3. Then *"tape teen kar do"* to change another line.
- **[1:15]** Speak the remaining demo line: *"twenty meter wire, paanch switch"* — English numbers, meter unit, two items in one breath. Point at the huge running total and the GST line.
- **[1:35]** Remove by voice: *"M-Seal hatao"*. Then ask a price without adding anything: *"chawal kitne ka?"* — the app only speaks the price.

## 1:45–2:25 — Bill → UPI QR → receipt → sales log / Excel (40s)

- **[1:45]** Say *"bill bana do"*. The settle screen shows the exact total and a UPI QR code (standard `upi://pay` string, VPA `bolobill@upi`).
- **[2:00]** Tap **Cash mila**. The bill is saved, stock is decremented, and the 58mm receipt appears — tap **Print karo** to show the thermal print CSS.
- **[2:10]** Open **Sales log**: today's bills, total sales, top items. Click **Excel (.xlsx) download** and open the file on screen. Also mention the CSV option and the inventory import (.csv / .xlsx).

## 2:25–2:45 — Fallbacks + next steps (20s)

- **[2:25]** "No mic? No problem." Click a Demo phrase — it runs the exact same code path. Show the manual search box with autocomplete, and the mute / Hindi-English toggle.
- **[2:35]** "No API key needed — the parser is offline. Add a Sarvam or OpenAI key later for better Hinglish." Close: "Bolo Bill, Team Quala — bas bolo, bill ban gaya."
