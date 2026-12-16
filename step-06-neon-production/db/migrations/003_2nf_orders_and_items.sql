-- Migration 003: Second Normal Form (2NF)
-- Rule: Every non-key column must depend on the WHOLE primary key, not part of a composite key.
-- Fixes: In staging.sales_1nf with key (org_id, order_code, line_number),
--        order_date and customer_* depend only on (org_id, order_code), not line_number.
--        Moving order-level attributes into staging.orders_2nf removes partial dependency.

CREATE TABLE IF NOT EXISTS staging.orders_2nf (
  org_id TEXT NOT NULL,
  order_code TEXT NOT NULL,
  order_date DATE NOT NULL,
  customer_code TEXT NOT NULL,
  customer_name TEXT NOT NULL,
  customer_email TEXT NOT NULL,
  customer_city TEXT NOT NULL,
  PRIMARY KEY (org_id, order_code)
);

CREATE TABLE IF NOT EXISTS staging.order_items_2nf (
  org_id TEXT NOT NULL,
  order_code TEXT NOT NULL,
  line_number INTEGER NOT NULL CHECK (line_number > 0),
  product_sku TEXT NOT NULL,
  product_name TEXT NOT NULL,
  category_name TEXT NOT NULL,
  unit_price_cents INTEGER NOT NULL CHECK (unit_price_cents >= 0),
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  PRIMARY KEY (org_id, order_code, line_number),
  FOREIGN KEY (org_id, order_code)
    REFERENCES staging.orders_2nf (org_id, order_code)
    ON DELETE CASCADE
);

INSERT INTO staging.orders_2nf (
  org_id, order_code, order_date,
  customer_code, customer_name, customer_email, customer_city
)
SELECT DISTINCT ON (org_id, order_code)
  org_id,
  order_code,
  order_date,
  customer_code,
  customer_name,
  customer_email,
  customer_city
FROM staging.sales_1nf
ORDER BY org_id, order_code, line_number
ON CONFLICT (org_id, order_code) DO NOTHING;

INSERT INTO staging.order_items_2nf (
  org_id, order_code, line_number,
  product_sku, product_name, category_name, unit_price_cents, quantity
)
SELECT
  org_id,
  order_code,
  line_number,
  product_sku,
  product_name,
  category_name,
  unit_price_cents,
  quantity
FROM staging.sales_1nf
ON CONFLICT (org_id, order_code, line_number) DO NOTHING;
