# Financial safety operations
The production database contains a private `profit_safety` schema. The initial snapshot was created before permission hardening. Nightly snapshots capture finance tables; change triggers capture before/after row values. This is **not** an independent disaster-recovery backup. Enable Supabase managed backups/PITR and independently encrypted exports as appropriate. Do not export customer data into GitHub.
- Verify snapshots: `select id,captured_at,reason from profit_safety.snapshots order by id desc;`
- Inspect a record's before/after history in the private schema as a database admin; never expose raw history or credentials to the browser.
- Restore only in a staging database first; reconcile order totals, supplier costs, refunds, fees, and references before applying a reviewed selective repair transaction. Do not wholesale overwrite production.
- Cron watchdog marks unfinished runs older than 30 minutes as interrupted. Existing provider jobs retry every 15 minutes. Last-success timestamps remain authoritative.
- No browser write retries. Read operations retry transient failures and paginate until the final page.
- Shopify sync needs durable cursor checkpoints and atomic order/item upserts, and a tested full history backfill. Do not claim a successful import if some records were skipped. Deploy these changes only after staging.
- Main was not branch-protected when inspected. Require passing CI before merge/deployment and test the actual Pages release.
- Retain snapshots while monitoring storage usage; no automatic deletion is configured.
