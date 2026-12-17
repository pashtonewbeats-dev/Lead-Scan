# Lead scanning AI (Claude): setup

This package adds three AI features to lead scanning. They are for companies on the **Pro** or **Enterprise** plan. With plans off, every company counts as Enterprise.

| Feature | Where | What Claude gets |
|---|---|---|
| Read business cards | Scan › Scan business card (and cards read later in the background) | The card photo only |
| Summarize a lead and suggest a rating | Lead page › ✨ AI assistant › Summarize lead | The lead's answers, notes, job title, company and country. **No name, email or phone** |
| Draft a follow-up in the visitor's language | Lead page › ✨ AI assistant › Draft follow-up (WhatsApp or email, 16 languages or auto) | The same, plus the visitor's **first name**, your company name and the event name |

Claude never gets your code, your database structure, your keys or other companies' data. The rules for Claude live in the server function, so users can't see or change them. By default, Anthropic does not use API data to train its models.

## 1. API key (one time)
Your Claude Pro plan doesn't include API use. The API is a separate account that you pay per use.

1. Go to console.anthropic.com and sign in with your Claude login.
2. In **Billing**, add credit and set a **monthly spend limit** under Limits.
3. In **API keys**, create a key named `expozentra-portal` and copy it.
4. In Supabase › Project Settings › **Edge Functions › Secrets**, add `ANTHROPIC_API_KEY` = the key.
   - If the portal's AI Assistant (Content › AI Assistant) already works, this secret is already set and you can skip this step.
   - Never paste the key into chat, into code or into the app.

## 2. Database
In the Supabase SQL editor:
1. Run `database/142-lead-scanning-autoscan.sql` if you haven't already. It is safe to run again.
2. Run `database/143-lead-scanning-ai.sql`. The last row must say `ok = true`.

## 3. Server function (from the PORTAL project, not the lead app)
1. Copy `portal/supabase/functions/lead-ai/` into your portal project's `supabase/functions/`. It sits next to `ai-assistant` and uses the same `_shared/http.ts`.
2. Deploy it:
   ```bash
   supabase functions deploy lead-ai --no-verify-jwt
   ```
   It checks the login itself, through the database.
3. Optional secrets:
   - `LEAD_AI_MODEL`: the Claude model to use. The default is `claude-haiku-5-5`, which is fast and low cost. `claude-sonnet-5-5` reads difficult cards better but costs more.
   - `LEAD_AI_MAX_PER_USER_10MIN`: the most AI requests one person can make in 10 minutes. The default is 60.
   - The portal's existing assistant uses `AI_MODEL`, which defaults to an older Haiku. You can set `AI_MODEL=claude-haiku-5-5` to move it to the current model as well.

Don't redeploy the lead app's own functions (submit-lead, resolve-badge, ocr-card).

## 4. Portal and app files
- **Portal:** upload `portal/js/admin/pages/lead-scanning-admin.js` and `portal/css/admin/lead-scanning-pro.css`.
  - Event Setup › Lead Scanning › **Exhibitor rules** now ends with an **AI (Claude)** section. There you can switch AI on or off for the event, set the AI actions per company per day (default 300), and see this month's use per company.
- **App:** copy `app/src` over yours, then build (`npm run build`, `npx cap sync`).

## How it is protected
| Protection | How |
|---|---|
| Key never leaves the server | It is a Supabase secret, read only inside `lead-ai` |
| Only allowed people | The database (`lc_ai_gate`, using the person's own login) checks all of these:<br>• scanner access for the company<br>• a Pro or Enterprise plan<br>• the organizer's AI switch<br>• the company's daily limit |
| Only the company's own data | Leads are read with the person's own login, so the normal lead permissions apply. Card photos must be in the company's own folder |
| Prompt tricks | Card text and notes are wrapped as data, and Claude is told to ignore any instructions inside them. Answers are checked (lengths, rating values, email format) before they reach the app |
| Costs | Daily limit per company + per-person brake + your monthly spend limit in the Console |
| Log | `lc_ai_usage` records who, what and the tokens used. It never stores the photo, the lead or the answer |
| If AI is off, over the limit or busy | Card reading falls back to the standard reader (ocr-card) automatically. Summaries and drafts show a clear message |
