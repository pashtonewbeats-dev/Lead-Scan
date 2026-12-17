# ExpoZentra Lead Scanning: install and test guide (16–17 Dec release)

> AI features: set them up with **AI-SETUP.md** first, then test with Part H.

This guide covers the desktop browser, Android and iOS, online and offline. Work through it in order. Tick each line as you go. If a line fails, note the step number, the device and what you saw, then send that to me.

---

## Part A: Install this release

### A1. Database (Supabase SQL editor)
1. Open `database/142-lead-scanning-autoscan.sql` and run it. (If you ran an earlier copy of 142 today, run this one again. It is safe to run more than once.)
   - If you already have a file numbered 142, save this one as the next free number.
   - Both rows of the output must say `ok = true`.
   - Besides the booth context, it adds:
     - the **scanner access** check, which reads the company's access from the portal
     - the **duplicate check** that runs before a scan is saved
2. Don't run these two app migrations again, now or later:
   - `20261212000000_lc_booth_context_event_logo.sql`
   - `20261212000001_lc_booth_context_user_name.sql`

   They replaced the booth context with an older copy. That copy lost the plan, the organizer controls and the lead form, which is why custom questions didn't show. File 142 puts all of that back and keeps the event logo and the first-name greeting.
3. Check it:
   ```sql
   select position('lc_form_effective' in pg_get_functiondef('public.lc_booth_context(uuid)'::regprocedure)) > 0 as has_form;
   ```
   Expected result: `true`.

### A1b. Portal (app.expozentra.com)
Copy these two files over the same files in your portal project, then upload them:
- `portal/js/admin/pages/lead-scanning-admin.js`
- `portal/css/admin/lead-scanning-pro.css`

They add a **Scanner access** column to Event Setup › Lead Scanning › **Companies**, with these choices:
- **Normal rule**
- **Always allow**
- **Block**

### A2. Replace the app code
Copy `app/src` from this zip over your project's `app/src`. Leave `node_modules`, `android`, `ios` and `.env` as they are.

| File | What changed |
|---|---|
| `ui/scanner.js` | Rewritten: auto-save scanning, live scan list, the new capture form, glitch fixes |
| `capture/qr.js` | Native live scanning on Android and iOS (camera stays open), torch |
| `offline/sync.js` | Background card reading, follow-up tasks from the form |
| `ui/leads.js` | “Details” from the scan list opens the questions directly |
| `ui/dom.js` | Bottom-sheet form on phones |
| `main.js`, `ui/auth.js` | Language support put back (the menu, the sign-in screen and a language picker). Companies without access in the portal are shown locked, with the reason. Access is checked again every 5 minutes and before every sync |
| `offline/dupe.js`, `ui/update-dialog.js` | New: the “Already in your leads – update it?” check |
| `ui/queue.js` | Sync tab: “Already a lead – new info” items to decide on |
| `styles.css` | Your purple theme plus the styles for the new screens |
| `i18n.js`, `i18n-strings.js`, `ui/media.js`, `ui/lead-form-builder.js`, `ui/settings.js` | From the 11 Dec package (languages, photo/voice/signature questions, CRM). Your upload didn't have them yet |

Your own changes are all kept:
- Branding, logo and first-name greeting
- No-access screen
- Skeleton loading and animations
- Barcode formats
- Rescan bar
- Locked companies list

### A3. Build
```bash
cd app
npm install
npm run build          # web build into dist/
npx cap sync           # copies dist/ + plugins into android/ and ios/
```
- Desktop or web test: `npm run dev`, then open the URL it shows.
- Use Chrome or Edge. Safari also works, but webcam barcode reading is slower there.

---

## Part B: Phone set-up (once)

### B1. Android
1. If there is no `android` folder yet, run `npx cap add android`.
2. In `android/app/src/main/AndroidManifest.xml`, check that these lines are inside `<manifest>`:
   ```xml
   <uses-permission android:name="android.permission.CAMERA" />
   <uses-permission android:name="android.permission.RECORD_AUDIO" />
   <uses-permission android:name="android.permission.MODIFY_AUDIO_SETTINGS" />
   <uses-permission android:name="android.permission.NFC" />
   <uses-feature android:name="android.hardware.camera" android:required="false" />
   <uses-feature android:name="android.hardware.nfc" android:required="false" />
   ```
