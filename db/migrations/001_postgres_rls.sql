-- Production PostgreSQL + Row Level Security (RLS) schema for Odisha Home Planning & Estimation Platform
-- Core tables: accounts, users, projects, model_versions, rate_tables, rule_sets, estimates, exports, subscriptions, usage_events

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

CREATE TABLE accounts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('contractor', 'builder', 'developer', 'engineer', 'architect')),
  phone TEXT NOT NULL,
  district TEXT NOT NULL CHECK (district IN ('puri', 'khordha', 'cuttack', 'ganjam', 'jagatsinghpur')),
  gstin TEXT,
  logo_url TEXT,
  verified BOOLEAN NOT NULL DEFAULT FALSE,
  suspended BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  auth_uid TEXT UNIQUE NOT NULL,
  full_name TEXT NOT NULL,
  phone TEXT NOT NULL,
  email TEXT,
  is_admin BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE projects (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  building_type TEXT NOT NULL CHECK (building_type IN ('house', 'duplex', 'flat')),
  district TEXT NOT NULL,
  place TEXT NOT NULL,
  plot_polygon_mm JSONB NOT NULL,
  road_side TEXT NOT NULL CHECK (road_side IN ('north', 'south', 'east', 'west')),
  floors_count INTEGER NOT NULL CHECK (floors_count BETWEEN 1 AND 3),
  stilt BOOLEAN NOT NULL DEFAULT FALSE,
  rooms_spec JSONB NOT NULL,
  vastu_mode TEXT NOT NULL DEFAULT 'strict' CHECK (vastu_mode IN ('strict', 'moderate', 'off')),
  finish_level TEXT NOT NULL DEFAULT 'standard' CHECK (finish_level IN ('economy', 'standard', 'premium')),
  status TEXT NOT NULL DEFAULT 'draft',
  archived BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE model_versions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  schema_version TEXT NOT NULL DEFAULT '1.0.0',
  building_model JSONB NOT NULL,
  vastu_report JSONB NOT NULL,
  structure_draft JSONB NOT NULL,
  change_summary TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (project_id, version)
);

CREATE TABLE rate_tables (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  district TEXT NOT NULL,
  effective_date DATE NOT NULL,
  source TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published')),
  items JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  published_at TIMESTAMPTZ
);

CREATE TABLE rule_sets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  district TEXT NOT NULL,
  authority_type TEXT NOT NULL,
  source TEXT NOT NULL,
  is_fallback BOOLEAN NOT NULL DEFAULT FALSE,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published')),
  rules JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  published_at TIMESTAMPTZ
);

CREATE TABLE estimates (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  model_version INTEGER NOT NULL,
  rate_table_id UUID NOT NULL REFERENCES rate_tables(id),
  finish_level TEXT NOT NULL,
  margin_bps INTEGER NOT NULL DEFAULT 1000,
  contingency_bps INTEGER NOT NULL DEFAULT 500,
  gst_bps INTEGER NOT NULL DEFAULT 1800,
  overrides JSONB NOT NULL DEFAULT '{}',
  boq_lines JSONB NOT NULL,
  totals_paise JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE exports (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('plan_pdf', 'report_pdf', 'boq_xlsx')),
  status TEXT NOT NULL DEFAULT 'ready',
  file_path TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE subscriptions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  plan_code TEXT NOT NULL CHECK (plan_code IN ('free', 'starter', 'growth', 'scale', 'enterprise')),
  status TEXT NOT NULL DEFAULT 'active',
  current_period_start TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  current_period_end TIMESTAMPTZ NOT NULL,
  cancel_at_period_end BOOLEAN NOT NULL DEFAULT FALSE,
  gateway_subscription_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE usage_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  project_id UUID REFERENCES projects(id) ON DELETE SET NULL,
  event_type TEXT NOT NULL,
  model_name TEXT,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  cost_paise INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Enable Row Level Security (RLS) on all account-scoped tables
ALTER TABLE projects ENABLE ROW LEVEL SECURITY;
ALTER TABLE model_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE estimates ENABLE ROW LEVEL SECURITY;
ALTER TABLE exports ENABLE ROW LEVEL SECURITY;
ALTER TABLE subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE usage_events ENABLE ROW LEVEL SECURITY;

CREATE POLICY account_isolation_projects ON projects
  USING (account_id = current_setting('app.current_account_id', true)::uuid);
CREATE POLICY account_isolation_model_versions ON model_versions
  USING (account_id = current_setting('app.current_account_id', true)::uuid);
CREATE POLICY account_isolation_estimates ON estimates
  USING (account_id = current_setting('app.current_account_id', true)::uuid);
CREATE POLICY account_isolation_exports ON exports
  USING (account_id = current_setting('app.current_account_id', true)::uuid);
CREATE POLICY account_isolation_subscriptions ON subscriptions
  USING (account_id = current_setting('app.current_account_id', true)::uuid);
CREATE POLICY account_isolation_usage_events ON usage_events
  USING (account_id = current_setting('app.current_account_id', true)::uuid);
