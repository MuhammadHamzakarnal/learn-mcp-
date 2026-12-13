# Project Guide — Build and Sell MCP Apps (`learn-mcp`)

> Complete reference guide for working in this repository: architecture, current progress (up to **Step 02**), full **Step 00–24** roadmap, workflow rules, commands, and submission checklist.

---

## 1. Project Overview

- **Program:** **Build and Sell MCP Apps: The CCDV-F Bootcamp Part I** (companion to *The AI Agent Factory, Second Edition*, chapters 12–20)
- **North Star:** **Generative UI + MCP** — apps built around user intent rather than fixed navigation, running across **claude.ai**, **Claude Desktop**, and **ChatGPT** (custom MCP servers).
- **Client Framing (**🏬 Stockroom**):** Every step solves a real request for **Stockroom**, a fictional startup selling AI-native back-office software to small distributors and retailers:
  - **Steps 01–20:** Stockroom's sales assistant (starts as hello-world tools, becomes KV account notes, grows into multi-tenant Neon Postgres sales data, RAG, MCP Apps widgets, Workflows/Tasks, and Stripe billing).
  - **Step 21 (Capstone):** Stockroom Inventory (or your own client) built from a required core plus justified extras.
  - **Steps 22–24:** Exam preparation for **PCDV-F Exam 3 (Connector Exam)** / **CCDV-F 1.1** (no new deployments).

---

## 2. Current Project Status (Verified)

- **Git tags present:** `step-00-done`, `step-01-done`, `step-02-done`
- **Latest commit:** `029f8cf` (`step 02 complete ...`)

| Step | Folder | Status | Key Details / Notes |
| --- | --- | --- | --- |
| **Step 00** | `step-00-readiness-check/` | Done | Tool versions & 7 readiness checks recorded in `NOTES.md.txt` (consider renaming to `NOTES.md` if required). |
| **Step 01** | `step-01-hello-world/` | Done | Worker `learn-mcp-step-01` (`greet`, `get_time`) deployed (`https://learn-mcp-step-01.0310muhammadhamza356.workers.dev/mcp`) with screenshots (`claude.png`, `claude_mcp.png`, `chatgpt.png`, `gpt_mcp.png`). |
| **Step 02** | `step-02-tool-design/` | Done (code & deploy verified) | Worker `learn-mcp-step-02` (`list_notes`, `get_note`, `create_note`, `delete_note`) backed by Workers KV (`NOTES`). Live at `https://learn-mcp-step-02.0310muhammadhamza356.workers.dev/mcp`. `npm test` (5/5 Vitest tests) and `npm run typecheck` pass. |
| **Step 03+** | `step-03-resources-and-prompts/` … `step-24-timed-practice/` | Not started | Only `README.md` (and `mock/` / `mock-b/` in step 24) exist so far. |

---

## 3. Architecture & Tech Stack (The Agent Factory Stack)

