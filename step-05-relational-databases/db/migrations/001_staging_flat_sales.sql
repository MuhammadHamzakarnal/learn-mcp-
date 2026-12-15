-- Migration 001: Load messy flat spreadsheet data into staging.flat_sales.
-- Deliberately demonstrates 1NF violations (multi-value cells) and update/insert/delete anomalies.

CREATE SCHEMA IF NOT EXISTS staging;

CREATE TABLE IF NOT EXISTS staging.flat_sales (
  flat_id SERIAL PRIMARY KEY,
  org_id TEXT NOT NULL,
  order_code TEXT NOT NULL,
  order_date DATE NOT NULL,
  customer_code TEXT NOT NULL,
  customer_name TEXT NOT NULL,
  customer_email TEXT NOT NULL,
  customer_city TEXT NOT NULL,
  product_sku TEXT NOT NULL,
  product_name TEXT NOT NULL,
  category_name TEXT NOT NULL,
  unit_price_text TEXT NOT NULL,
  quantity_text TEXT NOT NULL
);

INSERT INTO staging.flat_sales (
  org_id, order_code, order_date,
  customer_code, customer_name, customer_email, customer_city,
  product_sku, product_name, category_name, unit_price_text, quantity_text
)
SELECT * FROM (
  VALUES
    ('demo_org_stockroom', 'ORD-2026-001', DATE '2026-01-12', 'CUST-01', 'Karachi Foods', 'orders@karachifoods.pk', 'Karachi', 'SKU-RICE-25K', 'Basmati Rice 25kg', 'Grains', '420000', '10'),
    ('demo_org_stockroom', 'ORD-2026-001', DATE '2026-01-12', 'CUST-01', 'Karachi Foods', 'orders@karachifoods.pk', 'Karachi', 'SKU-OIL-5L', 'Cooking Oil 5L', 'Pantry', '260000', '8'),
    ('demo_org_stockroom', 'ORD-2026-002', DATE '2026-02-05', 'CUST-02', 'Lahore Traders', 'buying@lahoretraders.pk', 'Lahore', 'SKU-FLOUR-20K', 'Fine Flour 20kg', 'Grains', '210000', '15'),
    ('demo_org_stockroom', 'ORD-2026-003', DATE '2026-02-19', 'CUST-03', 'Islamabad Mart', 'procurement@isbmart.pk', 'Islamabad', 'SKU-TEA-1K', 'Assam Tea 1kg', 'Beverages', '185000', '12'),
    -- 1NF violation: multiple products, prices, and quantities packed into single comma-separated cells
    ('demo_org_stockroom', 'ORD-2026-004', DATE '2026-03-08', 'CUST-04', 'Multan Wholesale', 'stock@multanwholesale.pk', 'Multan', 'SKU-OIL-5L, SKU-SUGAR-50K', 'Cooking Oil 5L, White Sugar 50kg', 'Pantry, Pantry', '260000, 680000', '5, 3'),
    ('demo_org_stockroom', 'ORD-2026-005', DATE '2026-04-14', 'CUST-01', 'Karachi Foods', 'orders@karachifoods.pk', 'Karachi', 'SKU-RICE-25K', 'Basmati Rice 25kg', 'Grains', '420000', '12'),
    ('demo_org_stockroom', 'ORD-2026-006', DATE '2026-05-03', 'CUST-05', 'Faisalabad Grocers', 'accounts@fsdgrocers.pk', 'Faisalabad', 'SKU-LENTIL-10K', 'Red Lentils 10kg', 'Grains', '290000', '9'),
    ('demo_org_stockroom', 'ORD-2026-007', DATE '2026-05-22', 'CUST-02', 'Lahore Traders', 'buying@lahoretraders.pk', 'Lahore', 'SKU-TEA-1K', 'Assam Tea 1kg', 'Beverages', '185000', '14'),
    ('demo_org_stockroom', 'ORD-2026-008', DATE '2026-06-11', 'CUST-03', 'Islamabad Mart', 'procurement@isbmart.pk', 'Islamabad', 'SKU-COFFEE-500G', 'Roasted Coffee 500g', 'Beverages', '240000', '6'),
    -- Update anomaly: same customer Karachi Foods entered with 'Karachi City' instead of 'Karachi'
    ('demo_org_stockroom', 'ORD-2026-009', DATE '2026-07-07', 'CUST-01', 'Karachi Foods', 'orders@karachifoods.pk', 'Karachi City', 'SKU-RICE-25K', 'Basmati Rice 25kg', 'Grains', '450000', '14'),
    ('demo_org_stockroom', 'ORD-2026-010', DATE '2026-08-18', 'CUST-04', 'Multan Wholesale', 'stock@multanwholesale.pk', 'Multan', 'SKU-SUGAR-50K', 'White Sugar 50kg', 'Pantry', '680000', '7'),
    -- 1NF violation #2: multiple SKUs in one cell
    ('demo_org_stockroom', 'ORD-2026-011', DATE '2026-09-09', 'CUST-02', 'Lahore Traders', 'buying@lahoretraders.pk', 'Lahore', 'SKU-RICE-25K, SKU-SPICE-1K', 'Basmati Rice 25kg, Garam Masala 1kg', 'Grains, Spices', '450000, 145000', '6, 10'),
    ('demo_org_stockroom', 'ORD-2026-012', DATE '2026-10-15', 'CUST-05', 'Faisalabad Grocers', 'accounts@fsdgrocers.pk', 'Faisalabad', 'SKU-OIL-5L', 'Cooking Oil 5L', 'Pantry', '275000', '11'),
    ('demo_org_stockroom', 'ORD-2026-013', DATE '2026-11-04', 'CUST-03', 'Islamabad Mart', 'procurement@isbmart.pk', 'Islamabad', 'SKU-RICE-25K', 'Basmati Rice 25kg', 'Grains', '450000', '16'),
    ('demo_org_stockroom', 'ORD-2026-014', DATE '2026-12-01', 'CUST-01', 'Karachi Foods', 'orders@karachifoods.pk', 'Karachi', 'SKU-SPICE-1K', 'Garam Masala 1kg', 'Spices', '145000', '20')
) AS seed_rows(
  org_id, order_code, order_date,
  customer_code, customer_name, customer_email, customer_city,
  product_sku, product_name, category_name, unit_price_text, quantity_text
)
WHERE NOT EXISTS (
  SELECT 1 FROM staging.flat_sales WHERE org_id = 'demo_org_stockroom'
);
