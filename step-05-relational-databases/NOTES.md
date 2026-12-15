Live MCP URL: https://learn-mcp-step-05.0310muhammadhamza356.workers.dev/mcp

# Step 05 Notes: Relational Databases and Normal Forms with Neon

**Done when:** `learn-mcp-step-05` keeps Better Auth in D1 (`AUTH_DB`), connects to Neon Postgres (`DATABASE_URL` via `pg` with error listeners on every `Client`), runs numbered migrations (`001`–`004`) from `staging.flat_sales` through 1NF, 2NF, and 3NF (`categories`, `customers`, `products`, `orders`, `order_items`), exposes read-only `describe_schema`, `answer_business_question`, and `compare_designs` tools scoped to `org_id`, is deployed, and works in Claude and ChatGPT.

## What was built

- `db/migrations/001_staging_flat_sales.sql` — Loads a year of Stockroom distributor sales into `staging.flat_sales` with deliberate spreadsheet flaws (comma-packed multi-item cells and inconsistent city spelling `'Karachi'` vs `'Karachi City'`).
- `db/migrations/002_1nf_atomic_sales.sql` — Normalizes to **1NF** (`staging.sales_1nf`).
- `db/migrations/003_2nf_orders_and_items.sql` — Normalizes to **2NF** (`staging.orders_2nf`, `staging.order_items_2nf`).
- `db/migrations/004_3nf_sales_schema.sql` — Normalizes to **3NF** (`public.categories`, `public.customers`, `public.products`, `public.orders`, `public.order_items`), placing `org_id` in **every** primary key and foreign key, and seeding `'demo_org_stockroom'`.
- `scripts/migrate.mjs` (`npm run db:migrate`) — Applies numbered SQL files in `db/migrations/` once in order inside transactions and records them in `public.schema_migrations`.
- `scripts/seed-org.mjs` (`npm run db:seed -- <your-org-id>`) — Copies the `'demo_org_stockroom'` sample data into your signed-in personal organization so your account sees sales data right away.
- `src/sales-db.ts` & `src/index.ts` — Connects via `pg.Client` (attaching `client.on("error", ...)` on every connection) and serves three read-only, fixed-SQL tools (`describe_schema`, `answer_business_question`, `compare_designs`) plus admin-only `list_company_members`. The KV `NOTES` binding and notes tools are removed.

## Normalization Walkthrough (Flat Spreadsheet → 1NF → 2NF → 3NF)

### 0. Flat Spreadsheet Anomalies (`staging.flat_sales`)
- **Update anomaly:** `Karachi Foods` repeats its city on every order row (`'Karachi'` in earlier months, `'Karachi City'` in July). Updating the city on one row leaves stale cities on others.
- **Insert anomaly:** You cannot add a new customer or product category to the database until at least one order exists for it.
- **Delete anomaly:** Deleting a customer's only order erases all record of that customer, email, city, and product.

### 1. First Normal Form (1NF) — `002_1nf_atomic_sales.sql`
- **Rule:** Every cell holds one atomic value (no comma-separated lists or repeating groups) and each row has a primary key.
- **What broke it:** `product_sku`, `product_name`, `category_name`, `unit_price_text`, and `quantity_text` packed multiple items into one cell (e.g., `'SKU-OIL-5L, SKU-SUGAR-50K'`).
- **Fix:** Split multi-item rows via `unnest(string_to_array(...)) WITH ORDINALITY` into `staging.sales_1nf` keyed by `(org_id, order_code, line_number)` with integer `unit_price_cents` and `quantity`.

### 2. Second Normal Form (2NF) — `003_2nf_orders_and_items.sql`
- **Rule:** In a table with a composite primary key `(org_id, order_code, line_number)`, every non-key column must depend on the **whole** key, not part of it.
- **What broke it:** `order_date`, `customer_code`, `customer_name`, `customer_email`, and `customer_city` depend only on `(org_id, order_code)` — not on `line_number`.
- **Fix:** Split header fields into `staging.orders_2nf (org_id, order_code, ...)` and line items into `staging.order_items_2nf (org_id, order_code, line_number, ...)` with a composite foreign key `(org_id, order_code)`.

### 3. Third Normal Form (3NF) & Copy on Purpose — `004_3nf_sales_schema.sql`
- **Rule:** No non-key column may depend on another non-key column (no transitive dependencies); every fact lives once in the table it describes.
- **What broke it:**
  - In `orders_2nf`: `customer_name`, `customer_email`, and `customer_city` depend on `customer_id`, not `order_id`.
  - In `order_items_2nf`: `product_name` and `category_name` depend on `product_id`, and `category_name` belongs to `categories`.
- **Fix:** Create `categories`, `customers`, `products`, `orders`, and `order_items`, each with `org_id` in every `PRIMARY KEY` and `FOREIGN KEY` plus `NOT NULL`, `UNIQUE`, and `CHECK` constraints.
- **Copy on purpose (`order_items.unit_price_cents`):** Storing `unit_price_cents` directly on `order_items` intentionally breaks strict 3NF so that when `products.current_price_cents` increases (e.g., Basmati Rice rising from `420000` to `450000`), past order totals remain historically accurate (`price_changes_preserved` demonstrates this).

## ER Diagram (3NF Schema)

```mermaid
erDiagram
    categories ||--o{ products : "has (org_id, category_id)"
    customers ||--o{ orders : "places (org_id, customer_id)"
    orders ||--|{ order_items : "contains (org_id, order_id)"
    products ||--o{ order_items : "referenced by (org_id, product_id)"

    categories {
        text org_id PK
        text category_id PK
        text name UK
    }
    customers {
        text org_id PK
        text customer_id PK
        text name
        text email UK
        text city
    }
    products {
        text org_id PK
        text product_id PK
        text category_id FK
        text sku UK
        text name
        int current_price_cents
    }
    orders {
        text org_id PK
        text order_id PK
        text customer_id FK
        date order_date
        text status
    }
    order_items {
        text org_id PK
        text order_id PK,FK
        int line_number PK
        text product_id FK
        int quantity
        int unit_price_cents
    }
```

## Example Prompts to Test in Claude and ChatGPT

1. *"Explain the sales database schema and why `unit_price_cents` is stored in `order_items`."* → calls `describe_schema`
2. *"What was our monthly revenue across the year?"* → calls `answer_business_question` (`monthly_revenue`)
3. *"Who are our best customers and what are our top products?"* → calls `answer_business_question` (`best_customers`, `top_products`)
4. *"Show me any orders where historical sale prices differed from current catalog prices."* → calls `answer_business_question` (`price_changes_preserved`)
5. *"Why did the old spreadsheet give Karachi Foods two different cities?"* → calls `compare_designs` (`city_anomalies`)

## Practice questions (fill in on your own before opening Answers)

Practice: <!-- e.g. 1 B, 2 D, 3 A, ... -->

