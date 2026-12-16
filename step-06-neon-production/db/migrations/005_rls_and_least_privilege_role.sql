-- Migration 005: Least-privilege connector role + Forced Row-Level Security (RLS)
-- Implements book lessons 19.8, 19.9, and 19.10:
--   1. Create `stockroom_app` in SQL with NOBYPASSRLS (never via Neon Console, which grants neon_superuser/BYPASSRLS).
--   2. Grant only SELECT/INSERT/UPDATE/DELETE on business tables (no DDL, no TRUNCATE, no SECURITY DEFINER).
--   3. ENABLE + FORCE ROW LEVEL SECURITY on every business table so even the table owner cannot skip RLS.
--   4. Fail closed: NULLIF(current_setting('app.tenant_id', true), '') evaluates to NULL when unset.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'stockroom_app') THEN
    CREATE ROLE stockroom_app WITH
      LOGIN
      NOBYPASSRLS
      NOSUPERUSER
      NOCREATEDB
      NOCREATEROLE
      NOINHERIT;
  ELSE
    ALTER ROLE stockroom_app WITH
      LOGIN
      NOBYPASSRLS
      NOSUPERUSER
      NOCREATEDB
      NOCREATEROLE
      NOINHERIT;
  END IF;
END
$$;

-- Lock down schema and table privileges (least privilege; neither role may TRUNCATE).
REVOKE CREATE ON SCHEMA public, staging FROM PUBLIC, stockroom_app;
GRANT USAGE ON SCHEMA public, staging TO stockroom_app;

REVOKE ALL ON public.categories, public.customers, public.products, public.orders, public.order_items, staging.flat_sales FROM PUBLIC, stockroom_app;
REVOKE TRUNCATE ON public.categories, public.customers, public.products, public.orders, public.order_items, staging.flat_sales FROM PUBLIC, stockroom_app, CURRENT_USER;

GRANT SELECT, INSERT, UPDATE, DELETE ON public.categories, public.customers, public.products, public.orders, public.order_items TO stockroom_app;
GRANT SELECT, INSERT ON staging.flat_sales TO stockroom_app;
GRANT USAGE, SELECT ON SEQUENCE staging.flat_sales_flat_id_seq TO stockroom_app;

-- Enable AND FORCE Row-Level Security on every business table + staging.flat_sales.
ALTER TABLE public.categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.categories FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON public.categories;
CREATE POLICY tenant_isolation ON public.categories
  FOR ALL TO PUBLIC
  USING (org_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (org_id = NULLIF(current_setting('app.tenant_id', true), ''));

ALTER TABLE public.customers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.customers FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON public.customers;
CREATE POLICY tenant_isolation ON public.customers
  FOR ALL TO PUBLIC
  USING (org_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (org_id = NULLIF(current_setting('app.tenant_id', true), ''));

ALTER TABLE public.products ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.products FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON public.products;
CREATE POLICY tenant_isolation ON public.products
  FOR ALL TO PUBLIC
  USING (org_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (org_id = NULLIF(current_setting('app.tenant_id', true), ''));

ALTER TABLE public.orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.orders FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON public.orders;
CREATE POLICY tenant_isolation ON public.orders
  FOR ALL TO PUBLIC
  USING (org_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (org_id = NULLIF(current_setting('app.tenant_id', true), ''));

ALTER TABLE public.order_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.order_items FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON public.order_items;
CREATE POLICY tenant_isolation ON public.order_items
  FOR ALL TO PUBLIC
  USING (org_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (org_id = NULLIF(current_setting('app.tenant_id', true), ''));

ALTER TABLE staging.flat_sales ENABLE ROW LEVEL SECURITY;
ALTER TABLE staging.flat_sales FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON staging.flat_sales;
CREATE POLICY tenant_isolation ON staging.flat_sales
  FOR ALL TO PUBLIC
  USING (org_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (org_id = NULLIF(current_setting('app.tenant_id', true), ''));
