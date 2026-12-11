# Lead Scanning Pro: install and test (11 December 2026)

This package contains everything:
- Steps 1–7: plans, organizer rules, the lead form, Quick/Full capture, the deleted-leads bin, the lead reports.
- **Photo, voice-note and signature questions.**
- **Step 8:**
  - Lead scanning sold on its own and paid to ExpoZentra.
  - Google Sheets, Zoho CRM, HubSpot and Salesforce sync.
  - 16 languages in the scanner app, including right-to-left.
  - Translations of every form question and of the consent text.

The parts of step 8 need accounts that only you can create (section "Step 8 setup"). Until you create them, those buttons say "not set up yet" and everything else works.

## What is in this package

| Folder | Goes to | What it does |
|---|---|---|
| `database/140-lead-scanning-pro.sql` | `ExpoZentra\database\` | Plans, company plans, organizer rules, lead forms and their versions, the deleted-leads bin, answers completed later, plan orders, the lead report |
| `portal/html/index.html` | `ExpoZentra\html\` | The dashboard now loads the Lead Scanning page. It was missing before, so Event Setup › Lead Scanning showed "not loaded". The WhatsApp and AI Assistant pages were missing too, and are loaded again |
| `portal/html/portal.html` | `ExpoZentra\html\` | The exhibitor portal's **Lead Scanning** menu link opens the new page |
| `portal/html/portal-lead-scanning.html` | `ExpoZentra\html\` | New exhibitor page: the company's plan, buy or upgrade, pay, open the scanner |
| `portal/js/shared/lead-form-builder.js` | `ExpoZentra\js\shared\` | The lead form editor. The scanner app has the same file |
| `portal/js/admin/pages/lead-scanning-admin.js` | `ExpoZentra\js\admin\pages\` | Event Setup › Lead Scanning. Tabs: Overview, Plans & prices, Companies, Exhibitor rules, Lead form |
| `portal/js/admin/pages/custom-reports.js` | `ExpoZentra\js\admin\pages\` | Reports › Custom Reports: the new row type **Lead**, 8 ready-made lead reports, and lead columns on Company |
| `portal/css/admin/lead-scanning-pro.css` | `ExpoZentra\css\admin\` | Styles of the new tabs |
| `portal/html/lead-scanning-buy.html` | `ExpoZentra\html\` | New public page: buy lead scanning on its own (paid to ExpoZentra). Link: Event Setup › Lead Scanning › Plans & prices |
| `portal/html/pay.html` | `ExpoZentra\html\` | The payment result page also guides standalone buyers to the scanner |
| `portal/js/shared/pay-online.js` | `ExpoZentra\js\shared\` | Adds payment on ExpoZentra's gateway (`startLead`) |
| `portal/supabase/functions/lead-pay-start/` | `ExpoZentra\supabase\functions\` | New function: starts the payment of a standalone order on ExpoZentra's gateway |
| `portal/supabase/functions/lead-crm/` | `ExpoZentra\supabase\functions\` | New function: Google Sheets / Zoho / HubSpot / Salesforce connections and sending |
| `expozentra-lead-capture/` | Your lead app folder | The scanner app (v5): the v4 dashboard plus everything new, with 16 languages |

> **If you changed `html/index.html` after 8 December**, do not copy it over yours. Add these lines instead.
>
> After `<link rel="stylesheet" href="../css/admin/pricing.css?v=20264700">`:
> ```html
> <link rel="stylesheet" href="../css/admin/installments.css?v=20261210a">
> <link rel="stylesheet" href="../css/admin/lead-scanning-pro.css?v=20261210a">
> ```
> Before `<script src="../js/admin/pages/event-setup.js?...">`:
> ```html
> <script src="../js/shared/lead-form-builder.js?v=20261210a"></script>
> <script src="../js/admin/pages/lead-scanning-admin.js?v=20261210a"></script>
> <script src="../js/admin/pages/whatsapp-admin.js?v=20261210a"></script>
> <script src="../js/admin/pages/assistant-admin.js?v=20261210a"></script>
> ```
> Then change `custom-reports.js?v=20261206b` to `custom-reports.js?v=20261210a`.

## Step 1: Database (once)

1. In Supabase, open **Database › Backups** and check that there is a backup from today.
2. Open **SQL Editor** and paste all of `database/140-lead-scanning-pro.sql`. Click **Run**.
3. The result is a table with 20 rows. **Every row must say OK.** If you see an error instead, send a screenshot. Nothing will have changed.

The file can be run again safely. It does not change or delete any lead. Events stay exactly as they are until you switch **Plans on**.

## Step 2: Portal and the two new functions

1. Copy the files in `portal/` into your ExpoZentra folder (same paths). Upload the html/js/css files the way you always do.
2. Deploy the two new functions from the **ExpoZentra** folder, as you did for pay-start:
   ```
   $env:SUPABASE_ACCESS_TOKEN="sbp_..."
   npx supabase functions deploy lead-pay-start --no-verify-jwt --use-api
   npx supabase functions deploy lead-crm --no-verify-jwt --use-api
   ```
3. In Supabase › Edge Functions › Secrets, add `LEAD_APP_URL` = `https://lead-scanning.expozentra.com`. Add the CRM secrets later (see Step 8 setup).
4. **Send leads to CRMs every 5 minutes.** In the SQL Editor, put your real CRON_SECRET in place of `<CRON_SECRET>`, then run:
   ```sql
   create extension if not exists pg_net;
   create extension if not exists pg_cron;
   select cron.schedule('lead-crm-sync', '*/5 * * * *', $$
     select net.http_post(url := 'https://drzqfryewmeczbdbxkcl.supabase.co/functions/v1/lead-crm',
       headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-secret', '<CRON_SECRET>'),
       body := '{"action":"cron"}'::jsonb) $$);
   ```

