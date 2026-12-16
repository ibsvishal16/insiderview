# Insiderview Mobile — Google Play Store Release Kit & Real-Device QA Handbook

This guide covers everything needed to take **Insiderview Mobile** (`com.insiderview.mobile`) from signed build to Google Play Store production approval with Firebase background push alerts, clean Data Safety compliance, and 12-tester closed testing sign-off.

---

## 1. Dual Android Build Flavors (`play` vs `direct`)

Insiderview Mobile separates sideload and Play Store builds automatically in `android/app/build.gradle`:

| Flavor | Gradle Task | Output Artifact | `REQUEST_INSTALL_PACKAGES` | Self-Update Behavior |
| :--- | :--- | :--- | :--- | :--- |
| **`play`** | `npm run mobile:aab` (`bundlePlayRelease`) | `app-play-release.aab` | **OMITTED (Play Compliant)** | Managed via Google Play Store (`ALLOW_SELF_UPDATE = false`) |
| **`direct`** | `npm run mobile:release` (`assembleDirectRelease`) | `app-direct-release.apk` | Included (`src/direct/AndroidManifest.xml`) | Direct in-app GitHub APK installer (`ALLOW_SELF_UPDATE = true`) |

Every git tag push (`v*`) builds **both** signed artifacts in GitHub Actions (`.github/workflows/release.yml`):
- **`android-release`** -> `Insiderview-Mobile-<version>.apk` (GitHub Release / in-app updater)
- **`android-play-aab`** -> `Insiderview-Mobile-<version>-play.aab` (upload directly to Google Play Console)

---

## 2. Firebase Background Push Alerts Setup (B5 — Killed-App Alerts)

All Android Capacitor (`@capacitor/push-notifications`) and Cloudflare Edge Worker FCM HTTP v1 dispatch code (`cloudflare/worker/src/pushNotifications.ts` + 5-minute alert cron) is already wired. To activate live killed-app push delivery:

