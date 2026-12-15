import pg from "pg";

const { Client } = pg;

export const BUSINESS_QUESTIONS = [
  "monthly_revenue",
  "top_products",
  "best_customers",
  "revenue_by_category",
  "revenue_by_city",
  "average_order_value",
  "repeat_customers",
  "recent_orders",
  "price_changes_preserved",
  "quarterly_summary",
] as const;

export type BusinessQuestion = (typeof BUSINESS_QUESTIONS)[number];

export const DESIGN_COMPARISONS = [
  "city_anomalies",
  "product_totals_with_multi_item_cells",
  "category_revenue_drift",
  "customer_spend_comparison",
] as const;

export type DesignComparison = (typeof DESIGN_COMPARISONS)[number];

export interface SchemaColumnInfo {
  name: string;
  dataType: string;
  nullable: boolean;
}

export interface SchemaTableInfo {
  schema: string;
  table: string;
  columns: SchemaColumnInfo[];
  primaryKey: string[];
  foreignKeys: Array<{
    constraintName: string;
    columns: string[];
    referencesTable: string;
  }>;
  uniqueConstraints: string[][];
}

/**
 * Opens a short-lived `pg.Client` to Neon for one request and attaches an error
 * listener so dropped connections are logged instead of crashing as unhandled rejections.
 */
export async function withNeonClient<T>(
  databaseUrl: string,
  fn: (client: pg.Client) => Promise<T>,
): Promise<T> {
  if (!databaseUrl || databaseUrl.includes("ep-example.region.aws.neon.tech")) {
    throw new Error(
      "DATABASE_URL is not configured with a real Neon connection string. Set it in .dev.vars locally or via `wrangler secret put DATABASE_URL` in production.",
    );
  }

  const client = new Client({ connectionString: databaseUrl });
  client.on("error", (err) => {
    console.error("Neon pg client error:", err.message);
  });

  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end().catch(() => {});
  }
}

export async function describeSalesSchema(
  client: pg.Client,
): Promise<SchemaTableInfo[]> {
  const columnsRes = await client.query<{
    table_schema: string;
    table_name: string;
    column_name: string;
    data_type: string;
    is_nullable: string;
  }>(
    `SELECT table_schema, table_name, column_name, data_type, is_nullable
     FROM information_schema.columns
     WHERE (table_schema = 'public' AND table_name IN ('categories', 'customers', 'products', 'orders', 'order_items'))
        OR (table_schema = 'staging' AND table_name = 'flat_sales')
     ORDER BY table_schema, table_name, ordinal_position`,
  );

  const constraintsRes = await client.query<{
    table_schema: string;
    table_name: string;
    constraint_name: string;
    constraint_type: string;
    column_name: string;
    foreign_table_schema: string | null;
    foreign_table_name: string | null;
  }>(
    `SELECT
       tc.table_schema,
       tc.table_name,
       tc.constraint_name,
       tc.constraint_type,
       kcu.column_name,
       ccu.table_schema AS foreign_table_schema,
       ccu.table_name AS foreign_table_name
     FROM information_schema.table_constraints tc
     JOIN information_schema.key_column_usage kcu
       ON tc.constraint_name = kcu.constraint_name
      AND tc.table_schema = kcu.table_schema
     LEFT JOIN information_schema.constraint_column_usage ccu
       ON tc.constraint_type = 'FOREIGN KEY'
      AND tc.constraint_name = ccu.constraint_name
      AND tc.table_schema = ccu.table_schema
     WHERE ((tc.table_schema = 'public' AND tc.table_name IN ('categories', 'customers', 'products', 'orders', 'order_items'))
        OR (tc.table_schema = 'staging' AND tc.table_name = 'flat_sales'))
       AND tc.constraint_type IN ('PRIMARY KEY', 'FOREIGN KEY', 'UNIQUE')
     ORDER BY tc.table_schema, tc.table_name, tc.constraint_name, kcu.ordinal_position`,
  );

  const byKey = new Map<string, SchemaTableInfo>();
  const ensureTable = (schema: string, table: string): SchemaTableInfo => {
    const key = `${schema}.${table}`;
    let existing = byKey.get(key);
    if (!existing) {
      existing = {
        schema,
        table,
        columns: [],
        primaryKey: [],
        foreignKeys: [],
        uniqueConstraints: [],
      };
      byKey.set(key, existing);
    }
    return existing;
  };

  for (const row of columnsRes.rows) {
    ensureTable(row.table_schema, row.table_name).columns.push({
      name: row.column_name,
      dataType: row.data_type,
      nullable: row.is_nullable === "YES",
    });
  }

  const fkGroups = new Map<
    string,
    { table: SchemaTableInfo; name: string; columns: Set<string>; ref: string }
  >();
  const uniqueGroups = new Map<
    string,
    { table: SchemaTableInfo; columns: Set<string> }
  >();

  for (const row of constraintsRes.rows) {
    const tbl = ensureTable(row.table_schema, row.table_name);
    if (row.constraint_type === "PRIMARY KEY") {
      if (!tbl.primaryKey.includes(row.column_name)) {
        tbl.primaryKey.push(row.column_name);
      }
    } else if (row.constraint_type === "FOREIGN KEY") {
      const fkKey = `${row.table_schema}.${row.table_name}.${row.constraint_name}`;
      let group = fkGroups.get(fkKey);
      if (!group) {
        group = {
          table: tbl,
          name: row.constraint_name,
          columns: new Set(),
          ref: `${row.foreign_table_schema ?? "public"}.${row.foreign_table_name ?? "unknown"}`,
        };
        fkGroups.set(fkKey, group);
      }
      group.columns.add(row.column_name);
    } else if (row.constraint_type === "UNIQUE") {
      const uqKey = `${row.table_schema}.${row.table_name}.${row.constraint_name}`;
      let group = uniqueGroups.get(uqKey);
      if (!group) {
        group = { table: tbl, columns: new Set() };
        uniqueGroups.set(uqKey, group);
      }
      group.columns.add(row.column_name);
    }
  }

  for (const fk of fkGroups.values()) {
    fk.table.foreignKeys.push({
      constraintName: fk.name,
      columns: Array.from(fk.columns),
      referencesTable: fk.ref,
    });
  }

  for (const uq of uniqueGroups.values()) {
    uq.table.uniqueConstraints.push(Array.from(uq.columns));
  }

  return Array.from(byKey.values());
}