## Step 3: Scanner app

1. In your lead app folder (`expozentra-lead-capture`), **keep** `app\.env` and `app\node_modules`.
2. Replace `app\src` with the `app\src` from this package. Also copy `README.md` and `supabase\functions\DO-NOT-DEPLOY.txt`.
3. **Do not deploy any Supabase functions.** The November functions stay live, and this app works with them.
4. Test on your computer:
   ```
   cd app
   npm run dev
   ```
5. When the tests below pass, run `npm run build` and upload `app\dist` to lead-scanning.expozentra.com. Replace everything there, not just some files.

## Step 7: Test on a test event (about 30 minutes)

Use a test event, or UAE International Trade Expo 2027 before any exhibitor uses it.

**A. Organizer: Event Setup › Lead Scanning**

1. **Overview**
   - [ ] The page opens (before this package it said "not loaded").
   - [ ] Switch lead scanning **On**.
2. **Plans & prices**
   - [ ] Enter prices for Basic, Pro and Enterprise in your currency (one currency for all plans on sale).
   - [ ] Set the devices and tick **On sale**. Save.
   - [ ] Click **Plans on**.
3. **Exhibitor rules**
   - [ ] Leave the defaults, and set "Who may delete leads" to Company admin only. Save.
4. **Lead form**
   - [ ] Add one question, e.g. "Interested in a distributor deal?" (Yes/No, 15 points), and tick **Locked**.
   - [ ] Write a consent text. Save.
5. **Companies**
   - [ ] Select one test company, choose **Basic** and click **Apply to selected**.

**B. Exhibitor portal (a company user of a second test company)**

6. **Open Lead Scanning in the menu**
   - [ ] You see "No lead scanning plan yet" and the three plans.
7. **Buy Pro**
   - [ ] Tick the no-refund box and click **Place order**.
   - [ ] With your test gateway, pay with the test card. With bank transfer, mark the order paid in Shop & Orders.
8. **Back on Lead Scanning**
   - [ ] The page says **Your plan: Pro** and offers **Upgrade · (Enterprise − Pro)**.
   - [ ] In the dashboard, **Companies** shows the company as "Bought · LS-…".

**C. Scanner app (localhost first)**

9. **Sign in as the Pro company's admin, then click the company**
   - [ ] Home opens.
   - [ ] A company without a plan gets "Your company has no lead scanning plan yet…".
10. **Settings › Lead form**
    - [ ] Your locked question is there and cannot be removed.
    - [ ] Add your own question and save.
    - [ ] On Basic, the form shows read-only with "Upgrade to Pro".
11. **Scan › Add manually**
    - [ ] The form shows your questions and the consent text.
    - [ ] Leaving a required question empty and saving gives a message.
    - [ ] Switching to **Quick** saves. The lead then shows in **Leads › Needs details**.
12. **Open that lead › Complete details**
    - [ ] Answer, save. The "Needs details" tag goes away, and the score and priority update.
13. **Delete the lead**
    - [ ] It disappears, and Home and Event Setup totals go down by one.
    - [ ] **Settings › Deleted leads** shows it. **Restore** brings it back with its notes.
14. **Device limit**
    - [ ] On Basic (1 device), signing in on a second browser or phone gives "your company may use 1 scanner device(s)…".
    - [ ] Signing the first device out in Settings frees the place.

**D. Reports**

15. **Reports › Custom Reports**
    - [ ] Choose **Lead** as the row. Try "Leads per company" and "Hot leads not contacted".
    - [ ] With "Organizers see: Totals" the visitor names are empty. With "Full details" they are filled.

**E. No refunds after the start**

16. **Test event dated today or earlier**
    - [ ] Try to refund a lead scanning order in Shop & Orders. It is refused with "not refundable once the event has started".

**F. Photo, voice note, signature**