### Step A — Create Firebase Android App (`com.insiderview.mobile`)
1. Open [Firebase Console](https://console.firebase.google.com/) -> Create / Select project -> **Add Android App**.
2. Package name: **`com.insiderview.mobile`**
3. Download **`google-services.json`**.
4. Place a local copy at `android/app/google-services.json` (gitignored — NEVER commit secrets to git!).
5. Add GitHub Actions secret **`ANDROID_GOOGLE_SERVICES_BASE64`**:
   ```powershell
   [Convert]::ToBase64String([IO.File]::ReadAllBytes('e:\Insiderview-Desktop\android\app\google-services.json')) | Set-Clipboard
   ```
   Paste into GitHub Repo -> *Settings -> Secrets and variables -> Actions -> `ANDROID_GOOGLE_SERVICES_BASE64`*.

### Step B — Configure Cloudflare Worker FCM HTTP v1 Secret
1. In Firebase Console -> *Project Settings -> Service Accounts* -> **Generate new private key** (downloads a `.json` file).
2. Upload that JSON as a Cloudflare Worker secret:
   ```powershell
   cd e:\Insiderview-Desktop\cloudflare\worker
   Get-Content -Raw 'C:\path\to\firebase-service-account.json' | npx wrangler secret put FCM_SERVICE_ACCOUNT_JSON
   npx wrangler deploy --keep-vars
   ```
3. Verify inside Insiderview Mobile -> **Menu -> Alert Notifications & Vitals -> Background Push (FCM)** -> tap **Test Push**.

---

## 3. Upload Keystore Backup & Play App Signing

> **CRITICAL:** Never lose `android/insiderview-release-upload.jks` or `android/keystore.properties`. Back them up to an encrypted password manager / offline USB drive immediately.

Extract your SHA-1 / SHA-256 fingerprints (needed for Play App Signing & Google OAuth verification):
```powershell
keytool -list -v -keystore e:\Insiderview-Desktop\android\insiderview-release-upload.jks -alias insiderview-upload
```

Upload `.aab` to Play Console:
1. Build locally (`npm run mobile:aab`) or download **`android-play-aab`** artifact from GitHub Actions.
2. In Play Console -> *Testing -> Closed testing* -> **Create new release** -> upload `Insiderview-Mobile-<version>-play.aab`.
3. Enable **Play App Signing** (Google manages the final distribution key; your `.jks` acts as the Upload Key).

---

## 4. Google Play Data Safety Form — Exact Answers

- **Does your app collect or share any of the required user data types?** -> **Yes**
- **Is all of the user data collected by your app encrypted in transit?** -> **Yes** (HTTPS / TLS 1.3 + JWT Edge Auth)
- **Do you provide a way for users to request that their data is deleted?** -> **Yes** *(ensure In-App Account Deletion + web deletion URL are live before production submission)*

| Data Category | Data Type | Collected? | Shared with 3rd Parties? | Purpose |
| :--- | :--- | :---: | :---: | :--- |
| **Personal Info** | Email address, Display name | Yes | No | Account management, Cloud Sync auth |
| **App Activity** | Watchlists, Drawings, Indicators, Alerts, Paper positions | Yes | No | App functionality (Cross-device sync) |
| **App Info & Performance** | Crash logs, Startup TTID, Long-task diagnostics | Yes (PII-scrubbed) | No | Analytics / Crash prevention |
| **Device or Other IDs** | Anonymous `deviceId`, FCM push token (optional) | Yes | No | Push notifications, Sync device identity |
| **Financial Info** | Payment cards, Bank accounts, Real trading funds | **No** | **No** | App performs 100% simulated paper trading only |

---

## 5. Play Store Listing Copy & Assets Spec

- **App Name (max 30 chars):** `Insiderview: Pro Charts & F&O`
- **Category:** Finance (or Tools)
- **Short Description (max 80 chars):**
  `120Hz multi-asset charts, NSE Option Chain & Greeks, Scanners & Paper Trading.`
- **Full Description Highlights:**
  - High-refresh (up to 120Hz) candlestick charting across NSE/Indian equities, Options, Crypto & Global Forex
  - MetaTrader-style draggable Limit, Stop-Loss & Take-Profit chart lines with live P&L & R:R preview
  - NSE & CoinDCX Option Chain with live Greeks (IV, Delta, Theta, Gamma, Vega), PCR, Max Pain & L2 Depth
  - Institutional NSE Scanners: Sector Rotation, FII/DII Money Flow & EOD Delivery Accumulation
  - 4 isolated simulated Paper Trading accounts (NSE INR, Exness USD, CoinDCX INR, Binance USD) with real fee & Theta decay simulation
  - Cross-device Cloud Sync across Desktop, Web & Android
- **Mandatory Financial Disclaimer (include in Store Description + App):**
  > *Disclaimer: Insiderview provides market charting, analytics, and 100% simulated paper trading strictly for educational and analytical purposes. No real-money orders are executed inside the app, and nothing presented constitutes SEBI-registered investment or financial advice.*
- **Graphic Assets Required:**
  - App Icon: `512 × 512 px` PNG (32-bit, no alpha transparency issues)
  - Feature Graphic: `1024 × 500 px` PNG/JPG
  - Phone Screenshots: `4–8` screenshots (`1080 × 2400` or `1080 × 1920`) covering Chart + Order Lines, Option Chain + Greeks, Institutional Scanner, and Paper Trade Accounts
  - 7-inch & 10-inch Tablet Screenshots (optional but boosts Play Store ranking)

---

## 6. Real-Device QA & 12-Tester × 14-Day Closed Testing Checklist (B6 & B7)

Before promoting Closed Testing -> Production on a personal Play Console account (minimum **12 opted-in testers active for 14 consecutive days**):

- [ ] **Mid-Range Phone (4GB RAM, Android 12/13) 30-Min Live Session:** Chart pan/zoom smooth, zero OOM crash, `watchlistQuotes` bounded (<= 400), scanner cache bounded (<= 24).
- [ ] **90Hz / 120Hz AMOLED Phone (Android 14/15/16):** Menu -> *Alert Notifications & Vitals* shows `Display: 90Hz` or `120Hz`; chart pan, pinch-zoom, and SL/TP line drag stay fluid.
- [ ] **Soft Keyboard Overlap Test:** Tap lot input, Alert Target Price, Paper Balance edit, and FYERS fields -> bottom tab bar auto-hides while keyboard is open and active field stays clearly visible above keyboard.
- [ ] **Offline / Airplane Mode Recovery:** Turn Airplane Mode ON -> red offline banner shows cached candles -> turn Airplane Mode OFF -> tap Retry or wait 2s -> live feed & quotes auto-recover without restarting app.
- [ ] **Edge-to-Edge Notch & Landscape Fullscreen:** Rotate to fullscreen chart -> top-right Exit/Timeframe controls clear punch-hole camera cutout cleanly.
- [ ] **Hardware Back Button:** Dismisses MT5 draft lines -> sheets/modals -> fullscreen -> non-chart tab -> minimizes cleanly.
- [ ] **Killed-App FCM Push Test:** Force-stop app, tap *Test Push* or wait for alert crossing -> Android tray notification arrives on `insiderview_price_alerts` channel -> tapping notification opens the exact chart symbol.
- [x] **Policy Final Check (Implemented in `v0.2.0-beta.29`):** In-App 2-step `DELETE` Account flow + hosted `/privacy`, `/terms`, `/account-delete` URLs + Play `.aab` merged manifest verified to contain **zero** `REQUEST_INSTALL_PACKAGES` + BYO 8 Indian Brokers direct connect!
