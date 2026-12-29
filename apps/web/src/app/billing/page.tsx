"use client";

import React, { useEffect, useState } from "react";
import { Check, CreditCard, Receipt } from "lucide-react";
import { TopNav } from "../../components/TopNav";
import { apiFetch, formatInr } from "../../lib/api";

interface PlanItem {
  code: string;
  name: string;
  price_paise: number;
  monthly_project_limit: number;
  has_3d: boolean;
  has_structure: boolean;
  description: string;
}

export default function BillingPage() {
  const [plans, setPlans] = useState<PlanItem[]>([]);
  const [me, setMe] = useState<{ account: { business_name: string }; plan: PlanItem } | null>(null);
  const [usage, setUsage] = useState<{ projects_used: number; projects_limit: number; chat_edits_used: number; ai_usage: { cost_paise: number } } | null>(null);
  const [invoices, setInvoices] = useState<Array<{ id: string; plan_code: string; total_paise: number; status: string; created_at: string }>>([]);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function load() {
    const [p, m, u, inv] = await Promise.all([
      apiFetch<{ plans: PlanItem[] }>("/plans"),
      apiFetch<{ account: { business_name: string }; plan: PlanItem }>("/me"),
      apiFetch<{ projects_used: number; projects_limit: number; chat_edits_used: number; ai_usage: { cost_paise: number } }>("/usage"),
      apiFetch<{ invoices: Array<{ id: string; plan_code: string; total_paise: number; status: string; created_at: string }> }>("/invoices"),
    ]);
    setPlans(p.plans);
    setMe(m);
    setUsage(u);
    setInvoices(inv.invoices);
  }

  useEffect(() => {
    load();
  }, []);

  async function handleSubscribe(code: string) {
    setBusy(true);
    setMsg(null);
    try {
      await apiFetch("/subscriptions", {
        method: "POST",
        body: JSON.stringify({ plan_code: code }),
      });
      await load();
      setMsg(`Switched to ${code.toUpperCase()} plan. GST invoice generated.`);
    } catch (e) {
      setMsg((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <TopNav businessName={me?.account.business_name} planName={me?.plan.name} />
      <main className="workspace" style={{ margin: "0 auto" }}>
        <div>
          <h1 style={{ fontSize: 24, fontWeight: 800 }}>Plans, Usage & GST Billing</h1>
          <p style={{ color: "var(--text-secondary)", fontSize: 14 }}>
            Prices in INR per month, excluding 18% GST. Upgrade to unlock 3D orbit view and preliminary column grids.
          </p>
        </div>

        {msg && (
          <div className="draft-banner" style={{ background: "var(--success-soft)", borderColor: "var(--success)", color: "var(--success)" }}>
            <CreditCard size={16} />
            <span>{msg}</span>
          </div>
        )}

        {usage && (
          <div className="grid-3">
            <div className="card card-pad">
              <div style={{ fontSize: 12, color: "var(--text-secondary)" }}>Active Projects</div>
              <div className="mono" style={{ fontSize: 22, fontWeight: 800 }}>
                {usage.projects_used} / {usage.projects_limit}
              </div>
            </div>
            <div className="card card-pad">
              <div style={{ fontSize: 12, color: "var(--text-secondary)" }}>Chat Design Edits</div>
              <div className="mono" style={{ fontSize: 22, fontWeight: 800 }}>{usage.chat_edits_used}</div>
            </div>
            <div className="card card-pad">
              <div style={{ fontSize: 12, color: "var(--text-secondary)" }}>AI Cost Logged</div>
              <div className="mono" style={{ fontSize: 22, fontWeight: 800 }}>{formatInr(usage.ai_usage?.cost_paise || 0)}</div>
            </div>
          </div>
        )}

        <div className="grid-3">
          {plans.map((p) => {
            const isCurrent = me?.plan.code === p.code;
            return (
              <div key={p.code} className="card card-pad" style={{ display: "flex", flexDirection: "column", justifyContent: "space-between", gap: 14 }}>
                <div>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                    <h2 style={{ fontSize: 17, fontWeight: 800 }}>{p.name}</h2>
                    {isCurrent && <span className="badge badge-success">Active</span>}
                  </div>
                  <div className="mono" style={{ fontSize: 24, fontWeight: 800, marginTop: 6, color: "var(--accent)" }}>
                    {p.code === "enterprise" ? "Custom" : `${formatInr(p.price_paise)}/mo`}
                  </div>
                  <p style={{ fontSize: 13, color: "var(--text-secondary)", marginTop: 6 }}>{p.description}</p>
                  <ul style={{ listStyle: "none", marginTop: 12, display: "flex", flexDirection: "column", gap: 6, fontSize: 13 }}>
                    <li><Check size={13} style={{ display: "inline", marginRight: 5, color: "var(--success)" }} />Up to {p.monthly_project_limit} projects/mo</li>
                    <li><Check size={13} style={{ display: "inline", marginRight: 5, color: "var(--success)" }} />{p.has_3d ? "3D Orbit View & Column Grid" : "2D Plan & BOQ only"}</li>
                  </ul>
                </div>

                {p.code !== "free" && p.code !== "enterprise" && (
                  <button
                    type="button"
                    className={`btn ${isCurrent ? "btn-secondary" : "btn-primary"}`}
                    disabled={busy || isCurrent}
                    onClick={() => handleSubscribe(p.code)}
                  >
                    {isCurrent ? "Current Plan" : `Choose ${p.name}`}
                  </button>
                )}
              </div>
            );
          })}
        </div>

        <div className="card card-pad">
          <div style={{ display: "flex", alignItems: "center", gap: 8, fontWeight: 700, marginBottom: 10 }}>
            <Receipt size={16} /> GST Invoices
          </div>
          {invoices.length === 0 ? (
            <div style={{ fontSize: 13, color: "var(--text-secondary)" }}>No invoices yet.</div>
          ) : (
            <table className="boq-table">
              <thead>
                <tr>
                  <th>Invoice ID</th>
                  <th>Plan</th>
                  <th>Total (incl. 18% GST)</th>
                  <th>Status</th>
                  <th>Date</th>
                </tr>
              </thead>
              <tbody>
                {invoices.map((inv) => (
                  <tr key={inv.id}>
                    <td className="mono">{inv.id}</td>
                    <td>{inv.plan_code.toUpperCase()}</td>
                    <td className="mono">{formatInr(inv.total_paise)}</td>
                    <td><span className="badge badge-success">{inv.status}</span></td>
                    <td>{inv.created_at.slice(0, 10)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </main>
    </>
  );
}
