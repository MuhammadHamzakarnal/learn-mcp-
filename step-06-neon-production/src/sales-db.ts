import pg from "pg";

const { Client } = pg;

export interface DbConnectionEnv {
  HYPERDRIVE?: Hyperdrive;
  CONNECTOR_DATABASE_URL?: string;
  DATABASE_URL?: string;
}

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

export const SUMMARY_GROUP_BY = ["month", "product", "customer"] as const;
export type SummaryGroupBy = (typeof SUMMARY_GROUP_BY)[number];

export const DESIGN_COMPARISONS = [
  "city_anomalies",
  "product_totals_with_multi_item_cells",
  "category_revenue_drift",
  "customer_spend_comparison",
] as const;

export type DesignComparison = (typeof DESIGN_COMPARISONS)[number];

export interface OrderListFilters {
  startDate?: string;
  endDate?: string;
  customerId?: string;
  productId?: string;
  status?: "pending" | "fulfilled" | "cancelled";
  limit: number;
  cursor?: string;
}

export interface CreateOrderInput {
  customerId: string;
  orderDate?: string;
  items: Array<{ productId: string; quantity: number }>;
}

/**
 * Central SQL registry exported so automated query checks can verify every
 * business query explicitly filters by `org_id` as defense-in-depth alongside RLS.
 */
