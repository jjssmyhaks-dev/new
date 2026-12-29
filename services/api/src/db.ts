import { createRequire } from 'node:module';
import type { DatabaseSync as DatabaseSyncType } from 'node:sqlite';
const require = createRequire(import.meta.url);
const { DatabaseSync } = require('node:sqlite') as typeof import('node:sqlite');
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';

export const ODISHA_LOCATIONS = [
  {
    district: 'khordha',
    label: 'Khordha',
    places: ['Bhubaneswar', 'Jatni', 'Khordha Town', 'Balianta', 'Tangi'],
  },
  {
    district: 'puri',
    label: 'Puri',
    places: ['Puri Town', 'Konark', 'Pipili', 'Nimapada', 'Satyabadi'],
  },
  {
    district: 'cuttack',
    label: 'Cuttack',
    places: ['Cuttack CDA', 'Choudwar', 'Athagarh', 'Banki', 'Salipur'],
  },
  {
    district: 'ganjam',
    label: 'Ganjam',
    places: ['Berhampur', 'Chhatrapur', 'Gopalpur', 'Aska', 'Bhanjanagar'],
  },
  {
    district: 'jagatsinghpur',
    label: 'Jagatsinghpur',
    places: ['Paradeep', 'Jagatsinghpur Town', 'Tirtol', 'Kujang', 'Balikuda'],
  },
] as const;

export const PLANS = [
  {
    code: 'free',
    name: 'Free',
    price_paise: 0,
    monthly_project_limit: 1,
    has_3d: false,
    has_structure: false,
    chat_edits_limit: 3,
    description: '1 project, 2D plan and BOQ estimate only',
  },
  {
    code: 'starter',
    name: 'Starter',
    price_paise: 599900,
    monthly_project_limit: 15,
    has_3d: true,
    has_structure: true,
    chat_edits_limit: 100,
    description: 'Up to 15 projects/month, with 3D & preliminary column grid',
  },
  {
    code: 'growth',
    name: 'Growth',
    price_paise: 1599900,
    monthly_project_limit: 50,
    has_3d: true,
    has_structure: true,
    chat_edits_limit: 500,
    description: 'Up to 50 projects/month, with 3D & priority engineer reviews',
  },
  {
    code: 'scale',
    name: 'Scale',
    price_paise: 5999900,
    monthly_project_limit: 200,
    has_3d: true,
    has_structure: true,
    chat_edits_limit: 2000,
    description: 'Up to 200 projects/month, with 3D & bulk exports',
  },
  {
    code: 'enterprise',
    name: 'Enterprise',
    price_paise: 0,
    monthly_project_limit: 9999,
    has_3d: true,
    has_structure: true,
    chat_edits_limit: 10000,
    description: 'Above 200 projects/month, custom SLA & district rate feeds',
  },
] as const;

export interface RateItem {
  code: string;
  name: string;
  unit: string;
  category: 'material' | 'labour';
  rate_paise: number;
  material_share: number;
}

const BASE_RATE_ITEMS: RateItem[] = [
  { code: 'excavation_cum', name: 'Earthwork Excavation in Foundation', unit: 'cum', category: 'labour', rate_paise: 32000, material_share: 0.05 },
  { code: 'pcc_cum', name: 'PCC 1:4:8 Bed Concrete', unit: 'cum', category: 'material', rate_paise: 485000, material_share: 0.78 },
  { code: 'rcc_cum', name: 'RCC M25 (Columns, Beams, Slabs)', unit: 'cum', category: 'material', rate_paise: 760000, material_share: 0.74 },
  { code: 'steel_kg', name: 'Fe500D TMT Reinforcement Steel', unit: 'kg', category: 'material', rate_paise: 7400, material_share: 0.82 },
  { code: 'brickwork_ext_cum', name: '230mm Fly-Ash / Brick Masonry', unit: 'cum', category: 'material', rate_paise: 540000, material_share: 0.70 },
  { code: 'brickwork_int_cum', name: '115mm Internal Partition Masonry', unit: 'cum', category: 'material', rate_paise: 560000, material_share: 0.68 },
  { code: 'plaster_sqm', name: '12mm/15mm Cement Plaster (Int & Ext)', unit: 'sqm', category: 'labour', rate_paise: 34000, material_share: 0.45 },
  { code: 'flooring_sqm', name: 'Vitrified Tile Flooring & Skirting', unit: 'sqm', category: 'material', rate_paise: 125000, material_share: 0.72 },
  { code: 'painting_sqm', name: 'Putty + Primer + 2 Coats Emulsion', unit: 'sqm', category: 'material', rate_paise: 24000, material_share: 0.58 },
  { code: 'waterproofing_sqm', name: 'Terrace & Wet Area Waterproofing', unit: 'sqm', category: 'material', rate_paise: 48000, material_share: 0.65 },
  { code: 'doors_nos', name: 'Flush / Teak Frame Door Set', unit: 'nos', category: 'material', rate_paise: 1450000, material_share: 0.78 },
  { code: 'windows_nos', name: 'UPVC / Aluminium Glazed Window', unit: 'nos', category: 'material', rate_paise: 980000, material_share: 0.80 },
  { code: 'plumbing_points', name: 'CPVC / SWR Sanitary & Water Point', unit: 'pt', category: 'material', rate_paise: 520000, material_share: 0.65 },
];

