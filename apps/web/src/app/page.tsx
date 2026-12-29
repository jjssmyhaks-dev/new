"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  Box,
  Calculator,
  Compass,
  Download,
  FileSpreadsheet,
  FileText,
  History,
  Layers,
  Lock,
  MessageSquare,
  Plus,
  Share2,
  Sparkles,
} from "lucide-react";
import { TopNav } from "../components/TopNav";
import { LevelData, Plan2D, WallData } from "../components/Plan2D";
import { View3D } from "../components/View3D";
import { apiFetch, formatInr, setAuthToken } from "../lib/api";

interface AccountInfo {
  user: { full_name: string; is_admin: number };
  account: { id: string; business_name: string; role: string; district: string };
  plan: { code: string; name: string; has_3d: boolean; has_structure: boolean; monthly_project_limit: number };
}

interface Project {
  id: string;
  name: string;
  building_type: "house" | "duplex" | "flat";
  location: { district: string; place: string };
  plot: { points_mm: number[][]; road_side: "north" | "south" | "east" | "west" };
  floors: { count: number; stilt: boolean };
  rooms: { bedroom: number; bathroom: number; kitchen: number; living: number; pooja: number };
  vastu_mode: "strict" | "moderate" | "off";
  finish_level: "economy" | "standard" | "premium";
  status: string;
  selected_layout_id: string | null;
}

interface Candidate {
  layout_id: string;
  name: string;
  strategy: string;
  scores: Record<string, number>;
  building_model: {
    buildable_box_mm: { x_mm: number; y_mm: number; width_mm: number; depth_mm: number };
    levels: LevelData[];
  };
}

interface BoqLine {
  code: string;
  name: string;
  unit: string;
  category: string;
  quantity: number;
  effective_rate_paise: number;
  overridden: boolean;
  amount_paise: number;
  rate_date: string;
  rate_source: string;
}

interface EstimateTotals {
  built_up_sqm: number;
  built_up_sqft: number;
  material_paise: number;
  labour_paise: number;
  subtotal_paise: number;
  margin_bps: number;
  margin_paise: number;
  contingency_bps: number;
  contingency_paise: number;
  gst_bps: number;
  gst_paise: number;
  grand_total_paise: number;
  range_low_paise: number;
  range_high_paise: number;
  cost_per_sqft_paise: number;
}

