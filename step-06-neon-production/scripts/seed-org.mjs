import dns from "node:dns";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

dns.setDefaultResultOrder("ipv4first");

const { Client } = pg;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const stepDir = path.resolve(__dirname, "..");

function resolveDatabaseUrl() {
  if (process.env.DATABASE_URL?.trim()) {
    return process.env.DATABASE_URL.trim();
  }
  const devVarsPath = path.join(stepDir, ".dev.vars");
  if (fs.existsSync(devVarsPath)) {
    const content = fs.readFileSync(devVarsPath, "utf8");
    for (const line of content.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const eq = trimmed.indexOf("=");
      if (eq === -1) continue;
      if (trimmed.slice(0, eq).trim() === "DATABASE_URL") {
        const val = trimmed.slice(eq + 1).trim();
        if (val) return val;
      }
    }
  }
  throw new Error("DATABASE_URL is not set in environment or .dev.vars.");
}

async function main() {
  const targetOrgId = process.argv[2]?.trim();
  if (!targetOrgId) {
    console.error("Usage: npm run db:seed -- <your-org-id>");
    process.exit(1);
  }

  const client = new Client({ connectionString: resolveDatabaseUrl() });
  client.on("error", (err) => {
    console.error("Postgres client error:", err.message);
  });

  await client.connect();
  try {
    // Under FORCE ROW LEVEL SECURITY, even the table owner only sees rows matching app.tenant_id.
    // Read demo rows under 'demo_org_stockroom', then insert under targetOrgId.
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.tenant_id', 'demo_org_stockroom', true)");

    const categories = (
      await client.query("SELECT category_id, name FROM public.categories WHERE org_id = 'demo_org_stockroom'")
    ).rows;
    const customers = (
      await client.query("SELECT customer_id, name, email, city FROM public.customers WHERE org_id = 'demo_org_stockroom'")
    ).rows;
    const products = (
      await client.query("SELECT product_id, category_id, sku, name, current_price_cents FROM public.products WHERE org_id = 'demo_org_stockroom'")
    ).rows;
    const orders = (
      await client.query("SELECT order_id, customer_id, order_date, status FROM public.orders WHERE org_id = 'demo_org_stockroom'")
    ).rows;
    const orderItems = (
      await client.query("SELECT order_id, line_number, product_id, quantity, unit_price_cents FROM public.order_items WHERE org_id = 'demo_org_stockroom'")
    ).rows;
    const flatSales = (
      await client.query(
        `SELECT order_code, order_date, customer_code, customer_name, customer_email, customer_city,
                product_sku, product_name, category_name, unit_price_text, quantity_text
         FROM staging.flat_sales WHERE org_id = 'demo_org_stockroom'`,
      )
    ).rows;

    await client.query("SELECT set_config('app.tenant_id', $1, true)", [targetOrgId]);

    for (const c of categories) {
      await client.query(
        `INSERT INTO public.categories (org_id, category_id, name) VALUES ($1, $2, $3)
         ON CONFLICT (org_id, category_id) DO NOTHING`,
        [targetOrgId, c.category_id, c.name],
      );
    }

    for (const cu of customers) {
      await client.query(
        `INSERT INTO public.customers (org_id, customer_id, name, email, city) VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (org_id, customer_id) DO NOTHING`,
        [targetOrgId, cu.customer_id, cu.name, cu.email, cu.city],
      );
    }

    for (const p of products) {
      await client.query(
        `INSERT INTO public.products (org_id, product_id, category_id, sku, name, current_price_cents)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (org_id, product_id) DO NOTHING`,
        [targetOrgId, p.product_id, p.category_id, p.sku, p.name, p.current_price_cents],
      );
    }

    for (const o of orders) {
      await client.query(
        `INSERT INTO public.orders (org_id, order_id, customer_id, order_date, status)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (org_id, order_id) DO NOTHING`,
        [targetOrgId, o.order_id, o.customer_id, o.order_date, o.status],
      );
    }

    for (const oi of orderItems) {
      await client.query(
        `INSERT INTO public.order_items (org_id, order_id, line_number, product_id, quantity, unit_price_cents)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (org_id, order_id, line_number) DO NOTHING`,
        [targetOrgId, oi.order_id, oi.line_number, oi.product_id, oi.quantity, oi.unit_price_cents],
      );
    }

    const existingFlat = await client.query(
      "SELECT 1 FROM staging.flat_sales WHERE org_id = $1 LIMIT 1",
      [targetOrgId],
    );
    if (existingFlat.rows.length === 0) {
      for (const f of flatSales) {
        await client.query(
          `INSERT INTO staging.flat_sales (
             org_id, order_code, order_date, customer_code, customer_name, customer_email,
             customer_city, product_sku, product_name, category_name, unit_price_text, quantity_text
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
          [
            targetOrgId,
            f.order_code,
            f.order_date,
            f.customer_code,
            f.customer_name,
            f.customer_email,
            f.customer_city,
            f.product_sku,
            f.product_name,
            f.category_name,
            f.unit_price_text,
            f.quantity_text,
          ],
        );
      }
    }

    await client.query("COMMIT");
    console.log(`Seeded Stockroom sample sales data into organization "${targetOrgId}".`);
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    await client.end();
  }
}

main().catch((err) => {
  console.error("Seed failed:", err);
  process.exit(1);
});
