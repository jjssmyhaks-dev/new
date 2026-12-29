import fs from 'node:fs';
import path from 'node:path';
import PDFDocument from 'pdfkit';
import ExcelJS from 'exceljs';
import { BoqLine, EstimateTotals } from './estimation.js';

function formatInr(paise: number): string {
  const rupees = Math.round(paise / 100);
  return `Rs ${rupees.toLocaleString('en-IN')}`;
}

export async function exportPlanPdf(params: {
  outPath: string;
  project: { name: string; district: string; place: string; building_type: string; vastu_mode: string };
  version: number;
  model: {
    buildable_box_mm: { x_mm: number; y_mm: number; width_mm: number; depth_mm: number };
    levels: Array<{
      level: number;
      name: string;
      rooms: Array<{ id: string; label: string; x_mm: number; y_mm: number; width_mm: number; depth_mm: number; zone?: string }>;
      walls: Array<{ x1_mm: number; y1_mm: number; x2_mm: number; y2_mm: number; is_external: boolean }>;
    }>;
  };
  totals: EstimateTotals;
}): Promise<void> {
  fs.mkdirSync(path.dirname(params.outPath), { recursive: true });
  await new Promise<void>((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 40 });
    const stream = fs.createWriteStream(params.outPath);
    doc.pipe(stream);

    doc.fontSize(16).text(`${params.project.name} — 2D Floor Plan (v${params.version})`, { align: 'left' });
    doc
      .fontSize(9)
      .fillColor('#555555')
      .text(
        `Location: ${params.project.place}, ${params.project.district.toUpperCase()}, Odisha | Type: ${params.project.building_type} | Vastu: ${params.project.vastu_mode}`
      );
    doc.text(
      `Built-up: ${params.totals.built_up_sqft} sq.ft (${params.totals.built_up_sqm} sq.m) | Estimated Total: ${formatInr(params.totals.grand_total_paise)}`
    );
    doc.moveDown(0.5);

    const lvl = params.model.levels[0];
    if (lvl) {
      doc.fontSize(11).fillColor('#111111').text(lvl.name);
      const box = params.model.buildable_box_mm;
      const drawW = 480;
      const drawH = 340;
      const scale = Math.min(drawW / Math.max(box.width_mm, 1), drawH / Math.max(box.depth_mm, 1));
      const originX = 55;
      const originY = 140;

      // Draw rooms
      for (const r of lvl.rooms) {
        const rx = originX + (r.x_mm - box.x_mm) * scale;
        const ry = originY + (r.y_mm - box.y_mm) * scale;
        const rw = r.width_mm * scale;
        const rh = r.depth_mm * scale;
        doc.rect(rx, ry, rw, rh).fillAndStroke('#F8F7F4', '#CCCCCC');
        doc.fillColor('#222222').fontSize(8).text(r.label, rx + 4, ry + 6, { width: rw - 8 });
        doc
          .fillColor('#666666')
          .fontSize(7)
          .text(`${(r.width_mm / 1000).toFixed(1)}m x ${(r.depth_mm / 1000).toFixed(1)}m (${r.zone || ''})`, rx + 4, ry + 18, {
            width: rw - 8,
          });
      }

      // Draw walls
      for (const w of lvl.walls) {
        const x1 = originX + (w.x1_mm - box.x_mm) * scale;
        const y1 = originY + (w.y1_mm - box.y_mm) * scale;
        const x2 = originX + (w.x2_mm - box.x_mm) * scale;
        const y2 = originY + (w.y2_mm - box.y_mm) * scale;
        doc.lineWidth(w.is_external ? 2.2 : 1.0).strokeColor('#1F2937').moveTo(x1, y1).lineTo(x2, y2).stroke();
      }
    }

    doc
      .fontSize(8)
      .fillColor('#991B1B')
      .text(
        'DRAFT — Preliminary planning & structural layout only. Requires licensed structural engineer sign-off before construction.',
        40,
        760
      );

    doc.end();
    stream.on('finish', resolve);
    stream.on('error', reject);
  });
}