export default function StudioPage() {
  const [me, setMe] = useState<AccountInfo | null>(null);
  const [projects, setProjects] = useState<Project[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<"layouts" | "plan2d" | "estimate" | "view3d">("layouts");
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Project workspace states
  const [rulesInfo, setRulesInfo] = useState<Record<string, unknown> | null>(null);
  const [candidates, setCandidates] = useState<Candidate[]>([]);
  const [modelVersion, setModelVersion] = useState<number>(1);
  const [model, setModel] = useState<Candidate["building_model"] | null>(null);
  const [activeFloor, setActiveFloor] = useState<number>(0);
  const [vastuReport, setVastuReport] = useState<{ overall_score: number; rooms: Array<Record<string, unknown>> } | null>(null);
  const [versions, setVersions] = useState<Array<{ version: number; change_summary: string; created_at: string }>>([]);
  const [selectedWall, setSelectedWall] = useState<WallData | null>(null);
  const [lastDeltaPaise, setLastDeltaPaise] = useState<number | null>(null);

  // Chat edits
  const [chatPrompt, setChatPrompt] = useState("");
  const [proposal, setProposal] = useState<{ proposal_id: string; summary: string } | null>(null);

  // Estimate & BOQ
  const [totals, setTotals] = useState<EstimateTotals | null>(null);
  const [boq, setBoq] = useState<BoqLine[]>([]);
  const [rateEdits, setRateEdits] = useState<Record<string, string>>({});
  const [shareUrl, setShareUrl] = useState<string | null>(null);

  // 3D & Structure
  const [structureDraft, setStructureDraft] = useState<Record<string, unknown> | null>(null);
  const [gated3d, setGated3d] = useState<string | null>(null);

  // Modals
  const [showNewProject, setShowNewProject] = useState(false);
  const [showSignup, setShowSignup] = useState(false);

  // New Project Form (with sensible defaults)
  const [npName, setNpName] = useState("Das Residence");
  const [npType, setNpType] = useState<"house" | "duplex" | "flat">("house");
  const [npDistrict, setNpDistrict] = useState("khordha");
  const [npPlace, setNpPlace] = useState("Jatni");
  const [npWidthM, setNpWidthM] = useState("9");
  const [npDepthM, setNpDepthM] = useState("12");
  const [npRoadSide, setNpRoadSide] = useState<"north" | "south" | "east" | "west">("east");
  const [npFloors, setNpFloors] = useState("2");
  const [npStilt, setNpStilt] = useState(false);
  const [npBed, setNpBed] = useState("3");
  const [npBath, setNpBath] = useState("3");
  const [npKitchen, setNpKitchen] = useState("1");
  const [npLiving, setNpLiving] = useState("1");
  const [npPooja, setNpPooja] = useState("1");
  const [npVastu, setNpVastu] = useState<"strict" | "moderate" | "off">("strict");
  const [npFinish, setNpFinish] = useState<"economy" | "standard" | "premium">("standard");

  // Signup Form
  const [suBiz, setSuBiz] = useState("");
  const [suRole, setSuRole] = useState("contractor");
  const [suPhone, setSuPhone] = useState("");
  const [suDistrict, setSuDistrict] = useState("khordha");

  const activeProject = projects.find((p) => p.id === activeId) || null;

  const loadBootstrap = useCallback(async () => {
    try {
      const [meData, projData] = await Promise.all([
        apiFetch<AccountInfo>("/me"),
        apiFetch<{ projects: Project[] }>("/projects"),
      ]);
      setMe(meData);
      setProjects(projData.projects);
      if (projData.projects.length > 0 && !activeId) {
        setActiveId(projData.projects[0].id);
      }
    } catch (e) {
      setErrorMsg((e as Error).message);
    }
  }, [activeId]);

  const loadProjectDetails = useCallback(async (pid: string) => {
    setErrorMsg(null);
    setShareUrl(null);
    setGated3d(null);
    setStructureDraft(null);
    try {
      const [rInfo, layInfo] = await Promise.all([
        apiFetch<Record<string, unknown>>(`/projects/${pid}/rules`),
        apiFetch<{ candidates: Candidate[] }>(`/projects/${pid}/layouts`),
      ]);
      setRulesInfo(rInfo);
      setCandidates(layInfo.candidates || []);

      try {
        const mod = await apiFetch<{ version: number; model: Candidate["building_model"] }>(
          `/projects/${pid}/model`
        );
        setModelVersion(mod.version);
        setModel(mod.model);
        setActiveFloor(mod.model.levels[0]?.level ?? 0);

        const [vastu, vers, est, boqRes] = await Promise.all([
          apiFetch<{ overall_score: number; rooms: Array<Record<string, unknown>> }>(`/projects/${pid}/vastu`),
          apiFetch<{ versions: Array<{ version: number; change_summary: string; created_at: string }> }>(
            `/projects/${pid}/versions`
          ),
          apiFetch<{ totals: EstimateTotals }>(`/projects/${pid}/estimate`),
          apiFetch<{ lines: BoqLine[] }>(`/projects/${pid}/boq`),
        ]);
        setVastuReport(vastu);
        setVersions(vers.versions);
        setTotals(est.totals);
        setBoq(boqRes.lines);

        // Try loading 3D/Structure (will 403 on Free plan)
        try {
          const struct = await apiFetch<Record<string, unknown>>(`/projects/${pid}/structure`);
          setStructureDraft(struct);
        } catch (err) {
          const e = err as Error & { code?: string };
          if (e.code === "feature_not_in_plan") {
            setGated3d(e.message);
          }
        }
      } catch {
        setModel(null);
        setTotals(null);
        setBoq([]);
        setVastuReport(null);
      }
    } catch (e) {
      setErrorMsg((e as Error).message);
    }
  }, []);

  useEffect(() => {
    loadBootstrap();
  }, [loadBootstrap]);

  useEffect(() => {
    if (activeId) {
      loadProjectDetails(activeId);
    }
  }, [activeId, loadProjectDetails]);

  async function handleCreateProject(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErrorMsg(null);
    try {
      const wMm = Math.round(Number(npWidthM) * 1000);
      const dMm = Math.round(Number(npDepthM) * 1000);
      const res = await apiFetch<{ project: Project }>("/projects", {
        method: "POST",
        body: JSON.stringify({
          name: npName,
          building_type: npType,
          location: { district: npDistrict, place: npPlace },
          plot: {
            points_mm: [
              [0, 0],
              [wMm, 0],
              [wMm, dMm],
              [0, dMm],
            ],
            road_side: npRoadSide,
          },
          floors: { count: Number(npFloors), stilt: npStilt },
          rooms: {
            bedroom: Number(npBed),
            bathroom: Number(npBath),
            kitchen: Number(npKitchen),
            living: Number(npLiving),
            pooja: Number(npPooja),
          },
          vastu_mode: npVastu,
          finish_level: npFinish,
        }),
      });
      setProjects((prev) => [res.project, ...prev]);
      setActiveId(res.project.id);
      setShowNewProject(false);
      setActiveTab("layouts");
      setStatusMsg(`Created "${res.project.name}". Generate layouts to continue.`);
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function handleGenerateLayouts() {
    if (!activeId) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      await apiFetch(`/projects/${activeId}/generate`, {
        method: "POST",
        headers: { "Idempotency-Key": `gen_${activeId}_${Date.now()}` },
      });
      await loadProjectDetails(activeId);
      setStatusMsg("Generated 3 ranked layout candidates.");
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function handleSelectLayout(layoutId: string) {
    if (!activeId) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      await apiFetch(`/projects/${activeId}/layouts/${layoutId}/select`, {
        method: "POST",
      });
      await loadProjectDetails(activeId);
      setActiveTab("plan2d");
      setStatusMsg("Layout selected! Building model & BOQ estimate are ready.");
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function handleMoveWall(offsetMm: number) {
    if (!activeId || !selectedWall) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      const res = await apiFetch<{ version: number; cost_delta_paise: number; warnings: string[] }>(
        `/projects/${activeId}/model/edits`,
        {
          method: "POST",
          body: JSON.stringify({
            base_version: modelVersion,
            edits: [{ op: "move_wall", wall_id: selectedWall.id, offset_mm: offsetMm }],
          }),
        }
      );
      setLastDeltaPaise(res.cost_delta_paise);
      await loadProjectDetails(activeId);
      setStatusMsg(`Saved v${res.version}. Cost delta: ${res.cost_delta_paise >= 0 ? "+" : ""}${formatInr(res.cost_delta_paise)}`);
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function handleProposeChat(e: React.FormEvent) {
    e.preventDefault();
    if (!activeId || !chatPrompt.trim()) return;
    setBusy(true);
    try {
      const prop = await apiFetch<{ proposal_id: string; summary: string }>(`/projects/${activeId}/chat`, {
        method: "POST",
        body: JSON.stringify({ prompt: chatPrompt }),
      });
      setProposal(prop);
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function handleApplyProposal() {
    if (!activeId || !proposal) return;
    setBusy(true);
    try {
      const res = await apiFetch<{ version: number; cost_delta_paise: number }>(
        `/projects/${activeId}/chat/${proposal.proposal_id}/apply`,
        { method: "POST" }
      );
      setLastDeltaPaise(res.cost_delta_paise);
      setProposal(null);
      setChatPrompt("");
      await loadProjectDetails(activeId);
      setStatusMsg(`Applied chat edit (v${res.version}). Cost delta: ${formatInr(res.cost_delta_paise)}`);
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function handleRestoreVersion(v: number) {
    if (!activeId) return;
    setBusy(true);
    try {
      await apiFetch(`/projects/${activeId}/versions/${v}/restore`, { method: "POST" });
      await loadProjectDetails(activeId);
      setStatusMsg(`Restored version v${v} as a new version.`);
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function handleFinishChange(finish: "economy" | "standard" | "premium") {
    if (!activeId) return;
    setBusy(true);
    try {
      await apiFetch(`/projects/${activeId}/estimate/settings`, {
        method: "PATCH",
        body: JSON.stringify({ finish_level: finish }),
      });
      await loadBootstrap();
      await loadProjectDetails(activeId);
      setStatusMsg(`Updated finish level to ${finish}.`);
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveRateOverrides() {
    if (!activeId) return;
    const overrides: Record<string, number> = {};
    for (const [code, val] of Object.entries(rateEdits)) {
      const num = Number(val);
      if (num > 0) overrides[code] = Math.round(num * 100);
    }
    setBusy(true);
    try {
      await apiFetch(`/projects/${activeId}/estimate/overrides`, {
        method: "PUT",
        body: JSON.stringify({ overrides }),
      });
      await loadProjectDetails(activeId);
      setStatusMsg("Applied custom rate overrides to BOQ.");
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function handleExport(kind: "plan_pdf" | "report_pdf" | "boq_xlsx") {
    if (!activeId) return;
    setBusy(true);
    try {
      const res = await apiFetch<{ download_url: string }>(`/projects/${activeId}/exports`, {
        method: "POST",
        body: JSON.stringify({ kind }),
      });
      // Trigger download with auth header
      const token = localStorage.getItem("kp_token") || "demo-token";
      const fileRes = await fetch(res.download_url, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const blob = await fileRes.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${activeProject?.name || "project"}_${kind}.${kind === "boq_xlsx" ? "xlsx" : "pdf"}`;
      a.click();
      URL.revokeObjectURL(url);
      setStatusMsg(`Exported ${kind} successfully.`);
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function handleCreateShare() {
    if (!activeId) return;
    setBusy(true);
    try {
      const res = await apiFetch<{ share_path: string }>(`/projects/${activeId}/shares`, {
        method: "POST",
        body: JSON.stringify({ expires_in_days: 7 }),
      });
      setShareUrl(`${window.location.origin}${res.share_path}`);
      setStatusMsg("Created read-only client share link.");
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function handleUpgradeStarter() {
    setBusy(true);
    try {
      await apiFetch("/subscriptions", {
        method: "POST",
        body: JSON.stringify({ plan_code: "starter" }),
      });
      await loadBootstrap();
      if (activeId) await loadProjectDetails(activeId);
      setStatusMsg("Upgraded to Starter Plan! 3D & Structure unlocked.");
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function handleSignup(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const newToken = `tok_${Date.now()}`;
      setAuthToken(newToken);
      await apiFetch("/accounts", {
        method: "POST",
        headers: { Authorization: `Bearer ${newToken}` },
        body: JSON.stringify({
          business_name: suBiz,
          role: suRole,
          phone: suPhone,
          district: suDistrict,
        }),
      });
      setActiveId(null);
      setProjects([]);
      setShowSignup(false);
      await loadBootstrap();
      setStatusMsg(`Signed up ${suBiz}!`);
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const currentLevel = model?.levels.find((l) => l.level === activeFloor) || model?.levels[0] || null;

  return (
    <>
      <TopNav
        businessName={me?.account.business_name}
        planName={me?.plan.name}
        isAdmin={me?.user.is_admin === 1}
        onOpenSignup={() => setShowSignup(true)}
      />

      <div className="studio-shell">
        {/* Sidebar: Projects */}
        <aside className="sidebar">
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
            <h2 style={{ fontSize: 14, fontWeight: 700, textTransform: "uppercase", letterSpacing: "0.04em", color: "var(--text-secondary)" }}>
              Projects ({projects.length}/{me?.plan.monthly_project_limit ?? 1})
            </h2>
            <button
              id="btn-new-project"
              type="button"
              className="btn btn-primary btn-sm"
              onClick={() => setShowNewProject(true)}
            >
              <Plus size={14} /> New
            </button>
          </div>

          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            {projects.length === 0 && (
              <div className="card card-pad" style={{ fontSize: 13, color: "var(--text-secondary)" }}>
                No projects yet. Click <strong>+ New</strong> to enter plot details and generate your first Odisha plan & BOQ.
              </div>
            )}
            {projects.map((p) => {
              const isActive = p.id === activeId;
              return (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => setActiveId(p.id)}
                  style={{
                    textAlign: "left",
                    padding: "11px 12px",
                    borderRadius: 8,
                    border: `1px solid ${isActive ? "var(--accent)" : "var(--border)"}`,
                    background: isActive ? "var(--accent-soft)" : "var(--bg-surface)",
                    cursor: "pointer",
                  }}
                >
                  <div style={{ fontWeight: 700, fontSize: 14, color: "var(--text-primary)" }}>{p.name}</div>
                  <div style={{ fontSize: 12, color: "var(--text-secondary)", marginTop: 2 }}>
                    {p.location.place}, {p.location.district.toUpperCase()} · {p.floors.count}F {p.building_type}
                  </div>
                  <div style={{ display: "flex", gap: 6, marginTop: 6 }}>
                    <span className="badge badge-neutral" style={{ fontSize: 11 }}>
                      Vastu: {p.vastu_mode}
                    </span>
                    <span className="badge badge-neutral" style={{ fontSize: 11 }}>
                      {p.finish_level}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>
        </aside>

        {/* Main Workspace */}
        <main className="workspace">
          {errorMsg && (
            <div className="draft-banner" style={{ background: "var(--danger-soft)", borderColor: "var(--danger)", color: "var(--danger)" }}>
              <AlertTriangle size={16} />
              <span>{errorMsg}</span>
            </div>
          )}
          {statusMsg && (
            <div className="draft-banner" style={{ background: "var(--success-soft)", borderColor: "var(--success)", color: "var(--success)" }}>
              <Sparkles size={16} />
              <span>{statusMsg}</span>
            </div>
          )}

          {!activeProject ? (
            <div className="card card-pad" style={{ padding: 36, textAlign: "center" }}>
              <h1 style={{ fontSize: 24, fontWeight: 800, marginBottom: 8 }}>
                Odisha Home Planning & BOQ Estimation
              </h1>
              <p style={{ color: "var(--text-secondary)", maxWidth: 540, margin: "0 auto 20px" }}>
                Enter your plot dimensions, Odisha district, floors, and Vastu preferences to generate ranked 2D plans, preliminary column grids, 3D views, and dated district BOQs.
              </p>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => setShowNewProject(true)}
              >
                <Plus size={16} /> Create First Project
              </button>
            </div>
          ) : (
            <>
              {/* Project Header */}
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 12 }}>
                <div>
                  <h1 style={{ fontSize: 22, fontWeight: 800, letterSpacing: "-0.02em" }}>
                    {activeProject.name}
                  </h1>
                  <p style={{ fontSize: 13, color: "var(--text-secondary)" }}>
                    {activeProject.location.place}, {activeProject.location.district.toUpperCase()} · Road:{" "}
                    {activeProject.plot.road_side.toUpperCase()} · {activeProject.floors.count} Floor(s)
                    {activeProject.floors.stilt ? " + Stilt" : ""} · Vastu: {activeProject.vastu_mode}
                  </p>
                </div>

                {totals && (
                  <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
                    <div style={{ textAlign: "right" }}>
                      <div style={{ fontSize: 11.5, color: "var(--text-secondary)", fontWeight: 600 }}>
                        ESTIMATED TOTAL (INCL. GST)
                      </div>
                      <div className="mono" style={{ fontSize: 20, fontWeight: 800, color: "var(--accent)" }}>
                        {formatInr(totals.grand_total_paise)}
                      </div>
                    </div>
                  </div>
                )}
              </div>

              {/* Mandatory Draft Banner */}
              <div className="draft-banner">
                <AlertTriangle size={16} />
                <span>
                  <strong>DRAFT:</strong> Preliminary planning, BOQ & structural layout only. Requires licensed structural engineer sign-off before construction.
                </span>
              </div>

              {/* Tabs */}
              <div className="tabs">
                <button
                  id="tab-layouts"
                  type="button"
                  className={`tab-btn ${activeTab === "layouts" ? "active" : ""}`}
                  onClick={() => setActiveTab("layouts")}
                >
                  <Compass size={15} /> Bylaws & Layouts
                </button>
                <button
                  id="tab-plan2d"
                  type="button"
                  className={`tab-btn ${activeTab === "plan2d" ? "active" : ""}`}
                  onClick={() => setActiveTab("plan2d")}
                >
                  <Layers size={15} /> 2D Plan & Editor
                </button>
                <button
                  id="tab-estimate"
                  type="button"
                  className={`tab-btn ${activeTab === "estimate" ? "active" : ""}`}
                  onClick={() => setActiveTab("estimate")}
                >
                  <Calculator size={15} /> BOQ & Exports
                </button>
                <button
                  id="tab-view3d"
                  type="button"
                  className={`tab-btn ${activeTab === "view3d" ? "active" : ""}`}
                  onClick={() => setActiveTab("view3d")}
                >
                  <Box size={15} /> 3D View & Structure
                </button>
              </div>

              {/* TAB 1: Bylaws & Layouts */}
              {activeTab === "layouts" && (
                <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
                  {rulesInfo && (
                    <div className="card card-pad">
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 12 }}>
                        <div>
                          <div style={{ fontSize: 12, fontWeight: 700, color: "var(--text-secondary)" }}>
                            BYLAWS & SETBACKS RESOLVED
                          </div>
                          <div style={{ fontSize: 15, fontWeight: 700, marginTop: 2 }}>
                            {String(rulesInfo.authority_type)}
                          </div>
                          <div style={{ fontSize: 12.5, color: "var(--text-secondary)" }}>
                            Source: {String(rulesInfo.source)}
                            {Boolean(rulesInfo.is_fallback) && (
                              <span className="badge badge-warning" style={{ marginLeft: 8 }}>
                                Fallback Rule Set
                              </span>
                            )}
                          </div>
                        </div>

                        <button
                          id="btn-generate-layouts"
                          type="button"
                          className="btn btn-primary"
                          disabled={busy}
                          onClick={handleGenerateLayouts}
                        >
                          <Sparkles size={15} />
                          {busy ? "Generating..." : candidates.length > 0 ? "Regenerate Layouts" : "Generate 3 Ranked Layouts"}
                        </button>
                      </div>

                      <div className="grid-4" style={{ marginTop: 14 }}>
                        <div style={{ padding: 10, background: "var(--bg-canvas)", borderRadius: 6 }}>
                          <div style={{ fontSize: 11, color: "var(--text-secondary)" }}>Plot Area</div>
                          <div className="mono" style={{ fontWeight: 700 }}>{String(rulesInfo.plot_area_sqm)} sq.m</div>
                        </div>
                        <div style={{ padding: 10, background: "var(--bg-canvas)", borderRadius: 6 }}>
                          <div style={{ fontSize: 11, color: "var(--text-secondary)" }}>Buildable Footprint</div>
                          <div className="mono" style={{ fontWeight: 700 }}>{String(rulesInfo.buildable_area_sqm)} sq.m</div>
                        </div>
                        <div style={{ padding: 10, background: "var(--bg-canvas)", borderRadius: 6 }}>
                          <div style={{ fontSize: 11, color: "var(--text-secondary)" }}>Front / Rear Setback</div>
                          <div className="mono" style={{ fontWeight: 700 }}>
                            {((rulesInfo.rules as Record<string, number>)?.front_setback_mm / 1000).toFixed(1)}m /{" "}
                            {((rulesInfo.rules as Record<string, number>)?.rear_setback_mm / 1000).toFixed(1)}m
                          </div>
                        </div>
                        <div style={{ padding: 10, background: "var(--bg-canvas)", borderRadius: 6 }}>
                          <div style={{ fontSize: 11, color: "var(--text-secondary)" }}>Max FAR</div>
                          <div className="mono" style={{ fontWeight: 700 }}>
                            {String((rulesInfo.rules as Record<string, number>)?.max_far)}
                          </div>
                        </div>
                      </div>
                    </div>
                  )}

                  {candidates.length > 0 && (
                    <div className="grid-3">
                      {candidates.map((cand) => {
                        const isSel = activeProject.selected_layout_id === cand.layout_id;
                        return (
                          <div key={cand.layout_id} className="card card-pad" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start" }}>
                              <div>
                                <div style={{ fontWeight: 700, fontSize: 15 }}>{cand.name}</div>
                                <div style={{ fontSize: 12, color: "var(--text-secondary)" }}>{cand.strategy}</div>
                              </div>
                              <span className="badge badge-success">Score {cand.scores.overall}</span>
                            </div>

                            {cand.building_model.levels[0] && (
                              <Plan2D
                                plotPointsMm={activeProject.plot.points_mm}
                                roadSide={activeProject.plot.road_side}
                                buildableBoxMm={cand.building_model.buildable_box_mm}
                                level={cand.building_model.levels[0]}
                                compact
                              />
                            )}

                            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", fontSize: 12 }}>
                              <span className="badge badge-neutral">Vastu {cand.scores.vastu}</span>
                              <span className="badge badge-neutral">Space {cand.scores.space_efficiency}</span>
                              <span className="badge badge-neutral">Daylight {cand.scores.daylight}</span>
                            </div>

                            <button
                              type="button"
                              className={`btn ${isSel ? "btn-secondary" : "btn-primary"}`}
                              disabled={busy}
                              onClick={() => handleSelectLayout(cand.layout_id)}
                            >
                              {isSel ? "Selected (Re-apply)" : "Select This Layout"}
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              {/* TAB 2: 2D Plan & Editor */}
              {activeTab === "plan2d" && (
                !model || !currentLevel ? (
                  <div className="card card-pad">
                    Select a layout candidate in <strong>Bylaws & Layouts</strong> first.
                  </div>
                ) : (
                  <div className="grid-2" style={{ gridTemplateColumns: "1.65fr 1fr" }}>
                    <div className="card card-pad" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
                        <div style={{ display: "flex", gap: 6 }}>
                          {model.levels.map((l) => (
                            <button
                              key={l.level}
                              type="button"
                              className={`btn btn-sm ${l.level === currentLevel.level ? "btn-primary" : "btn-secondary"}`}
                              onClick={() => setActiveFloor(l.level)}
                            >
                              {l.name}
                            </button>
                          ))}
                        </div>
                        <span className="badge badge-neutral mono">Model v{modelVersion}</span>
                      </div>

                      <Plan2D
                        plotPointsMm={activeProject.plot.points_mm}
                        roadSide={activeProject.plot.road_side}
                        buildableBoxMm={model.buildable_box_mm}
                        level={currentLevel}
                        selectedWallId={selectedWall?.id}
                        onSelectWall={(w) => setSelectedWall(w)}
                      />

                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 10 }}>
                        <span style={{ fontSize: 12.5, color: "var(--text-secondary)" }}>
                          {selectedWall
                            ? `Selected wall ${selectedWall.id} — shift to resize adjacent rooms:`
                            : "Click any internal wall in the 2D plan to move it."}
                        </span>
                        {selectedWall && (
                          <div style={{ display: "flex", gap: 6 }}>
                            <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => handleMoveWall(-300)}>
                              -300 mm
                            </button>
                            <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => handleMoveWall(300)}>
                              +300 mm
                            </button>
                          </div>
                        )}
                      </div>
                    </div>

                    {/* Right Column: Chat Edit, Vastu & Version History */}
                    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
                      {lastDeltaPaise !== null && (
                        <div className="card card-pad" style={{ background: "var(--accent-soft)", borderColor: "#ecc9bd" }}>
                          <div style={{ fontSize: 11.5, fontWeight: 700, color: "var(--accent)" }}>LAST EDIT COST IMPACT</div>
                          <div className="mono" style={{ fontSize: 18, fontWeight: 800 }}>
                            {lastDeltaPaise >= 0 ? "+" : ""}
                            {formatInr(lastDeltaPaise)}
                          </div>
                        </div>
                      )}

                      {/* Chat Design Edit */}
                      <div className="card card-pad" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                        <div style={{ display: "flex", alignItems: "center", gap: 6, fontWeight: 700, fontSize: 14 }}>
                          <MessageSquare size={15} /> Chat Plan Edit
                        </div>
                        <form onSubmit={handleProposeChat} style={{ display: "flex", gap: 8 }}>
                          <input
                            className="input"
                            placeholder="e.g., Widen the living room"
                            value={chatPrompt}
                            onChange={(e) => setChatPrompt(e.target.value)}
                          />
                          <button type="submit" className="btn btn-primary btn-sm" disabled={busy}>
                            Propose
                          </button>
                        </form>
                        {proposal && (
                          <div style={{ padding: 10, background: "var(--bg-canvas)", borderRadius: 6, fontSize: 13 }}>
                            <div style={{ fontWeight: 600, marginBottom: 6 }}>{proposal.summary}</div>
                            <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={handleApplyProposal}>
                              Apply Proposed Edit
                            </button>
                          </div>
                        )}
                      </div>

                      {/* Vastu Report */}
                      {vastuReport && (
                        <div className="card card-pad" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                            <span style={{ fontWeight: 700, fontSize: 14 }}>Vastu Compliance</span>
                            <span className="badge badge-success">{vastuReport.overall_score}/100</span>
                          </div>
                          <div style={{ maxHeight: 170, overflowY: "auto", display: "flex", flexDirection: "column", gap: 6 }}>
                            {vastuReport.rooms.map((rm, idx) => (
                              <div key={idx} style={{ fontSize: 12, padding: "6px 8px", background: "var(--bg-canvas)", borderRadius: 6 }}>
                                <div style={{ display: "flex", justifyContent: "space-between", fontWeight: 600 }}>
                                  <span>{String(rm.label)} ({String(rm.zone)})</span>
                                  <span>{String(rm.score)}/100</span>
                                </div>
                                <div style={{ color: "var(--text-secondary)", fontSize: 11.5 }}>{String(rm.reason)}</div>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}

                      {/* Version History */}
                      <div className="card card-pad" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                        <div style={{ display: "flex", alignItems: "center", gap: 6, fontWeight: 700, fontSize: 14 }}>
                          <History size={15} /> Version History
                        </div>
                        <div style={{ maxHeight: 140, overflowY: "auto", display: "flex", flexDirection: "column", gap: 6 }}>
                          {versions.map((v) => (
                            <div key={v.version} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: 12 }}>
                              <span>
                                <strong>v{v.version}</strong> · {v.change_summary}
                              </span>
                              {v.version !== modelVersion && (
                                <button
                                  type="button"
                                  className="btn btn-secondary btn-sm"
                                  onClick={() => handleRestoreVersion(v.version)}
                                >
                                  Restore
                                </button>
                              )}
                            </div>
                          ))}
                        </div>
                      </div>
                    </div>
                  </div>
                )
              )}

              {/* TAB 3: BOQ & Exports */}
              {activeTab === "estimate" && (
                !totals ? (
                  <div className="card card-pad">Select a layout first to view the BOQ & Estimate.</div>
                ) : (
                  <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
                    <div className="grid-4">
                      <div className="card card-pad">
                        <div style={{ fontSize: 12, color: "var(--text-secondary)" }}>Grand Total (incl. 18% GST)</div>
                        <div className="mono" style={{ fontSize: 22, fontWeight: 800, color: "var(--accent)" }}>
                          {formatInr(totals.grand_total_paise)}
                        </div>
                        <div style={{ fontSize: 11.5, color: "var(--text-secondary)" }}>
                          Range: {formatInr(totals.range_low_paise)} – {formatInr(totals.range_high_paise)}
                        </div>
                      </div>
                      <div className="card card-pad">
                        <div style={{ fontSize: 12, color: "var(--text-secondary)" }}>Built-up & Rate</div>
                        <div className="mono" style={{ fontSize: 22, fontWeight: 800 }}>
                          {totals.built_up_sqft} sq.ft
                        </div>
                        <div className="mono" style={{ fontSize: 11.5, color: "var(--text-secondary)" }}>
                          {formatInr(totals.cost_per_sqft_paise)} / sq.ft
                        </div>
                      </div>
                      <div className="card card-pad">
                        <div style={{ fontSize: 12, color: "var(--text-secondary)" }}>Material / Labour</div>
                        <div className="mono" style={{ fontSize: 16, fontWeight: 700, marginTop: 4 }}>
                          {formatInr(totals.material_paise)} / {formatInr(totals.labour_paise)}
                        </div>
                        <div style={{ fontSize: 11.5, color: "var(--text-secondary)" }}>
                          Margin {totals.margin_bps / 100}% · Contingency {totals.contingency_bps / 100}%
                        </div>
                      </div>
                      <div className="card card-pad">
                        <div style={{ fontSize: 12, color: "var(--text-secondary)", marginBottom: 6 }}>Finish Level</div>
                        <div style={{ display: "flex", gap: 4 }}>
                          {(["economy", "standard", "premium"] as const).map((lvl) => (
                            <button
                              key={lvl}
                              type="button"
                              className={`btn btn-sm ${activeProject.finish_level === lvl ? "btn-primary" : "btn-secondary"}`}
                              onClick={() => handleFinishChange(lvl)}
                            >
                              {lvl[0].toUpperCase() + lvl.slice(1)}
                            </button>
                          ))}
                        </div>
                      </div>
                    </div>

                    {/* Export & Share Bar */}
                    <div className="card card-pad" style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 10 }}>
                      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                        <button type="button" className="btn btn-secondary btn-sm" onClick={() => handleExport("plan_pdf")}>
                          <FileText size={14} /> Plan PDF
                        </button>
                        <button type="button" className="btn btn-secondary btn-sm" onClick={() => handleExport("report_pdf")}>
                          <Download size={14} /> Report PDF
                        </button>
                        <button type="button" className="btn btn-primary btn-sm" onClick={() => handleExport("boq_xlsx")}>
                          <FileSpreadsheet size={14} /> BOQ Excel (.xlsx)
                        </button>
                        <button type="button" className="btn btn-secondary btn-sm" onClick={handleCreateShare}>
                          <Share2 size={14} /> Share Client Link
                        </button>
                      </div>
                      <button type="button" className="btn btn-secondary btn-sm" onClick={handleSaveRateOverrides}>
                        Apply Rate Overrides
                      </button>
                    </div>

                    {shareUrl && (
                      <div className="card card-pad" style={{ background: "var(--success-soft)" }}>
                        Read-only Client Share Link:{" "}
                        <a href={shareUrl} target="_blank" rel="noreferrer" className="mono" style={{ textDecoration: "underline", fontWeight: 700 }}>
                          {shareUrl}
                        </a>
                      </div>
                    )}

                    {/* BOQ Table */}
                    <div className="card table-wrap">
                      <table className="boq-table">
                        <thead>
                          <tr>
                            <th>Work Item</th>
                            <th>Qty</th>
                            <th>Unit</th>
                            <th>District Rate (₹)</th>
                            <th>Custom Rate (₹)</th>
                            <th>Amount (₹)</th>
                            <th>Rate Date & Source</th>
                          </tr>
                        </thead>
                        <tbody>
                          {boq.map((line) => (
                            <tr key={line.code}>
                              <td style={{ fontWeight: 600 }}>{line.name}</td>
                              <td className="mono">{line.quantity}</td>
                              <td>{line.unit}</td>
                              <td className="mono">{formatInr(line.effective_rate_paise)}</td>
                              <td>
                                <input
                                  type="number"
                                  className="input mono"
                                  style={{ width: 105, padding: "4px 8px" }}
                                  placeholder={String(Math.round(line.effective_rate_paise / 100))}
                                  value={rateEdits[line.code] ?? ""}
                                  onChange={(e) => setRateEdits((prev) => ({ ...prev, [line.code]: e.target.value }))}
                                />
                              </td>
                              <td className="mono" style={{ fontWeight: 700 }}>{formatInr(line.amount_paise)}</td>
                              <td style={{ fontSize: 11.5, color: "var(--text-secondary)" }}>
                                {line.rate_date} · {line.rate_source}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )
              )}

              {/* TAB 4: 3D View & Structure */}
              {activeTab === "view3d" && (
                gated3d ? (
                  <div className="card card-pad" style={{ padding: 36, textAlign: "center" }}>
                    <Lock size={32} style={{ margin: "0 auto 10px", color: "var(--accent)" }} />
                    <h2 style={{ fontSize: 18, fontWeight: 800, marginBottom: 6 }}>
                      3D Orbit View & Column Grid Require a Paid Plan
                    </h2>
                    <p style={{ color: "var(--text-secondary)", maxWidth: 460, margin: "0 auto 18px", fontSize: 14 }}>
                      {gated3d} Upgrade to Starter (₹5,999/month) to unlock interactive 3D massing and preliminary structural column grids.
                    </p>
                    <button
                      id="btn-upgrade-starter"
                      type="button"
                      className="btn btn-primary"
                      disabled={busy}
                      onClick={handleUpgradeStarter}
                    >
                      Upgrade to Starter Plan (₹5,999/mo)
                    </button>
                  </div>
                ) : !model || !structureDraft ? (
                  <div className="card card-pad">Select a layout first to view 3D & Preliminary Structure.</div>
                ) : (
                  <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
                    <div className="card card-pad">
                      <View3D
                        plotPointsMm={activeProject.plot.points_mm}
                        levels={model.levels}
                        columns={
                          structureDraft.columns as Array<{
                            id: string;
                            x_mm: number;
                            y_mm: number;
                            width_mm: number;
                            depth_mm: number;
                            levels: number[];
                          }>
                        }
                      />
                    </div>

                    <div className="card card-pad">
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10 }}>
                        <h3 style={{ fontSize: 15, fontWeight: 700 }}>Preliminary Structural Column Grid & Slab</h3>
                        <span className="badge badge-warning">DRAFT · Engineer Sign-off Required</span>
                      </div>
                      <div className="grid-4">
                        <div>
                          <div style={{ fontSize: 12, color: "var(--text-secondary)" }}>Columns</div>
                          <div className="mono" style={{ fontWeight: 700 }}>
                            {(structureDraft.columns as unknown[]).length} nos (300×300mm)
                          </div>
                        </div>
                        <div>
                          <div style={{ fontSize: 12, color: "var(--text-secondary)" }}>Slab Thickness</div>
                          <div className="mono" style={{ fontWeight: 700 }}>
                            {String(structureDraft.slab_thickness_mm)} mm
                          </div>
                        </div>
                        <div>
                          <div style={{ fontSize: 12, color: "var(--text-secondary)" }}>Grades</div>
                          <div className="mono" style={{ fontWeight: 700 }}>
                            {String(structureDraft.concrete_grade)} / {String(structureDraft.steel_grade)}
                          </div>
                        </div>
                        <div>
                          <div style={{ fontSize: 12, color: "var(--text-secondary)" }}>Assumed SBC</div>
                          <div className="mono" style={{ fontWeight: 700 }}>
                            {String(structureDraft.assumed_sbc_kpa)} kPa
                          </div>
                        </div>
                      </div>
                    </div>
                  </div>
                )
              )}
            </>
          )}
        </main>
      </div>

      {/* Modal: New Project */}
      {showNewProject && (
        <div className="modal-backdrop">
          <div className="modal-card">
            <h2 style={{ fontSize: 18, fontWeight: 800, marginBottom: 14 }}>Create New Project</h2>
            <form onSubmit={handleCreateProject} style={{ display: "flex", flexDirection: "column", gap: 12 }}>
              <div className="field">
                <label>Project Name *</label>
                <input className="input" required value={npName} onChange={(e) => setNpName(e.target.value)} />
              </div>

              <div className="grid-2">
                <div className="field">
                  <label>District (Odisha) *</label>
                  <select className="select" value={npDistrict} onChange={(e) => setNpDistrict(e.target.value)}>
                    <option value="khordha">Khordha</option>
                    <option value="puri">Puri</option>
                    <option value="cuttack">Cuttack</option>
                    <option value="ganjam">Ganjam</option>
                    <option value="jagatsinghpur">Jagatsinghpur</option>
                  </select>
                </div>
                <div className="field">
                  <label>Town / Village</label>
                  <input className="input" value={npPlace} onChange={(e) => setNpPlace(e.target.value)} />
                </div>
              </div>

              <div className="grid-3">
                <div className="field">
                  <label>Plot Width (m) *</label>
                  <input type="number" step="0.5" className="input" required value={npWidthM} onChange={(e) => setNpWidthM(e.target.value)} />
                </div>
                <div className="field">
                  <label>Plot Depth (m) *</label>
                  <input type="number" step="0.5" className="input" required value={npDepthM} onChange={(e) => setNpDepthM(e.target.value)} />
                </div>
                <div className="field">
                  <label>Road Side *</label>
                  <select className="select" value={npRoadSide} onChange={(e) => setNpRoadSide(e.target.value as "east" | "north" | "south" | "west")}>
                    <option value="east">East</option>
                    <option value="north">North</option>
                    <option value="south">South</option>
                    <option value="west">West</option>
                  </select>
                </div>
              </div>

              <div className="grid-3">
                <div className="field">
                  <label>Building Type</label>
                  <select className="select" value={npType} onChange={(e) => setNpType(e.target.value as "house" | "duplex" | "flat")}>
                    <option value="house">House</option>
                    <option value="duplex">Duplex</option>
                    <option value="flat">Flat</option>
                  </select>
                </div>
                <div className="field">
                  <label>Floors (1-3)</label>
                  <select className="select" value={npFloors} onChange={(e) => setNpFloors(e.target.value)}>
                    <option value="1">Ground Only (G)</option>
                    <option value="2">G + 1</option>
                    <option value="3">G + 2</option>
                  </select>
                </div>
                <div className="field">
                  <label>Vastu Mode</label>
                  <select className="select" value={npVastu} onChange={(e) => setNpVastu(e.target.value as "strict" | "moderate" | "off")}>
                    <option value="strict">Strict (Default)</option>
                    <option value="moderate">Moderate</option>
                    <option value="off">Off</option>
                  </select>
                </div>
              </div>

              <div className="grid-4">
                <div className="field">
                  <label>Bedrooms</label>
                  <input type="number" min="1" max="8" className="input" value={npBed} onChange={(e) => setNpBed(e.target.value)} />
                </div>
                <div className="field">
                  <label>Bathrooms</label>
                  <input type="number" min="1" max="8" className="input" value={npBath} onChange={(e) => setNpBath(e.target.value)} />
                </div>
                <div className="field">
                  <label>Kitchen</label>
                  <input type="number" min="0" max="3" className="input" value={npKitchen} onChange={(e) => setNpKitchen(e.target.value)} />
                </div>
                <div className="field">
                  <label>Pooja</label>
                  <input type="number" min="0" max="2" className="input" value={npPooja} onChange={(e) => setNpPooja(e.target.value)} />
                </div>
              </div>

              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 13 }}>
                  <input type="checkbox" checked={npStilt} onChange={(e) => setNpStilt(e.target.checked)} />
                  Include Stilt Parking
                </label>
                <div style={{ display: "flex", gap: 8 }}>
                  <button type="button" className="btn btn-secondary" onClick={() => setShowNewProject(false)}>
                    Cancel
                  </button>
                  <button type="submit" className="btn btn-primary" disabled={busy}>
                    {busy ? "Creating..." : "Create Project"}
                  </button>
                </div>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal: B2B Sign Up */}
      {showSignup && (
        <div className="modal-backdrop">
          <div className="modal-card">
            <h2 style={{ fontSize: 18, fontWeight: 800, marginBottom: 14 }}>Register B2B Account</h2>
            <form onSubmit={handleSignup} style={{ display: "flex", flexDirection: "column", gap: 12 }}>
              <div className="field">
                <label>Business Name *</label>
                <input className="input" required placeholder="e.g., Konark Constructions" value={suBiz} onChange={(e) => setSuBiz(e.target.value)} />
              </div>
              <div className="grid-2">
                <div className="field">
                  <label>Role *</label>
                  <select className="select" value={suRole} onChange={(e) => setSuRole(e.target.value)}>
                    <option value="contractor">Contractor</option>
                    <option value="builder">Builder</option>
                    <option value="developer">Developer</option>
                    <option value="engineer">Engineer</option>
                    <option value="architect">Architect</option>
                  </select>
                </div>
                <div className="field">
                  <label>District *</label>
                  <select className="select" value={suDistrict} onChange={(e) => setSuDistrict(e.target.value)}>
                    <option value="khordha">Khordha</option>
                    <option value="puri">Puri</option>
                    <option value="cuttack">Cuttack</option>
                    <option value="ganjam">Ganjam</option>
                    <option value="jagatsinghpur">Jagatsinghpur</option>
                  </select>
                </div>
              </div>
              <div className="field">
                <label>Phone *</label>
                <input className="input" required placeholder="+9194370..." value={suPhone} onChange={(e) => setSuPhone(e.target.value)} />
              </div>
              <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 6 }}>
                <button type="button" className="btn btn-secondary" onClick={() => setShowSignup(false)}>
                  Cancel
                </button>
                <button type="submit" className="btn btn-primary" disabled={busy}>
                  Create Account
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </>
  );
}