const DISTRICT_MULTIPLIERS: Record<string, { mult: number; source: string }> = {
  khordha: { mult: 1.04, source: 'Odisha PWD Schedule & Bhubaneswar Market Survey' },
  puri: { mult: 1.06, source: 'Puri Coastal Material & Labour Index' },
  cuttack: { mult: 1.00, source: 'Cuttack District PWD & Contractor Survey' },
  ganjam: { mult: 0.96, source: 'Berhampur / Ganjam PWD Schedule' },
  jagatsinghpur: { mult: 1.02, source: 'Paradeep / Jagatsinghpur Regional Rates' },
};

const DISTRICT_RULES: Record<string, { authority_type: string; source: string; is_fallback: boolean; rules: Record<string, unknown> }> = {
  khordha: {
    authority_type: 'BDA (Bhubaneswar Development Authority)',
    source: 'BDA Planning & Building Standards Regulations',
    is_fallback: false,
    rules: { front_setback_mm: 3000, rear_setback_mm: 1500, side_setback_mm: 1200, max_far: 1.75, max_coverage: 0.65 },
  },
  puri: {
    authority_type: 'PKDA (Puri-Konark Development Authority)',
    source: 'PKDA Building Regulations & Coastal Zone Guidelines',
    is_fallback: false,
    rules: { front_setback_mm: 3000, rear_setback_mm: 1800, side_setback_mm: 1500, max_far: 1.50, max_coverage: 0.60 },
  },
  cuttack: {
    authority_type: 'CDA (Cuttack Development Authority)',
    source: 'CDA Planning & Building Standards',
    is_fallback: false,
    rules: { front_setback_mm: 2500, rear_setback_mm: 1500, side_setback_mm: 1200, max_far: 1.75, max_coverage: 0.65 },
  },
  ganjam: {
    authority_type: 'BeDA (Berhampur Development Authority)',
    source: 'BeDA Residential Building Bylaws',
    is_fallback: false,
    rules: { front_setback_mm: 2500, rear_setback_mm: 1500, side_setback_mm: 1200, max_far: 1.75, max_coverage: 0.65 },
  },
  jagatsinghpur: {
    authority_type: 'Odisha Panchayat / ULB Fallback',
    source: 'Odisha Model Rural & Semi-Urban Building Guidelines (Fallback)',
    is_fallback: true,
    rules: { front_setback_mm: 2000, rear_setback_mm: 1500, side_setback_mm: 1000, max_far: 1.50, max_coverage: 0.65 },
  },
};

