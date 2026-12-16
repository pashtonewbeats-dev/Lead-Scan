# Expozentra Lead Capture — Desktop, Android & iOS

> **10 December 2026 — Lead Scanning Pro (v5).** Plans per company, organizer rules, the lead form (organizer default +
> each company's own form, Quick / Full capture, required questions, show/hide rules, consent text), "Needs details",
> deleted-leads bin, device limits per plan. The database is `database/140-lead-scanning-pro.sql` in the ExpoZentra
> portal folder (run once, after 93). See INSTALL-LEAD-SCANNING-PRO.md in the package.
> **The server functions in `supabase/functions` are NOT to be deployed again**: the November functions on your
> Supabase stay as they are (this app works with them). The folder is here only because the app uses `_shared/lead-core.js`.

One codebase for:

- **Desktop web app** (Chrome, Edge, Firefox, Safari), hosted on Hostinger
- **Android** and **iOS** apps built with Capacitor from the same code

It plugs into your **existing Expozentra portal database**. Your portal tables are only read, never changed; every new table starts with `lc_`.

---

## 1. Who can use it (taken from your portal)

| Portal table | Person | In the scanner app |
|---|---|---|
| `platform_admins` | Expozentra super admin | Organizer view for every event; can capture for any company |
| `team_members` (+ `team_member_events`) | Organizer staff of an instance | Organizer view for their events (instance admin, "all events", or linked events). Blocked members are refused |
| `company_users` | Exhibitor users | Capture and manage leads for their own company only |
| `lc_staff` (new) | Temporary booth staff | Joined by scanning a booth QR from their company admin |

- Exhibitors are matched by `company_users.user_id` **or by their sign-in email**. Exhibitors without a Supabase password use **"Email me a sign-in code"**.
- `company_users.role` mapping: `admin`, `owner`, `primary`, `manager` → company admin; `sales` → sales manager; anything else → staff. Change `lc_map_company_role()` in migration 002 if your role names differ.
- Organizers see **totals only** (leads per company, scans per hour, methods). Individual lead records need an explicit grant by an instance admin: `select lc_grant_lead_access(<event_id>, 'person@email.com', 'reason');`. Every view is logged in `lc_audit_log`.
- Companies never see each other's leads.

How companies link to events: `companies.event_id` (text) is matched to `events.event_key`, `events.slug` or `events.id`. The booth number comes from `signup_registrations.booth_id` if present, otherwise "Main". A lead-capture booth is created automatically the first time someone opens the scanner for a company.

## 2. What is in this folder

```
expozentra-lead-capture/
├── supabase/
│   ├── migrations/
│   │   ├── 20261106000001_lc_schema.sql      new lc_ tables (leads, scans, notes, tasks, devices…)
│   │   ├── 20261106000002_lc_access_rls.sql  roles from your portal tables, triggers, security rules
│   │   └── 20261106000003_lc_functions.sql   app functions, dashboards, organizer reports, file storage
│   ├── setup_event.sql                        turn on lead capture for an event + checks
│   └── functions/
│       ├── _shared/lead-core.js   shared by server AND app: phone/email cleanup, vCard, card parser, scoring
│       ├── _shared/common.ts      sign-in check, booth permission check, audit
│       ├── _shared/badge.ts       badge QR formats + consent-aware visitor lookup
│       ├── submit-lead/           save a lead (no duplicates on retry, duplicate check, consent, score)
│       ├── resolve-badge/         preview a badge scan
│       ├── join-booth/            booth QR join + device registration
│       └── ocr-card/              business card reading (Google Cloud Vision, not used by the app now)
└── app/                           the scanner app (Vite + plain JavaScript)
```

## 3. Install / update steps

All commands run in the VS Code terminal.

### A. Database (once)

```
cd expozentra-lead-capture
npx supabase link --project-ref drzqfryewmeczbdbxkcl
npx supabase db push
```

`db push` asks to apply 3 files — answer **Y**. It only adds `lc_` tables and functions.

> If `db push` says the remote has migrations that are not in your folder (your portal was built in the dashboard), run
> `npx supabase migration repair --status reverted <listed versions>` only if you are sure, **or** simply paste the three files
> into **SQL Editor** one after another (001, 002, 003) and click Run. Both give the same result.

Then open `supabase/setup_event.sql`, change `7` to your event id, and run it in **SQL Editor**. The checks at the bottom show the companies linked to that event and how your `company_users` roles are mapped.

### B. Server functions

```
npx supabase functions deploy submit-lead
npx supabase functions deploy resolve-badge
npx supabase functions deploy join-booth
npx supabase functions deploy ocr-card
npx supabase secrets set ALLOWED_ORIGINS="https://yourdomain.com,capacitor://localhost,https://localhost,http://localhost:5173"
```

Business card reading needs no setup and no key: the app reads cards on the device with Tesseract.js (English / Latin letters). The `ocr-card` function is no longer called by the app.

### C. The app on your computer

```
cd app
npm install
npm run dev
```

`app/.env` must contain:

```
VITE_SUPABASE_URL=https://drzqfryewmeczbdbxkcl.supabase.co
VITE_SUPABASE_ANON_KEY=<anon public / publishable key>
```

After changing `.env`, stop the app (Ctrl+C) and run `npm run dev` again.

### D. Desktop on Hostinger

```
npm run build
```

Upload the **contents** of `app/dist` to `public_html/leads/` and add a menu link in the portal to `https://yourdomain.com/leads/`. HTTPS must be on (cameras and encryption need it). Add the address to Supabase **Authentication → URL configuration**.

### E. Android

```
npx cap add android
npm run android
```

`android/app/src/main/AndroidManifest.xml`:

```xml
<!-- before <application> -->
<uses-permission android:name="android.permission.CAMERA" />
<uses-permission android:name="android.permission.NFC" />
<uses-feature android:name="android.hardware.nfc" android:required="false" />
<uses-feature android:name="android.hardware.camera" android:required="false" />
<!-- inside <application> -->
<meta-data android:name="com.google.mlkit.vision.DEPENDENCIES" android:value="barcode_ui" />
```

Test on a real phone. Zebra/Honeywell scanners: set output to "keyboard wedge + Enter".

### F. iOS (needs a Mac + Apple Developer account)

```
npx cap add ios
```

1. `ios/App/Podfile` → `platform :ios, '15.5'`, then `cd ios/App && pod install`
2. `ios/App/App/Info.plist`:

```xml
<key>NSCameraUsageDescription</key>
<string>Scan visitor badges and business cards at your booth.</string>
<key>NFCReaderUsageDescription</key>
<string>Read visitor NFC business cards.</string>
```

3. Xcode → Signing & Capabilities → **+ Capability** → Near Field Communication Tag Reading
4. `npm run ios`

## 4. Features

| Area | Desktop | Android | iOS |
|---|---|---|---|
| Badge QR | Webcam, USB scanner, QR from image | Native scanner, Bluetooth scanner | Native scanner, Bluetooth scanner |
| Rapid scan mode | Yes | Yes | Yes |
| Business card OCR with green/yellow/red review | Webcam or upload | Camera (never saved to gallery) | Camera |
| NFC (vCard / MeCard / URL) | USB reader in keyboard mode | Yes | Yes (tag reading only) |
| Manual entry | Yes | Yes | Yes |
| Offline capture + automatic sync | Yes | Yes | Yes |
| Organizer: event totals, help-desk capture for any company | Yes | Yes | Yes |
| Booth QR for temporary staff, remote device sign-out | Yes | Yes | Yes |
| Qualification, custom questions, score, Hot/Warm/Cold | Yes | Yes | Yes |
| Leads list, filters, bulk status/assign, CSV export, details, notes, tasks | Yes | Yes | Yes |

## 5. Badge QR formats (`lc_qr_formats`)

| format_type | Badge content | config |
|---|---|---|
| `plain_id` | `000123` | `{}` |
| `prefix_id` | `EXZ-000123` | `{"prefix":"EXZ-"}` |
| `url_param` | `https://reg.site/b?vid=000123` | `{"param":"vid","host":"reg.site"}` |
| `json_field` | `{"visitor":{"id":"000123"}}` | `{"field":"visitor.id"}` |
| `regex` | `V-000123-2026` | `{"pattern":"^V-(\\d+)-","group":1}` |
| `signed_hmac` | `000123.<hmac>` | `{"secret_env":"QR_SECRET_EXPO26"}` + `npx supabase secrets set QR_SECRET_EXPO26=...` |

A visitor's own digital-card QR (vCard / MeCard) works without any setup.

## 6. Test checklist before an event

- [ ] Exhibitor of company A signs in (email code) → sees only company A → cannot see company B leads
- [ ] Organizer (team member) sees the event under **Organizer**, sees totals, no lead rows
- [ ] Blocked team member sees nothing
- [ ] Organizer picks a company → captures a lead on its behalf → the company sees it
- [ ] Same badge scanned twice → "already your lead", no second lead
- [ ] Airplane mode: capture 3 leads → reconnect → they sync; a card photo is read and waits in **Sync** for review
- [ ] Company admin: **Settings → Create booth QR** → temporary staff joins with it
- [ ] Admin signs out a device remotely → it wipes its data on next sync
- [ ] CSV export opens in Excel with Arabic/Urdu names intact
- [ ] Load test with your expected number of simultaneous scanners

## 7. Not built yet

| Item | Note |
|---|---|
| Organizer dashboard inside the main portal | Totals are in the scanner app; SQL functions `lc_event_summary`, `lc_leads_by_company` can feed the portal |
| Excel (.xlsx) / PDF export | CSV works and opens in Excel |
| Push notifications, voice notes, kiosk mode, meeting booking | Columns/types ready |
| Desktop NFC helper app | Protocol in `app/src/capture/nfc.js` |
| Email / WhatsApp automation, AI summaries | Check `lc_lead_consents` before sending |
| Card-image retention clean-up job | `lc_lead_attachments.delete_after` is filled in |

## 8. Hardening before production

1. Phones: keep the sign-in token in Keychain/Keystore (secure-storage plugin) instead of WebView storage.
2. Windows/Linux Chrome has no built-in QR detector; the polyfill downloads a WASM file once. Open the scanner while online before the event.
3. Add rate limits on `submit-lead` and `ocr-card`.
4. Test `@exxili/capacitor-nfc` on your target phones.
5. Run `npm outdated` before building mobile apps.
