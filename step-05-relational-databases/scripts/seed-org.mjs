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
      const key = trimmed.slice(0, eq).trim();
      const val = trimmed.slice(eq + 1).trim();
      if (key === "DATABASE_URL" && val) {
        return val;
      }
    }
  }
  throw new Error(
    "DATABASE_URL is not set. Add DATABASE_URL to .dev.vars or set it in the environment.",
  );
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
    await client.query("BEGIN");

    await client.query(
      `INSERT INTO public.categories (org_id, category_id, name)
       SELECT $1, category_id, name FROM public.categories WHERE org_id = 'demo_org_stockroom'
       ON CONFLICT (org_id, category_id) DO NOTHING`,
      [targetOrgId],
    );

    await client.query(
      `INSERT INTO public.customers (org_id, customer_id, name, email, city)
       SELECT $1, customer_id, name, email, city FROM public.customers WHERE org_id = 'demo_org_stockroom'
       ON CONFLICT (org_id, customer_id) DO NOTHING`,
      [targetOrgId],
    );

    await client.query(
      `INSERT INTO public.products (org_id, product_id, category_id, sku, name, current_price_cents)
       SELECT $1, product_id, category_id, sku, name, current_price_cents
       FROM public.products WHERE org_id = 'demo_org_stockroom'
       ON CONFLICT (org_id, product_id) DO NOTHING`,
      [targetOrgId],
    );

    await client.query(
      `INSERT INTO public.orders (org_id, order_id, customer_id, order_date, status)
       SELECT $1, order_id, customer_id, order_date, status
       FROM public.orders WHERE org_id = 'demo_org_stockroom'
       ON CONFLICT (org_id, order_id) DO NOTHING`,
      [targetOrgId],
    );

    await client.query(
      `INSERT INTO public.order_items (org_id, order_id, line_number, product_id, quantity, unit_price_cents)
       SELECT $1, order_id, line_number, product_id, quantity, unit_price_cents
       FROM public.order_items WHERE org_id = 'demo_org_stockroom'
       ON CONFLICT (org_id, order_id, line_number) DO NOTHING`,
      [targetOrgId],
    );

    await client.query(
      `INSERT INTO staging.flat_sales (
         org_id, order_code, order_date,
         customer_code, customer_name, customer_email, customer_city,
         product_sku, product_name, category_name, unit_price_text, quantity_text
       )
       SELECT
         $1, order_code, order_date,
         customer_code, customer_name, customer_email, customer_city,
         product_sku, product_name, category_name, unit_price_text, quantity_text
       FROM staging.flat_sales
       WHERE org_id = 'demo_org_stockroom'
         AND NOT EXISTS (SELECT 1 FROM staging.flat_sales WHERE org_id = $1)`,
      [targetOrgId],
    );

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
