Test of the Shopify update against a made-up store. The files end in .txt so the site build skips them.
Copy them out as fake.ts, run.ts and map.json (plus an empty empty.ts), fix the import path in run.ts, then:
`SUPABASE_URL=x deno run -A --no-check --import-map=map.json run.ts`
