# AI Data Analyst Agent

![Node >=18](https://img.shields.io/badge/node-%3E%3D18-brightgreen) ![Tests: node:test](https://img.shields.io/badge/tests-node%3Atest-blue) ![License: MIT](https://img.shields.io/badge/license-MIT-lightgrey)

**Live demo:** _placeholder — add the Render URL after deploying_
**Screenshot:** _placeholder — add `docs/screenshot.png` after deploying_

## Features

- Upload or paste CSV/TSV (max 5 MB / 10,000 rows / 50 columns, validated)
- Dataset profile: column types (number/date/text), distinct counts, nulls, ranges
- Suggested questions generated from your columns
- Plain-English question → generated SQL + pandas Python + chart (bar/line/pie, auto or chosen) + explained answer
- Trend questions ("How does revenue trend by month?") return chronological line charts with % change
- Visible agent trace (orchestrator → query/code → chart → interpret)
- Download the SQL, Python, or result CSV
- Runs with **no API key** (rule-based planner); optional LLM planner with automatic fallback

Upload a CSV (or paste CSV/TSV), ask a question in plain English, and get back
the generated **SQL**, the equivalent **pandas Python**, a **chart**, and an
explained answer — with a visible agent trace showing each step.

**Honesty rule:** chart numbers are always computed server-side from the actual
rows. An LLM, when configured, only helps *plan* which aggregation to run; it
never invents the numbers. With no API key, a rule-based planner handles
questions like "Which region brings in the most revenue?" or
"What is the average units by category?".

## How the agent works

```mermaid
flowchart TD
    A[User question<br/>Plain-language data ask] --> B[Agent orchestrator<br/>Plans analysis steps]
    B --> C[Query database<br/>SQL against source data]
    B --> D[Run code<br/>Stats, transforms, models]
    B --> E[Generate chart<br/>Plots and tables]
    C --> F[Interpret results<br/>Finds patterns, checks numbers]
    D --> F
    E --> F
    F --> G[Answer + visualization]
    B -. may re-analyze .-> B
```

## Stack

- **Node.js + Express** API (`server.js`), zero-build vanilla JS frontend (`public/`)
- Analysis engine in `lib/analyzer.js`: CSV parsing, column type inference,
  aggregation (sum / avg / count / max / min), SQL + pandas code generation
- Optional LLM planner via any OpenAI-compatible API (env vars below)
- Tests with the built-in Node test runner (`node --test`)
- Deploys on Render's free plan via `render.yaml`

## Run it

```bash
npm install
npm start          # http://localhost:3000
npm test
```

Try it: load the sample sales data, then ask
*"Which region brings in the most revenue?"*

## API

```bash
# Profile a CSV
curl -X POST localhost:3000/api/profile -H 'Content-Type: application/json' \
  -d '{"csv":"region,revenue\nNorth,100\nSouth,50"}'

# Ask a question
curl -X POST localhost:3000/api/ask -H 'Content-Type: application/json' \
  -d '{"csv":"region,revenue\nNorth,100\nSouth,50","question":"Which region brings in the most revenue?"}'
```

Response: `{ question, plan, columns, suggestions, sql, python, resultCsv, chartType, chartData, insight, trace }`

`GET /api/health` · `GET /api/sample` · `POST /api/profile` · `POST /api/ask` (optional `chartType: bar|line|pie`)

## Optional LLM planner

| Env var | Purpose |
|---|---|
| `LLM_API_KEY` | Enables LLM planning (any OpenAI-compatible API) |
| `LLM_MODEL` | Model name (default `gpt-4o-mini`) |
| `LLM_BASE_URL` | API base URL (default `https://api.openai.com/v1`) |

If the LLM call fails or returns an unknown column, the agent falls back to
the rule-based planner and says so in the trace.

## Project layout

```
server.js            Express API + static frontend
lib/analyzer.js      CSV parsing, planning, aggregation, SQL/pandas generation
public/index.html    Upload/paste UI, chart, agent trace
data/sample-sales.csv  Labeled sample dataset (120 rows)
test/                node:test suite
render.yaml          Render free-plan blueprint
```

## Roadmap

- [ ] Live database connection (read-only, credentials never stored)
- [ ] Multi-column filters ("revenue by region where channel is Online")
- [ ] Saved analyses / shareable report links
- [ ] Screenshot + live demo link in this README

## Limitations (honest)

- No live database connection — upload/paste only, so no DB credentials are held.
- The rule-based planner covers single group-by aggregations (sum/avg/count/max/min);
  the LLM planner widens phrasing coverage but the aggregation itself stays the same engine.
- No joins, filters, or multi-step analysis yet — see Roadmap.
- Sample data is labeled sample data, not real business figures.

BUILT WITH LOVE AND CAFFEINE BY BB24
