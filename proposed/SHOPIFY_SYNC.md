# The Shopify update

Why it stopped (Dec 26): every run re-saved the newest 250 orders one product line at a time. Each save made the database
work out the cost of every order again. It ran out of time on every run.

The new version is the `syncShopify` part of `supabase/functions/profit-api/index.ts`:

- reads only orders changed since the last saved point, 50 at a time, with one write per table
- saves its place after every page, so a cut-off run continues instead of starting over
- never runs twice at once
- repairs orders that were saved without products
- counts the last 7 days in Shopify and in the app, and re-reads those days if the counts differ
- after a refund, uses Shopify's own "payments less refunds"

Only that one part changes in the live function. The rest of the live file differs a little from this repo, so do not paste the whole file over it.

Test: `SUPABASE_URL=x deno run -A --no-check --import-map=tests/sync/map.json tests/sync/run.ts`