export async function exportReportPdf(params: {
  outPath: string;
  project: { name: string; district: string; place: string; building_type: string; vastu_mode: string };
  version: number;
  boq: BoqLine[];
  totals: EstimateTotals;
  vastuOverall: number;
}): Promise<void> {
  fs.mkdirSync(path.dirname(params.outPath), { recursive: true });
  await new Promise<void>((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 40 });
    const stream = fs.createWriteStream(params.outPath);
    doc.pipe(stream);

    doc.fontSize(16).fillColor('#111111').text(`${params.project.name} — Estimate & Vastu Report (v${params.version})`);
    doc.fontSize(9).fillColor('#555555').text(`Odisha District: ${params.project.district.toUpperCase()} (${params.project.place}) | Vastu Score: ${params.vastuOverall}/100`);
    doc.moveDown(0.8);

    doc.fontSize(11).fillColor('#111111').text('Cost Summary');
    doc.fontSize(9).text(`Built-up Area: ${params.totals.built_up_sqft} sq.ft (${params.totals.built_up_sqm} sq.m)`);
    doc.text(`Material Cost: ${formatInr(params.totals.material_paise)}`);
    doc.text(`Labour Cost: ${formatInr(params.totals.labour_paise)}`);
    doc.text(`Base Subtotal: ${formatInr(params.totals.subtotal_paise)}`);
    doc.text(`Contractor Margin (${(params.totals.margin_bps / 100).toFixed(1)}%): ${formatInr(params.totals.margin_paise)}`);
    doc.text(`Contingency (${(params.totals.contingency_bps / 100).toFixed(1)}%): ${formatInr(params.totals.contingency_paise)}`);
    doc.text(`GST (${(params.totals.gst_bps / 100).toFixed(1)}%): ${formatInr(params.totals.gst_paise)}`);
    doc.fontSize(11).text(`Grand Total: ${formatInr(params.totals.grand_total_paise)} (${formatInr(params.totals.cost_per_sqft_paise)}/sq.ft)`);
    doc.moveDown(0.8);

    doc.fontSize(11).text('Bill of Quantities (BOQ)');
    doc.moveDown(0.3);
    for (const line of params.boq) {
      doc
        .fontSize(8.5)
        .fillColor('#222222')
        .text(`${line.name} — ${line.quantity} ${line.unit} @ ${formatInr(line.effective_rate_paise)} = ${formatInr(line.amount_paise)} (Rate date: ${line.rate_date})`);
    }

    doc
      .fontSize(8)
      .fillColor('#991B1B')
      .text(
        'DRAFT — Preliminary planning & structural layout only. Requires licensed structural engineer sign-off before construction.',
        40,
        760
      );

    doc.end();
    stream.on('finish', resolve);
    stream.on('error', reject);
  });
}

export async function exportBoqXlsx(params: {
  outPath: string;
  project: { name: string; district: string; place: string };
  version: number;
  boq: BoqLine[];
  totals: EstimateTotals;
}): Promise<void> {
  fs.mkdirSync(path.dirname(params.outPath), { recursive: true });
  const wb = new ExcelJS.Workbook();
  const summary = wb.addWorksheet('Summary');
  summary.columns = [
    { header: 'Metric', key: 'metric', width: 34 },
    { header: 'Value', key: 'value', width: 24 },
  ];
  summary.addRows([
    { metric: 'Project', value: params.project.name },
    { metric: 'Location', value: `${params.project.place}, ${params.project.district}` },
    { metric: 'Model Version', value: `v${params.version}` },
    { metric: 'Built-up Area (sq.ft)', value: params.totals.built_up_sqft },
    { metric: 'Material Total (INR)', value: Math.round(params.totals.material_paise / 100) },
    { metric: 'Labour Total (INR)', value: Math.round(params.totals.labour_paise / 100) },
    { metric: 'Subtotal (INR)', value: Math.round(params.totals.subtotal_paise / 100) },
    { metric: 'Margin (INR)', value: Math.round(params.totals.margin_paise / 100) },
    { metric: 'Contingency (INR)', value: Math.round(params.totals.contingency_paise / 100) },
    { metric: 'GST (INR)', value: Math.round(params.totals.gst_paise / 100) },
    { metric: 'Grand Total (INR)', value: Math.round(params.totals.grand_total_paise / 100) },
    { metric: 'Cost per sq.ft (INR)', value: Math.round(params.totals.cost_per_sqft_paise / 100) },
    { metric: 'Notice', value: 'DRAFT — Requires licensed structural engineer sign-off' },
  ]);

  const sheet = wb.addWorksheet('BOQ');
  sheet.columns = [
    { header: 'Code', key: 'code', width: 20 },
    { header: 'Item', key: 'name', width: 38 },
    { header: 'Category', key: 'category', width: 12 },
    { header: 'Qty', key: 'quantity', width: 12 },
    { header: 'Unit', key: 'unit', width: 10 },
    { header: 'Rate (INR)', key: 'rate_inr', width: 14 },
    { header: 'Amount (INR)', key: 'amount_inr', width: 16 },
    { header: 'Rate Date', key: 'rate_date', width: 14 },
    { header: 'Rate Source', key: 'rate_source', width: 36 },
  ];
  for (const line of params.boq) {
    sheet.addRow({
      code: line.code,
      name: line.name,
      category: line.category,
      quantity: line.quantity,
      unit: line.unit,
      rate_inr: Math.round(line.effective_rate_paise / 100),
      amount_inr: Math.round(line.amount_paise / 100),
      rate_date: line.rate_date,
      rate_source: line.rate_source,
    });
  }

  await wb.xlsx.writeFile(params.outPath);
}
