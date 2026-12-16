Live MCP URL: https://learn-mcp-step-06.0310muhammadhamza356.workers.dev/mcp

# Step 06 Notes: Production Data Tools on Neon — Hyperdrive, Writes & Row-Level Security

**Done when:** `learn-mcp-step-06` connects to Neon through Cloudflare Hyperdrive (`HYPERDRIVE` binding, query caching disabled) as the least-privilege `stockroom_app` role (`NOBYPASSRLS`), enforces `ENABLE` + `FORCE ROW LEVEL SECURITY` on every business table inside transaction-scoped `forTenant()` calls (`set_config('app.tenant_id', $1, true)`), exposes `list_orders` (filters + cursor pagination), `get_order` (identical not-found errors), `get_sales_summary`, and transactional `create_order`, passes the data-matrix and query-audit checks, is deployed, and works in Claude and ChatGPT.

## What was built

- `db/migrations/005_rls_and_least_privilege_role.sql` — Creates `stockroom_app` in SQL with `NOBYPASSRLS` (not in Neon Console, which adds `neon_superuser`/`BYPASSRLS`), revokes `CREATE` and `TRUNCATE`, grants only DML (`SELECT`, `INSERT`, `UPDATE`, `DELETE`) on business tables, and applies `ENABLE` + `FORCE ROW LEVEL SECURITY` with fail-closed `USING` and `WITH CHECK` policies (`org_id = NULLIF(current_setting('app.tenant_id', true), '')`).
- `scripts/migrate.mjs` & `scripts/seed-org.mjs` — Updated to set `app.tenant_id` via `set_config(..., true)` because `FORCE ROW LEVEL SECURITY` applies to the table owner too.
- `src/sales-db.ts` — Exports `forTenant()` (transaction-local `set_config('app.tenant_id', $1, true)` + `COMMIT`/`ROLLBACK` cleanup), `listOrders()` (keyset cursor + date/customer/product/status filters), `getOrder()`, `getSalesSummary()`, `createOrder()` (single atomic transaction copying `products.current_price_cents` into `order_items.unit_price_cents`), and `SALES_SQL_QUERIES` for query-level tenant filter verification.
- `src/index.ts` — Wraps `/mcp` with Better Auth `requireMcpAuth`, exposes `list_orders`, `get_order`, `get_sales_summary`, `create_order`, `describe_schema`, `answer_business_question`, `compare_designs`, and `list_company_members`, and returns safe generic errors without leaking database details or cross-tenant existence.

## Why Hyperdrive + Query Caching Off + Least-Privilege Role

- **Connection pooling (Hyperdrive):** Short-lived Workers would exhaust Neon's direct connection limit under concurrent traffic. Hyperdrive pools connections at Cloudflare's edge and keeps latency low across requests.
- **Why Hyperdrive query caching must be OFF (`--caching-disabled`):** Hyperdrive's query cache keys on SQL text and parameters — it does not read `set_config('app.tenant_id', $1, true)`. If two companies run `SELECT ... WHERE o.org_id = $1` or a query without explicit `org_id` parameters while caching is on, Company B could receive Company A's cached rows.
- **Two roles (`neondb_owner` vs. `stockroom_app`):** Only `neondb_owner` runs migrations (`db:migrate`). The Worker connects through Hyperdrive as `stockroom_app`, which has `NOBYPASSRLS`, cannot `CREATE`/`ALTER`/`DROP`/`TRUNCATE`, and cannot reach any `SECURITY DEFINER` function or non-`security_invoker` view.

## Which Check Catches Which Bug (Data Matrix vs. Query Audit)

During verification (`test/mcp.test.ts`), we proved three planted-bug scenarios:

1. **Planted Bug 1 — Policy with `WITH CHECK (true)`:**
   - *Caught by:* **Data Matrix test.** Company A attempts to `INSERT` a row tagged with Company B's `org_id`; with `WITH CHECK (true)` Postgres allows the cross-tenant write, whereas the real policy (`WITH CHECK (org_id = NULLIF(current_setting('app.tenant_id', true), ''))`) blocks it.
2. **Planted Bug 2 — Query run outside `forTenant()` (no `app.tenant_id` set):**
   - *Caught by:* **Data Matrix test / Fail-closed RLS test.** Without `set_config('app.tenant_id', $1, true)`, `current_setting` returns `NULL`, so reads return `0` rows and writes fail with an RLS policy error.
3. **Planted Bug 3 — Tool query missing `org_id` in its `WHERE` clause:**
   - *Why the Data Matrix alone CANNOT catch it:* Because RLS inside `forTenant()` still hides Company B's rows at the database layer, the matrix sees 0 leaked rows even when a query omits `WHERE org_id = $1`!
   - *Caught by:* **Query-filter audit check (`SALES_SQL_QUERIES` check in `test/mcp.test.ts`).** Every business SQL query in `SALES_SQL_QUERIES` is verified directly to require `org_id = $` (and a planted query missing `org_id =` fails that test immediately), enforcing defense-in-depth at both the query layer and the Postgres RLS layer.

## Confirming Requests Flow Through Hyperdrive

- Check `list_orders` tool output (`viaHyperdrive: true` in `structuredContent` and `"via Hyperdrive"` in text summary when deployed to Cloudflare Workers).
- In Cloudflare Dashboard → **Storage & Databases → Hyperdrive → `learn-mcp-step-06-pg` → Metrics**, inspect active pooled connections and query counts.

## Example Prompts to Test in Claude and ChatGPT

1. *"List our recent orders and show me the next page if there are more."* → calls `list_orders` with pagination cursor
2. *"Summarize our sales by month and by top product."* → calls `get_sales_summary` (`month`, `product`)
3. *"Create a new order for customer CUST-01 with 3 units of sku-rice-25k and 2 units of sku-oil-5l."* → calls `create_order`
4. *"Show me the full details of that new order."* → calls `get_order`

## Practice questions

Practice: 1 B, 2 C, 3 A, 4 D, 5 B, 6 A, 7 D, 8 C, 9 C, 10 B

## Reflection

- What I learned: I learned how to connect a stateless Cloudflare Worker to Neon Postgres cleanly through Hyperdrive (`--caching-disabled`) using a separate least-privilege `stockroom_app` role (`NOBYPASSRLS`) and `ENABLE` + `FORCE ROW LEVEL SECURITY` inside transaction-scoped `forTenant()` blocks (`set_config('app.tenant_id', $1, true)`), while using cursor pagination and atomic transactions for `create_order` so historical prices stay intact.
- What was hard and how I got past it: Setting up the non-pooler Neon connection string for Hyperdrive and getting Vitest's Cloudflare pool to read the local Hyperdrive variable from `.dev.vars` (plus catching how `INSERT` queries pass `org_id` in `SALES_SQL_QUERIES` and tuning the OAuth test timeout) took some debugging, and checking each layer one by one—migrations, Hyperdrive config, tests, and seeding my D1 `orgId`—got everything passing cleanly.
- What I will learn next on my own: In Step 07 I want to dig deeper into multi-tenant isolation patterns, especially when to stick with shared tables + RLS versus routing enterprise customers to dedicated Neon databases.