| Layer | Technology | Rules & Conventions |
| --- | --- | --- |
| **Language & Types** | TypeScript 7 (`strict`, `noEmit`, `moduleResolution: "bundler"`, `isolatedModules`) | `npm run typecheck` runs `wrangler types && tsc`. Do not add Python code. Set `compatibility_date` to the UTC date the step is created (no `nodejs_compat` flag needed from `2026-08-04`). |
| **Schemas & Validation** | **Zod 4** | One `z.object(...)` schema for every tool input, output, and structured result. Never pass bare shapes like `{ name: z.string() }`. |
| **Hosting** | **Cloudflare Workers** | Deployed via `wrangler deploy`. Each step 01–21 deploys as its own Worker (`learn-mcp-step-NN`). |
| **MCP Transport & SDK** | Streamable HTTP at `/mcp`, **`createMcpHandler`** (`agents/mcp/server`) + **`@modelcontextprotocol/server`** (SDK v2) | Create `createMcpHandler` once at module level and construct a fresh `McpServer` per request. Never use the deprecated `McpAgent` class or `@modelcontextprotocol/sdk` (v1). Follow the **2026-07-28** MCP spec. |
| **Notes Store (Steps 02–04)** | **Cloudflare Workers KV** | Binding `NOTES`. Never store state in module-level memory across requests. |
| **Auth (Step 04+)** | **Better Auth** + **Cloudflare D1** | Organization plugin for tenants/roles; `@better-auth/sso` for OIDC/SAML. D1 holds **auth data only** (`learn-mcp-step-NN-auth`). |
| **Business DB (Step 05+)** | **Neon Serverless Postgres** + **Hyperdrive** (Step 06+) | One Neon branch (`step-NN`) per step. Forced Row-Level Security (`org_id` + `app.tenant_id` set per transaction). Hyperdrive query caching **off**. |
| **Semantic Search (Step 08+)** | **pgvector** on Neon + **Workers AI** (`@cf/baai/bge-m3`, 1024 dims) | Same Postgres tables & RLS policies. Must cite sources or abstain below threshold. |
| **Generative UI (Step 09, 19, 21)** | **React** + **`@modelcontextprotocol/ext-apps`** | Bundled into self-contained `ui://` resources. Standard MCP Apps APIs only (no client-only APIs like `window.openai` without fallback). |
| **State & Long Work (Steps 11–15)** | **Durable Objects** (11), **Queues** (12), **Workflows** (13), **Tasks** (14), **Events** (15) | Tenant-scoped (`orgId`, `userId`, `requestId`); re-check user membership/role before consequential background actions. |
| **Testing & Evals** | **Vitest** + `@cloudflare/vitest-plugin` | Runs inside the Workers runtime (`npm test`). Automated Claude API evals from Step 17+. |
| **Billing (Step 20)** | **Stripe** (test mode) | Per-company plans and usage limits. |

---

## 4. Repository Layout & Ground Rules

```text
learn-mcp/
├── AGENTS.md                  # AI coding agent rules & "Copying a step" checklist
├── CLAUDE.md                  # Imports AGENTS.md for Claude project threads
├── README.md                  # Bootcamp overview & roadmap
├── SUBMITTING.md              # Forking, tagging, secrets, and submission rules
├── RANKING.md                 # Public leaderboard
├── .gitignore                 # Ignores node_modules, .wrangler, dist, .dev.vars
├── .claude/skills/            # Vendored Anthropic mcp-server-dev skills (DO NOT EDIT)
├── docs/                      # Student guides (stack, costs/cleanup, AI method, CCDV-F map, etc.)
└── step-00..24-*/             # Self-contained step folders (no cross-step imports, no root workspace)
```

### Mandatory Ground Rules
1. **Self-contained steps:** Never import code across `step-NN-*` folders. Each step has its own `package.json`, `tsconfig.json`, `wrangler.jsonc`, `vitest.config.ts`, and lockfile.
2. **Do not edit upstream bootcamp files:** Never edit root `README.md`, `AGENTS.md`, `SUBMITTING.md`, `.claude/skills/`, or any step's `README.md` (prevents merge conflicts when syncing your fork). Put your notes in `NOTES.md` inside each step folder.
3. **Human-in-the-loop Git workflow:** Review diffs locally, then commit, create tags (`step-NN-done`), and push in **GitHub Desktop**. Never open PRs to `panaversity/learn-mcp` — all work stays in your own fork.
4. **Keep secrets out of Git:** Local secrets go in `.dev.vars` (gitignored); production secrets use `npx wrangler secret put`. Only commit `.dev.vars.example` with placeholders.
5. **Cloudflare & Neon Free Plan limits:** Free plans allow 10 D1 databases (from Step 04) and 10 Neon branches (from Step 05). Once an earlier step is graded, see `docs/costs-and-cleanup.md` before hitting limits.

---

## 5. Complete Roadmap (Steps 00–24 & Milestones)

### Milestone 1: A Remote MCP Server (Steps 01–04)
- **Step 00 (`step-00-readiness-check/`):** Self-check on Git, terminal, TypeScript, HTTP/JSON, SQL, secrets, and AI projects (ungraded).
- **Step 01 (`step-01-hello-world/`):** Minimal remote MCP server (`greet`, `get_time`) on Cloudflare Workers.
- **Step 02 (`step-02-tool-design/`):** Good tool design (`list_notes`, `get_note`, `create_note`, `delete_note`), Zod schemas, `structuredContent`, safety annotations (`readOnlyHint`, `destructiveHint`), recoverable errors, and Workers KV (`NOTES`).
- **Step 03 (`step-03-resources-and-prompts/`):** Expose notes as MCP Resources (`note://{id}` template, `resources/list`, `resources/read`, `listChanged` notification) and add the `summarize_notes` prompt.
- **Step 04 (`step-04-auth/`):** OAuth sign-in with **Better Auth** + **D1**, using the organization plugin for companies (tenants) and roles; notes become per-user/tenant.