3. Run `npx cap open android`. In Android Studio, plug in a phone with USB debugging on and press **Run ▶**.
4. Use a real phone. The emulator has no real camera or NFC.
5. To debug, open Chrome on the computer and go to `chrome://inspect`. Your phone's WebView is listed there; click **inspect** to see the console.

### B2. iOS (needs a Mac with Xcode)
1. If there is no `ios` folder yet, run `npx cap add ios`.
2. In `ios/App/App/Info.plist`, add these keys:
   ```xml
   <key>NSCameraUsageDescription</key><string>Scan visitor badges and business cards.</string>
   <key>NSMicrophoneUsageDescription</key><string>Record voice notes about a lead.</string>
   <key>NSPhotoLibraryUsageDescription</key><string>Pick a photo of a badge or business card.</string>
   <key>NFCReaderUsageDescription</key><string>Read visitor NFC badges.</string>
   ```
3. Run `npx cap open ios`. In Xcode, go to **Signing & Capabilities**:
   - Choose your team.
   - Add **Near Field Communication Tag Reading**.
4. Plug in an iPhone and press **Run ▶**. NFC needs an iPhone 7 or newer.
5. To debug, use Safari on the Mac: **Develop › [your iPhone] › the app**. You may need to switch on **Settings › Safari › Advanced › Web Inspector** on the iPhone first.

### B3. Test data
In the portal, set up the following:
- One event with lead scanning switched on.
- One exhibitor company with a Pro or Enterprise plan.
- A lead form with:
  - one required question
  - one question that only shows for a certain answer (a show-if rule)
  - one photo question
- Badge QRs of at least 3 registered visitors. Print them, or show them on another screen.
- One QR that is **not** a badge, such as a website link.
- 2 business cards.

---

## Part C: Tests: online

Run each group on **Desktop (Chrome)**, **Android** and **iPhone**. Expected results are in *italics*.

### C1. Sign in and booth
| # | Do this | Expected |
|---|---|---|
| 1 | Sign in with a company user | *The company list opens; locked companies show as locked* |
| 2 | Pick the company | *Home shows the event logo, “Good morning, <first name>”, today's numbers* |
| 3 | Change the language on the sign-in screen (e.g. العربية) | *Texts change; Arabic and Urdu go right-to-left* |
| 4 | Sign in as a temporary staff member with the booth QR / code | *Joins the booth; can scan but not see Settings › Team* |

### C2. Auto-save scanning (the switch is ON by default)
| # | Do this | Expected |
|---|---|---|
| 1 | Scan › **Scan badge QR** | *Desktop: webcam opens in the page. Phone: full-screen camera with a frame, ✕ and 💡* |
| 2 | Show badge 1 | *Beep or vibration, a green flash, and a new row “Looking up the visitor…” that becomes the visitor's name with **Saved** within about a second* |
| 3 | Keep holding badge 1 in front of the camera for 10 s | *Orange flash “Already scanned” and **no** second row. Before this release, this created duplicate leads* |
| 4 | Show badges 2 and 3 one after the other, without touching anything | *Each one is saved. The camera stays open; it doesn't close and reopen between badges* |
| 5 | Show the website-link QR | *Saved. The link goes into Website; the lead is marked “needs details”* |
| 6 | Tap 💡 (phone) | *The torch turns on and off* |
| 7 | Tap ✕ / **Stop camera** | *A summary toast appears: “Session done: 4 scanned, …”. The list stays on the Scan screen* |
| 8 | On a row, tap 🔥 | *Turns hot. On Leads, that lead shows Hot* |
| 9 | Tap **Undo** on the newest row (within 15 s) | *The row disappears. The lead goes to the Recycle bin (if the organizer allows deleting)* |
| 10 | Tap **Details** on a row | *The lead opens with “Complete details” and its questions* |
| 11 | USB or Bluetooth scanner (desktop): scan a badge without clicking anything | *Same as 2. Each scan is counted once, even after switching auto-save off and on* |
| 12 | **Scan business card** with auto-save on | *“Card saved. It is read in the background.” The row shows “Reading the card…”, then the name from the card* |