export const SALES_SQL_QUERIES = {
  listOrders: `
    SELECT
      o.order_id,
      o.order_date::TEXT AS order_date,
      o.status,
      cu.customer_id,
      cu.name AS customer_name,
      cu.city,
      COUNT(oi.line_number)::INTEGER AS line_count,
      COALESCE(SUM(oi.quantity * oi.unit_price_cents), 0)::BIGINT AS order_total_cents
    FROM public.orders o
    JOIN public.customers cu
      ON cu.org_id = o.org_id AND cu.customer_id = o.customer_id
    JOIN public.order_items oi
      ON oi.org_id = o.org_id AND oi.order_id = o.order_id
    WHERE o.org_id = $1
      AND ($2::DATE IS NULL OR o.order_date >= $2::DATE)
      AND ($3::DATE IS NULL OR o.order_date <= $3::DATE)
      AND ($4::TEXT IS NULL OR o.customer_id = $4::TEXT)
      AND ($5::TEXT IS NULL OR o.status = $5::TEXT)
      AND (
        $6::TEXT IS NULL OR EXISTS (
          SELECT 1 FROM public.order_items oi2
          WHERE oi2.org_id = o.org_id
            AND oi2.order_id = o.order_id
            AND oi2.product_id = $6::TEXT
        )
      )
      AND (
        $7::DATE IS NULL
        OR o.order_date < $7::DATE
        OR (o.order_date = $7::DATE AND o.order_id < $8::TEXT)
      )
    GROUP BY o.order_id, o.order_date, o.status, cu.customer_id, cu.name, cu.city
    ORDER BY o.order_date DESC, o.order_id DESC
    LIMIT $9
  `,
  getOrderHeader: `
    SELECT
      o.order_id,
      o.order_date::TEXT AS order_date,
      o.status,
      cu.customer_id,
      cu.name AS customer_name,
      cu.city
    FROM public.orders o
    JOIN public.customers cu
      ON cu.org_id = o.org_id AND cu.customer_id = o.customer_id
    WHERE o.org_id = $1 AND o.order_id = $2
    LIMIT 1
  `,
  getOrderItems: `
    SELECT
      oi.line_number,
      oi.product_id,
      p.sku,
      p.name AS product_name,
      oi.quantity,
      oi.unit_price_cents,
      (oi.quantity * oi.unit_price_cents)::BIGINT AS line_total_cents
    FROM public.order_items oi
    JOIN public.products p
      ON p.org_id = oi.org_id AND p.product_id = oi.product_id
    WHERE oi.org_id = $1 AND oi.order_id = $2
    ORDER BY oi.line_number ASC
  `,
  verifyCustomerForOrder: `
    SELECT customer_id, name, city
    FROM public.customers
    WHERE org_id = $1 AND customer_id = $2
    LIMIT 1
  `,
  lookupProductsForOrder: `
    SELECT product_id, sku, name, current_price_cents
    FROM public.products
    WHERE org_id = $1 AND product_id = ANY($2::TEXT[])
  `,
  insertOrderHeader: `
    INSERT INTO public.orders (org_id, order_id, customer_id, order_date, status)
    VALUES ($1, $2, $3, $4::DATE, 'fulfilled')
    RETURNING order_id, order_date::TEXT AS order_date, status
  `,
  insertOrderItem: `
    INSERT INTO public.order_items (org_id, order_id, line_number, product_id, quantity, unit_price_cents)
    VALUES ($1, $2, $3, $4, $5, $6)
  `,
  summaryByMonth: `
    SELECT
      to_char(o.order_date, 'YYYY-MM') AS month,
      COUNT(DISTINCT o.order_id)::INTEGER AS order_count,
      SUM(oi.quantity)::INTEGER AS units_sold,
      SUM(oi.quantity * oi.unit_price_cents)::BIGINT AS revenue_cents
    FROM public.orders o
    JOIN public.order_items oi
      ON oi.org_id = o.org_id AND oi.order_id = o.order_id
    WHERE o.org_id = $1
      AND o.status <> 'cancelled'
      AND ($2::DATE IS NULL OR o.order_date >= $2::DATE)
      AND ($3::DATE IS NULL OR o.order_date <= $3::DATE)
    GROUP BY to_char(o.order_date, 'YYYY-MM')
    ORDER BY month ASC
  `,
  summaryByProduct: `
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
    WHERE oi.org_id = $1
      AND o.status <> 'cancelled'
      AND ($2::DATE IS NULL OR o.order_date >= $2::DATE)
      AND ($3::DATE IS NULL OR o.order_date <= $3::DATE)
    GROUP BY p.product_id, p.sku, p.name, c.name
    ORDER BY revenue_cents DESC, p.product_id ASC
  `,
  summaryByCustomer: `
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
    WHERE cu.org_id = $1
      AND o.status <> 'cancelled'
      AND ($2::DATE IS NULL OR o.order_date >= $2::DATE)
      AND ($3::DATE IS NULL OR o.order_date <= $3::DATE)
    GROUP BY cu.customer_id, cu.name, cu.city
    ORDER BY total_spend_cents DESC, cu.customer_id ASC
  `,
  revenueByCategory: `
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
  revenueByCity: `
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
  averageOrderValue: `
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
  repeatCustomers: `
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
  recentOrders: `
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
  priceChangesPreserved: `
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
  quarterlySummary: `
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
  compareFlatCity: `
    SELECT customer_name, customer_city, COUNT(*)::INTEGER AS flat_row_count
    FROM staging.flat_sales
    WHERE org_id = $1
    GROUP BY customer_name, customer_city
    ORDER BY customer_name ASC, customer_city ASC
  `,
  compareNormCity: `
    SELECT cu.name AS customer_name, cu.city AS canonical_city, COUNT(DISTINCT o.order_id)::INTEGER AS order_count
    FROM public.customers cu
    JOIN public.orders o ON o.org_id = cu.org_id AND o.customer_id = cu.customer_id
    WHERE cu.org_id = $1
    GROUP BY cu.name, cu.city
    ORDER BY cu.name ASC
  `,
  compareFlatProducts: `
    SELECT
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
    ORDER BY product_name ASC
  `,
  compareNormProducts: `
    SELECT p.name AS product_name, SUM(oi.quantity)::INTEGER AS total_units, SUM(oi.quantity * oi.unit_price_cents)::BIGINT AS exact_revenue_cents
    FROM public.order_items oi
    JOIN public.products p ON p.org_id = oi.org_id AND p.product_id = oi.product_id
    WHERE oi.org_id = $1
    GROUP BY p.name
    ORDER BY exact_revenue_cents DESC, p.name ASC
  `,
  compareFlatCategories: `
    SELECT category_name, COUNT(*)::INTEGER AS flat_rows
    FROM staging.flat_sales
    WHERE org_id = $1
    GROUP BY category_name
    ORDER BY category_name ASC
  `,
  compareNormCategories: `
    SELECT c.name AS category_name, SUM(oi.quantity * oi.unit_price_cents)::BIGINT AS revenue_cents
    FROM public.categories c
    JOIN public.products p ON p.org_id = c.org_id AND p.category_id = c.category_id
    JOIN public.order_items oi ON oi.org_id = p.org_id AND oi.product_id = p.product_id
    WHERE c.org_id = $1
    GROUP BY c.name
    ORDER BY revenue_cents DESC, c.name ASC
  `,
  compareFlatCustomerSpend: `
    SELECT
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
    ORDER BY parseable_spend_cents DESC, customer_name ASC
  `,
  compareNormCustomerSpend: `
    SELECT cu.name AS customer_name, COUNT(DISTINCT o.order_id)::INTEGER AS order_count, SUM(oi.quantity * oi.unit_price_cents)::BIGINT AS exact_spend_cents
    FROM public.customers cu
    JOIN public.orders o ON o.org_id = cu.org_id AND o.customer_id = cu.customer_id
    JOIN public.order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
    WHERE cu.org_id = $1
    GROUP BY cu.name
    ORDER BY exact_spend_cents DESC, cu.name ASC
  `,
} as const;

export function resolvePostgresConnectionString(workerEnv: DbConnectionEnv): {
  connectionString: string;
  viaHyperdrive: boolean;
} {
  const hdConn = workerEnv.HYPERDRIVE?.connectionString?.trim();
  if (hdConn) {
    return { connectionString: hdConn, viaHyperdrive: true };
  }
  const connFallback =
    workerEnv.CONNECTOR_DATABASE_URL?.trim() || workerEnv.DATABASE_URL?.trim();
  if (!connFallback || connFallback.includes("ep-example.region.aws.neon.tech")) {
    throw new Error(
      "Hyperdrive binding or Neon connection string is not configured.",
    );
  }
  return { connectionString: connFallback, viaHyperdrive: false };
}

/**
 * Opens one pooled connection via Hyperdrive (or local connector URL), runs inside
 * a transaction with transaction-local `set_config('app.tenant_id', $1, true)`,
 * and commits or rolls back cleanly so a pooled connection never leaks tenant state.
 */
export async function forTenant<T>(
  workerEnv: DbConnectionEnv,
  orgId: string,
  fn: (client: pg.Client, meta: { viaHyperdrive: boolean }) => Promise<T>,
): Promise<T> {
  if (!orgId.trim()) {
    throw new Error("Tenant organization ID is required.");
  }
  const { connectionString, viaHyperdrive } =
    resolvePostgresConnectionString(workerEnv);
  const client = new Client({ connectionString });
  client.on("error", (err) => {
    console.error("Postgres client error:", err.message);
  });

  await client.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    const result = await fn(client, { viaHyperdrive });
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    await client.end().catch(() => {});
  }
}

function encodeCursor(orderDate: string, orderId: string): string {
  return btoa(JSON.stringify({ orderDate, orderId }))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

function decodeCursor(cursor: string): { orderDate: string; orderId: string } {
  const padded = cursor.replace(/-/g, "+").replace(/_/g, "/");
  const parsed = JSON.parse(atob(padded)) as {
    orderDate?: unknown;
    orderId?: unknown;
  };
  if (
    typeof parsed.orderDate !== "string" ||
    !/^\d{4}-\d{2}-\d{2}$/.test(parsed.orderDate) ||
    typeof parsed.orderId !== "string" ||
    parsed.orderId.length === 0
  ) {
    throw new Error("Invalid pagination cursor.");
  }
  return { orderDate: parsed.orderDate, orderId: parsed.orderId };
}

export async function listOrders(
  client: pg.Client,
  orgId: string,
  filters: OrderListFilters,
) {
  let cursorDate: string | null = null;
  let cursorId: string | null = null;
  if (filters.cursor) {
    const decoded = decodeCursor(filters.cursor);
    cursorDate = decoded.orderDate;
    cursorId = decoded.orderId;
  }

  const fetchLimit = filters.limit + 1;
  const res = await client.query<{
    order_id: string;
    order_date: string;
    status: string;
    customer_id: string;
    customer_name: string;
    city: string;
    line_count: number;
    order_total_cents: string;
  }>(SALES_SQL_QUERIES.listOrders, [
    orgId,
    filters.startDate ?? null,
    filters.endDate ?? null,
    filters.customerId ?? null,
    filters.status ?? null,
    filters.productId ?? null,
    cursorDate,
    cursorId,
    fetchLimit,
  ]);

  const hasMore = res.rows.length > filters.limit;
  const pageRows = hasMore ? res.rows.slice(0, filters.limit) : res.rows;
  const lastRow = pageRows.at(-1);
  const nextCursor =
    hasMore && lastRow ? encodeCursor(lastRow.order_date, lastRow.order_id) : undefined;

  return {
    orders: pageRows.map((row) => ({
      orderId: row.order_id,
      orderDate: row.order_date,
      status: row.status,
      customerId: row.customer_id,
      customerName: row.customer_name,
      city: row.city,
      lineCount: row.line_count,
      orderTotalCents: Number(row.order_total_cents),
    })),
    totalReturned: pageRows.length,
    hasMore,
    nextCursor,
  };
}

export async function getOrder(
  client: pg.Client,
  orgId: string,
  orderId: string,
) {
  const headerRes = await client.query<{
    order_id: string;
    order_date: string;
    status: string;
    customer_id: string;
    customer_name: string;
    city: string;
  }>(SALES_SQL_QUERIES.getOrderHeader, [orgId, orderId]);

  const header = headerRes.rows[0];
  if (!header) {
    return null;
  }

  const itemsRes = await client.query<{
    line_number: number;
    product_id: string;
    sku: string;
    product_name: string;
    quantity: number;
    unit_price_cents: number;
    line_total_cents: string;
  }>(SALES_SQL_QUERIES.getOrderItems, [orgId, orderId]);

  const totalCents = itemsRes.rows.reduce(
    (sum, item) => sum + Number(item.line_total_cents),
    0,
  );

  return {
    orderId: header.order_id,
    orderDate: header.order_date,
    status: header.status,
    customerId: header.customer_id,
    customerName: header.customer_name,
    city: header.city,
    totalCents,
    items: itemsRes.rows.map((item) => ({
      lineNumber: item.line_number,
      productId: item.product_id,
      sku: item.sku,
      productName: item.product_name,
      quantity: item.quantity,
      unitPriceCents: item.unit_price_cents,
      lineTotalCents: Number(item.line_total_cents),
    })),
  };
}

export async function getSalesSummary(
  client: pg.Client,
  orgId: string,
  groupBy: SummaryGroupBy,
  startDate?: string,
  endDate?: string,
) {
  const sql =
    groupBy === "month"
      ? SALES_SQL_QUERIES.summaryByMonth
      : groupBy === "product"
        ? SALES_SQL_QUERIES.summaryByProduct
        : SALES_SQL_QUERIES.summaryByCustomer;

  const res = await client.query<Record<string, unknown>>(sql, [
    orgId,
    startDate ?? null,
    endDate ?? null,
  ]);
  return {
    groupBy,
    rows: res.rows,
  };
}

export async function createOrder(
  client: pg.Client,
  orgId: string,
  input: CreateOrderInput,
) {
  const customerRes = await client.query<{
    customer_id: string;
    name: string;
    city: string;
  }>(SALES_SQL_QUERIES.verifyCustomerForOrder, [orgId, input.customerId]);

  const customer = customerRes.rows[0];
  if (!customer) {
    // Identical message whether missing or belonging to another company (prevents existence leak).
    return {
      ok: false as const,
      reason: `Customer "${input.customerId}" was not found.`,
    };
  }

  const productIds = Array.from(new Set(input.items.map((item) => item.productId)));
  const productsRes = await client.query<{
    product_id: string;
    sku: string;
    name: string;
    current_price_cents: number;
  }>(SALES_SQL_QUERIES.lookupProductsForOrder, [orgId, productIds]);

  const productMap = new Map(
    productsRes.rows.map((row) => [row.product_id, row]),
  );

  for (const productId of productIds) {
    if (!productMap.has(productId)) {
      return {
        ok: false as const,
        reason: `Product "${productId}" was not found.`,
      };
    }
  }

  const orderId = `ORD-${new Date().toISOString().slice(0, 10).replace(/-/g, "")}-${crypto.randomUUID().slice(0, 6).toUpperCase()}`;
  const orderDate = input.orderDate ?? new Date().toISOString().slice(0, 10);

  const headerRes = await client.query<{
    order_id: string;
    order_date: string;
    status: string;
  }>(SALES_SQL_QUERIES.insertOrderHeader, [
    orgId,
    orderId,
    customer.customer_id,
    orderDate,
  ]);

  const insertedHeader = headerRes.rows[0]!;
  const createdItems: Array<{
    lineNumber: number;
    productId: string;
    productName: string;
    quantity: number;
    unitPriceCents: number;
    lineTotalCents: number;
  }> = [];

  for (let idx = 0; idx < input.items.length; idx++) {
    const item = input.items[idx]!;
    const product = productMap.get(item.productId)!;
    const lineNumber = idx + 1;
    // Copy catalog price at order time into unit_price_cents (step 5 deliberate copy on purpose).
    await client.query(SALES_SQL_QUERIES.insertOrderItem, [
      orgId,
      insertedHeader.order_id,
      lineNumber,
      product.product_id,
      item.quantity,
      product.current_price_cents,
    ]);
    createdItems.push({
      lineNumber,
      productId: product.product_id,
      productName: product.name,
      quantity: item.quantity,
      unitPriceCents: product.current_price_cents,
      lineTotalCents: item.quantity * product.current_price_cents,
    });
  }

  const totalCents = createdItems.reduce(
    (sum, item) => sum + item.lineTotalCents,
    0,
  );

  return {
    ok: true as const,
    order: {
      orderId: insertedHeader.order_id,
      orderDate: insertedHeader.order_date,
      status: insertedHeader.status,
      customerId: customer.customer_id,
      customerName: customer.name,
      totalCents,
      items: createdItems,
    },
  };
}

export async function describeSalesSchema(client: pg.Client) {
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

  const byKey = new Map<
    string,
    {
      schema: string;
      table: string;
      columns: Array<{ name: string; dataType: string; nullable: boolean }>;
      primaryKey: string[];
      foreignKeys: Array<{
        constraintName: string;
        columns: string[];
        referencesTable: string;
      }>;
      uniqueConstraints: string[][];
    }
  >();

  const ensureTable = (schema: string, table: string) => {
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
    {
      table: ReturnType<typeof ensureTable>;
      name: string;
      columns: Set<string>;
      ref: string;
    }
  >();
  const uniqueGroups = new Map<
    string,
    { table: ReturnType<typeof ensureTable>; columns: Set<string> }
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
) {
  const queryMap: Record<
    BusinessQuestion,
    { sql: string; describe: (n: number) => string }
  > = {
    monthly_revenue: {
      sql: SALES_SQL_QUERIES.summaryByMonth,
      describe: (n) => `Returned monthly revenue across ${n} month(s).`,
    },
    top_products: {
      sql: SALES_SQL_QUERIES.summaryByProduct,
      describe: (n) => `Returned ${n} product(s) ranked by revenue.`,
    },
    best_customers: {
      sql: SALES_SQL_QUERIES.summaryByCustomer,
      describe: (n) => `Returned ${n} customer(s) ranked by total spend.`,
    },
    revenue_by_category: {
      sql: SALES_SQL_QUERIES.revenueByCategory,
      describe: (n) => `Returned revenue breakdown for ${n} category(ies).`,
    },
    revenue_by_city: {
      sql: SALES_SQL_QUERIES.revenueByCity,
      describe: (n) => `Returned revenue across ${n} canonical customer city(ies).`,
    },
    average_order_value: {
      sql: SALES_SQL_QUERIES.averageOrderValue,
      describe: () => "Computed overall average, min, and max order value.",
    },
    repeat_customers: {
      sql: SALES_SQL_QUERIES.repeatCustomers,
      describe: (n) => `Found ${n} repeat customer(s) with more than one order.`,
    },
    recent_orders: {
      sql: SALES_SQL_QUERIES.recentOrders,
      describe: (n) => `Returned the ${n} most recent order(s).`,
    },
    price_changes_preserved: {
      sql: SALES_SQL_QUERIES.priceChangesPreserved,
      describe: (n) =>
        `Found ${n} historical order line(s) whose preserved sale price differs from current catalog price.`,
    },
    quarterly_summary: {
      sql: SALES_SQL_QUERIES.quarterlySummary,
      describe: (n) => `Returned quarterly summary across ${n} quarter(s).`,
    },
  };

  const entry = queryMap[question];
  const params =
    question === "monthly_revenue" ||
    question === "top_products" ||
    question === "best_customers"
      ? [orgId, null, null]
      : [orgId];
  const result = await client.query<Record<string, unknown>>(entry.sql, params);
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
) {
  const configs: Record<
    DesignComparison,
    { flatSql: string; normSql: string; explanation: string }
  > = {
    city_anomalies: {
      flatSql: SALES_SQL_QUERIES.compareFlatCity,
      normSql: SALES_SQL_QUERIES.compareNormCity,
      explanation:
        "In staging.flat_sales, repeating customer_city caused an update anomaly: Karachi Foods appears under both 'Karachi' and 'Karachi City'. Moving customer facts into public.customers stores one canonical city.",
    },
    product_totals_with_multi_item_cells: {
      flatSql: SALES_SQL_QUERIES.compareFlatProducts,
      normSql: SALES_SQL_QUERIES.compareNormProducts,
      explanation:
        "Comma-packed multi-item cells in staging.flat_sales hide product quantities from naive sums, while the 3NF schema counts every line accurately.",
    },
    category_revenue_drift: {
      flatSql: SALES_SQL_QUERIES.compareFlatCategories,
      normSql: SALES_SQL_QUERIES.compareNormCategories,
      explanation:
        "Multi-item cells in staging.flat_sales create composite category strings like 'Grains, Spices'. public.categories keeps each category clean.",
    },
    customer_spend_comparison: {
      flatSql: SALES_SQL_QUERIES.compareFlatCustomerSpend,
      normSql: SALES_SQL_QUERIES.compareNormCustomerSpend,
      explanation:
        "Flat spreadsheet rows with comma-packed items drop revenue when queried naively, whereas the 3NF schema totals every order line.",
    },
  };

  const cfg = configs[comparison];
  const flatRes = await client.query<Record<string, unknown>>(cfg.flatSql, [orgId]);
  const normRes = await client.query<Record<string, unknown>>(cfg.normSql, [orgId]);

  return {
    comparison,
    anomalyExplanation: cfg.explanation,
    flatDesignRows: flatRes.rows,
    normalized3nfRows: normRes.rows,
  };
}
