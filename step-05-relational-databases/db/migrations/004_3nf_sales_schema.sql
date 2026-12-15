-- Migration 004: Third Normal Form (3NF) + Multi-Tenant Composite Keys
-- Rule: No non-key column may depend on another non-key column (transitive dependency).
-- Fixes:
--   1. customer_name/email/city depend on customer_id, not order_id -> public.customers
--   2. category_name depends on category_id, not product_id -> public.categories
--   3. product name/category/current price depend on product_id -> public.products
--   4. Copy on purpose: order_items.unit_price_cents keeps the historical sale price even
--      when products.current_price_cents changes later.
-- Multi-tenancy: Every primary key and foreign key includes org_id so no tenant row can
-- reference another tenant's row.

CREATE TABLE IF NOT EXISTS public.categories (
  org_id TEXT NOT NULL,
  category_id TEXT NOT NULL,
  name TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, category_id),
  UNIQUE (org_id, name)
);

CREATE TABLE IF NOT EXISTS public.customers (
  org_id TEXT NOT NULL,
  customer_id TEXT NOT NULL,
  name TEXT NOT NULL,
  email TEXT NOT NULL,
  city TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, customer_id),
  UNIQUE (org_id, email)
);

CREATE TABLE IF NOT EXISTS public.products (
  org_id TEXT NOT NULL,
  product_id TEXT NOT NULL,
  category_id TEXT NOT NULL,
  sku TEXT NOT NULL,
  name TEXT NOT NULL,
  current_price_cents INTEGER NOT NULL CHECK (current_price_cents >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, product_id),
  UNIQUE (org_id, sku),
  FOREIGN KEY (org_id, category_id)
    REFERENCES public.categories (org_id, category_id)
);

CREATE TABLE IF NOT EXISTS public.orders (
  org_id TEXT NOT NULL,
  order_id TEXT NOT NULL,
  customer_id TEXT NOT NULL,
  order_date DATE NOT NULL,
  status TEXT NOT NULL DEFAULT 'fulfilled' CHECK (status IN ('pending', 'fulfilled', 'cancelled')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, order_id),
  FOREIGN KEY (org_id, customer_id)
    REFERENCES public.customers (org_id, customer_id)
);

CREATE TABLE IF NOT EXISTS public.order_items (
  org_id TEXT NOT NULL,
  order_id TEXT NOT NULL,
  line_number INTEGER NOT NULL CHECK (line_number > 0),
  product_id TEXT NOT NULL,
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  -- Copy on purpose: preserves sale-time price independently of products.current_price_cents.
  unit_price_cents INTEGER NOT NULL CHECK (unit_price_cents >= 0),
  PRIMARY KEY (org_id, order_id, line_number),
  FOREIGN KEY (org_id, order_id)
    REFERENCES public.orders (org_id, order_id)
    ON DELETE CASCADE,
  FOREIGN KEY (org_id, product_id)
    REFERENCES public.products (org_id, product_id)
);

-- 1. Seed canonical categories
INSERT INTO public.categories (org_id, category_id, name)
SELECT DISTINCT
  org_id,
  'cat_' || lower(regexp_replace(category_name, '[^a-zA-Z0-9]+', '_', 'g')) AS category_id,
  category_name
FROM staging.order_items_2nf
ON CONFLICT (org_id, category_id) DO NOTHING;

-- 2. Seed canonical customers (normalizing 'Karachi City' -> 'Karachi' to eliminate update anomaly)
INSERT INTO public.customers (org_id, customer_id, name, email, city)
SELECT DISTINCT ON (org_id, customer_code)
  org_id,
  customer_code,
  customer_name,
  customer_email,
  CASE
    WHEN customer_city = 'Karachi City' THEN 'Karachi'
    ELSE customer_city
  END AS city
FROM staging.orders_2nf
ORDER BY org_id, customer_code, order_date ASC
ON CONFLICT (org_id, customer_id) DO NOTHING;

-- 3. Seed products using the latest catalog unit price seen in staging
INSERT INTO public.products (org_id, product_id, category_id, sku, name, current_price_cents)
SELECT DISTINCT ON (oi.org_id, oi.product_sku)
  oi.org_id,
  lower(oi.product_sku) AS product_id,
  'cat_' || lower(regexp_replace(oi.category_name, '[^a-zA-Z0-9]+', '_', 'g')) AS category_id,
  oi.product_sku,
  oi.product_name,
  oi.unit_price_cents AS current_price_cents
FROM staging.order_items_2nf oi
JOIN staging.orders_2nf o
  ON o.org_id = oi.org_id AND o.order_code = oi.order_code
ORDER BY oi.org_id, oi.product_sku, o.order_date DESC
ON CONFLICT (org_id, product_id) DO NOTHING;

-- 4. Seed orders
INSERT INTO public.orders (org_id, order_id, customer_id, order_date, status)
SELECT
  org_id,
  order_code,
  customer_code,
  order_date,
  'fulfilled'
FROM staging.orders_2nf
ON CONFLICT (org_id, order_id) DO NOTHING;

-- 5. Seed order_items preserving historical unit_price_cents
INSERT INTO public.order_items (org_id, order_id, line_number, product_id, quantity, unit_price_cents)
SELECT
  org_id,
  order_code,
  line_number,
  lower(product_sku),
  quantity,
  unit_price_cents
FROM staging.order_items_2nf
ON CONFLICT (org_id, order_id, line_number) DO NOTHING;