export function createDatabase(dbPath?: string): DatabaseSync {
  const resolved = dbPath || process.env.DB_PATH || path.resolve(process.cwd(), 'odisha_build.db');
  if (resolved !== ':memory:') {
    fs.mkdirSync(path.dirname(resolved), { recursive: true });
  }
  const db = new DatabaseSync(resolved);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');

  db.exec(`
    CREATE TABLE IF NOT EXISTS accounts (
      id TEXT PRIMARY KEY,
      business_name TEXT NOT NULL,
      role TEXT NOT NULL,
      phone TEXT NOT NULL,
      district TEXT NOT NULL,
      gstin TEXT,
      logo_url TEXT,
      verified INTEGER NOT NULL DEFAULT 0,
      suspended INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      account_id TEXT NOT NULL REFERENCES accounts(id),
      auth_uid TEXT UNIQUE NOT NULL,
      full_name TEXT NOT NULL,
      phone TEXT NOT NULL,
      email TEXT,
      is_admin INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS subscriptions (
      id TEXT PRIMARY KEY,
      account_id TEXT NOT NULL REFERENCES accounts(id),
      plan_code TEXT NOT NULL,
      status TEXT NOT NULL,
      current_period_start TEXT NOT NULL,
      current_period_end TEXT NOT NULL,
      cancel_at_period_end INTEGER NOT NULL DEFAULT 0,
      gateway_subscription_id TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS invoices (
      id TEXT PRIMARY KEY,
      account_id TEXT NOT NULL REFERENCES accounts(id),
      plan_code TEXT NOT NULL,
      amount_paise INTEGER NOT NULL,
      gst_paise INTEGER NOT NULL,
      total_paise INTEGER NOT NULL,
      status TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS projects (
      id TEXT PRIMARY KEY,
      account_id TEXT NOT NULL REFERENCES accounts(id),
      name TEXT NOT NULL,
      building_type TEXT NOT NULL,
      district TEXT NOT NULL,
      place TEXT NOT NULL,
      plot_json TEXT NOT NULL,
      floors_json TEXT NOT NULL,
      rooms_json TEXT NOT NULL,
      vastu_mode TEXT NOT NULL,
      finish_level TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'draft',
      archived INTEGER NOT NULL DEFAULT 0,
      layouts_json TEXT,
      selected_layout_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS jobs (
      id TEXT PRIMARY KEY,
      account_id TEXT NOT NULL REFERENCES accounts(id),
      project_id TEXT NOT NULL REFERENCES projects(id),
      kind TEXT NOT NULL,
      status TEXT NOT NULL,
      stage TEXT NOT NULL,
      error_json TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS model_versions (
      id TEXT PRIMARY KEY,
      account_id TEXT NOT NULL REFERENCES accounts(id),
      project_id TEXT NOT NULL REFERENCES projects(id),
      version INTEGER NOT NULL,
      schema_version TEXT NOT NULL DEFAULT '1.0.0',
      building_model_json TEXT NOT NULL,
      vastu_report_json TEXT NOT NULL,
      structure_draft_json TEXT NOT NULL,
      change_summary TEXT,
      created_at TEXT NOT NULL,
      UNIQUE (project_id, version)
    );

    CREATE TABLE IF NOT EXISTS rate_tables (
      id TEXT PRIMARY KEY,
      district TEXT NOT NULL,
      effective_date TEXT NOT NULL,
      source TEXT NOT NULL,
      status TEXT NOT NULL,
      items_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      published_at TEXT
    );

    CREATE TABLE IF NOT EXISTS rule_sets (
      id TEXT PRIMARY KEY,
      district TEXT NOT NULL,
      authority_type TEXT NOT NULL,
      source TEXT NOT NULL,
      is_fallback INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL,
      rules_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      published_at TEXT
    );

    CREATE TABLE IF NOT EXISTS estimates (
      id TEXT PRIMARY KEY,
      account_id TEXT NOT NULL REFERENCES accounts(id),
      project_id TEXT NOT NULL REFERENCES projects(id),
      model_version INTEGER NOT NULL,
      rate_table_id TEXT NOT NULL REFERENCES rate_tables(id),
      finish_level TEXT NOT NULL,
      margin_bps INTEGER NOT NULL DEFAULT 1000,
      contingency_bps INTEGER NOT NULL DEFAULT 500,
      gst_bps INTEGER NOT NULL DEFAULT 1800,
      overrides_json TEXT NOT NULL DEFAULT '{}',
      boq_lines_json TEXT NOT NULL,
      totals_paise_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS chat_proposals (
      id TEXT PRIMARY KEY,
      account_id TEXT NOT NULL REFERENCES accounts(id),
      project_id TEXT NOT NULL REFERENCES projects(id),
      prompt TEXT NOT NULL,
      summary TEXT NOT NULL,
      edits_json TEXT NOT NULL,
      applied INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS exports (
      id TEXT PRIMARY KEY,
      account_id TEXT NOT NULL REFERENCES accounts(id),
      project_id TEXT NOT NULL REFERENCES projects(id),
      kind TEXT NOT NULL,
      status TEXT NOT NULL,
      file_path TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS shares (
      id TEXT PRIMARY KEY,
      account_id TEXT NOT NULL REFERENCES accounts(id),
      project_id TEXT NOT NULL REFERENCES projects(id),
      token TEXT UNIQUE NOT NULL,
      expires_at TEXT NOT NULL,
      revoked INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS reviews (
      id TEXT PRIMARY KEY,
      account_id TEXT NOT NULL REFERENCES accounts(id),
      project_id TEXT NOT NULL REFERENCES projects(id),
      status TEXT NOT NULL,
      engineer_notes TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS usage_events (
      id TEXT PRIMARY KEY,
      account_id TEXT NOT NULL REFERENCES accounts(id),
      project_id TEXT,
      event_type TEXT NOT NULL,
      model_name TEXT,
      input_tokens INTEGER NOT NULL DEFAULT 0,
      output_tokens INTEGER NOT NULL DEFAULT 0,
      cost_paise INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS idempotency_keys (
      key TEXT PRIMARY KEY,
      account_id TEXT NOT NULL,
      response_status INTEGER NOT NULL,
      response_body TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
  `);

  seedInitialData(db);
  return db;
}

