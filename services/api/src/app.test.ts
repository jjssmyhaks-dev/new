import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { spawn, ChildProcess } from 'node:child_process';
import path from 'node:path';
import ExcelJS from 'exceljs';
import { createDatabase } from './db.js';
import { createApp } from './app.js';

let geomProc: ChildProcess;
let app: ReturnType<typeof createApp>['app'];

beforeAll(async () => {
  const geomDir = path.resolve(process.cwd(), '../geometry');
  geomProc = spawn('python3', ['-m', 'uvicorn', 'main:app', '--host', '127.0.0.1', '--port', '8011'], {
    cwd: geomDir,
    stdio: 'ignore',
  });

  // Wait for geometry service health
  process.env.GEOMETRY_URL = 'http://127.0.0.1:8011';
  for (let i = 0; i < 30; i++) {
    try {
      const r = await fetch('http://127.0.0.1:8011/health');
      if (r.ok) break;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 250));
  }

  const db = createDatabase(':memory:');
  app = createApp(db).app;
}, 15000);

afterAll(() => {
  if (geomProc) geomProc.kill();
});

describe('Odisha Build API v1', () => {
  let secondAccountToken = '';
  let projectId = '';

  it('lists Odisha locations and plans publicly', async () => {
    const loc = await request(app).get('/api/v1/locations');
    expect(loc.status).toBe(200);
    expect(loc.body.locations).toHaveLength(5);

    const plans = await request(app).get('/api/v1/plans');
    expect(plans.status).toBe(200);
    expect(plans.body.plans.map((p: { code: string }) => p.code)).toContain('starter');
  });

  it('enforces auth and creates a new B2B account', async () => {
    const unauth = await request(app).get('/api/v1/projects');
    expect(unauth.status).toBe(401);

    const acc = await request(app)
      .post('/api/v1/accounts')
      .set('Authorization', 'Bearer acc2-token')
      .send({
        business_name: 'Puri Coast Builders',
        role: 'contractor',
        phone: '+919437099887',
        district: 'puri',
      });
    expect(acc.status).toBe(201);
    secondAccountToken = 'acc2-token';
  });

  it('validates bad project input with 422', async () => {
    const bad = await request(app)
      .post('/api/v1/projects')
      .set('Authorization', 'Bearer demo-token')
      .send({ name: 'X' });
    expect(bad.status).toBe(422);
    expect(bad.body.code).toBe('validation_failed');
  });

  it('creates project, enforces free-tier project limit, and blocks cross-account access', async () => {
    const res = await request(app)
      .post('/api/v1/projects')
      .set('Authorization', 'Bearer demo-token')
      .send({
        name: 'Das Residence',
        building_type: 'house',
        location: { district: 'khordha', place: 'Jatni' },
        plot: { points_mm: [[0, 0], [9000, 0], [9000, 12000], [0, 12000]], road_side: 'east' },
        floors: { count: 2, stilt: false },
        rooms: { bedroom: 3, bathroom: 3, kitchen: 1, living: 1, pooja: 1 },
        vastu_mode: 'strict',
        finish_level: 'standard',
      });
    expect(res.status).toBe(201);
    projectId = res.body.project.id;

    // 2nd project on Free plan -> 402 plan_limit_reached
    const second = await request(app)
      .post('/api/v1/projects')
      .set('Authorization', 'Bearer demo-token')
      .send({
        name: 'Second Project',
        building_type: 'house',
        location: { district: 'khordha', place: 'Jatni' },
        plot: { points_mm: [[0, 0], [9000, 0], [9000, 12000], [0, 12000]], road_side: 'east' },
      });
    expect(second.status).toBe(402);
    expect(second.body.code).toBe('plan_limit_reached');

    // Cross-account access -> 404
    const cross = await request(app)
      .get(`/api/v1/projects/${projectId}`)
      .set('Authorization', `Bearer ${secondAccountToken}`);
    expect(cross.status).toBe(404);
  });

  it('runs rules, generation, layout selection, estimate, and blocks 3D on free plan', async () => {
    const rules = await request(app)
      .get(`/api/v1/projects/${projectId}/rules`)
      .set('Authorization', 'Bearer demo-token');
    expect(rules.status).toBe(200);
    expect(rules.body.authority_type).toContain('BDA');

    const gen = await request(app)
      .post(`/api/v1/projects/${projectId}/generate`)
      .set('Authorization', 'Bearer demo-token')
      .set('Idempotency-Key', 'idem-1');
    expect(gen.status).toBe(202);
    expect(gen.body.candidates_count).toBe(3);

    const layouts = await request(app)
      .get(`/api/v1/projects/${projectId}/layouts`)
      .set('Authorization', 'Bearer demo-token');
    expect(layouts.status).toBe(200);
    const candId = layouts.body.candidates[0].layout_id;

    const sel = await request(app)
      .post(`/api/v1/projects/${projectId}/layouts/${candId}/select`)
      .set('Authorization', 'Bearer demo-token');
    expect(sel.status).toBe(200);
    expect(sel.body.version).toBe(1);
    expect(sel.body.estimate.grand_total_paise).toBeGreaterThan(0);

    // 3D blocked on free plan
    const scene = await request(app)
      .get(`/api/v1/projects/${projectId}/scene`)
      .set('Authorization', 'Bearer demo-token');
    expect(scene.status).toBe(403);
    expect(scene.body.code).toBe('feature_not_in_plan');
  });

  it('supports model edits, version conflict detection, chat edits, and Excel export matching screen totals', async () => {
    const edit = await request(app)
      .post(`/api/v1/projects/${projectId}/model/edits`)
      .set('Authorization', 'Bearer demo-token')
      .send({
        base_version: 1,
        edits: [{ op: 'move_wall', wall_id: 'w_l0_h1', offset_mm: 300 }],
      });
    expect(edit.status).toBe(200);
    expect(edit.body.version).toBe(2);

    // Stale base_version -> 409 version_conflict
    const conflict = await request(app)
      .post(`/api/v1/projects/${projectId}/model/edits`)
      .set('Authorization', 'Bearer demo-token')
      .send({
        base_version: 1,
        edits: [{ op: 'move_wall', wall_id: 'w_l0_h1', offset_mm: 300 }],
      });
    expect(conflict.status).toBe(409);
    expect(conflict.body.code).toBe('version_conflict');

    // Export Excel BOQ and verify totals match screen
    const est = await request(app)
      .get(`/api/v1/projects/${projectId}/estimate`)
      .set('Authorization', 'Bearer demo-token');
    const screenGrandTotalInr = Math.round(est.body.totals.grand_total_paise / 100);

    const exp = await request(app)
      .post(`/api/v1/projects/${projectId}/exports`)
      .set('Authorization', 'Bearer demo-token')
      .send({ kind: 'boq_xlsx' });
    expect(exp.status).toBe(201);

    const dl = await request(app)
      .get(exp.body.download_url)
      .set('Authorization', 'Bearer demo-token')
      .responseType('arraybuffer');
    expect(dl.status).toBe(200);

    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(dl.body);
    const summary = wb.getWorksheet('Summary')!;
    let excelGrandTotal = 0;
    summary.eachRow((r) => {
      if (r.getCell(1).value === 'Grand Total (INR)') {
        excelGrandTotal = Number(r.getCell(2).value);
      }
    });
    expect(excelGrandTotal).toBe(screenGrandTotalInr);
  });

  it('unlocks 3D & structure after upgrading to Starter plan and supports public shares', async () => {
    const sub = await request(app)
      .post('/api/v1/subscriptions')
      .set('Authorization', 'Bearer demo-token')
      .send({ plan_code: 'starter' });
    expect(sub.status).toBe(201);

    const scene = await request(app)
      .get(`/api/v1/projects/${projectId}/scene`)
      .set('Authorization', 'Bearer demo-token');
    expect(scene.status).toBe(200);
    expect(scene.body.structure.requires_engineer_signoff).toBe(true);

    const share = await request(app)
      .post(`/api/v1/projects/${projectId}/shares`)
      .set('Authorization', 'Bearer demo-token')
      .send({ expires_in_days: 7 });
    expect(share.status).toBe(201);

    const pub = await request(app).get(`/api/v1/public/shares/${share.body.token}`);
    expect(pub.status).toBe(200);
    expect(pub.body.read_only).toBe(true);
  });
});
