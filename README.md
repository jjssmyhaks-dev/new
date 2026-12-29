# KalingaPlan — AI Home Planning & Estimation Platform (Odisha MVP)

End-to-end B2B home planning, Vastu scoring, preliminary column grid, 3D orbit view, and dated district BOQ estimation platform for contractors, builders, developers, engineers, and architects across **Puri, Khordha, Cuttack, Ganjam, and Jagatsinghpur** districts in Odisha.

## Architecture

- **`apps/web`** — Next.js 15 App Router frontend with Vanilla CSS architectural design system, interactive 2D SVG floor plan & wall editor, Three.js 3D orbit viewer, BOQ & estimate workspace, billing, admin console, and public read-only client share pages.
- **`services/api`** — Node.js + Express REST API under `/api/v1` with SQLite (`node:sqlite`), account-scoped access control, model-agnostic AI wrapper (`usage_events` token/cost tracking), deterministic paise-based BOQ engine, PDFKit & ExcelJS exporters, and generated `openapi.json`.
- **`services/geometry`** — Python 3.12 FastAPI geometry & takeoff service (`/internal/layouts/solve`, `/internal/layouts/score`, `/internal/structure/draft`, `/internal/model/validate`, `/internal/takeoff`).
- **`db/migrations/001_postgres_rls.sql`** — Production PostgreSQL + Row Level Security (RLS) schema.

## Running Locally

```bash
# 1. Start Python Geometry Service (port 8000)
npm run dev:geometry

# 2. Start Backend REST API (port 4000)
npm run dev:api

# 3. Start Next.js Web App (port 3000)
npm run dev:web
```

## Tests & OpenAPI

```bash
npm run test:geometry
npm run test:api
npm run openapi
```