function seedInitialData(db: DatabaseSync) {
  const now = new Date().toISOString();
  const rateCount = (db.prepare('SELECT COUNT(*) as c FROM rate_tables').get() as { c: number }).c;
  if (rateCount === 0) {
    const insertRate = db.prepare(
      'INSERT INTO rate_tables (id, district, effective_date, source, status, items_json, created_at, published_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    );
    for (const [district, cfg] of Object.entries(DISTRICT_MULTIPLIERS)) {
      const items = BASE_RATE_ITEMS.map((item) => ({
        ...item,
        rate_paise: Math.round(item.rate_paise * cfg.mult),
      }));
      insertRate.run(
        `rt_${district}_v1`,
        district,
        '2026-12-01',
        cfg.source,
        'published',
        JSON.stringify(items),
        now,
        now
      );
    }
  }

  const ruleCount = (db.prepare('SELECT COUNT(*) as c FROM rule_sets').get() as { c: number }).c;
  if (ruleCount === 0) {
    const insertRule = db.prepare(
      'INSERT INTO rule_sets (id, district, authority_type, source, is_fallback, status, rules_json, created_at, published_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
    );
    for (const [district, cfg] of Object.entries(DISTRICT_RULES)) {
      insertRule.run(
        `rs_${district}_v1`,
        district,
        cfg.authority_type,
        cfg.source,
        cfg.is_fallback ? 1 : 0,
        'published',
        JSON.stringify(cfg.rules),
        now,
        now
      );
    }
  }

  const accCount = (db.prepare('SELECT COUNT(*) as c FROM accounts').get() as { c: number }).c;
  if (accCount === 0) {
    // Seed a demo builder account + admin account
    db.prepare(
      'INSERT INTO accounts (id, business_name, role, phone, district, gstin, verified, suspended, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
    ).run('acc_demo', 'Kalinga Builders & Associates', 'builder', '+919437012345', 'khordha', '21AABCK1234F1Z5', 1, 0, now);

    db.prepare(
      'INSERT INTO users (id, account_id, auth_uid, full_name, phone, email, is_admin, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    ).run('usr_demo', 'acc_demo', 'demo-token', 'Satyajit Mohanty', '+919437012345', 'satyajit@kalingabuilders.in', 1, now);

    const periodEnd = new Date(Date.now() + 30 * 86400 * 1000).toISOString();
    db.prepare(
      'INSERT INTO subscriptions (id, account_id, plan_code, status, current_period_start, current_period_end, cancel_at_period_end, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    ).run('sub_demo', 'acc_demo', 'free', 'active', now, periodEnd, 0, now);
  }
}

export function uid(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
}