### C3. Auto-save OFF: the capture form
| # | Do this | Expected |
|---|---|---|
| 1 | Switch **Auto-save scans** off, then scan badge 1 again after 90 s, or a new badge | *The form opens at once with “Looking up the visitor…”, and the name, company and email fill in a moment later* |
| 2 | Before the details arrive, type an email yourself | *Your email is kept; the look-up does not overwrite it* |
| 3 | Look at the form | *Avatar + name + company at the top; Email and Phone; “More details” for the rest; big 🔥 ☀️ ❄️ buttons with “Suggested: …”* |
| 4 | Answer questions | *“2 of 7 answered”, and the progress bar moves. The show-if question appears only for its answer* |
| 5 | Tap the notes chips “Send brochure” and “Wants a demo” | *The lines are added to Notes; tap again to remove* |
| 6 | Follow up › **Tomorrow** | *After saving, Follow-ups shows “Follow up with <name>” due tomorrow 10:00* |
| 7 | Press **Save & scan next** without answering the required question | *Red outline on that question; message “Answer … or switch to Quick”* |
| 8 | Switch to **Quick**, then **Save & scan next** | *Saved; the camera opens again for the next visitor. The lead is marked “needs details”* |
| 9 | Photo, voice and signature questions | *Take a photo, record 5 s and sign. After syncing, the lead page shows the photo, plays the audio and shows the signature* |
| 10 | Business card with auto-save off | *The form opens with the card picture; the fields fill in when the card is read. Yellow fields need a check* |
| 11 | Card that cannot be read → **Save, read later** | *Goes to Sync › “Card to review”* |
| 12 | NFC (Android, or iPhone 7+) | *The NFC sheet opens; tap a card; the form opens with its details* |
| 13 | Phone: the form | *Opens as a sheet from the bottom; the Save buttons stay visible at the bottom while scrolling* |

### C4. Leads, follow-ups, CRM, reports
| # | Do this | Expected |
|---|---|---|
| 1 | Leads › filter Hot / Needs details | *The leads from C2 and C3 are listed* |
| 2 | Open a lead › Call / WhatsApp / Email | *The app opens; the contact is logged on the lead* |
| 3 | Settings › Connections: Google Sheets | *New leads appear in the sheet within a minute* |
| 4 | Portal (organizer) › Lead scanning › Reports | *The counts match the app. Deleted leads are not counted* |

---

## Part D: Tests: offline (the most important part for exhibitions)

Turn on **Airplane mode** on the phone. On desktop, disconnect Wi-Fi, or use DevTools › Network › **Offline**.

| # | Do this | Expected |
|---|---|---|
| 1 | The top bar | *The status shows **Offline** (red)* |
| 2 | Auto-save on: scan 3 badges | *Each row shows “⏸ Saved offline” with no name yet (the visitor list is online). No error messages* |
| 3 | Auto-save off: scan a badge | *The form opens with “Offline: the badge is saved and the visitor's details are looked up when you are back online.” Rate, add notes and save* |
| 4 | Business card with auto-save on | *“Card saved offline. It is read when you are back online.”* |
| 5 | Add manually | *Works; the form questions are there (they are kept on the device)* |
| 6 | Close the app completely (swipe it away), then open it again while still offline | *You are still signed in; Sync shows everything waiting. **Nothing is lost*** |
| 7 | Turn Airplane mode **off** | *Within about 10 s: the status shows Online; the rows change to **Saved** with names; the card is read and its lead has the name from the card* |
| 8 | Check in the portal | *All offline leads are there with the right capture time, marked “captured offline”* |
| 9 | Duplicate while offline: scan the same badge on 2 phones, then go online | *One lead with 2 scans, or “Possible duplicate” for you to decide in Sync* |
| 10 | Bad network: turn on DevTools › Network › Slow 3G (desktop) | *Scanning stays instant; saving happens in the background with retries* |

---

