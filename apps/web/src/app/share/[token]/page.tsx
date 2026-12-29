"use client";

import React, { useEffect, useState } from "react";
import { useParams } from "next/navigation";
import { AlertTriangle } from "lucide-react";
import { LevelData, Plan2D } from "../../../components/Plan2D";
import { formatInr } from "../../../lib/api";

export default function PublicSharePage() {
  const params = useParams<{ token: string }>();
  const [data, setData] = useState<{
    draft_notice: string;
    project: { name: string; district: string; place: string; plot: { points_mm: number[][]; road_side: string } };
    version: number;
    model: { buildable_box_mm: { x_mm: number; y_mm: number; width_mm: number; depth_mm: number }; levels: LevelData[] };
    vastu: { overall_score: number };
    estimate: { grand_total_paise: number; built_up_sqft: number; cost_per_sqft_paise: number };
    boq: Array<{ code: string; name: string; quantity: number; unit: string; amount_paise: number }>;
  } | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    fetch(`/api/v1/public/shares/${params.token}`)
      .then(async (r) => {
        if (!r.ok) throw new Error("Share link is invalid, expired, or revoked.");
        return r.json();
      })
      .then(setData)
      .catch((e) => setErr((e as Error).message));
  }, [params.token]);

  if (err) {
    return (
      <main className="workspace" style={{ margin: "40px auto", maxWidth: 680 }}>
        <div className="card card-pad">{err}</div>
      </main>
    );
  }

  if (!data) {
    return (
      <main className="workspace" style={{ margin: "40px auto", maxWidth: 680 }}>
        <div className="card card-pad">Loading shared project...</div>
      </main>
    );
  }

  return (
    <main className="workspace" style={{ margin: "0 auto", maxWidth: 1080 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 12 }}>
        <div>
          <span className="badge badge-neutral">Read-Only Client View · v{data.version}</span>
          <h1 style={{ fontSize: 24, fontWeight: 800, marginTop: 6 }}>{data.project.name}</h1>
          <p style={{ color: "var(--text-secondary)", fontSize: 13.5 }}>
            {data.project.place}, {data.project.district.toUpperCase()}, Odisha · Vastu Score: {data.vastu?.overall_score}/100
          </p>
        </div>
        {data.estimate && (
          <div style={{ textAlign: "right" }}>
            <div style={{ fontSize: 12, color: "var(--text-secondary)" }}>ESTIMATED TOTAL</div>
            <div className="mono" style={{ fontSize: 22, fontWeight: 800, color: "var(--accent)" }}>
              {formatInr(data.estimate.grand_total_paise)}
            </div>
            <div className="mono" style={{ fontSize: 12, color: "var(--text-secondary)" }}>
              {data.estimate.built_up_sqft} sq.ft ({formatInr(data.estimate.cost_per_sqft_paise)}/sq.ft)
            </div>
          </div>
        )}
      </div>

      <div className="draft-banner">
        <AlertTriangle size={16} />
        <span>{data.draft_notice}</span>
      </div>

      {data.model?.levels?.[0] && (
        <div className="card card-pad">
          <Plan2D
            plotPointsMm={data.project.plot.points_mm}
            roadSide={data.project.plot.road_side}
            buildableBoxMm={data.model.buildable_box_mm}
            level={data.model.levels[0]}
          />
        </div>
      )}

      {data.boq && data.boq.length > 0 && (
        <div className="card table-wrap">
          <table className="boq-table">
            <thead>
              <tr>
                <th>Item</th>
                <th>Quantity</th>
                <th>Unit</th>
                <th>Amount (₹)</th>
              </tr>
            </thead>
            <tbody>
              {data.boq.map((line) => (
                <tr key={line.code}>
                  <td>{line.name}</td>
                  <td className="mono">{line.quantity}</td>
                  <td>{line.unit}</td>
                  <td className="mono" style={{ fontWeight: 700 }}>{formatInr(line.amount_paise)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </main>
  );
}