export async function answerBusinessQuestion(
  client: pg.Client,
  orgId: string,
  question: BusinessQuestion,
): Promise<{
  question: BusinessQuestion;
  summary: string;
  rows: Array<Record<string, unknown>>;
}> {
  const queries: Record<
    BusinessQuestion,
    { sql: string; describe: (count: number) => string }
  > = {
    monthly_revenue: {
      sql: `
        SELECT
          to_char(o.order_date, 'YYYY-MM') AS month,
          COUNT(DISTINCT o.order_id)::INTEGER AS order_count,
          SUM(oi.quantity)::INTEGER AS units_sold,
          SUM(oi.quantity * oi.unit_price_cents)::BIGINT AS revenue_cents
        FROM public.orders o
        JOIN public.order_items oi
          ON oi.org_id = o.org_id AND oi.order_id = o.order_id
        WHERE o.org_id = $1 AND o.status <> 'cancelled'
        GROUP BY to_char(o.order_date, 'YYYY-MM')
        ORDER BY month ASC
      `,
      describe: (n) => `Returned monthly revenue across ${n} month(s).`,
    },
    top_products: {
      sql: `
        SELECT
          p.product_id,
          p.sku,
          p.name AS product_name,
          c.name AS category_name,
          SUM(oi.quantity)::INTEGER AS total_units,
          SUM(oi.quantity * oi.unit_price_cents)::BIGINT AS revenue_cents
        FROM public.order_items oi
        JOIN public.orders o
          ON o.org_id = oi.org_id AND o.order_id = oi.order_id
        JOIN public.products p
          ON p.org_id = oi.org_id AND p.product_id = oi.product_id
        JOIN public.categories c
          ON c.org_id = p.org_id AND c.category_id = p.category_id
        WHERE oi.org_id = $1 AND o.status <> 'cancelled'
        GROUP BY p.product_id, p.sku, p.name, c.name
        ORDER BY revenue_cents DESC, p.product_id ASC
      `,
      describe: (n) => `Returned ${n} product(s) ranked by revenue.`,
    },
    best_customers: {
      sql: `
        SELECT
          cu.customer_id,
          cu.name AS customer_name,
          cu.city,
          COUNT(DISTINCT o.order_id)::INTEGER AS order_count,
          SUM(oi.quantity * oi.unit_price_cents)::BIGINT AS total_spend_cents
        FROM public.customers cu
        JOIN public.orders o
          ON o.org_id = cu.org_id AND o.customer_id = cu.customer_id
        JOIN public.order_items oi
          ON oi.org_id = o.org_id AND oi.order_id = o.order_id
        WHERE cu.org_id = $1 AND o.status <> 'cancelled'
        GROUP BY cu.customer_id, cu.name, cu.city
        ORDER BY total_spend_cents DESC, cu.customer_id ASC
      `,
      describe: (n) => `Returned ${n} customer(s) ranked by total spend.`,
    },
    revenue_by_category: {
      sql: `
        SELECT
          c.category_id,
          c.name AS category_name,
          COUNT(DISTINCT oi.order_id)::INTEGER AS order_count,
          SUM(oi.quantity)::INTEGER AS units_sold,
          SUM(oi.quantity * oi.unit_price_cents)::BIGINT AS revenue_cents
        FROM public.categories c
        JOIN public.products p
          ON p.org_id = c.org_id AND p.category_id = c.category_id
        JOIN public.order_items oi
          ON oi.org_id = p.org_id AND oi.product_id = p.product_id
        JOIN public.orders o
          ON o.org_id = oi.org_id AND o.order_id = oi.order_id
        WHERE c.org_id = $1 AND o.status <> 'cancelled'
        GROUP BY c.category_id, c.name
        ORDER BY revenue_cents DESC, c.category_id ASC
      `,
      describe: (n) => `Returned revenue breakdown for ${n} category(ies).`,
    },
    revenue_by_city: {
      sql: `
        SELECT
          cu.city,
          COUNT(DISTINCT cu.customer_id)::INTEGER AS customer_count,
          COUNT(DISTINCT o.order_id)::INTEGER AS order_count,
          SUM(oi.quantity * oi.unit_price_cents)::BIGINT AS revenue_cents
        FROM public.customers cu
        JOIN public.orders o
          ON o.org_id = cu.org_id AND o.customer_id = cu.customer_id
        JOIN public.order_items oi
          ON oi.org_id = o.org_id AND oi.order_id = o.order_id
        WHERE cu.org_id = $1 AND o.status <> 'cancelled'
        GROUP BY cu.city
        ORDER BY revenue_cents DESC, cu.city ASC
      `,
      describe: (n) => `Returned revenue across ${n} canonical customer city(ies).`,
    },
    average_order_value: {
      sql: `
        WITH order_totals AS (
          SELECT
            o.order_id,
            SUM(oi.quantity * oi.unit_price_cents)::BIGINT AS order_total_cents
          FROM public.orders o
          JOIN public.order_items oi
            ON oi.org_id = o.org_id AND oi.order_id = o.order_id
          WHERE o.org_id = $1 AND o.status <> 'cancelled'
          GROUP BY o.order_id
        )
        SELECT
          COUNT(*)::INTEGER AS total_orders,
          COALESCE(ROUND(AVG(order_total_cents)), 0)::BIGINT AS average_order_cents,
          COALESCE(MIN(order_total_cents), 0)::BIGINT AS min_order_cents,
          COALESCE(MAX(order_total_cents), 0)::BIGINT AS max_order_cents,
          COALESCE(SUM(order_total_cents), 0)::BIGINT AS total_revenue_cents
        FROM order_totals
      `,
      describe: () => "Computed overall average, min, and max order value.",
    },
    repeat_customers: {
      sql: `
        SELECT
          cu.customer_id,
          cu.name AS customer_name,
          cu.city,
          COUNT(DISTINCT o.order_id)::INTEGER AS order_count,
          MIN(o.order_date)::TEXT AS first_order_date,
          MAX(o.order_date)::TEXT AS latest_order_date
        FROM public.customers cu
        JOIN public.orders o
          ON o.org_id = cu.org_id AND o.customer_id = cu.customer_id
        WHERE cu.org_id = $1 AND o.status <> 'cancelled'
        GROUP BY cu.customer_id, cu.name, cu.city
        HAVING COUNT(DISTINCT o.order_id) > 1
        ORDER BY order_count DESC, cu.customer_id ASC
      `,
      describe: (n) => `Found ${n} repeat customer(s) with more than one order.`,
    },
    recent_orders: {
      sql: `
        SELECT
          o.order_id,
          o.order_date::TEXT AS order_date,
          cu.name AS customer_name,
          cu.city,
          COUNT(oi.line_number)::INTEGER AS line_count,
          SUM(oi.quantity * oi.unit_price_cents)::BIGINT AS order_total_cents
        FROM public.orders o
        JOIN public.customers cu
          ON cu.org_id = o.org_id AND cu.customer_id = o.customer_id
        JOIN public.order_items oi
          ON oi.org_id = o.org_id AND oi.order_id = o.order_id
        WHERE o.org_id = $1
        GROUP BY o.order_id, o.order_date, cu.name, cu.city
        ORDER BY o.order_date DESC, o.order_id DESC
        LIMIT 10
      `,
      describe: (n) => `Returned the ${n} most recent order(s).`,
    },
    price_changes_preserved: {
      sql: `
        SELECT
          o.order_id,
          o.order_date::TEXT AS order_date,
          p.name AS product_name,
          oi.unit_price_cents AS historical_sale_price_cents,
          p.current_price_cents AS current_catalog_price_cents,
          oi.quantity
        FROM public.order_items oi
        JOIN public.orders o
          ON o.org_id = oi.org_id AND o.order_id = oi.order_id
        JOIN public.products p
          ON p.org_id = oi.org_id AND p.product_id = oi.product_id
        WHERE oi.org_id = $1
          AND oi.unit_price_cents <> p.current_price_cents
        ORDER BY o.order_date ASC, o.order_id ASC
      `,
      describe: (n) =>
        `Found ${n} historical order line(s) whose preserved sale price differs from current catalog price.`,
    },
    quarterly_summary: {
      sql: `
        SELECT
          EXTRACT(YEAR FROM o.order_date)::INTEGER || '-Q' || EXTRACT(QUARTER FROM o.order_date)::INTEGER AS quarter,
          COUNT(DISTINCT o.order_id)::INTEGER AS order_count,
          SUM(oi.quantity)::INTEGER AS units_sold,
          SUM(oi.quantity * oi.unit_price_cents)::BIGINT AS revenue_cents
        FROM public.orders o
        JOIN public.order_items oi
          ON oi.org_id = o.org_id AND oi.order_id = o.order_id
        WHERE o.org_id = $1 AND o.status <> 'cancelled'
        GROUP BY EXTRACT(YEAR FROM o.order_date), EXTRACT(QUARTER FROM o.order_date)
        ORDER BY quarter ASC
      `,
      describe: (n) => `Returned quarterly summary across ${n} quarter(s).`,
    },
  };

  const entry = queries[question];
  const result = await client.query<Record<string, unknown>>(entry.sql, [orgId]);
  return {
    question,
    summary: entry.describe(result.rows.length),
    rows: result.rows,
  };
}