## Part F: Duplicates (same QR, barcode or card scanned again)
| # | Do this | Expected |
|---|---|---|
| 1 | Scan badge 1 (it becomes a lead). Wait 2 minutes, or tap **Clear list**, then scan it again | *Row “= Already a lead” with its lead code. The Leads list still has **one** lead and no second one is created* |
| 2 | Scan a product barcode or a website QR, then scan the same code again later | *Same as F1: the code is recognised and no second lead is made* |
| 3 | In the portal, remove the job title of a lead. Scan that visitor's badge again (their registration has a job title) | *A pop-up “Already in your leads” lists **Job title → Buyer** with a tick box. **Update lead** changes only that field* |
| 4 | Same as F3, but press **Don't update** | *The lead is not changed and nothing new is created* |
| 5 | Auto-save off: scan an existing lead's badge | *The form says “Already your lead: … ”. Add a note chip and press Save: the pop-up offers only the **new** note. If you add nothing, it says “Nothing new, so nothing was created”* |
| 6 | Add manually, typing the **email** of an existing lead | *The same pop-up; it matches on the email. The same happens with the phone number* |
| 7 | Offline: scan the same badge twice | *The second scan shows “Already a lead (waiting to sync)”. Sync shows only one capture* |
| 8 | Offline: scan a badge that is already a lead (from another day), then go online | *It is not sent as a new lead. If it brings nothing new, it is marked “Already a lead”. If it brings something new, Sync › **Already a lead – new info** › **Update the lead?** shows the pop-up* |
| 9 | Staff member who sees only their own leads scans a colleague's lead | *“Already a lead of your company (L-…), handled by a colleague”. Nothing is created and no details are shown* |

## Part G: Scanner access from the portal (app.expozentra.com)
| # | Do this | Expected |
|---|---|---|
| 1 | Portal › Event Setup › Lead Scanning › Companies | *A **Scanner access** column: ✓ Can scan, or ✕ with the reason (No plan, No licence bought, Blocked by you, Company archived)* |
| 2 | Set a company to **Block** while one of its staff is using the app | *Within 5 minutes, or as soon as the app is opened again, the app shows “You don't have access” with the reason. Captures waiting on the phone stay there and are not sent* |
| 3 | Set it back to **Normal rule**, then tap **Check again** in the app | *Scanning works again and the waiting captures are sent* |
| 4 | Plans on: a company without a plan signs in | *The company is shown 🔒 with “Your company has no lead scanning plan yet…”, and it cannot be opened* |
| 5 | Plans off and a licence add-on chosen (Overview › Licence add-on): a company that did **not** buy it | *🔒 “Your company has not bought lead scanning…”. After a completed order with the add-on, it can scan. **Always allow** also lets it scan* |
| 6 | Archive the company, or archive one company user, in the portal | *That company, or that person, can no longer open it in the app or send leads* |
| 7 | Organizer (event team) captures for a company from the organizer list | *Still allowed, so the help desk can capture* |

---

## Part H: AI (after AI-SETUP.md)
| # | Do this | Expected |
|---|---|---|
| 1 | Pro or Enterprise company › Scan business card (auto-save off) | *“Reading the card…”, then “Card read with AI”. The fields are filled in, including Arabic or Urdu cards in their own script* |
| 2 | Auto-save on: scan 3 cards quickly | *Each one is saved at once, and the names appear in the list as the cards are read* |
| 3 | Open a lead › ✨ AI assistant › **Summarize lead** | *2–4 bullets, a next step and a suggested rating. **Save as note** adds it to the history, and **Set to hot** changes the rating* |
| 4 | **Draft follow-up** › WhatsApp › اردو › Write it | *An Urdu message (right-to-left) that ends with “[Your name]”. **Open WhatsApp** opens the chat with the text filled in* |
| 5 | Basic plan company | *No AI panel on the lead page. Cards are read with the standard reader* |
| 6 | Portal › Lead Scanning › Exhibitor rules › AI: set the daily limit to 2, then use AI 3 times | *The 3rd time says the daily limit is used. Card reading still works with the standard reader* |
| 7 | Switch AI off in the portal | *The app shows no AI panel (after it re-checks, within 5 minutes or on reopening)* |
| 8 | Supabase › Table editor › `lc_ai_usage` | *One row per AI action, with tokens. No names, photos or texts* |

---

## Part E: Security and access checks
| # | Do this | Expected |
|---|---|---|
| 1 | Organizer switches lead scanning off for the event | *The app shows “Lead scanning is not open for this event” when it is next opened or brought to the front* |
| 2 | Company without a plan | *“Your company has no lead scanning plan yet…”* |
| 3 | Organizer turns off “Exhibitors may delete leads” | *Undo or Delete is refused with a message; nothing is deleted* |
| 4 | Sign out a device in Settings › Devices | *That phone is signed out and its offline data is wiped* |

---

## What to send me if something fails
- The test number, e.g. “D7”
- The device (e.g. “Samsung A54, Android 14” or “iPhone 13, iOS 18”)
- What you expected and what happened, with a screenshot
- The console errors from `chrome://inspect` (Android) or the Safari Web Inspector (iPhone)
