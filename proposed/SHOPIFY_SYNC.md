# The Shopify update has not finished since Dec 26 (NOT fixed here, by your rule)

What the audit found on Dec 30, 2026 (read-only):

- `sync_runs` shows 475 Shopify updates in 5 days that ended with "Import interrupted or timed out". The last one that finished was Dec 26, 1:00 AM Pacific.
- Orders still trickle in because each run saves some orders before it is cut off. But the steps at the end of a run never happen. That is why:
  - new orders have no product cost on them (Dec 30 showed $12.20 of cost on 29 orders),
  - some orders have no product rows at all (#1115, #1130),
  - "last Shopify sync" stays on Dec 26.
- The Supabase project also shows "Exceeding usage limits" on the free plan. Check that first, it can cause the same cut-offs.

Why it times out (from the code in this repo, the live function may differ a little):

1. Every run re-reads the newest 250 orders, whether or not they changed.
2. For every product line of every order it does 2 separate database writes, one after another, then deletes and re-inserts the lines.
3. With about 300 orders that is well over a thousand round trips every 15 minutes, which no longer fits in the time an edge function is allowed.

The fix, in the live `profit-api` function (`syncShopify`), for whoever deploys it:

1. Ask Shopify only for orders changed since the last finished run: `query: "updated_at:>='<last success minus 1 hour>'"`, and follow `pageInfo` so nothing is skipped.
2. Collect products and variants for the whole page and upsert them in one call each, not one call per line.
3. Upsert the orders of a page in one call, delete their old lines in one call (`.in("order_id", ids)`), insert the new lines in one call.
4. Keep the cost step, but run it only for the orders touched in this run.
5. Mark the run finished only after the last page. Keep `last_sync_at` unchanged on a cut-off run (it already does).
6. While there, also save each refund's date (`refunds { createdAt totalRefundedSet { shopMoney { amount } } }`) inside `raw`. The app currently finds the refund day from Reign, which works, but Shopify's own date is better.

Until this is deployed the app says so plainly: Today shows "Shopify stopped updating", and it reads products from the saved Shopify order when the product rows are missing.
