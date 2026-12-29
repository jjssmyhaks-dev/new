"use client";

import React, { useEffect, useState } from "react";
import { ShieldCheck } from "lucide-react";
import { TopNav } from "../../components/TopNav";
import { apiFetch, formatInr } from "../../lib/api";

export default function AdminPage() {
  const [rates, setRates] = useState<Array<{ id: string; district: string; effective_date: string; source: string; status: string }>>([]);
  const [rules, setRules] = useState<Array<{ id: string; district: string; authority_type: string; is_fallback: number; status: string }>>([]);
  const [accounts, setAccounts] = useState<Array<{ id: string; business_name: string; district: string; role: string; verified: number; suspended: number }>>([]);
  const [costs, setCosts] = useState<Array<{ project_id: string; input_tokens: number; output_tokens: number; cost_paise: number }>>([]);
  const [msg, setMsg] = useState<string | null>(null);

  async function load() {
    try {
      const [rt, rs, acc, c] = await Promise.all([
        apiFetch<{ rate_tables: typeof rates }>("/admin/rate-tables"),
        apiFetch<{ rule_sets: typeof rules }>("/admin/rule-sets"),
        apiFetch<{ accounts: typeof accounts }>("/admin/accounts"),
        apiFetch<{ costs_by_project: typeof costs }>("/admin/costs"),
      ]);
      setRates(rt.rate_tables);
      setRules(rs.rule_sets);
      setAccounts(acc.accounts);
      setCosts(c.costs_by_project);
    } catch (e) {
      setMsg((e as Error).message);
    }
  }

  useEffect(() => {
    load();
  }, []);

  async function toggleSuspend(accountId: string, curSuspended: number) {
    await apiFetch("/admin/accounts", {
      method: "PATCH",
      body: JSON.stringify({ account_id: accountId, suspended: curSuspended === 0 }),
    });
    await load();
    setMsg("Updated account status.");
  }

  return (
    <>
      <TopNav planName="Admin" isAdmin />
      <main className="workspace" style={{ margin: "0 auto" }}>
        <div>
          <h1 style={{ fontSize: 24, fontWeight: 800 }}>Admin Operations Console</h1>
          <p style={{ color: "var(--text-secondary)", fontSize: 14 }}>
            Manage Odisha district rate tables, bylaw rule sets, B2B accounts, and AI token costs without a code release.
          </p>
        </div>

        {msg && (
          <div className="draft-banner" style={{ background: "var(--success-soft)", borderColor: "var(--success)", color: "var(--success)" }}>
            <ShieldCheck size={16} />
            <span>{msg}</span>
          </div>
        )}

        <div className="grid-2">
          <div className="card card-pad">
            <h2 style={{ fontSize: 16, fontWeight: 700, marginBottom: 10 }}>Published District Rate Tables</h2>
            <table className="boq-table">
              <thead>
                <tr>
                  <th>District</th>
                  <th>Effective</th>
                  <th>Source</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {rates.map((r) => (
                  <tr key={r.id}>
                    <td style={{ fontWeight: 600 }}>{r.district.toUpperCase()}</td>
                    <td className="mono">{r.effective_date}</td>
                    <td style={{ fontSize: 12 }}>{r.source}</td>
                    <td><span className="badge badge-success">{r.status}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="card card-pad">
            <h2 style={{ fontSize: 16, fontWeight: 700, marginBottom: 10 }}>Bylaw Rule Sets</h2>
            <table className="boq-table">
              <thead>
                <tr>
                  <th>District</th>
                  <th>Authority</th>
                  <th>Fallback</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {rules.map((r) => (
                  <tr key={r.id}>
                    <td style={{ fontWeight: 600 }}>{r.district.toUpperCase()}</td>
                    <td style={{ fontSize: 12 }}>{r.authority_type}</td>
                    <td>{r.is_fallback ? <span className="badge badge-warning">Fallback</span> : "Official"}</td>
                    <td><span className="badge badge-success">{r.status}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        <div className="grid-2">
          <div className="card card-pad">
            <h2 style={{ fontSize: 16, fontWeight: 700, marginBottom: 10 }}>B2B Accounts</h2>
            <table className="boq-table">
              <thead>
                <tr>
                  <th>Business</th>
                  <th>Role</th>
                  <th>District</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody>
                {accounts.map((a) => (
                  <tr key={a.id}>
                    <td style={{ fontWeight: 600 }}>{a.business_name}</td>
                    <td>{a.role}</td>
                    <td>{a.district.toUpperCase()}</td>
                    <td>
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={() => toggleSuspend(a.id, a.suspended)}
                      >
                        {a.suspended ? "Unsuspend" : "Suspend"}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="card card-pad">
            <h2 style={{ fontSize: 16, fontWeight: 700, marginBottom: 10 }}>AI Token Cost per Project</h2>
            <table className="boq-table">
              <thead>
                <tr>
                  <th>Project ID</th>
                  <th>Input / Output Tokens</th>
                  <th>Cost</th>
                </tr>
              </thead>
              <tbody>
                {costs.map((c, idx) => (
                  <tr key={idx}>
                    <td className="mono">{c.project_id || "Account-level"}</td>
                    <td className="mono">{c.input_tokens} / {c.output_tokens}</td>
                    <td className="mono" style={{ fontWeight: 700 }}>{formatInr(c.cost_paise)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </main>
    </>
  );
}