### Milestone 2: Multi-Tenant Business Data & Retrieval (Steps 05–08)
- **Step 05 (`step-05-relational-databases/`):** Connect to **Neon Postgres** (dedicated `step-05` branch), design Stockroom's sales schema (1NF → 3NF), and add read-only schema/data tools.
- **Step 06 (`step-06-neon-production/`):** **Hyperdrive** connection pooling, paginated/transactional data tools, and **Row-Level Security (RLS)** on every business table.
- **Step 07 (`step-07-multi-tenancy/`):** Full tenant architecture — one tenant context per request from verified token, shared vs. dedicated Neon DB routing, tenant-scoped helpers, and cross-tenant isolation tests.
- **Step 08 (`step-08-semantic-search-pgvector/`):** Semantic search with **pgvector** + **Workers AI (`bge-m3`)** under RLS, citations or abstention below threshold, and a retrieval eval question set in CI.

### Milestone 3: Screens and Know-How (Steps 09–10)
- **Step 09 (`step-09-generative-ui-mcp-apps/`):** Fixed **React** widgets served via `ui://` resources using `@modelcontextprotocol/ext-apps`.
- **Step 10 (`step-10-skills-over-mcp/`):** **Skills over MCP** (`skill://` resources) — shared playbook + per-company skills served to signed-in tenants.

### Milestone 4: State and Long Work (Steps 11–15)
- **Step 11 (`step-11-durable-objects/`):** Strongly consistent per-user/company state (draft orders, rate limits) with **Cloudflare Durable Objects**.
- **Step 12 (`step-12-queues/`):** Bulk imports and fan-out background work with **Cloudflare Queues** (idempotent consumers + dead-letter queue).
- **Step 13 (`step-13-cloudflare-workflows/`):** Multi-step, retryable durable jobs with **Cloudflare Workflows**.
- **Step 14 (`step-14-tasks/`):** **MCP Tasks** extension backed by the Step 13 Workflow.
- **Step 15 (`step-15-events/`):** **MCP Events** extension (with standard tool fallback where client support is rolling out).

### Milestone 5: Production (Steps 16–18)
- **Step 16 (`step-16-security-hardening/`):** Threat model, token audience checks, least privilege, stateless HMAC-sealed **elicitation** confirmations, prompt-injection defense, secrets, and audit logs.
- **Step 17 (`step-17-testing-and-observability/`):** `ARCHITECTURE.md` boundary checks (`scripts/check-architecture.sh`), Workers Vitest suite, automated Claude API evals (or manual pass), OpenTelemetry logs & traces.
- **Step 18 (`step-18-deploy-and-test/`):** Production release checklist and full cross-client testing on claude.ai, Claude Desktop, and ChatGPT.

### Milestone 6: A Product (Steps 19–21)
- **Step 19 (`step-19-generative-ui-dashboard/`):** Intent-driven **Generative UI** sales dashboard composed from approved React widget parts filled with Neon data.
- **Step 20 (`step-20-billing-and-distribution/`):** **Stripe** plans (test mode), per-company usage limits, and directory listing preparation.
- **Step 21 (`step-21-capstone-mcp-app/`):** **Capstone** — complete, client-ready MCP App (Stockroom Inventory or own client) with required core + at least 2 justified extras + commercial service proposal in `NOTES.md`.

### Milestone 7: Exam Ready (Steps 22–24 — No Deployments)
- **Step 22 (`step-22-know-the-exam/`):** Map CCDV-F/PCDV-F blueprint to your fork, build a TypeScript scorer for practice questions, sit the Connector sample exam once.
- **Step 23 (`step-23-revise-weak-domains/`):** Revision plan, fault drills on throwaway `drill/<objective>` branches diagnosed without AI, Claude Code drills, build one guide gap, pace drill.
- **Step 24 (`step-24-timed-practice/`):** Two consecutive sample exam sittings ≥ 85% (no domain < 75%), two fixed 70-question mocks (`mock/` and `mock-b/`), and booking decision.