export async function compareDesigns(
  client: pg.Client,
  orgId: string,
  comparison: DesignComparison,
): Promise<{
  comparison: DesignComparison;
  anomalyExplanation: string;
  flatDesignRows: Array<Record<string, unknown>>;
  normalized3nfRows: Array<Record<string, unknown>>;
}> {
  if (comparison === "city_anomalies") {
    const flatRes = await client.query<Record<string, unknown>>(
      `SELECT
         customer_name,
         customer_city,
         COUNT(*)::INTEGER AS flat_row_count
       FROM staging.flat_sales
       WHERE org_id = $1
       GROUP BY customer_name, customer_city
       ORDER BY customer_name ASC, customer_city ASC`,
      [orgId],
    );
    const normRes = await client.query<Record<string, unknown>>(
      `SELECT
         cu.name AS customer_name,
         cu.city AS canonical_city,
         COUNT(DISTINCT o.order_id)::INTEGER AS order_count
       FROM public.customers cu
       JOIN public.orders o
         ON o.org_id = cu.org_id AND o.customer_id = cu.customer_id
       WHERE cu.org_id = $1
       GROUP BY cu.name, cu.city
       ORDER BY cu.name ASC`,
      [orgId],
    );
    return {
      comparison,
      anomalyExplanation:
        "In staging.flat_sales, repeating customer_city on every order row caused an update anomaly: Karachi Foods appears under both 'Karachi' and 'Karachi City'. Moving customer facts into public.customers stores the city once.",
      flatDesignRows: flatRes.rows,
      normalized3nfRows: normRes.rows,
    };
  }

  if (comparison === "product_totals_with_multi_item_cells") {
    const flatRes = await client.query<Record<string, unknown>>(
      `SELECT
         product_name,
         COUNT(*)::INTEGER AS row_count,
         SUM(
           CASE
             WHEN position(',' IN quantity_text) = 0 AND position(',' IN unit_price_text) = 0
             THEN quantity_text::INTEGER * unit_price_text::INTEGER
             ELSE 0
           END
         )::BIGINT AS naive_sum_ignoring_multi_item_cells
       FROM staging.flat_sales
       WHERE org_id = $1
       GROUP BY product_name
       ORDER BY product_name ASC`,
      [orgId],
    );
    const normRes = await client.query<Record<string, unknown>>(
      `SELECT
         p.name AS product_name,
         SUM(oi.quantity)::INTEGER AS total_units,
         SUM(oi.quantity * oi.unit_price_cents)::BIGINT AS exact_revenue_cents
       FROM public.order_items oi
       JOIN public.products p
         ON p.org_id = oi.org_id AND p.product_id = oi.product_id
       WHERE oi.org_id = $1
       GROUP BY p.name
       ORDER BY exact_revenue_cents DESC, p.name ASC`,
      [orgId],
    );
    return {
      comparison,
      anomalyExplanation:
        "Because staging.flat_sales breaks 1NF by packing multiple products into comma-separated cells (e.g. 'Cooking Oil 5L, White Sugar 50kg'), flat queries either fail to cast quantity_text/unit_price_text or misgroup those lines into separate combined product strings. Splitting to 1NF/3NF gives exact per-product totals.",
      flatDesignRows: flatRes.rows,
      normalized3nfRows: normRes.rows,
    };
  }

  if (comparison === "category_revenue_drift") {
    const flatRes = await client.query<Record<string, unknown>>(
      `SELECT
         category_name,
         COUNT(*)::INTEGER AS flat_rows
       FROM staging.flat_sales
       WHERE org_id = $1
       GROUP BY category_name
       ORDER BY category_name ASC`,
      [orgId],
    );
    const normRes = await client.query<Record<string, unknown>>(
      `SELECT
         c.name AS category_name,
         SUM(oi.quantity * oi.unit_price_cents)::BIGINT AS revenue_cents
       FROM public.categories c
       JOIN public.products p
         ON p.org_id = c.org_id AND p.category_id = c.category_id
       JOIN public.order_items oi
         ON oi.org_id = p.org_id AND oi.product_id = p.product_id
       WHERE c.org_id = $1
       GROUP BY c.name
       ORDER BY revenue_cents DESC, c.name ASC`,
      [orgId],
    );
    return {
      comparison,
      anomalyExplanation:
        "In staging.flat_sales, multi-item rows produce bogus composite categories like 'Grains, Spices' and 'Pantry, Pantry'. Normalizing categories into public.categories (3NF) keeps each category unique and consistent.",
      flatDesignRows: flatRes.rows,
      normalized3nfRows: normRes.rows,
    };
  }

  // customer_spend_comparison
  const flatRes = await client.query<Record<string, unknown>>(
    `SELECT
       customer_name,
       COUNT(*)::INTEGER AS flat_rows,
       SUM(
         CASE
           WHEN position(',' IN quantity_text) = 0 AND position(',' IN unit_price_text) = 0
           THEN quantity_text::INTEGER * unit_price_text::INTEGER
           ELSE 0
         END
       )::BIGINT AS parseable_spend_cents
     FROM staging.flat_sales
     WHERE org_id = $1
     GROUP BY customer_name
     ORDER BY parseable_spend_cents DESC, customer_name ASC`,
    [orgId],
  );
  const normRes = await client.query<Record<string, unknown>>(
    `SELECT
       cu.name AS customer_name,
       COUNT(DISTINCT o.order_id)::INTEGER AS order_count,
       SUM(oi.quantity * oi.unit_price_cents)::BIGINT AS exact_spend_cents
     FROM public.customers cu
     JOIN public.orders o
       ON o.org_id = cu.org_id AND o.customer_id = cu.customer_id
     JOIN public.order_items oi
       ON oi.org_id = o.org_id AND oi.order_id = o.order_id
     WHERE cu.org_id = $1
     GROUP BY cu.name
     ORDER BY exact_spend_cents DESC, cu.name ASC`,
    [orgId],
  );

  return {
    comparison,
    anomalyExplanation:
      "Flat spreadsheet rows with comma-packed items drop revenue from Multan Wholesale and Lahore Traders when queried naively, whereas the 3NF schema captures every line item accurately.",
    flatDesignRows: flatRes.rows,
    normalized3nfRows: normRes.rows,
  };
}
