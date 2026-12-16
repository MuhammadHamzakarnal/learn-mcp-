import dns from "node:dns";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

dns.setDefaultResultOrder("ipv4first");

const { Client } = pg;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const stepDir = path.resolve(__dirname, "..");
const migrationsDir = path.join(stepDir, "db", "migrations");

function loadDevVars() {
  const vars = new Map();
  const devVarsPath = path.join(stepDir, ".dev.vars");
  if (!fs.existsSync(devVarsPath)) {
    return vars;
  }
  const content = fs.readFileSync(devVarsPath, "utf8");
  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq === -1) continue;
    vars.set(trimmed.slice(0, eq).trim(), trimmed.slice(eq + 1).trim());
  }
  return vars;
}

function resolveEnvVar(name, devVars) {
  return process.env[name]?.trim() || devVars.get(name)?.trim() || "";
}

async function main() {
  const devVars = loadDevVars();
  const databaseUrl = resolveEnvVar("DATABASE_URL", devVars);
  if (!databaseUrl) {
    throw new Error("DATABASE_URL is not set in environment or .dev.vars.");
  }

  const connectorPassword = resolveEnvVar("CONNECTOR_PASSWORD", devVars);
  const client = new Client({ connectionString: databaseUrl });
  client.on("error", (err) => {
    console.error("Postgres client error:", err.message);
  });

  await client.connect();
  try {
    await client.query(`
      CREATE TABLE IF NOT EXISTS public.schema_migrations (
        version TEXT PRIMARY KEY,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );
    `);

    const appliedResult = await client.query(
      "SELECT version FROM public.schema_migrations ORDER BY version ASC",
    );
    const applied = new Set(appliedResult.rows.map((row) => row.version));

    const files = fs
      .readdirSync(migrationsDir)
      .filter((name) => name.endsWith(".sql"))
      .sort();

    for (const file of files) {
      if (applied.has(file)) {
        console.log(`Skipping already applied migration: ${file}`);
        continue;
      }

      const sql = fs.readFileSync(path.join(migrationsDir, file), "utf8");
      console.log(`Applying migration: ${file}...`);
      await client.query("BEGIN");
      try {
        // Because FORCE ROW LEVEL SECURITY applies to the owner too, set demo tenant context during seed migrations.
        await client.query("SELECT set_config('app.tenant_id', 'demo_org_stockroom', true)");
        await client.query(sql);
        await client.query(
          "INSERT INTO public.schema_migrations (version) VALUES ($1)",
          [file],
        );
        await client.query("COMMIT");
        console.log(`Applied ${file}`);
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      }
    }

    if (connectorPassword) {
      const escaped = connectorPassword.replace(/'/g, "''");
      await client.query(`ALTER ROLE stockroom_app WITH LOGIN PASSWORD '${escaped}' NOBYPASSRLS`);
      console.log("Updated stockroom_app connector role credentials (NOBYPASSRLS).");
    }

    console.log("All migrations are up to date.");
  } finally {
    await client.end();
  }
}

main().catch((err) => {
  console.error("Migration failed:", err);
  process.exit(1);
});
