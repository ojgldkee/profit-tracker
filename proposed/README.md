# Proposed server changes (NOT run, NOT deployed)

Nothing in this folder runs by itself. It is kept outside `supabase/` on purpose so no tool picks it up.
The pull request that added this folder changes only the pages in the browser. It makes no database change
and does not touch any live server function.

Run or deploy these only when you decide to. Do them one at a time and check Today and Trust check after each.

| File | What it is for | What it changes |
| --- | --- | --- |
| `sql/01_store_time_days.sql` | Two database views still cut days at UTC midnight (4 pm Pacific). | Replaces 2 views. No table, no row, no saved cost is changed. |
| `functions/profit-trust/index.ts.txt` | Lets Trust check show the exact dollar gap to Shopify and Facebook for each day. | New read-only function. Reads from Shopify and Facebook, writes nothing. |
| `SHOPIFY_SYNC.md` | Why the Shopify update has not finished since Dec 26 and how to fix the live function. | A change to the live `profit-api` function (written as steps, not applied). |

To deploy it, copy the file to `supabase/functions/profit-trust/index.ts` (drop the `.txt`). After deploying, set `LIVE_TRUST=true` near the top of the Trust check code in `pages.js`.
