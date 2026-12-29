import express, { Request, Response, NextFunction } from 'express';
import cors from 'cors';
import path from 'node:path';
import fs from 'node:fs';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { createDatabase, ODISHA_LOCATIONS, PLANS, RateItem, uid } from './db.js';
import { invokeModel } from './ai-wrapper.js';
import { computeEstimateFromTakeoff, FinishLevel } from './estimation.js';
import {
  computeTakeoff,
  draftStructure,
  GeometryError,
  scoreLayout,
  solveLayouts,
  validateModel,
} from './geometry-client.js';
import { exportBoqXlsx, exportPlanPdf, exportReportPdf } from './exporters.js';

interface AuthContext {
  userId: string;
  accountId: string;
  isAdmin: boolean;
}

declare global {
  namespace Express {
    interface Request {
      auth?: AuthContext;
    }
  }
}

function sendError(res: Response, status: number, code: string, message: string, details: unknown = null) {
  return res.status(status).json({ code, message, details });
}

export function createApp(dbInstance?: DatabaseSync) {
  const db = dbInstance || createDatabase();
  const app = express();
  app.use(cors());
  app.use(express.json({ limit: '5mb' }));

  const exportsDir = path.resolve(process.cwd(), 'exports');
  fs.mkdirSync(exportsDir, { recursive: true });

  // --- Auth Middleware (Supabase-compatible Bearer / x-auth-uid) ---
  function requireAuth(req: Request, res: Response, next: NextFunction) {
    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ')
      ? authHeader.slice(7).trim()
      : (req.headers['x-auth-uid'] as string | undefined)?.trim();

    if (!token) {
      return sendError(res, 401, 'unauthorized', 'Missing Bearer token');
    }

    const user = db
      .prepare('SELECT id, account_id, is_admin FROM users WHERE auth_uid = ?')
      .get(token) as { id: string; account_id: string; is_admin: number } | undefined;

    if (!user) {
      // Allow creating an account if calling POST /api/v1/accounts with a new token
      if (req.method === 'POST' && req.path === '/accounts') {
        req.auth = { userId: '', accountId: '', isAdmin: false };
        return next();
      }
      return sendError(res, 401, 'unauthorized', 'Invalid auth token');
    }

    const acc = db
      .prepare('SELECT suspended FROM accounts WHERE id = ?')
      .get(user.account_id) as { suspended: number } | undefined;
    if (acc?.suspended) {
      return sendError(res, 403, 'account_suspended', 'Account is suspended');
    }

    req.auth = {
      userId: user.id,
      accountId: user.account_id,
      isAdmin: user.is_admin === 1,
    };
    next();
  }

  function requireAdmin(req: Request, res: Response, next: NextFunction) {
    if (!req.auth?.isAdmin) {
      return sendError(res, 403, 'forbidden', 'Admin role required');
    }
    next();
  }

  function getActiveSubscription(accountId: string) {
    const sub = db
      .prepare(
        `SELECT * FROM subscriptions WHERE account_id = ? AND status = 'active' ORDER BY created_at DESC LIMIT 1`
      )
      .get(accountId) as Record<string, unknown> | undefined;
    const planCode = (sub?.plan_code as string) || 'free';
    const plan = PLANS.find((p) => p.code === planCode) || PLANS[0];
    return { sub, plan };
  }

  function getPublishedRateTable(district: string) {
    return db
      .prepare(
        `SELECT * FROM rate_tables WHERE district = ? AND status = 'published' ORDER BY published_at DESC LIMIT 1`
      )
      .get(district) as
      | { id: string; district: string; effective_date: string; source: string; items_json: string }
      | undefined;
  }

  function getPublishedRuleSet(district: string) {
    return db
      .prepare(
        `SELECT * FROM rule_sets WHERE district = ? AND status = 'published' ORDER BY published_at DESC LIMIT 1`
      )
      .get(district) as
      | {
          id: string;
          district: string;
          authority_type: string;
          source: string;
          is_fallback: number;
          rules_json: string;
        }
      | undefined;
  }

  async function recalculateAndSaveEstimate(params: {
    accountId: string;
    projectId: string;
    district: string;
    modelVersion: number;
    buildingModel: Record<string, unknown>;
    structureDraft: Record<string, unknown>;
    finishLevel: FinishLevel;
    marginBps?: number;
    contingencyBps?: number;
    overrides?: Record<string, number>;
  }) {
    const rateRow = getPublishedRateTable(params.district);
    if (!rateRow) {
      throw new GeometryError(409, 'rates_unavailable', `No published rate table for district ${params.district}`);
    }

    const takeoff = await computeTakeoff({
      model: params.buildingModel,
      structure: params.structureDraft,
    });

    const prevEst = db
      .prepare(
        `SELECT margin_bps, contingency_bps, overrides_json FROM estimates WHERE project_id = ? AND account_id = ? ORDER BY created_at DESC LIMIT 1`
      )
      .get(params.projectId, params.accountId) as
      | { margin_bps: number; contingency_bps: number; overrides_json: string }
      | undefined;

    const marginBps = params.marginBps ?? prevEst?.margin_bps ?? 1000;
    const contingencyBps = params.contingencyBps ?? prevEst?.contingency_bps ?? 500;
    const overrides = params.overrides ?? (prevEst ? JSON.parse(prevEst.overrides_json) : {});

    const { boq_lines, totals_paise } = computeEstimateFromTakeoff({
      takeoff,
      rateTable: {
        id: rateRow.id,
        effective_date: rateRow.effective_date,
        source: rateRow.source,
        items: JSON.parse(rateRow.items_json) as RateItem[],
      },
      finishLevel: params.finishLevel,
      marginBps,
      contingencyBps,
      gstBps: 1800,
      overrides,
    });

    const estId = uid('est');
    db.prepare(
      `INSERT INTO estimates (id, account_id, project_id, model_version, rate_table_id, finish_level, margin_bps, contingency_bps, gst_bps, overrides_json, boq_lines_json, totals_paise_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      estId,
      params.accountId,
      params.projectId,
      params.modelVersion,
      rateRow.id,
      params.finishLevel,
      marginBps,
      contingencyBps,
      1800,
      JSON.stringify(overrides),
      JSON.stringify(boq_lines),
      JSON.stringify(totals_paise),
      new Date().toISOString()
    );

    return { estId, boq_lines, totals_paise };
  }

  // --- Health & Locations (Public) ---
  app.get('/api/v1/health', (_req, res) => res.json({ status: 'ok' }));
  app.get('/api/v1/locations', (_req, res) => res.json({ locations: ODISHA_LOCATIONS }));
  app.get('/api/v1/plans', (_req, res) => res.json({ plans: PLANS }));

  // --- Public Share View (No Login) ---
  app.get('/api/v1/public/shares/:token', (req, res) => {
    const share = db
      .prepare('SELECT * FROM shares WHERE token = ? AND revoked = 0')
      .get(req.params.token) as
      | { project_id: string; account_id: string; expires_at: string }
      | undefined;

    if (!share || new Date(share.expires_at).getTime() < Date.now()) {
      return sendError(res, 404, 'not_found', 'Share link invalid or expired');
    }

    const project = db
      .prepare('SELECT id, name, building_type, district, place, plot_json, floors_json, vastu_mode, finish_level FROM projects WHERE id = ?')
      .get(share.project_id) as Record<string, unknown> | undefined;

    const mv = db
      .prepare(
        'SELECT version, building_model_json, vastu_report_json FROM model_versions WHERE project_id = ? ORDER BY version DESC LIMIT 1'
      )
      .get(share.project_id) as
      | { version: number; building_model_json: string; vastu_report_json: string }
      | undefined;

    const est = db
      .prepare('SELECT totals_paise_json, boq_lines_json FROM estimates WHERE project_id = ? ORDER BY created_at DESC LIMIT 1')
      .get(share.project_id) as { totals_paise_json: string; boq_lines_json: string } | undefined;

    return res.json({
      read_only: true,
      draft_notice: 'DRAFT — Preliminary plan & estimate. Requires licensed structural engineer sign-off.',
      project: project
        ? {
            ...project,
            plot: JSON.parse(project.plot_json as string),
            floors: JSON.parse(project.floors_json as string),
          }
        : null,
      version: mv?.version ?? null,
      model: mv ? JSON.parse(mv.building_model_json) : null,
      vastu: mv ? JSON.parse(mv.vastu_report_json) : null,
      estimate: est ? JSON.parse(est.totals_paise_json) : null,
      boq: est ? JSON.parse(est.boq_lines_json) : [],
    });
  });

  // --- Payment Webhook ---
  app.post('/api/v1/webhooks/payments', (req, res) => {
    const schema = z.object({
      event: z.string(),
      account_id: z.string(),
      plan_code: z.enum(['free', 'starter', 'growth', 'scale', 'enterprise']),
      gateway_subscription_id: z.string().optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return sendError(res, 422, 'validation_failed', 'Invalid webhook payload', parsed.error.flatten());
    }
    const now = new Date();
    const end = new Date(now.getTime() + 30 * 86400 * 1000);
    db.prepare(`UPDATE subscriptions SET status = 'superseded' WHERE account_id = ? AND status = 'active'`).run(
      parsed.data.account_id
    );
    db.prepare(
      `INSERT INTO subscriptions (id, account_id, plan_code, status, current_period_start, current_period_end, cancel_at_period_end, gateway_subscription_id, created_at)
       VALUES (?, ?, ?, 'active', ?, ?, 0, ?, ?)`
    ).run(
      uid('sub'),
      parsed.data.account_id,
      parsed.data.plan_code,
      now.toISOString(),
      end.toISOString(),
      parsed.data.gateway_subscription_id || uid('rzp'),
      now.toISOString()
    );
    res.json({ received: true });
  });

  // --- Authenticated Routes ---
  app.use('/api/v1', requireAuth);

  // 14.2 Account & Plan
  app.get('/api/v1/me', (req, res) => {
    const user = db.prepare('SELECT id, account_id, full_name, phone, email, is_admin FROM users WHERE id = ?').get(
      req.auth!.userId
    );
    const account = db.prepare('SELECT * FROM accounts WHERE id = ?').get(req.auth!.accountId);
    const { sub, plan } = getActiveSubscription(req.auth!.accountId);
    res.json({ user, account, subscription: sub, plan });
  });

  app.post('/api/v1/accounts', (req, res) => {
    const schema = z.object({
      business_name: z.string().min(2),
      role: z.enum(['contractor', 'builder', 'developer', 'engineer', 'architect']),
      phone: z.string().min(8),
      district: z.enum(['puri', 'khordha', 'cuttack', 'ganjam', 'jagatsinghpur']),
      full_name: z.string().min(2).optional(),
      gstin: z.string().optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return sendError(res, 422, 'validation_failed', 'Invalid account details', parsed.error.flatten());
    }

    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ')
      ? authHeader.slice(7).trim()
      : (req.headers['x-auth-uid'] as string | undefined)?.trim() || uid('tok');

    const now = new Date().toISOString();
    const accountId = uid('acc');
    const userId = uid('usr');
    db.prepare(
      `INSERT INTO accounts (id, business_name, role, phone, district, gstin, verified, suspended, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 1, 0, ?)`
    ).run(
      accountId,
      parsed.data.business_name,
      parsed.data.role,
      parsed.data.phone,
      parsed.data.district,
      parsed.data.gstin ?? null,
      now
    );

    db.prepare(
      `INSERT INTO users (id, account_id, auth_uid, full_name, phone, is_admin, created_at)
       VALUES (?, ?, ?, ?, ?, 0, ?)`
    ).run(userId, accountId, token, parsed.data.full_name || parsed.data.business_name, parsed.data.phone, now);

    const end = new Date(Date.now() + 30 * 86400 * 1000).toISOString();
    db.prepare(
      `INSERT INTO subscriptions (id, account_id, plan_code, status, current_period_start, current_period_end, cancel_at_period_end, created_at)
       VALUES (?, ?, 'free', 'active', ?, ?, 0, ?)`
    ).run(uid('sub'), accountId, now, end, now);

    const account = db.prepare('SELECT * FROM accounts WHERE id = ?').get(accountId);
    res.status(201).json({ account, token });
  });

  app.patch('/api/v1/accounts/current', (req, res) => {
    const schema = z.object({
      business_name: z.string().min(2).optional(),
      district: z.enum(['puri', 'khordha', 'cuttack', 'ganjam', 'jagatsinghpur']).optional(),
      gstin: z.string().optional(),
      logo_url: z.string().optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return sendError(res, 422, 'validation_failed', 'Invalid update fields', parsed.error.flatten());
    }
    const cur = db.prepare('SELECT * FROM accounts WHERE id = ?').get(req.auth!.accountId) as Record<string, unknown>;
    db.prepare('UPDATE accounts SET business_name = ?, district = ?, gstin = ?, logo_url = ? WHERE id = ?').run(
      parsed.data.business_name ?? cur.business_name,
      parsed.data.district ?? cur.district,
      parsed.data.gstin ?? cur.gstin,
      parsed.data.logo_url ?? cur.logo_url,
      req.auth!.accountId
    );
    res.json({ account: db.prepare('SELECT * FROM accounts WHERE id = ?').get(req.auth!.accountId) });
  });

  app.get('/api/v1/usage', (req, res) => {
    const projectsCount = (
      db.prepare('SELECT COUNT(*) as c FROM projects WHERE account_id = ? AND archived = 0').get(req.auth!.accountId) as {
        c: number;
      }
    ).c;
    const chatEditsCount = (
      db
        .prepare(`SELECT COUNT(*) as c FROM usage_events WHERE account_id = ? AND event_type = 'chat_edit'`)
        .get(req.auth!.accountId) as { c: number }
    ).c;
    const aiAgg = db
      .prepare(
        `SELECT COALESCE(SUM(input_tokens), 0) as input_tokens, COALESCE(SUM(output_tokens), 0) as output_tokens, COALESCE(SUM(cost_paise), 0) as cost_paise
         FROM usage_events WHERE account_id = ?`
      )
      .get(req.auth!.accountId);
    const { plan } = getActiveSubscription(req.auth!.accountId);
    res.json({
      projects_used: projectsCount,
      projects_limit: plan.monthly_project_limit,
      chat_edits_used: chatEditsCount,
      chat_edits_limit: plan.chat_edits_limit,
      ai_usage: aiAgg,
    });
  });

  // 14.3 Projects and Generation
  app.post('/api/v1/projects', (req, res) => {
    const { plan } = getActiveSubscription(req.auth!.accountId);
    const currentCount = (
      db.prepare('SELECT COUNT(*) as c FROM projects WHERE account_id = ? AND archived = 0').get(req.auth!.accountId) as {
        c: number;
      }
    ).c;

    if (currentCount >= plan.monthly_project_limit) {
      return sendError(
        res,
        402,
        'plan_limit_reached',
        `Your ${plan.name} plan allows up to ${plan.monthly_project_limit} active project(s). Upgrade to create more.`
      );
    }

    const schema = z.object({
      name: z.string().min(2),
      building_type: z.enum(['house', 'duplex', 'flat']).default('house'),
      location: z.object({
        district: z.enum(['puri', 'khordha', 'cuttack', 'ganjam', 'jagatsinghpur']),
        place: z.string().min(1).default('Main Town'),
      }),
      plot: z.object({
        points_mm: z.array(z.array(z.number()).length(2)).min(4),
        road_side: z.enum(['north', 'south', 'east', 'west']),
      }),
      floors: z
        .object({
          count: z.number().int().min(1).max(3).default(1),
          stilt: z.boolean().default(false),
        })
        .default({ count: 1, stilt: false }),
      rooms: z
        .object({
          bedroom: z.number().int().min(1).max(10).default(2),
          bathroom: z.number().int().min(1).max(10).default(2),
          kitchen: z.number().int().min(0).max(3).default(1),
          living: z.number().int().min(0).max(3).default(1),
          pooja: z.number().int().min(0).max(2).default(1),
        })
        .default({ bedroom: 2, bathroom: 2, kitchen: 1, living: 1, pooja: 1 }),
      vastu_mode: z.enum(['strict', 'moderate', 'off']).default('strict'),
      finish_level: z.enum(['economy', 'standard', 'premium']).default('standard'),
    });

    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return sendError(res, 422, 'validation_failed', 'Invalid project input', parsed.error.flatten());
    }

    const id = uid('prj');
    const now = new Date().toISOString();
    invokeModel(db, {
      accountId: req.auth!.accountId,
      projectId: id,
      role: 'intake_rules',
      eventType: 'project_intake',
      inputTokens: 420,
      outputTokens: 180,
      execute: () => true,
    });

    db.prepare(
      `INSERT INTO projects (id, account_id, name, building_type, district, place, plot_json, floors_json, rooms_json, vastu_mode, finish_level, status, archived, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', 0, ?, ?)`
    ).run(
      id,
      req.auth!.accountId,
      parsed.data.name,
      parsed.data.building_type,
      parsed.data.location.district,
      parsed.data.location.place,
      JSON.stringify(parsed.data.plot),
      JSON.stringify(parsed.data.floors),
      JSON.stringify(parsed.data.rooms),
      parsed.data.vastu_mode,
      parsed.data.finish_level,
      now,
      now
    );

    const row = db.prepare('SELECT * FROM projects WHERE id = ?').get(id) as Record<string, unknown>;
    res.status(201).json({ project: formatProject(row) });
  });

  app.get('/api/v1/projects', (req, res) => {
    const limit = Math.min(Number(req.query.limit || 20), 100);
    const rows = db
      .prepare('SELECT * FROM projects WHERE account_id = ? AND archived = 0 ORDER BY created_at DESC LIMIT ?')
      .all(req.auth!.accountId, limit) as Array<Record<string, unknown>>;
    res.json({ projects: rows.map(formatProject) });
  });

  app.get('/api/v1/projects/:id', (req, res) => {
    const row = getScopedProject(db, req.params.id, req.auth!.accountId);
    if (!row) return sendError(res, 404, 'not_found', 'Project not found');
    res.json({ project: formatProject(row) });
  });

  app.patch('/api/v1/projects/:id', (req, res) => {
    const row = getScopedProject(db, req.params.id, req.auth!.accountId);
    if (!row) return sendError(res, 404, 'not_found', 'Project not found');

    const schema = z.object({
      name: z.string().min(2).optional(),
      vastu_mode: z.enum(['strict', 'moderate', 'off']).optional(),
      finish_level: z.enum(['economy', 'standard', 'premium']).optional(),
      floors: z.object({ count: z.number().int().min(1).max(3), stilt: z.boolean() }).optional(),
      rooms: z
        .object({
          bedroom: z.number().int().min(1),
          bathroom: z.number().int().min(1),
          kitchen: z.number().int().min(0),
          living: z.number().int().min(0),
          pooja: z.number().int().min(0),
        })
        .optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return sendError(res, 422, 'validation_failed', 'Invalid project update', parsed.error.flatten());
    }

    db.prepare(
      `UPDATE projects SET name = ?, vastu_mode = ?, finish_level = ?, floors_json = ?, rooms_json = ?, updated_at = ? WHERE id = ? AND account_id = ?`
    ).run(
      parsed.data.name ?? row.name,
      parsed.data.vastu_mode ?? row.vastu_mode,
      parsed.data.finish_level ?? row.finish_level,
      parsed.data.floors ? JSON.stringify(parsed.data.floors) : row.floors_json,
      parsed.data.rooms ? JSON.stringify(parsed.data.rooms) : row.rooms_json,
      new Date().toISOString(),
      req.params.id,
      req.auth!.accountId
    );
    const updated = getScopedProject(db, req.params.id, req.auth!.accountId)!;
    res.json({ project: formatProject(updated) });
  });

  app.delete('/api/v1/projects/:id', (req, res) => {
    const row = getScopedProject(db, req.params.id, req.auth!.accountId);
    if (!row) return sendError(res, 404, 'not_found', 'Project not found');
    db.prepare('UPDATE projects SET archived = 1, updated_at = ? WHERE id = ? AND account_id = ?').run(
      new Date().toISOString(),
      req.params.id,
      req.auth!.accountId
    );
    res.json({ archived: true });
  });

  app.post('/api/v1/projects/:id/photos', (req, res) => {
    const row = getScopedProject(db, req.params.id, req.auth!.accountId);
    if (!row) return sendError(res, 404, 'not_found', 'Project not found');
    const photoId = uid('pho');
    res.status(201).json({
      photo_id: photoId,
      upload_url: `/api/v1/uploads/mock/${photoId}`,
      expires_in_seconds: 900,
    });
  });

  app.get('/api/v1/projects/:id/rules', (req, res) => {
    const row = getScopedProject(db, req.params.id, req.auth!.accountId);
    if (!row) return sendError(res, 404, 'not_found', 'Project not found');
    const ruleSet = getPublishedRuleSet(row.district as string);
    if (!ruleSet) {
      return sendError(res, 409, 'rules_unavailable', 'No published rules for district');
    }
    const rules = JSON.parse(ruleSet.rules_json);
    const plot = JSON.parse(row.plot_json as string);
    const xs = plot.points_mm.map((p: number[]) => p[0]);
    const ys = plot.points_mm.map((p: number[]) => p[1]);
    const pw = Math.max(...xs) - Math.min(...xs);
    const pd = Math.max(...ys) - Math.min(...ys);
    const bw = Math.max(0, pw - rules.side_setback_mm * 2);
    const bd = Math.max(0, pd - rules.front_setback_mm - rules.rear_setback_mm);

    res.json({
      district: ruleSet.district,
      authority_type: ruleSet.authority_type,
      source: ruleSet.source,
      is_fallback: ruleSet.is_fallback === 1,
      rules,
      plot_area_sqm: Number(((pw * pd) / 1e6).toFixed(2)),
      buildable_area_sqm: Number(((bw * bd) / 1e6).toFixed(2)),
    });
  });

  app.post('/api/v1/projects/:id/generate', async (req, res) => {
    const row = getScopedProject(db, req.params.id, req.auth!.accountId);
    if (!row) return sendError(res, 404, 'not_found', 'Project not found');

    const idemKey = req.headers['idempotency-key'] as string | undefined;
    if (idemKey) {
      const existing = db
        .prepare('SELECT response_status, response_body FROM idempotency_keys WHERE key = ? AND account_id = ?')
        .get(idemKey, req.auth!.accountId) as { response_status: number; response_body: string } | undefined;
      if (existing) {
        return res.status(existing.response_status).json(JSON.parse(existing.response_body));
      }
    }

    const ruleSet = getPublishedRuleSet(row.district as string);
    const rules = ruleSet ? JSON.parse(ruleSet.rules_json) : undefined;
    const jobId = uid('job');
    const now = new Date().toISOString();

    db.prepare(
      `INSERT INTO jobs (id, account_id, project_id, kind, status, stage, created_at, updated_at)
       VALUES (?, ?, ?, 'generate_layouts', 'running', 'solving_layouts', ?, ?)`
    ).run(jobId, req.auth!.accountId, row.id, now, now);

    try {
      const solved = await solveLayouts({
        plot: JSON.parse(row.plot_json as string),
        rules,
        floors: JSON.parse(row.floors_json as string),
        rooms: JSON.parse(row.rooms_json as string),
        vastu_mode: row.vastu_mode,
        building_type: row.building_type,
      });

      invokeModel(db, {
        accountId: req.auth!.accountId,
        projectId: row.id as string,
        role: 'layout_structure',
        eventType: 'layout_generation',
        inputTokens: 1850,
        outputTokens: 2400,
        execute: () => true,
      });

      db.prepare(`UPDATE projects SET layouts_json = ?, status = 'layouts_ready', updated_at = ? WHERE id = ?`).run(
        JSON.stringify(solved),
        new Date().toISOString(),
        row.id
      );

      db.prepare(`UPDATE jobs SET status = 'completed', stage = 'done', updated_at = ? WHERE id = ?`).run(
        new Date().toISOString(),
        jobId
      );

      const body = { job_id: jobId, status: 'completed', candidates_count: solved.candidates.length };
      if (idemKey) {
        db.prepare(
          'INSERT INTO idempotency_keys (key, account_id, response_status, response_body, created_at) VALUES (?, ?, ?, ?, ?)'
        ).run(idemKey, req.auth!.accountId, 202, JSON.stringify(body), now);
      }
      return res.status(202).json(body);
    } catch (err) {
      if (err instanceof GeometryError) {
        db.prepare(`UPDATE jobs SET status = 'failed', stage = 'error', error_json = ?, updated_at = ? WHERE id = ?`).run(
          JSON.stringify({ code: err.code, message: err.message, details: err.details }),
          new Date().toISOString(),
          jobId
        );
        return sendError(res, err.status, err.code, err.message, err.details);
      }
      return sendError(res, 500, 'internal_error', 'Failed to generate layouts');
    }
  });

  app.get('/api/v1/jobs/:id', (req, res) => {
    const job = db
      .prepare('SELECT * FROM jobs WHERE id = ? AND account_id = ?')
      .get(req.params.id, req.auth!.accountId) as Record<string, unknown> | undefined;
    if (!job) return sendError(res, 404, 'not_found', 'Job not found');
    res.json({
      ...job,
      error: job.error_json ? JSON.parse(job.error_json as string) : null,
    });
  });

  app.get('/api/v1/jobs/:id/events', (req, res) => {
    const job = db
      .prepare('SELECT * FROM jobs WHERE id = ? AND account_id = ?')
      .get(req.params.id, req.auth!.accountId) as Record<string, unknown> | undefined;
    if (!job) return sendError(res, 404, 'not_found', 'Job not found');
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.write(`data: ${JSON.stringify({ status: job.status, stage: job.stage })}\n\n`);
    res.end();
  });

  app.get('/api/v1/projects/:id/layouts', (req, res) => {
    const row = getScopedProject(db, req.params.id, req.auth!.accountId);
    if (!row) return sendError(res, 404, 'not_found', 'Project not found');
    if (!row.layouts_json) {
      return res.json({ candidates: [], warnings: [] });
    }
    res.json(JSON.parse(row.layouts_json as string));
  });

  app.post('/api/v1/projects/:id/layouts/:layoutId/select', async (req, res) => {
    const row = getScopedProject(db, req.params.id, req.auth!.accountId);
    if (!row) return sendError(res, 404, 'not_found', 'Project not found');
    if (!row.layouts_json) {
      return sendError(res, 422, 'validation_failed', 'Generate layouts before selecting');
    }

    const solved = JSON.parse(row.layouts_json as string) as {
      candidates: Array<{ layout_id: string; name: string; building_model: Record<string, unknown> }>;
    };
    const cand = solved.candidates.find((c) => c.layout_id === req.params.layoutId);
    if (!cand) {
      return sendError(res, 404, 'not_found', 'Layout candidate not found');
    }

    const plot = JSON.parse(row.plot_json as string);
    const [vastuReport, structureDraft] = await Promise.all([
      scoreLayout({ model: cand.building_model, vastu_mode: row.vastu_mode, road_side: plot.road_side }),
      draftStructure({ model: cand.building_model }),
    ]);

    const maxV = (
      db.prepare('SELECT COALESCE(MAX(version), 0) as v FROM model_versions WHERE project_id = ?').get(row.id) as {
        v: number;
      }
    ).v;
    const nextVersion = maxV + 1;
    const now = new Date().toISOString();

    db.prepare(
      `INSERT INTO model_versions (id, account_id, project_id, version, schema_version, building_model_json, vastu_report_json, structure_draft_json, change_summary, created_at)
       VALUES (?, ?, ?, ?, '1.0.0', ?, ?, ?, ?, ?)`
    ).run(
      uid('mv'),
      req.auth!.accountId,
      row.id,
      nextVersion,
      JSON.stringify(cand.building_model),
      JSON.stringify(vastuReport),
      JSON.stringify(structureDraft),
      `Selected layout: ${cand.name}`,
      now
    );

    db.prepare(`UPDATE projects SET selected_layout_id = ?, status = 'active', updated_at = ? WHERE id = ?`).run(
      cand.layout_id,
      now,
      row.id
    );

    const est = await recalculateAndSaveEstimate({
      accountId: req.auth!.accountId,
      projectId: row.id as string,
      district: row.district as string,
      modelVersion: nextVersion,
      buildingModel: cand.building_model,
      structureDraft,
      finishLevel: row.finish_level as FinishLevel,
    });

    res.json({
      version: nextVersion,
      model: cand.building_model,
      vastu: vastuReport,
      estimate: est.totals_paise,
    });
  });

  // 14.4 Model, Editing and Views
  app.get('/api/v1/projects/:id/model', (req, res) => {
    const row = getScopedProject(db, req.params.id, req.auth!.accountId);
    if (!row) return sendError(res, 404, 'not_found', 'Project not found');
    const mv = getLatestModelVersion(db, row.id as string, req.auth!.accountId);
    if (!mv) return sendError(res, 404, 'not_found', 'No building model selected yet');
    res.json({
      version: mv.version,
      schema_version: mv.schema_version,
      model: JSON.parse(mv.building_model_json),
    });
  });

  app.get('/api/v1/projects/:id/versions', (req, res) => {
    const row = getScopedProject(db, req.params.id, req.auth!.accountId);
    if (!row) return sendError(res, 404, 'not_found', 'Project not found');
    const rows = db
      .prepare('SELECT version, schema_version, change_summary, created_at FROM model_versions WHERE project_id = ? AND account_id = ? ORDER BY version DESC')
      .all(row.id, req.auth!.accountId);
    res.json({ versions: rows });
  });

  app.get('/api/v1/projects/:id/versions/:v', (req, res) => {
    const mv = db
      .prepare('SELECT * FROM model_versions WHERE project_id = ? AND account_id = ? AND version = ?')
      .get(req.params.id, req.auth!.accountId, Number(req.params.v)) as Record<string, unknown> | undefined;
    if (!mv) return sendError(res, 404, 'not_found', 'Version not found');
    res.json({
      version: mv.version,
      change_summary: mv.change_summary,
      model: JSON.parse(mv.building_model_json as string),
      vastu: JSON.parse(mv.vastu_report_json as string),
    });
  });

  app.post('/api/v1/projects/:id/versions/:v/restore', async (req, res) => {
    const row = getScopedProject(db, req.params.id, req.auth!.accountId);
    if (!row) return sendError(res, 404, 'not_found', 'Project not found');
    const target = db
      .prepare('SELECT * FROM model_versions WHERE project_id = ? AND account_id = ? AND version = ?')
      .get(row.id, req.auth!.accountId, Number(req.params.v)) as Record<string, unknown> | undefined;
    if (!target) return sendError(res, 404, 'not_found', 'Version not found');

    const latest = getLatestModelVersion(db, row.id as string, req.auth!.accountId)!;
    const nextVersion = latest.version + 1;
    const model = JSON.parse(target.building_model_json as string);
    const structureDraft = JSON.parse(target.structure_draft_json as string);

    db.prepare(
      `INSERT INTO model_versions (id, account_id, project_id, version, schema_version, building_model_json, vastu_report_json, structure_draft_json, change_summary, created_at)
       VALUES (?, ?, ?, ?, '1.0.0', ?, ?, ?, ?, ?)`
    ).run(
      uid('mv'),
      req.auth!.accountId,
      row.id,
      nextVersion,
      target.building_model_json,
      target.vastu_report_json,
      target.structure_draft_json,
      `Restored from version ${target.version}`,
      new Date().toISOString()
    );

    const est = await recalculateAndSaveEstimate({
      accountId: req.auth!.accountId,
      projectId: row.id as string,
      district: row.district as string,
      modelVersion: nextVersion,
      buildingModel: model,
      structureDraft,
      finishLevel: row.finish_level as FinishLevel,
    });

    res.json({ version: nextVersion, estimate: est.totals_paise });
  });

  app.post('/api/v1/projects/:id/model/edits', async (req, res) => {
    const row = getScopedProject(db, req.params.id, req.auth!.accountId);
    if (!row) return sendError(res, 404, 'not_found', 'Project not found');
    const latest = getLatestModelVersion(db, row.id as string, req.auth!.accountId);
    if (!latest) return sendError(res, 404, 'not_found', 'No building model found');

    const schema = z.object({
      base_version: z.number().int(),
      edits: z
        .array(
          z.object({
            op: z.enum(['move_wall', 'resize_room', 'rename_room']),
            wall_id: z.string().optional(),
            room_id: z.string().optional(),
            offset_mm: z.number().int().optional(),
            width_mm: z.number().int().optional(),
            depth_mm: z.number().int().optional(),
            label: z.string().optional(),
          })
        )
        .min(1),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return sendError(res, 422, 'validation_failed', 'Invalid edit payload', parsed.error.flatten());
    }

    if (parsed.data.base_version !== latest.version) {
      return sendError(
        res,
        409,
        'version_conflict',
        `Model changed since base_version ${parsed.data.base_version} (current is ${latest.version})`
      );
    }

    const prevEst = db
      .prepare('SELECT totals_paise_json FROM estimates WHERE project_id = ? AND account_id = ? ORDER BY created_at DESC LIMIT 1')
      .get(row.id, req.auth!.accountId) as { totals_paise_json: string } | undefined;
    const prevTotal = prevEst ? (JSON.parse(prevEst.totals_paise_json).grand_total_paise as number) : 0;

    try {
      const val = await validateModel({
        model: JSON.parse(latest.building_model_json),
        edits: parsed.data.edits,
      });

      const plot = JSON.parse(row.plot_json as string);
      const [vastuReport, structureDraft] = await Promise.all([
        scoreLayout({ model: val.updated_model, vastu_mode: row.vastu_mode, road_side: plot.road_side }),
        draftStructure({ model: val.updated_model }),
      ]);

      const nextVersion = latest.version + 1;
      db.prepare(
        `INSERT INTO model_versions (id, account_id, project_id, version, schema_version, building_model_json, vastu_report_json, structure_draft_json, change_summary, created_at)
         VALUES (?, ?, ?, ?, '1.0.0', ?, ?, ?, ?, ?)`
      ).run(
        uid('mv'),
        req.auth!.accountId,
        row.id,
        nextVersion,
        JSON.stringify(val.updated_model),
        JSON.stringify(vastuReport),
        JSON.stringify(structureDraft),
        `Applied ${parsed.data.edits.length} edit(s)`,
        new Date().toISOString()
      );

      const est = await recalculateAndSaveEstimate({
        accountId: req.auth!.accountId,
        projectId: row.id as string,
        district: row.district as string,
        modelVersion: nextVersion,
        buildingModel: val.updated_model,
        structureDraft,
        finishLevel: row.finish_level as FinishLevel,
      });

      const costDeltaPaise = est.totals_paise.grand_total_paise - prevTotal;

      res.json({
        version: nextVersion,
        cost_delta_paise: costDeltaPaise,
        warnings: val.warnings,
        model: val.updated_model,
        estimate: est.totals_paise,
      });
    } catch (err) {
      if (err instanceof GeometryError) {
        return sendError(res, err.status, err.code, err.message, err.details);
      }
      return sendError(res, 500, 'internal_error', 'Failed to apply edits');
    }
  });

  app.post('/api/v1/projects/:id/chat', (req, res) => {
    const row = getScopedProject(db, req.params.id, req.auth!.accountId);
    if (!row) return sendError(res, 404, 'not_found', 'Project not found');
    const latest = getLatestModelVersion(db, row.id as string, req.auth!.accountId);
    if (!latest) return sendError(res, 404, 'not_found', 'Select a layout before using chat edits');

    const schema = z.object({ prompt: z.string().min(3) });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return sendError(res, 422, 'validation_failed', 'Prompt is required');
    }

    const model = JSON.parse(latest.building_model_json) as {
      levels: Array<{
        rooms: Array<{ id: string; label: string; type: string; width_mm: number; depth_mm: number }>;
        walls: Array<{ id: string; is_external: boolean }>;
      }>;
    };

    const proposal = invokeModel(db, {
      accountId: req.auth!.accountId,
      projectId: row.id as string,
      role: 'scoring_chat',
      eventType: 'chat_edit',
      inputTokens: 900,
      outputTokens: 320,
      execute: () => {
        const lower = parsed.data.prompt.toLowerCase();
        const lvl = model.levels[0];
        const edits: Array<Record<string, unknown>> = [];
        let summary = '';

        if (lower.includes('living') || lower.includes('hall')) {
          const r = lvl.rooms.find((rm) => rm.type === 'living') || lvl.rooms[0];
          edits.push({ op: 'resize_room', room_id: r.id, width_mm: r.width_mm + 450 });
          summary = `Widen ${r.label} by 450mm (${((r.width_mm + 450) / 1000).toFixed(2)}m).`;
        } else if (lower.includes('kitchen')) {
          const r = lvl.rooms.find((rm) => rm.type === 'kitchen') || lvl.rooms[0];
          edits.push({ op: 'resize_room', room_id: r.id, depth_mm: r.depth_mm + 300 });
          summary = `Expand ${r.label} depth by 300mm.`;
        } else {
          const intWall = lvl.walls.find((w) => !w.is_external);
          if (intWall) {
            edits.push({ op: 'move_wall', wall_id: intWall.id, offset_mm: 300 });
            summary = `Shift internal partition wall ${intWall.id} by 300mm.`;
          }
        }
        return { edits, summary };
      },
    });

    const proposalId = uid('prop');
    db.prepare(
      `INSERT INTO chat_proposals (id, account_id, project_id, prompt, summary, edits_json, applied, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 0, ?)`
    ).run(
      proposalId,
      req.auth!.accountId,
      row.id,
      parsed.data.prompt,
      proposal.data.summary,
      JSON.stringify(proposal.data.edits),
      new Date().toISOString()
    );

    res.status(201).json({
      proposal_id: proposalId,
      summary: proposal.data.summary,
      edits: proposal.data.edits,
      model_used: proposal.model,
    });
  });

  app.post('/api/v1/projects/:id/chat/:proposalId/apply', async (req, res) => {
    const row = getScopedProject(db, req.params.id, req.auth!.accountId);
    if (!row) return sendError(res, 404, 'not_found', 'Project not found');
    const prop = db
      .prepare('SELECT * FROM chat_proposals WHERE id = ? AND project_id = ? AND account_id = ?')
      .get(req.params.proposalId, row.id, req.auth!.accountId) as
      | { id: string; summary: string; edits_json: string; applied: number }
      | undefined;
    if (!prop) return sendError(res, 404, 'not_found', 'Proposal not found');

    const latest = getLatestModelVersion(db, row.id as string, req.auth!.accountId)!;
    const prevEst = db
      .prepare('SELECT totals_paise_json FROM estimates WHERE project_id = ? AND account_id = ? ORDER BY created_at DESC LIMIT 1')
      .get(row.id, req.auth!.accountId) as { totals_paise_json: string } | undefined;
    const prevTotal = prevEst ? (JSON.parse(prevEst.totals_paise_json).grand_total_paise as number) : 0;

    const val = await validateModel({
      model: JSON.parse(latest.building_model_json),
      edits: JSON.parse(prop.edits_json),
    });
    const plot = JSON.parse(row.plot_json as string);
    const [vastuReport, structureDraft] = await Promise.all([
      scoreLayout({ model: val.updated_model, vastu_mode: row.vastu_mode, road_side: plot.road_side }),
      draftStructure({ model: val.updated_model }),
    ]);

    const nextVersion = latest.version + 1;
    db.prepare(
      `INSERT INTO model_versions (id, account_id, project_id, version, schema_version, building_model_json, vastu_report_json, structure_draft_json, change_summary, created_at)
       VALUES (?, ?, ?, ?, '1.0.0', ?, ?, ?, ?, ?)`
    ).run(
      uid('mv'),
      req.auth!.accountId,
      row.id,
      nextVersion,
      JSON.stringify(val.updated_model),
      JSON.stringify(vastuReport),
      JSON.stringify(structureDraft),
      `Chat edit: ${prop.summary}`,
      new Date().toISOString()
    );
    db.prepare('UPDATE chat_proposals SET applied = 1 WHERE id = ?').run(prop.id);

    const est = await recalculateAndSaveEstimate({
      accountId: req.auth!.accountId,
      projectId: row.id as string,
      district: row.district as string,
      modelVersion: nextVersion,
      buildingModel: val.updated_model,
      structureDraft,
      finishLevel: row.finish_level as FinishLevel,
    });

    res.json({
      version: nextVersion,
      cost_delta_paise: est.totals_paise.grand_total_paise - prevTotal,
      model: val.updated_model,
      estimate: est.totals_paise,
    });
  });

  app.get('/api/v1/projects/:id/plans/:level', (req, res) => {
    const row = getScopedProject(db, req.params.id, req.auth!.accountId);
    if (!row) return sendError(res, 404, 'not_found', 'Project not found');
    const mv = getLatestModelVersion(db, row.id as string, req.auth!.accountId);
    if (!mv) return sendError(res, 404, 'not_found', 'No model yet');

    const model = JSON.parse(mv.building_model_json) as {
      buildable_box_mm: Record<string, number>;
      levels: Array<{ level: number }>;
    };
    const levelNum = Number(req.params.level);
    const lvl = model.levels.find((l) => l.level === levelNum);
    if (!lvl) return sendError(res, 404, 'not_found', 'Floor level not found');

    res.json({
      version: mv.version,
      plot: JSON.parse(row.plot_json as string),
      buildable_box_mm: model.buildable_box_mm,
      level: lvl,
      draft_notice: 'DRAFT — Preliminary architectural plan. Verify dimensions on site.',
    });
  });

  app.get('/api/v1/projects/:id/vastu', (req, res) => {
    const row = getScopedProject(db, req.params.id, req.auth!.accountId);
    if (!row) return sendError(res, 404, 'not_found', 'Project not found');
    const mv = getLatestModelVersion(db, row.id as string, req.auth!.accountId);
    if (!mv) return sendError(res, 404, 'not_found', 'No model yet');
    res.json(JSON.parse(mv.vastu_report_json));
  });

  app.get('/api/v1/projects/:id/structure', (req, res) => {
    const { plan } = getActiveSubscription(req.auth!.accountId);
    if (!plan.has_structure) {
      return sendError(
        res,
        403,
        'feature_not_in_plan',
        'Preliminary column grid & structure draft requires a paid plan (Starter or above).'
      );
    }
    const row = getScopedProject(db, req.params.id, req.auth!.accountId);
    if (!row) return sendError(res, 404, 'not_found', 'Project not found');
    const mv = getLatestModelVersion(db, row.id as string, req.auth!.accountId);
    if (!mv) return sendError(res, 404, 'not_found', 'No model yet');
    res.json(JSON.parse(mv.structure_draft_json));
  });

  app.get('/api/v1/projects/:id/scene', (req, res) => {
    const { plan } = getActiveSubscription(req.auth!.accountId);
    if (!plan.has_3d) {
      return sendError(
        res,
        403,
        'feature_not_in_plan',
        'Interactive 3D orbit view requires a paid plan (Starter or above).'
      );
    }
    const row = getScopedProject(db, req.params.id, req.auth!.accountId);
    if (!row) return sendError(res, 404, 'not_found', 'Project not found');
    const mv = getLatestModelVersion(db, row.id as string, req.auth!.accountId);
    if (!mv) return sendError(res, 404, 'not_found', 'No model yet');
    res.json({
      version: mv.version,
      plot: JSON.parse(row.plot_json as string),
      model: JSON.parse(mv.building_model_json),
      structure: JSON.parse(mv.structure_draft_json),
      draft_notice: 'DRAFT — Preliminary 3D massing & column grid. Requires structural engineer sign-off.',
    });
  });

  // 14.5 Estimate, Export & Sharing
  app.get('/api/v1/projects/:id/estimate', (req, res) => {
    const row = getScopedProject(db, req.params.id, req.auth!.accountId);
    if (!row) return sendError(res, 404, 'not_found', 'Project not found');
    const est = db
      .prepare('SELECT * FROM estimates WHERE project_id = ? AND account_id = ? ORDER BY created_at DESC LIMIT 1')
      .get(row.id, req.auth!.accountId) as Record<string, unknown> | undefined;
    if (!est) return sendError(res, 404, 'not_found', 'No estimate generated yet');
    res.json({
      id: est.id,
      model_version: est.model_version,
      finish_level: est.finish_level,
      totals: JSON.parse(est.totals_paise_json as string),
      overrides: JSON.parse(est.overrides_json as string),
      draft_notice: 'DRAFT — Estimate based on dated district rates. Final site quantities may vary.',
    });
  });

  app.get('/api/v1/projects/:id/boq', (req, res) => {
    const row = getScopedProject(db, req.params.id, req.auth!.accountId);
    if (!row) return sendError(res, 404, 'not_found', 'Project not found');
    const est = db
      .prepare('SELECT * FROM estimates WHERE project_id = ? AND account_id = ? ORDER BY created_at DESC LIMIT 1')
      .get(row.id, req.auth!.accountId) as Record<string, unknown> | undefined;
    if (!est) return sendError(res, 404, 'not_found', 'No BOQ generated yet');
    res.json({
      model_version: est.model_version,
      lines: JSON.parse(est.boq_lines_json as string),
      totals: JSON.parse(est.totals_paise_json as string),
    });
  });

  app.patch('/api/v1/projects/:id/estimate/settings', async (req, res) => {
    const row = getScopedProject(db, req.params.id, req.auth!.accountId);
    if (!row) return sendError(res, 404, 'not_found', 'Project not found');
    const mv = getLatestModelVersion(db, row.id as string, req.auth!.accountId);
    if (!mv) return sendError(res, 404, 'not_found', 'No model yet');

    const schema = z.object({
      finish_level: z.enum(['economy', 'standard', 'premium']).optional(),
      margin_bps: z.number().int().min(0).max(5000).optional(),
      contingency_bps: z.number().int().min(0).max(3000).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return sendError(res, 422, 'validation_failed', 'Invalid estimate settings', parsed.error.flatten());
    }

    const finishLevel = (parsed.data.finish_level ?? row.finish_level) as FinishLevel;
    if (parsed.data.finish_level) {
      db.prepare('UPDATE projects SET finish_level = ?, updated_at = ? WHERE id = ?').run(
        finishLevel,
        new Date().toISOString(),
        row.id
      );
    }

    const est = await recalculateAndSaveEstimate({
      accountId: req.auth!.accountId,
      projectId: row.id as string,
      district: row.district as string,
      modelVersion: mv.version,
      buildingModel: JSON.parse(mv.building_model_json),
      structureDraft: JSON.parse(mv.structure_draft_json),
      finishLevel,
      marginBps: parsed.data.margin_bps,
      contingencyBps: parsed.data.contingency_bps,
    });

    res.json({ totals: est.totals_paise, lines: est.boq_lines, finish_level: finishLevel });
  });

  app.put('/api/v1/projects/:id/estimate/overrides', async (req, res) => {
    const row = getScopedProject(db, req.params.id, req.auth!.accountId);
    if (!row) return sendError(res, 404, 'not_found', 'Project not found');
    const mv = getLatestModelVersion(db, row.id as string, req.auth!.accountId);
    if (!mv) return sendError(res, 404, 'not_found', 'No model yet');

    const schema = z.object({ overrides: z.record(z.string(), z.number().int().positive()) });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return sendError(res, 422, 'validation_failed', 'Invalid rate overrides', parsed.error.flatten());
    }

    const est = await recalculateAndSaveEstimate({
      accountId: req.auth!.accountId,
      projectId: row.id as string,
      district: row.district as string,
      modelVersion: mv.version,
      buildingModel: JSON.parse(mv.building_model_json),
      structureDraft: JSON.parse(mv.structure_draft_json),
      finishLevel: row.finish_level as FinishLevel,
      overrides: parsed.data.overrides,
    });

    res.json({ totals: est.totals_paise, lines: est.boq_lines });
  });

  app.post('/api/v1/projects/:id/exports', async (req, res) => {
    const row = getScopedProject(db, req.params.id, req.auth!.accountId);
    if (!row) return sendError(res, 404, 'not_found', 'Project not found');
    const mv = getLatestModelVersion(db, row.id as string, req.auth!.accountId);
    const est = db
      .prepare('SELECT * FROM estimates WHERE project_id = ? AND account_id = ? ORDER BY created_at DESC LIMIT 1')
      .get(row.id, req.auth!.accountId) as Record<string, unknown> | undefined;
    if (!mv || !est) {
      return sendError(res, 422, 'validation_failed', 'Generate and select a layout before exporting');
    }

    const schema = z.object({ kind: z.enum(['plan_pdf', 'report_pdf', 'boq_xlsx']) });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return sendError(res, 422, 'validation_failed', 'Invalid export kind');
    }

    const exportId = uid('exp');
    const ext = parsed.data.kind === 'boq_xlsx' ? 'xlsx' : 'pdf';
    const filePath = path.join(exportsDir, `${exportId}.${ext}`);
    const model = JSON.parse(mv.building_model_json);
    const vastu = JSON.parse(mv.vastu_report_json);
    const boq = JSON.parse(est.boq_lines_json as string);
    const totals = JSON.parse(est.totals_paise_json as string);
    const projMeta = {
      name: row.name as string,
      district: row.district as string,
      place: row.place as string,
      building_type: row.building_type as string,
      vastu_mode: row.vastu_mode as string,
    };

    if (parsed.data.kind === 'plan_pdf') {
      await exportPlanPdf({ outPath: filePath, project: projMeta, version: mv.version, model, totals });
    } else if (parsed.data.kind === 'report_pdf') {
      await exportReportPdf({
        outPath: filePath,
        project: projMeta,
        version: mv.version,
        boq,
        totals,
        vastuOverall: vastu.overall_score ?? 85,
      });
    } else {
      await exportBoqXlsx({ outPath: filePath, project: projMeta, version: mv.version, boq, totals });
    }

    db.prepare(
      `INSERT INTO exports (id, account_id, project_id, kind, status, file_path, created_at)
       VALUES (?, ?, ?, ?, 'ready', ?, ?)`
    ).run(exportId, req.auth!.accountId, row.id, parsed.data.kind, filePath, new Date().toISOString());

    res.status(201).json({
      id: exportId,
      kind: parsed.data.kind,
      status: 'ready',
      download_url: `/api/v1/exports/${exportId}/download`,
    });
  });

  app.get('/api/v1/exports/:id', (req, res) => {
    const exp = db
      .prepare('SELECT id, project_id, kind, status, created_at FROM exports WHERE id = ? AND account_id = ?')
      .get(req.params.id, req.auth!.accountId);
    if (!exp) return sendError(res, 404, 'not_found', 'Export not found');
    res.json({ ...exp, download_url: `/api/v1/exports/${req.params.id}/download` });
  });

  app.get('/api/v1/exports/:id/download', (req, res) => {
    const exp = db
      .prepare('SELECT * FROM exports WHERE id = ? AND account_id = ?')
      .get(req.params.id, req.auth!.accountId) as { file_path: string; kind: string } | undefined;
    if (!exp || !fs.existsSync(exp.file_path)) {
      return sendError(res, 404, 'not_found', 'Export file not found');
    }
    res.download(exp.file_path);
  });

  app.post('/api/v1/projects/:id/shares', (req, res) => {
    const row = getScopedProject(db, req.params.id, req.auth!.accountId);
    if (!row) return sendError(res, 404, 'not_found', 'Project not found');
    const days = Math.min(Number(req.body?.expires_in_days || 7), 90);
    const shareId = uid('shr');
    const token = uid('pub');
    const expiresAt = new Date(Date.now() + days * 86400 * 1000).toISOString();
    db.prepare(
      `INSERT INTO shares (id, account_id, project_id, token, expires_at, revoked, created_at)
       VALUES (?, ?, ?, ?, ?, 0, ?)`
    ).run(shareId, req.auth!.accountId, row.id, token, expiresAt, new Date().toISOString());

    res.status(201).json({
      id: shareId,
      token,
      share_path: `/share/${token}`,
      expires_at: expiresAt,
    });
  });

  app.delete('/api/v1/shares/:id', (req, res) => {
    const info = db
      .prepare('UPDATE shares SET revoked = 1 WHERE id = ? AND account_id = ?')
      .run(req.params.id, req.auth!.accountId);
    if (info.changes === 0) return sendError(res, 404, 'not_found', 'Share not found');
    res.json({ revoked: true });
  });

  // 14.6 Billing
  app.post('/api/v1/subscriptions', (req, res) => {
    const schema = z.object({ plan_code: z.enum(['starter', 'growth', 'scale', 'enterprise']) });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return sendError(res, 422, 'validation_failed', 'Invalid plan_code');
    }
    const plan = PLANS.find((p) => p.code === parsed.data.plan_code)!;
    const now = new Date();
    const end = new Date(now.getTime() + 30 * 86400 * 1000);

    db.prepare(`UPDATE subscriptions SET status = 'superseded' WHERE account_id = ? AND status = 'active'`).run(
      req.auth!.accountId
    );
    const subId = uid('sub');
    db.prepare(
      `INSERT INTO subscriptions (id, account_id, plan_code, status, current_period_start, current_period_end, cancel_at_period_end, gateway_subscription_id, created_at)
       VALUES (?, ?, ?, 'active', ?, ?, 0, ?, ?)`
    ).run(subId, req.auth!.accountId, plan.code, now.toISOString(), end.toISOString(), uid('rzp'), now.toISOString());

    const gstPaise = Math.round(plan.price_paise * 0.18);
    const invId = uid('inv');
    db.prepare(
      `INSERT INTO invoices (id, account_id, plan_code, amount_paise, gst_paise, total_paise, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 'paid', ?)`
    ).run(invId, req.auth!.accountId, plan.code, plan.price_paise, gstPaise, plan.price_paise + gstPaise, now.toISOString());

    res.status(201).json({
      subscription: db.prepare('SELECT * FROM subscriptions WHERE id = ?').get(subId),
      plan,
      invoice_id: invId,
    });
  });

  app.get('/api/v1/subscriptions/current', (req, res) => {
    const { sub, plan } = getActiveSubscription(req.auth!.accountId);
    res.json({ subscription: sub, plan });
  });

  app.post('/api/v1/subscriptions/current/change', (req, res) => {
    const schema = z.object({ plan_code: z.enum(['free', 'starter', 'growth', 'scale', 'enterprise']) });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return sendError(res, 422, 'validation_failed', 'Invalid plan_code');

    const now = new Date();
    const end = new Date(now.getTime() + 30 * 86400 * 1000);
    db.prepare(`UPDATE subscriptions SET status = 'superseded' WHERE account_id = ? AND status = 'active'`).run(
      req.auth!.accountId
    );
    const subId = uid('sub');
    db.prepare(
      `INSERT INTO subscriptions (id, account_id, plan_code, status, current_period_start, current_period_end, cancel_at_period_end, created_at)
       VALUES (?, ?, ?, 'active', ?, ?, 0, ?)`
    ).run(subId, req.auth!.accountId, parsed.data.plan_code, now.toISOString(), end.toISOString(), now.toISOString());

    res.json({ subscription: db.prepare('SELECT * FROM subscriptions WHERE id = ?').get(subId) });
  });

  app.post('/api/v1/subscriptions/current/cancel', (req, res) => {
    db.prepare(`UPDATE subscriptions SET cancel_at_period_end = 1 WHERE account_id = ? AND status = 'active'`).run(
      req.auth!.accountId
    );
    const { sub } = getActiveSubscription(req.auth!.accountId);
    res.json({ subscription: sub });
  });

  app.get('/api/v1/invoices', (req, res) => {
    const rows = db
      .prepare('SELECT * FROM invoices WHERE account_id = ? ORDER BY created_at DESC')
      .all(req.auth!.accountId);
    res.json({ invoices: rows });
  });

  // 14.7 Admin
  app.get('/api/v1/admin/rate-tables', requireAdmin, (_req, res) => {
    const rows = db.prepare('SELECT * FROM rate_tables ORDER BY created_at DESC').all() as Array<Record<string, unknown>>;
    res.json({
      rate_tables: rows.map((r) => ({ ...r, items: JSON.parse(r.items_json as string) })),
    });
  });

  app.post('/api/v1/admin/rate-tables', requireAdmin, (req, res) => {
    const schema = z.object({
      district: z.enum(['puri', 'khordha', 'cuttack', 'ganjam', 'jagatsinghpur']),
      effective_date: z.string(),
      source: z.string().min(2),
      items: z.array(z.any()).min(1),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return sendError(res, 422, 'validation_failed', 'Invalid rate table', parsed.error.flatten());
    const id = uid('rt');
    db.prepare(
      `INSERT INTO rate_tables (id, district, effective_date, source, status, items_json, created_at)
       VALUES (?, ?, ?, ?, 'draft', ?, ?)`
    ).run(id, parsed.data.district, parsed.data.effective_date, parsed.data.source, JSON.stringify(parsed.data.items), new Date().toISOString());
    res.status(201).json({ id, status: 'draft' });
  });

  app.post('/api/v1/admin/rate-tables/:id/publish', requireAdmin, (req, res) => {
    const info = db
      .prepare(`UPDATE rate_tables SET status = 'published', published_at = ? WHERE id = ?`)
      .run(new Date().toISOString(), req.params.id);
    if (info.changes === 0) return sendError(res, 404, 'not_found', 'Rate table not found');
    res.json({ id: req.params.id, status: 'published' });
  });

  app.get('/api/v1/admin/rule-sets', requireAdmin, (_req, res) => {
    const rows = db.prepare('SELECT * FROM rule_sets ORDER BY created_at DESC').all() as Array<Record<string, unknown>>;
    res.json({
      rule_sets: rows.map((r) => ({ ...r, rules: JSON.parse(r.rules_json as string) })),
    });
  });

  app.post('/api/v1/admin/rule-sets', requireAdmin, (req, res) => {
    const schema = z.object({
      district: z.enum(['puri', 'khordha', 'cuttack', 'ganjam', 'jagatsinghpur']),
      authority_type: z.string().min(2),
      source: z.string().min(2),
      is_fallback: z.boolean().default(false),
      rules: z.record(z.string(), z.any()),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return sendError(res, 422, 'validation_failed', 'Invalid rule set', parsed.error.flatten());
    const id = uid('rs');
    db.prepare(
      `INSERT INTO rule_sets (id, district, authority_type, source, is_fallback, status, rules_json, created_at)
       VALUES (?, ?, ?, ?, ?, 'draft', ?, ?)`
    ).run(
      id,
      parsed.data.district,
      parsed.data.authority_type,
      parsed.data.source,
      parsed.data.is_fallback ? 1 : 0,
      JSON.stringify(parsed.data.rules),
      new Date().toISOString()
    );
    res.status(201).json({ id, status: 'draft' });
  });

  app.post('/api/v1/admin/rule-sets/:id/publish', requireAdmin, (req, res) => {
    const info = db
      .prepare(`UPDATE rule_sets SET status = 'published', published_at = ? WHERE id = ?`)
      .run(new Date().toISOString(), req.params.id);
    if (info.changes === 0) return sendError(res, 404, 'not_found', 'Rule set not found');
    res.json({ id: req.params.id, status: 'published' });
  });

  app.get('/api/v1/admin/accounts', requireAdmin, (_req, res) => {
    const rows = db.prepare('SELECT * FROM accounts ORDER BY created_at DESC').all();
    res.json({ accounts: rows });
  });

  app.patch('/api/v1/admin/accounts', requireAdmin, (req, res) => {
    const schema = z.object({
      account_id: z.string(),
      verified: z.boolean().optional(),
      suspended: z.boolean().optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return sendError(res, 422, 'validation_failed', 'Invalid account patch');
    const acc = db.prepare('SELECT * FROM accounts WHERE id = ?').get(parsed.data.account_id) as Record<string, unknown> | undefined;
    if (!acc) return sendError(res, 404, 'not_found', 'Account not found');
    db.prepare('UPDATE accounts SET verified = ?, suspended = ? WHERE id = ?').run(
      parsed.data.verified !== undefined ? (parsed.data.verified ? 1 : 0) : acc.verified,
      parsed.data.suspended !== undefined ? (parsed.data.suspended ? 1 : 0) : acc.suspended,
      parsed.data.account_id
    );
    res.json({ account: db.prepare('SELECT * FROM accounts WHERE id = ?').get(parsed.data.account_id) });
  });

  app.get('/api/v1/admin/reviews', requireAdmin, (_req, res) => {
    const rows = db.prepare('SELECT * FROM reviews ORDER BY created_at DESC').all();
    res.json({ reviews: rows });
  });

  app.post('/api/v1/admin/reviews', requireAdmin, (req, res) => {
    const schema = z.object({
      project_id: z.string(),
      status: z.enum(['pending', 'approved', 'changes_requested']),
      engineer_notes: z.string().optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return sendError(res, 422, 'validation_failed', 'Invalid review payload');
    const prj = db.prepare('SELECT account_id FROM projects WHERE id = ?').get(parsed.data.project_id) as
      | { account_id: string }
      | undefined;
    if (!prj) return sendError(res, 404, 'not_found', 'Project not found');
    const id = uid('rev');
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO reviews (id, account_id, project_id, status, engineer_notes, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(id, prj.account_id, parsed.data.project_id, parsed.data.status, parsed.data.engineer_notes ?? null, now, now);
    res.status(201).json({ id, status: parsed.data.status });
  });

  app.get('/api/v1/admin/costs', requireAdmin, (_req, res) => {
    const byProject = db
      .prepare(
        `SELECT project_id, SUM(input_tokens) as input_tokens, SUM(output_tokens) as output_tokens, SUM(cost_paise) as cost_paise
         FROM usage_events GROUP BY project_id`
      )
      .all();
    res.json({ costs_by_project: byProject });
  });

  return { app, db };
}

function getScopedProject(db: DatabaseSync, id: string, accountId: string) {
  return db
    .prepare('SELECT * FROM projects WHERE id = ? AND account_id = ? AND archived = 0')
    .get(id, accountId) as Record<string, unknown> | undefined;
}

function getLatestModelVersion(db: DatabaseSync, projectId: string, accountId: string) {
  return db
    .prepare('SELECT * FROM model_versions WHERE project_id = ? AND account_id = ? ORDER BY version DESC LIMIT 1')
    .get(projectId, accountId) as
    | {
        id: string;
        version: number;
        schema_version: string;
        building_model_json: string;
        vastu_report_json: string;
        structure_draft_json: string;
      }
    | undefined;
}

function formatProject(row: Record<string, unknown>) {
  return {
    id: row.id,
    account_id: row.account_id,
    name: row.name,
    building_type: row.building_type,
    location: { district: row.district, place: row.place },
    plot: JSON.parse(row.plot_json as string),
    floors: JSON.parse(row.floors_json as string),
    rooms: JSON.parse(row.rooms_json as string),
    vastu_mode: row.vastu_mode,
    finish_level: row.finish_level,
    status: row.status,
    selected_layout_id: row.selected_layout_id,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}