17. **Lead form: add the three question types**
    - [ ] Add a Photo, a Voice note and a Signature question (Lead form tab or the app's Settings).
    - [ ] Capture a lead: take a photo, record 5 seconds, sign.
    - [ ] Save, wait for sync, and open the lead: the photo, the audio player and the signature show under "What they need".

**G. Languages**

18. **Settings › Language (or the box on the sign-in page)**
    - [ ] Choose العربية: the app turns right-to-left.
    - [ ] Choose اردو, then Français: menus, the capture screen and the form buttons change.
19. **Lead form › a question › Translations**
    - [ ] Pick Arabic and type the label and choices. Save.
    - [ ] On a device in Arabic, the question shows in Arabic.

**H. Standalone (after "ExpoZentra's gateway" below is set up)**

20. **Plans & prices › "Lead scanning sold by ExpoZentra"**
    - [ ] Tick **Allow standalone purchases**.
    - [ ] Open the link in a private window.
    - [ ] Buy Pro for a NEW company name with a new email.
    - [ ] Pay with the test card. The result page says "Open the lead scanner".
    - [ ] Sign in there with that email ("Email me a sign-in code"). The new company is there with Pro, and Companies shows "Bought (standalone)".
    - [ ] The same page with an EXISTING company name and an email that isn't one of its users is refused.

**I. CRM (after the provider apps below are set up)**

21. **App › Settings › Connections › Connect Google Sheets**
    - [ ] Sign in with Google.
    - [ ] You come back to Settings with "connected", and **Open the sheet** shows the leads within 5 minutes.
    - [ ] Change a lead's priority: its row updates.
22. **Zoho / HubSpot / Salesforce**
    - [ ] The same: the lead appears as a Lead (Zoho, Salesforce) or a Contact with a note (HubSpot).
    - [ ] "Send now" sends at once.
    - [ ] The lead page shows the status and has **Send to CRM now**.

## Step 8 setup: accounts only you can create

Every client ID and secret goes into Supabase › Edge Functions › Secrets. Never paste them in a chat.

The **redirect URL** for every provider is the same:
`https://drzqfryewmeczbdbxkcl.supabase.co/functions/v1/lead-crm/callback`

| Part | What to create | Secrets to add |
|---|---|---|
| **ExpoZentra's gateway** (standalone sales) | 1. In the Platform Console, make an event in **ExpoZentra's own organization**, e.g. "ExpoZentra Lead Scanning" with key `expozentra-lead-scanning`. 2. In that event's Shop & Orders › Payment Methods, add your Stripe / PayFast / Bank Alfalah gateway: test first, then live. 3. In any event's Event Setup › Lead Scanning › Plans & prices, the platform-admin card "ExpoZentra only": enter that event key, add your prices (any currencies your gateway takes), tick **Standalone sales are open**, Save | none (the gateway keys are saved by the Payment Methods page, as always) |
| **Google Sheets** | console.cloud.google.com: new project › APIs & Services › enable **Google Sheets API** and **Google Drive API** › OAuth consent screen (External, add scope `drive.file`) › Credentials › **OAuth client ID (Web application)** with the redirect URL above. While the consent screen is in "Testing", add your test Google accounts as test users | `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` |
| **Zoho CRM** | api-console.zoho.com › Add client › **Server-based Applications** › homepage `https://app.expozentra.com`, redirect URL above. One client works for every data centre: open it and use "Settings › Multi-DC" to switch on the DCs you need (US, EU, IN, SA …) | `ZOHO_CLIENT_ID`, `ZOHO_CLIENT_SECRET` |
| **HubSpot** | developers.hubspot.com › Apps › Create app › Auth: redirect URL above, scopes `crm.objects.contacts.read` and `crm.objects.contacts.write` | `HUBSPOT_CLIENT_ID`, `HUBSPOT_CLIENT_SECRET` |
| **Salesforce** | Setup › App Manager › New Connected App › Enable OAuth: callback URL above, scopes "Manage user data via APIs (api)" and "Perform requests at any time (refresh_token, offline_access)". Untick "Require PKCE". Wait about 10 minutes after saving | `SALESFORCE_CLIENT_ID` (Consumer Key), `SALESFORCE_CLIENT_SECRET` (Consumer Secret) |

**Who can use which connection:**
- **Google Sheets** works on the Pro and Enterprise plans.
- **Zoho, HubSpot and Salesforce** need the Enterprise plan.
- **Who may connect** is set in Exhibitor rules ("Who may connect a CRM").

**What is sent:**
- **The record itself:**
  - Name, company, job title, email, phone, website and country.
  - Lead source "Trade Show".
  - A description with priority, score, product interest, every answer and the notes.
  - Photos and voice notes stay in ExpoZentra. The CRM gets "(file in the lead scanner)".
- **Your own fields:** in Settings › Connections, the company admin can map a question to a field of their own CRM.
- **Which leads, per connection:**
  - every lead
  - only Hot and Warm leads
  - only when "Send to CRM now" is pressed on the lead
