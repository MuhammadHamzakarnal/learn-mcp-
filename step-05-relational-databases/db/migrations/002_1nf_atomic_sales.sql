-- Migration 002: First Normal Form (1NF)
-- Rule: One atomic value per cell, no repeating groups, and a defined primary key.
-- Fixes: Splits comma-separated product_sku, product_name, category_name, unit_price_text,
--        and quantity_text cells into individual atomic rows keyed by (org_id, order_code, line_number).

CREATE TABLE IF NOT EXISTS staging.sales_1nf (
  org_id TEXT NOT NULL,
  order_code TEXT NOT NULL,
  line_number INTEGER NOT NULL CHECK (line_number > 0),
  order_date DATE NOT NULL,
  customer_code TEXT NOT NULL,
  customer_name TEXT NOT NULL,
  customer_email TEXT NOT NULL,
  customer_city TEXT NOT NULL,
  product_sku TEXT NOT NULL,
  product_name TEXT NOT NULL,
  category_name TEXT NOT NULL,
  unit_price_cents INTEGER NOT NULL CHECK (unit_price_cents >= 0),
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  PRIMARY KEY (org_id, order_code, line_number)
);

INSERT INTO staging.sales_1nf (
  org_id, order_code, line_number, order_date,
  customer_code, customer_name, customer_email, customer_city,
  product_sku, product_name, category_name, unit_price_cents, quantity
)
WITH expanded AS (
  SELECT
    f.org_id,
    f.order_code,
    f.order_date,
    f.customer_code,
    f.customer_name,
    f.customer_email,
    f.customer_city,
    btrim(sku.val) AS product_sku,
    btrim(pname.val) AS product_name,
    btrim(cname.val) AS category_name,
    btrim(price.val)::INTEGER AS unit_price_cents,
    btrim(qty.val)::INTEGER AS quantity
  FROM staging.flat_sales f
  CROSS JOIN LATERAL unnest(string_to_array(f.product_sku, ',')) WITH ORDINALITY AS sku(val, idx)
  JOIN LATERAL unnest(string_to_array(f.product_name, ',')) WITH ORDINALITY AS pname(val, idx) ON pname.idx = sku.idx
  JOIN LATERAL unnest(string_to_array(f.category_name, ',')) WITH ORDINALITY AS cname(val, idx) ON cname.idx = sku.idx
  JOIN LATERAL unnest(string_to_array(f.unit_price_text, ',')) WITH ORDINALITY AS price(val, idx) ON price.idx = sku.idx
  JOIN LATERAL unnest(string_to_array(f.quantity_text, ',')) WITH ORDINALITY AS qty(val, idx) ON qty.idx = sku.idx
)
SELECT
  org_id,
  order_code,
  ROW_NUMBER() OVER (PARTITION BY org_id, order_code ORDER BY product_sku)::INTEGER AS line_number,
  order_date,
  customer_code,
  customer_name,
  customer_email,
  customer_city,
  product_sku,
  product_name,
  category_name,
  unit_price_cents,
  quantity
FROM expanded
ON CONFLICT (org_id, order_code, line_number) DO NOTHING;