---

## 6. How to Start Each New Step (Copying Checklist)

Whenever you start a new step (e.g., **Step 02 → Step 03**), follow `AGENTS.md` → **Copying a step**:

1. **Sync your fork first** (GitHub → *Sync fork*, then GitHub Desktop → *Fetch origin* / *Pull origin*).
2. **Copy only source & config files** from the previous step (`src/`, `test/`, `package.json`, `tsconfig.json`, `vitest.config.ts`, `wrangler.jsonc`, `.dev.vars.example`).
   - **Skip:** `README.md`, `NOTES.md`, `node_modules/`, `.wrangler/`, `dist/`, `.dev.vars`.
3. **Rename the step number everywhere:**
   - `package.json` `"name"` → `learn-mcp-step-NN`
   - `wrangler.jsonc` `"name"` → `learn-mcp-step-NN`
   - `McpServer` name & `/` health endpoint JSON `"name"` in `src/index.ts` → `learn-mcp-step-NN`
   - Queue/Workflow names, `BETTER_AUTH_URL` (from Step 04+)
4. **Provision isolated resources for the new step** (never share with earlier steps):
   - **Steps 03–04:** New KV namespace (`npx wrangler kv namespace create notes --binding NOTES --update-config`, named `learn-mcp-step-NN-notes`).
   - **Step 04+:** New D1 auth database (`learn-mcp-step-NN-auth`) + fresh `.dev.vars` with new `BETTER_AUTH_SECRET`.
   - **Step 05+:** New Neon branch (`step-NN`) branched from the previous step's branch.
   - **Step 06/07+:** New Hyperdrive config (query caching off) pointing to the new branch.
5. **Update `compatibility_date`** in `wrangler.jsonc` to today's **UTC** date.
6. **Install and verify baseline:**
   ```bash
   cd step-NN-<name>
   npm install
   npm run typecheck
   npm test
   ```

---

## 7. Daily Development & Testing Commands

Run all commands from **inside the active step folder** (e.g., `cd step-02-tool-design`):

```bash
npm install                               # Install step dependencies
npm run typecheck                         # Generate Worker types (wrangler types) + tsc
npm test                                  # Run Vitest tests in Cloudflare Workers runtime
npm run dev                               # Start local server at http://localhost:8787/mcp
npx @modelcontextprotocol/inspector         # Test locally via Streamable HTTP (http://localhost:8787/mcp)
npm run deploy                            # Deploy to Cloudflare Workers (*.workers.dev/mcp)
```

### Local Inspection Tip
1. Run `npm run dev` in one terminal.
2. Run `npx @modelcontextprotocol/inspector` in a second terminal.
3. Select **Streamable HTTP**, connect to `http://localhost:8787/mcp`, and verify tools, resources, prompts, schemas, and errors before deploying.

---

## 8. Step Completion & Submission Checklist

Before tagging a step as `step-NN-done`:

- [ ] All code for the step lives inside `step-NN-<name>/` and builds/passes `npm run typecheck` and `npm test`.
- [ ] No secrets committed (only `.dev.vars.example` with placeholders).
- [ ] Deployed to your Cloudflare account; live `/mcp` URL works.
- [ ] Tested in **claude.ai** / **Claude Desktop** and **ChatGPT** (custom MCP server).
- [ ] Screenshots saved inside the step folder as `claude.png` and `chatgpt.png` (private info cropped out).
- [ ] `NOTES.md` starts with the live `/mcp` URL, answers the **Practice questions** (on your own first), and ends with the 3-line **Reflection**.
- [ ] Milestone steps (after Steps 04, 08, 10, 15, 18, 21) include a short **project defence** link in `NOTES.md` (see `SUBMITTING.md#10-defend-your-project`).
- [ ] Committed in GitHub Desktop, tagged `step-NN-done` (tags are final; use `step-NN-done-v2` if you later fix something), and pushed (`Push origin`).
- [ ] Submitted/updated once via the bootcamp Google Form (`SUBMITTING.md#8-submit-your-work`).
