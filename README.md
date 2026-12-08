# FenBuff Scanner

Persönlicher Aktien-Scanner (FeneroFolio × Buffett) als iOS-Web-App.
Läuft auf GitHub Pages, Daten kommen von Yahoo Finance über einen eigenen Cloudflare Worker.

App: https://benedikt444.github.io/fenbuff-scanner/

## Daten-Worker einrichten (einmalig, kostenlos)

1. Konto auf https://dash.cloudflare.com anlegen (kostenlos, keine Kreditkarte).
2. **Workers & Pages** → **Create** → **Create Worker** (bzw. „Start with Hello World“).
3. Name `fenbuff` → **Deploy**.
4. **Edit code** → gesamten Inhalt durch [`worker.js`](worker.js) ersetzen → **Deploy**.
5. Die angezeigte URL (`https://fenbuff.<name>.workers.dev`) in der App unter ⚙️ Setup eintragen → „Speichern & testen“.

## Dateien

| Datei | Zweck |
|---|---|
| `index.html` | Die App (Scoring, Anzeige, Einstellungen) |
| `worker.js` | Cloudflare Worker: Kurse, MA50/200, RSI, Fundamentals, News von Yahoo |
| `manifest.json`, `sw.js`, Icons | iOS-/PWA-Installation |

Portfolio und Watchlist werden nur lokal auf dem Gerät gespeichert (localStorage), nie im Repo.

Ticker im Yahoo-Format: `AAPL`, `DWS.DE` (Xetra), `OMV.VI` (Wien), `DRO.AX` (Australien), `….L` (London).
