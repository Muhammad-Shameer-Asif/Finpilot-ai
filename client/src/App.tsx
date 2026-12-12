import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { SafeAreaTopScrim, fileToBase64 } from "@hatch/space-sdk/client";
import {
Bot, BookOpen, Calculator, ShieldCheck, TrendingUp, Landmark, SearchCheck, LayoutDashboard,
Users, FileText, Plug, Play, Check, X, Upload, Download, Sun, Moon, Bell, AlertTriangle, Clock, Wallet, Receipt, Scale, Sparkles, Trash2, Plus, Search, PanelLeftClose,
PanelLeftOpen, Menu, ArrowUpRight, ArrowDownRight, CircleCheck, Hourglass, CircleAlert, Building2, Inbox, Send, Copy
} from "lucide-react";
import { Area, AreaChart, Bar, BarChart, CartesianGrid, Cell, Line, LineChart, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { api } from "./api";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import type { Actions } from "../../server/src/actions";
const FIELDS = actionFields<typeof Actions>();

/* eslint-disable @typescript-eslint/no-explicit-any */
type Any = any;
const pkr = (n: number) => "PKR " + Math.round(n).toLocaleString("en-PK");
const today = () => new Date().toISOString().slice(0, 10);
const thisMonth = () => today().slice(0, 7);
const short = (n: number) => Math.abs(n) >= 1e7 ? `PKR ${(n / 1e7).toFixed(2)} cr` : Math.abs(n) >= 1e5 ? `PKR ${(n / 1e5).toFixed(1)} lakh` : pkr(n);
/* Save a server-generated file (PDF reports/invoices arrive base64-encoded
   with mime application/pdf; CSV reports arrive as text). */
function saveDownload(r: { filename: string; content: string; encoding: string; mime: string }) {
  const blob = r.encoding === "base64"
    ? new Blob([Uint8Array.from(atob(r.content), c => c.charCodeAt(0))], { type: r.mime })
    : new Blob([r.content], { type: r.mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a"); a.href = url; a.download = r.filename; a.click();
  URL.revokeObjectURL(url);
}

const NAV = [
  { id: "command", label: "Command Center", short: "Home", icon: LayoutDashboard, grad: "#14213D", color: "#2563EB" },
  { id: "accounting", label: "AI Accounting", short: "Books", icon: BookOpen, grad: "#0F766E", color: "#0F766E", dept: "Accounting", desc: "Journals, ledger, bank rec & statements", preset: "Complete accounting: validate invoices, generate journals, reconcile bank, prepare statements" },
  { id: "tax", label: "AI Tax", short: "Tax", icon: Calculator, grad: "#2563EB", color: "#2563EB", dept: "Tax", desc: "FBR-ready tax, computed in code", preset: "Calculate sales tax, withholding tax and income tax, prepare FBR IRIS filing pack" },
  { id: "audit", label: "AI Audit", short: "Audit", icon: ShieldCheck, grad: "#334155", color: "#334155", dept: "Audit", desc: "Evidence-linked testing & working papers", preset: "Run audit planning, risk assessment, sampling and evidence verification" },
  { id: "fpa", label: "FP&A", short: "FP&A", icon: TrendingUp, grad: "#1D4ED8", color: "#1D4ED8", dept: "FP&A", desc: "Forecasts, scenarios & profitability", preset: "Forecast revenue, expenses and cash flow with scenario analysis" },
  { id: "compliance", label: "Compliance", short: "Comply", icon: Landmark, grad: "#475569", color: "#475569", dept: "Compliance", desc: "SECP & FBR deadlines, never missed", preset: "Check compliance deadlines, SECP and FBR filing preparation" },
  { id: "forensic", label: "Forensic Accounting", short: "Forensic", icon: SearchCheck, grad: "#881337", color: "#9F1239", dept: "Forensic", desc: "Anomalies flagged with confidence", preset: "Run forensic anomaly detection and duplicate payment investigation" },
  { id: "clients", label: "Clients & Documents", short: "Clients", icon: Users, grad: "#155E75", color: "#155E75" },
  { id: "reports", label: "Reports & Integrations", short: "Reports", icon: FileText, grad: "#334155", color: "#334155" },
] as const;
type Tab = typeof NAV[number]["id"];
const DEPT_TABS = NAV.filter(n => "dept" in n);

const AGENTS: Record<string, string[]> = {
  Accounting: ["Invoice Processing", "Receipt Intelligence", "Bookkeeping", "Journal Entry", "General Ledger", "Accounts Payable", "Accounts Receivable", "Bank Reconciliation", "Financial Statement", "Financial Closing", "Accounting Review"],
  Tax: ["Tax Research", "Income Tax", "Sales Tax", "Withholding Tax", "Tax Calculation", "Tax Return Preparation", "Tax Compliance", "Tax Documentation", "Tax Review"],
  Audit: ["Audit Planning", "Risk Assessment", "Transaction Sampling", "Evidence Collection", "Ledger Verification", "Internal Control", "Audit Testing", "Audit Documentation", "Audit Review"],
  "FP&A": ["Budgeting", "Revenue Forecasting", "Cash Flow", "Expense Analysis", "Profitability", "Financial Modeling", "Scenario Analysis", "Management Reporting"],
  Compliance: ["Corporate Documentation", "Compliance Research", "Filing Preparation", "Regulatory Monitoring", "Deadline Management", "Compliance Verification"],
  Forensic: ["Fraud Detection", "Transaction Intelligence", "Graph Analysis", "Vendor Analysis", "Anomaly Detection", "Investigation", "Forensic Reporting"],
};
const PRESETS = [
  "Complete the monthly accounting, reconcile bank transactions, prepare financial statements, calculate applicable taxes, identify compliance issues, and generate a final report.",
  "Reconcile the bank statement and prepare journal entries",
  "Calculate sales tax, withholding tax and prepare the FBR filing pack",
  "Run audit testing and forensic anomaly detection",
  "Forecast cash flow and profitability for next month",
  "Check compliance deadlines for FBR and SECP",
];
const CHIP_LABELS = ["Reconcile bank + journals", "FBR tax filing pack", "Audit + forensic scan", "Cash-flow forecast", "FBR / SECP deadlines"];

type DeptStatus = "idle" | "processing" | "completed" | "approval" | "attention";
const APPROVAL_DEPT: Record<string, string> = { journal_posting: "Accounting", tax_filing: "Tax", payment: "Accounting", filing: "Compliance" };
function runningDepts(run: Any): Set<string> {
  if (!run?.isPending) return new Set();
  const ins = String(run.variables ?? "").toLowerCase();
  if (/monthly|full|final report|complete the/.test(ins)) return new Set(Object.keys(AGENTS));
  const out = new Set<string>();
  if (/account|journal|bank|reconcil|statement|invoice|ledger/.test(ins)) out.add("Accounting");
  if (/tax|fbr|iris|withholding/.test(ins)) out.add("Tax");
  if (/audit/.test(ins)) out.add("Audit");
  if (/forecast|cash flow|profitab|scenario|budget/.test(ins)) out.add("FP&A");
  if (/compliance|deadline|secp|filing/.test(ins)) out.add("Compliance");
  if (/forensic|anomaly|duplicate|fraud/.test(ins)) out.add("Forensic");
  return out;
}
function deptStatus(dept: string, st: Any, run: Any): DeptStatus {
  if (runningDepts(run).has(dept)) return "processing";
  if (st.approvals.some((a: Any) => a.status === "pending" && (APPROVAL_DEPT[a.kind] ?? "") === dept)) return "approval";
  // Status comes from the department's OWN latest workflow (assembled
  // server-side in agentOutputs), not whichever workflow ran most recently —
  // so a completed Audit run stays Completed after a later Tax run, and its
  // specialist roles show their real outputs instead of "Idle".
  const out = st.agentOutputs?.[dept];
  if (out) return out.status === "not_run" ? "idle" : out.status === "awaiting_approval" ? "approval" : out.status;
  const wf = (st.workflows ?? []).find((w: Any) => (w.steps ?? []).some((s: Any) => s.dept === dept));
  if (!wf) return "idle";
  return wf.steps.some((s: Any) => s.dept === dept && s.status === "attention") ? "attention" : "completed";
}
const ROLE_STATUS_META: Record<string, { label: string; color: string }> = {
  completed: { label: "Completed", color: "#15803D" },
  attention: { label: "Needs attention", color: "#DC2626" },
  awaiting_approval: { label: "Requires approval", color: "#D97706" },
  not_run: { label: "Not run yet", color: "#64748B" },
  no_output: { label: "No output", color: "#D97706" },
};
const STATUS_META: Record<DeptStatus, { label: string; color: string }> = {
  idle: { label: "Idle", color: "#64748B" }, processing: { label: "Processing", color: "#2563EB" },
  completed: { label: "Completed", color: "#15803D" }, approval: { label: "Requires approval", color: "#D97706" },
  attention: { label: "Needs attention", color: "#DC2626" },
};

function Card({ title, children, right, className = "" }: { title?: string; children: ReactNode; right?: ReactNode; className?: string }) {
  return <section className={`card min-w-0 overflow-hidden p-4 sm:p-5 ${className}`}>
    {(title || right) && <div className="mb-3 flex items-center justify-between gap-2">{title && <h3 className="text-sm font-semibold tracking-tight">{title}</h3>}{right}</div>}
    {children}</section>;
}
function Badge({ s }: { s: string }) {
  const c = ["done", "posted", "approved", "filed", "resolved"].includes(s) ? "#15803D"
    : ["attention", "awaiting_approval", "pending", "draft", "upcoming", "medium"].includes(s) ? "#D97706"
    : ["high", "overdue", "rejected"].includes(s) ? "#DC2626" : "var(--dim)";
  return <span className="chip" style={{ color: c, borderColor: c + "55" }}><span className="h-1.5 w-1.5 rounded-full" style={{ background: c }} />{s.replace(/_/g, " ")}</span>;
}
function Kpi({ label, value, sub, icon: Icon }: { label: string; value: string; sub?: string; grad?: string; icon: Any }) {
  return <div className="card p-4">
    <div className="flex items-center justify-between gap-2">
      <p className="text-xs font-medium" style={{ color: "var(--dim)" }}>{label}</p>
      <Icon size={16} style={{ color: "var(--muted)" }} /></div>
    <p className="mono mt-2 whitespace-nowrap text-lg font-semibold tracking-tight">{value}</p>
    {sub && <p className="mt-1 text-xs" style={{ color: "var(--dim)" }}>{sub}</p>}</div>;
}
function Empty({ title, body, action }: { title: string; body: string; action?: ReactNode }) {
  return <div className="grid place-items-center px-4 py-10 text-center">
    <span className="grid h-11 w-11 place-items-center rounded-lg" style={{ background: "var(--surface2)", color: "var(--dim)" }}><Inbox size={20} /></span>
    <p className="mt-3 font-semibold">{title}</p>
    <p className="mt-1 max-w-sm text-sm" style={{ color: "var(--dim)" }}>{body}</p>{action && <div className="mt-4">{action}</div>}</div>;
}
function Confirm({ title, body, confirmLabel, onCancel, onConfirm }: { title: string; body: string; confirmLabel: string; onCancel: () => void; onConfirm: () => void }) {
  return <div className="fixed inset-0 z-50 grid place-items-center bg-black/60 p-4" role="dialog" aria-modal="true" aria-label={title}>
    <div className="card rise w-full max-w-sm p-5">
      <span className="grid h-10 w-10 place-items-center rounded-lg" style={{ background: "rgba(220,38,38,.1)", color: "#DC2626" }}><AlertTriangle size={18} /></span>
      <h3 className="mt-3 font-display text-lg font-bold">{title}</h3>
      <p className="mt-1 text-sm" style={{ color: "var(--dim)" }}>{body}</p>
      <div className="mt-4 flex gap-2">
        <button type="button" className="btn btn-ghost flex-1" onClick={onCancel}>Cancel</button>
        <button type="button" className="btn flex-1 text-white" style={{ background: "#DC2626" }} onClick={onConfirm}>{confirmLabel}</button>
      </div></div></div>;
}
const DEFAULT_ROLE: Record<string, string> = {
  Accounting: "Journal Entry", Tax: "Tax Calculation", Audit: "Risk Assessment",
  "FP&A": "Cash Flow", Compliance: "Deadline Management", Forensic: "Anomaly Detection",
};
/* Specialist roles + the Agent output panel directly underneath. Role cards
   are clickable: each shows its real status and one-line result from the
   department's latest workflow (assembled server-side from stored steps,
   findings and ledger facts), and the panel shows the full output. */
function AgentGrid({ dept, status, st, setNotice }: { dept: string; meta: Any; status: DeptStatus; st?: Any; setNotice?: (s: string) => void }) {
  const list = AGENTS[dept] ?? [];
  const sm = STATUS_META[status];
  const out: Any = st?.agentOutputs?.[dept];
  const roles: Any[] = out?.roles ?? list.map(role => ({ role, status: "not_run", summary: "Not run yet — click Run workflow", detail: "", sections: [] }));
  const [selected, setSelected] = useState(DEFAULT_ROLE[dept] ?? list[0] ?? "");
  const sel = roles.find(r => r.role === selected) ?? roles[0];
  const selMeta = ROLE_STATUS_META[sel?.status ?? "not_run"] ?? ROLE_STATUS_META.not_run!;
  const downloadPaper = useMutation({
    mutationFn: () => api.generateReport({ clientId: st.client.id, kind: "audit_paper", from: "", to: "" }),
    onSuccess: r => { saveDownload(r); setNotice?.(`Working paper downloaded: ${r.filename}`); },
    onError: e => setNotice?.(String((e as Error).message ?? e)),
  });
  return <>
    <Card title={`${list.length} specialist roles (tools of the ${dept} department agent) — tap a role to see its output`}
      right={<span className="chip" style={{ color: sm.color }}><span className={`h-2 w-2 rounded-full ${status === "processing" ? "live-dot" : ""}`} style={{ background: sm.color }} />{sm.label}</span>}>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-4">
        {roles.map(r => { const rm = ROLE_STATUS_META[r.status] ?? ROLE_STATUS_META.not_run!;
          const active = sel?.role === r.role;
          return <button key={r.role} type="button" aria-pressed={active} aria-label={`${r.role} output — ${rm.label}`}
            onClick={() => setSelected(r.role)}
            className="flex min-h-[76px] items-start gap-2 rounded-lg p-2.5 text-left transition"
            style={{ background: "var(--surface2)", border: active ? "1px solid #2563EB" : "1px solid transparent", boxShadow: active ? "0 0 0 1px #2563EB" : undefined }}>
            <span className="grid h-8 w-8 shrink-0 place-items-center rounded-md" style={{ background: "var(--surface)", color: r.status === "not_run" ? "var(--muted)" : "#2563EB", border: "1px solid var(--border)" }}><Bot size={15} /></span>
            <span className="min-w-0">
              <span className="block text-xs font-bold leading-tight">{r.role}</span>
              <span className="mt-0.5 flex items-center gap-1 text-[11px] font-semibold" style={{ color: status === "processing" ? "#2563EB" : rm.color }}>
                <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${status === "processing" ? "live-dot" : ""}`} style={{ background: status === "processing" ? "#2563EB" : rm.color }} />
                {status === "processing" ? "Working…" : rm.label}</span>
              <span className="mt-0.5 line-clamp-2 block text-[11px] leading-snug" style={{ color: "var(--dim)" }}>{r.summary}</span>
            </span></button>; })}
      </div>
    </Card>
    <Card title={`Agent output — ${dept} (latest workflow)`}
      right={dept === "Audit" && out?.latestWorkflow
        ? <button type="button" className="btn btn-ghost !px-3 !py-1.5 text-xs" disabled={downloadPaper.isPending}
            aria-label="Download audit working paper as PDF" onClick={() => downloadPaper.mutate()}>
            <Download size={14} /> {downloadPaper.isPending ? "Preparing…" : "Working paper PDF"}</button>
        : undefined}>
      {!out?.latestWorkflow
        ? <Empty title="No output yet" body={`The ${dept} department agent has not run for ${st?.client?.name ?? "this client"} yet. Click “Run workflow” above — each specialist role's output will appear here and on its card.`} />
        : <div className="space-y-4">
            <div>
              <p className="break-words text-sm font-semibold">{out.headline}</p>
              <p className="mt-1 break-words text-xs" style={{ color: "var(--dim)" }}>
                Workflow #{out.latestWorkflow.id} · {new Date(out.latestWorkflow.createdAt).toLocaleString()} · status {String(out.latestWorkflow.status).replace(/_/g, " ")} · “{out.latestWorkflow.instruction}”
              </p>
            </div>
            {(out.sections ?? []).length > 0 && <div className="grid gap-3 lg:grid-cols-2">
              {out.sections.map((s: Any) => <div key={s.title} className="min-w-0 rounded-lg p-3.5" style={{ background: "var(--surface2)" }}>
                <p className="text-xs font-bold uppercase tracking-wide" style={{ color: "var(--dim)" }}>{s.title}</p>
                <ul className="mt-1.5 space-y-1">
                  {s.lines.map((l: string, i: number) => <li key={i} className="break-words text-sm leading-relaxed">{l}</li>)}
                </ul></div>)}
            </div>}
            {sel && <div className="border-t pt-4" style={{ borderColor: "var(--border)" }}>
              <div className="flex flex-wrap items-center gap-2">
                <h4 className="text-sm font-bold">{sel.role} — output</h4>
                <span className="chip" style={{ color: selMeta.color, borderColor: selMeta.color + "55" }}>
                  <span className="h-1.5 w-1.5 rounded-full" style={{ background: selMeta.color }} />{selMeta.label}</span>
                {sel.tool && <span className="chip mono">{sel.tool}</span>}
                {dept === "Audit" && sel.role === "Audit Documentation" &&
                  <button type="button" className="btn btn-primary ml-auto !px-3 !py-1.5 text-xs" disabled={downloadPaper.isPending}
                    aria-label="Download audit documentation working paper as PDF" onClick={() => downloadPaper.mutate()}>
                    <Download size={14} /> Download working paper PDF</button>}
              </div>
              <p className="mt-1.5 break-words text-sm font-medium">{sel.summary}</p>
              {sel.detail && sel.detail.split("\n\n").map((p: string, i: number) =>
                <p key={i} className="mt-1.5 break-words text-sm leading-relaxed" style={{ color: "var(--dim)" }}>{p}</p>)}
              {(sel.sections ?? []).map((s: Any) => <div key={s.title} className="mt-3 min-w-0">
                <p className="text-xs font-bold uppercase tracking-wide" style={{ color: "var(--dim)" }}>{s.title}</p>
                <ul className="mt-1 space-y-1">
                  {s.lines.map((l: string, i: number) => <li key={i} className="break-words text-sm leading-relaxed">{l}</li>)}
                </ul></div>)}
            </div>}
          </div>}
    </Card>
  </>;
}
function DeptHero({ meta, intro, run }: { meta: Any; intro: string; run: Any }) {
  const Icon = meta.icon;
  return <section className="card p-5 sm:p-6">
    <div className="flex flex-wrap items-start justify-between gap-4">
      <div className="flex max-w-2xl items-start gap-3.5">
        <span className="grid h-10 w-10 shrink-0 place-items-center rounded-lg" style={{ background: "rgba(37,99,235,.1)", color: "#2563EB" }}><Icon size={20} /></span>
        <div>
          <h2 className="text-xl font-semibold tracking-tight">{meta.label}</h2>
          <p className="mt-1 text-sm leading-relaxed" style={{ color: "var(--dim)" }}>{intro}</p>
        </div>
      </div>
      <button type="button" className="btn btn-primary" disabled={run.isPending} onClick={() => run.mutate(meta.preset)}>
        <Play size={15} />{run.isPending ? "Agents working…" : "Run workflow"}</button>
    </div></section>;
}

export function App() {
  const qc = useQueryClient();
  const [tab, setTab] = useState<Tab>("command");
  const [clientId, setClientId] = useState(0);
  const [light, setLight] = useState(() => { try { return localStorage.getItem("finpilot-theme") !== "dark"; } catch { return true; } });
  const [collapsed, setCollapsed] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [notifOpen, setNotifOpen] = useState(false);
  const [instruction, setInstruction] = useState(PRESETS[0] ?? "");
  const [notice, setNotice] = useState("");
  const [search, setSearch] = useState("");
  const q = useQuery({ queryKey: ["state", clientId], queryFn: () => api.getState({ clientId }) });
  const invalidate = () => qc.invalidateQueries({ queryKey: ["state"] });
  const run = useMutation({ mutationFn: (ins: string) => api.runWorkflow({ clientId: st.client.id, instruction: ins }),
    onSuccess: r => { setNotice(r.summary); invalidate(); }, onError: e => setNotice(String((e as Error).message ?? e)) });
  const decide = useMutation({ mutationFn: (a: { approvalId: number; approve: boolean }) => api.decideApproval(a),
    onSuccess: r => { setNotice(r.message); invalidate(); }, onError: e => setNotice(String((e as Error).message ?? e)) });
  const st: Any = q.data?.state;
  const searchQuery = useQuery({ queryKey: ["search", st?.client?.id ?? clientId, search],
    queryFn: () => api.listTransactions({ clientId: st?.client?.id ?? clientId, search, page: 0, pageSize: 6 }),
    enabled: !!st && search.trim().length >= 2 });
  useEffect(() => { if (!notice) return; const t = setTimeout(() => setNotice(""), 9000); return () => clearTimeout(t); }, [notice]);
  const go = (t: Tab) => { setTab(t); setMoreOpen(false); setNotifOpen(false); window.scrollTo({ top: 0 }); };

  if (q.isPending) return <div className={light ? "fp-light min-h-screen" : "min-h-screen"} style={{ background: "var(--bg)", color: "var(--text)" }}>
    <SafeAreaTopScrim backgroundColor="var(--bg)" />
    <div className="mx-auto max-w-6xl space-y-4 px-4 py-8" aria-label="Loading FinPilot">
      <div className="flex items-center gap-3"><span className="grid h-10 w-10 place-items-center rounded-lg font-semibold text-white" style={{ background: "#14213D" }}>F</span>
        <div><p className="font-display text-lg font-semibold">FinPilot</p><p className="text-sm" style={{ color: "var(--dim)" }}>Loading your workspace…</p></div></div>
      <div className="skeleton h-52" /><div className="grid grid-cols-2 gap-3 sm:grid-cols-3"><div className="skeleton h-28" /><div className="skeleton h-28" /><div className="skeleton h-28" /></div>
      <div className="skeleton h-64" /></div></div>;
  if (q.isError) return <div className="grid min-h-screen place-items-center px-4" style={{ background: "var(--bg)", color: "var(--text)" }}>
    <div className="card max-w-md p-6 text-center"><CircleAlert className="mx-auto" size={36} style={{ color: "var(--rose)" }} />
      <h1 className="mt-3 font-display text-xl font-bold">Couldn't load your workspace</h1>
      <p className="mt-1 text-sm" style={{ color: "var(--dim)" }}>{String((q.error as Error)?.message ?? "Something went wrong.")}</p>
      <button type="button" className="btn btn-primary mt-4" onClick={() => q.refetch()}>Try again</button></div></div>;
  if (!st) return <EmptyWorkspace light={light} onDone={invalidate} />;

  const pendingApprovals = st.approvals.filter((a: Any) => a.status === "pending");
  const openFindings = st.findings.filter((f: Any) => f.status === "open");
  const overdue = st.deadlines.filter((d: Any) => d.status === "overdue");
  const latestWf = st.workflows[0];
  const notifCount = pendingApprovals.length + openFindings.length + overdue.length;
  const searchHits = search.trim().length >= 2 ? (searchQuery.data?.rows ?? []) : [];
  const metaOf = (dept: string) => DEPT_TABS.find(n => "dept" in n && n.dept === dept) ?? NAV[0];

  return (
    <div className={light ? "fp-light min-h-screen" : "min-h-screen"} style={{ background: "var(--bg)", color: "var(--text)" }}>
      <SafeAreaTopScrim backgroundColor="var(--bg)" />
      <div className="mx-auto flex max-w-[1500px]">
        {/* Desktop sidebar */}
        <aside className={`sticky top-0 hidden h-screen shrink-0 flex-col gap-1 overflow-y-auto p-3 transition-all lg:flex ${collapsed ? "w-[68px]" : "w-60"}`}
          style={{ borderRight: "1px solid var(--border)", background: "var(--sidebar)" }} aria-label="Main navigation">
          <div className="mb-3 flex items-center gap-2.5 px-1 pt-1">
            <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg text-[15px] font-bold text-white" style={{ background: "#14213D" }}>F</span>
            {!collapsed && <div className="min-w-0"><p className="text-[15px] font-semibold leading-none tracking-tight">FinPilot</p>
              <p className="mt-1 text-[11px]" style={{ color: "var(--dim)" }}>Financial operations</p></div>}
            <button type="button" className="btn btn-ghost ml-auto !min-h-9 !px-2" aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"} onClick={() => setCollapsed(!collapsed)}>
              {collapsed ? <PanelLeftOpen size={16} /> : <PanelLeftClose size={16} />}</button>
          </div>
          {NAV.map(d => <button key={d.id} type="button" onClick={() => go(d.id)} aria-current={tab === d.id ? "page" : undefined}
            title={collapsed ? d.label : undefined}
            className={`flex items-center gap-2.5 rounded-md px-2.5 py-2 text-left text-sm font-medium transition  ${collapsed ? "justify-center" : ""}`}
            style={tab === d.id ? { background: "rgba(37,99,235,.12)", color: "#1D4ED8" } : { color: "var(--dim)" }}>
            <d.icon size={18} className="shrink-0" />{!collapsed && <span className="truncate">{d.label}</span>}
            {!collapsed && d.id === "command" && pendingApprovals.length > 0 && <span className="ml-auto rounded-full px-1.5 py-0.5 text-[11px] font-semibold" style={{ background: "rgba(217,119,6,.14)", color: "#D97706" }}>{pendingApprovals.length}</span>}
          </button>)}
          {!collapsed && <div className="mt-auto border-t pt-3" style={{ borderColor: "var(--border)" }}>
            <p className="px-2 text-[11px] font-semibold uppercase tracking-wider" style={{ color: "var(--muted)" }}>Workspace</p>
            <p className="mt-1 truncate px-2 text-sm font-medium">{st.client.name}</p>
            <p className="truncate px-2 text-xs" style={{ color: "var(--dim)" }}>{st.client.sector}{st.client.isSample === 1 ? " · Sample data" : ""}</p>
            <p className="mt-2.5 flex items-start gap-1.5 px-2 text-xs leading-relaxed" style={{ color: "var(--dim)" }}><Scale size={13} className="mt-0.5 shrink-0" /> LLM interprets. Code calculates. Humans approve. Every step audit-logged.</p>
            <p className="mt-1.5 px-2 text-xs" style={{ color: "var(--muted)" }}>6 department agents · 50 specialist roles</p>
            <p className="mt-1 px-2 text-[11px]" style={{ color: "var(--muted)" }}>Single-workspace prototype</p></div>}
        </aside>

        <main className="min-w-0 flex-1 px-4 pb-32 pt-4 sm:px-6 lg:px-8 lg:pb-12 lg:pt-5">
          {/* Top bar */}
          <header className="relative z-30 mb-5 flex flex-wrap items-center gap-2 border-b pb-4" style={{ borderColor: "var(--border)" }}>
            <div className="flex items-center gap-2 lg:hidden">
              <span className="grid h-8 w-8 place-items-center rounded-md text-sm font-bold text-white" style={{ background: "#14213D" }}>F</span>
              <span className="text-[15px] font-semibold tracking-tight">FinPilot</span></div>
            <label className="sr-only" htmlFor="client-switch">Active client</label>
            <span className="relative"><Building2 size={15} className="pointer-events-none absolute left-3 top-3.5" style={{ color: "var(--dim)" }} />
              <select id="client-switch" className="!w-auto min-w-[230px] max-w-[320px] !pl-9 font-medium text-sm" value={st.client.id} onChange={e => setClientId(Number(e.target.value))}>
                {st.clients.map((c: Any) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select></span>
            {st.client.isSample === 1 && <span className="chip" style={{ color: "#D97706", borderColor: "rgba(217,119,6,.4)", background: "rgba(217,119,6,.08)" }}>Sample data</span>}
            <div className="relative order-3 w-full sm:order-none sm:ml-auto sm:w-auto">
              <Search size={15} className="absolute left-3 top-3.5" style={{ color: "var(--dim)" }} />
              <input {...FIELDS.listTransactions.search} aria-label="Global search" placeholder="Search transactions, vendors…" className="!pl-9 text-sm sm:!w-64" value={search}
                onChange={e => setSearch(e.target.value)} />
              {searchHits.length > 0 && <div className="card absolute left-0 right-0 top-full z-40 mt-2 overflow-hidden p-1.5">
                {searchHits.map((t: Any) => <button key={t.id} type="button" className="flex w-full items-center justify-between gap-2 rounded-xl px-3 py-2 text-left text-sm hover:bg-[var(--surface2)]"
                  onClick={() => go("accounting")}>
                  <span className="min-w-0"><span className="block truncate font-semibold">{t.description}</span>
                  <span className="text-xs" style={{ color: "var(--dim)" }}>{t.counterparty} · {t.date}</span></span>
                  <span className="mono shrink-0 font-semibold">{short(Math.abs(t.amount))}</span></button>)}
              </div>}
            </div>
            <div className="relative ml-auto sm:ml-0">
              <button type="button" className="btn btn-ghost relative !px-2.5" aria-label={`Notifications, ${notifCount} items need attention`}
                aria-expanded={notifOpen} onClick={() => setNotifOpen(!notifOpen)}>
                <Bell size={17} />{notifCount > 0 && <span className="absolute -right-1 -top-1 grid h-5 min-w-5 place-items-center rounded-full px-1 text-[10px] font-semibold text-white" style={{ background: "#DC2626" }}>{notifCount}</span>}
              </button>
              {notifOpen && <div className="card absolute right-0 top-full z-40 mt-2 w-80 max-w-[86vw] p-3" role="region" aria-label="Notification center">
                <p className="px-1 pb-2 font-semibold">Notification center</p>
                {notifCount === 0 && <p className="px-1 pb-2 text-sm" style={{ color: "var(--dim)" }}>All clear — no approvals, findings or overdue filings.</p>}
                {pendingApprovals.map((a: Any) => <button key={`a${a.id}`} type="button" onClick={() => go("command")} className="flex w-full gap-2.5 rounded-lg p-2.5 text-left hover:bg-[var(--surface2)]">
                  <span className="grid h-8 w-8 shrink-0 place-items-center rounded-md" style={{ background: "var(--surface2)", color: "#D97706" }}><Hourglass size={16} /></span>
                  <span className="text-sm"><span className="block font-bold">Approval needed</span><span style={{ color: "var(--dim)" }}>{a.title} · {pkr(a.amount)}</span></span></button>)}
                {openFindings.slice(0, 4).map((f: Any) => <button key={`f${f.id}`} type="button" onClick={() => go(f.dept === "Forensic" ? "forensic" : "audit")} className="flex w-full gap-2.5 rounded-lg p-2.5 text-left hover:bg-[var(--surface2)]">
                  <span className="grid h-8 w-8 shrink-0 place-items-center rounded-md" style={{ background: "var(--surface2)", color: "#2563EB" }}><AlertTriangle size={16} /></span>
                  <span className="text-sm"><span className="block font-bold">{f.dept} finding · {f.confidence}%</span><span style={{ color: "var(--dim)" }}>{f.title}</span></span></button>)}
                {overdue.map((d: Any) => <button key={`d${d.id}`} type="button" onClick={() => go("compliance")} className="flex w-full gap-2.5 rounded-lg p-2.5 text-left hover:bg-[var(--surface2)]">
                  <span className="grid h-8 w-8 shrink-0 place-items-center rounded-md" style={{ background: "var(--surface2)", color: "#2563EB" }}><Clock size={16} /></span>
                  <span className="text-sm"><span className="block font-bold">Overdue filing</span><span style={{ color: "var(--dim)" }}>{d.title} · {d.authority}</span></span></button>)}
              </div>}
            </div>
            <button type="button" className="btn btn-ghost !px-2.5" aria-label="Toggle light and dark theme" onClick={() => { const v = !light; setLight(v); try { localStorage.setItem("finpilot-theme", v ? "light" : "dark"); } catch { /* private mode */ } }}>{light ? <Moon size={17} /> : <Sun size={17} />}</button>
            <div className="flex items-center gap-2">
              <span className="grid h-8 w-8 place-items-center rounded-full text-[13px] font-semibold text-white" style={{ background: "#14213D" }}>M</span>
              <span className="hidden xl:block"><span className="block text-sm font-medium leading-none">{st.security?.actorLabel ?? "Workspace user"}</span>
              <span className="text-[11px] font-semibold" style={{ color: "var(--dim)" }}>Role: {st.security?.role ?? "unknown"}{["owner", "edit"].includes(st.security?.role) ? " · approver" : " · cannot approve"}</span></span>
            </div>
          </header>

          {tab === "command" && <Command st={st} run={run} decide={decide} instruction={instruction} setInstruction={setInstruction}
            pendingApprovals={pendingApprovals} latestWf={latestWf} go={go} metaOf={metaOf} />}
          {tab === "accounting" && <Accounting st={st} search={search} run={run} invalidate={invalidate} setNotice={setNotice} meta={metaOf("Accounting")} />}
          {tab === "tax" && <Tax st={st} run={run} invalidate={invalidate} setNotice={setNotice} meta={metaOf("Tax")} />}
          {tab === "audit" && <Findings st={st} dept="Audit" run={run} invalidate={invalidate} setNotice={setNotice} meta={metaOf("Audit")}
            intro="Audit preparation & testing — evidence-linked working papers. Statutory audit opinions and signatures remain with licensed auditors." />}
          {tab === "forensic" && <Findings st={st} dept="Forensic" run={run} invalidate={invalidate} setNotice={setNotice} meta={metaOf("Forensic")}
            intro="Anomaly detection with confidence scores. A statistical flag is never presented as proven fraud — every finding needs human investigation." />}
          {tab === "fpa" && <Fpa st={st} run={run} meta={metaOf("FP&A")} invalidate={invalidate} setNotice={setNotice} />}
          {tab === "compliance" && <Compliance st={st} run={run} invalidate={invalidate} setNotice={setNotice} meta={metaOf("Compliance")} />}
          {tab === "clients" && <ClientsDocs st={st} invalidate={invalidate} setNotice={setNotice} setClientId={setClientId} />}
          {tab === "reports" && <Reports st={st} setNotice={setNotice} invalidate={invalidate} />}
        </main>
      </div>

      {/* Mobile bottom navigation */}
      <nav aria-label="Main navigation" className="pb-safe fixed inset-x-0 bottom-0 z-40 lg:hidden">
        <div className="mx-3 mb-3 flex items-stretch justify-around rounded-xl border p-1.5 shadow-sm "
          style={{ background: "var(--surface)", borderColor: "var(--border)" }}>
          {(["command", "accounting", "tax", "fpa"] as Tab[]).map(id => { const d = NAV.find(n => n.id === id) ?? NAV[0]; return (
            <button key={id} type="button" onClick={() => go(id)} aria-current={tab === id ? "page" : undefined}
              className="flex flex-1 flex-col items-center gap-0.5 rounded-lg py-2 text-[11px] font-bold"
              style={tab === id ? { background: "rgba(37,99,235,.12)", color: "#1D4ED8" } : { color: "var(--dim)" }}>
              <d.icon size={19} />{d.short}</button>); })}
          <button type="button" onClick={() => setMoreOpen(true)} aria-label="More departments"
            className="relative flex flex-1 flex-col items-center gap-0.5 rounded-lg py-2 text-[11px] font-bold"
            style={["audit", "compliance", "forensic", "clients", "reports"].includes(tab) ? { background: "rgba(37,99,235,.12)", color: "#1D4ED8" } : { color: "var(--dim)" }}>
            <Menu size={19} />More{pendingApprovals.length > 0 && <span className="absolute right-3 top-1 h-2 w-2 rounded-full bg-amber-500" />}</button>
        </div>
      </nav>
      {moreOpen && <div className="fixed inset-0 z-50 bg-black/60 lg:hidden" role="dialog" aria-modal="true" aria-label="All departments" onClick={() => setMoreOpen(false)}>
        <div className="pb-safe absolute inset-x-0 bottom-0 rounded-t-xl p-4" style={{ background: "var(--surface)" }} onClick={e => e.stopPropagation()}>
          <div className="mx-auto mb-3 h-1.5 w-12 rounded-full" style={{ background: "var(--border)" }} />
          <p className="mb-3 text-base font-semibold">Departments</p>
          <div className="grid grid-cols-2 gap-2.5">
            {NAV.map(d => <button key={d.id} type="button" onClick={() => go(d.id)}
              className="flex items-center gap-2.5 rounded-lg border p-3 text-left font-medium"
              style={tab === d.id ? { background: "rgba(37,99,235,.1)", color: "#1D4ED8", borderColor: "rgba(37,99,235,.35)" } : { background: "var(--surface)", borderColor: "var(--border)" }}>
              <d.icon size={17} className="shrink-0" />
              <span className="text-sm leading-tight">{d.label}</span></button>)}
          </div>
          <button type="button" className="btn btn-ghost mt-3 w-full" onClick={() => setMoreOpen(false)}>Close</button>
        </div></div>}

      {notice && <div role="status" className="toast fixed inset-x-3 bottom-28 z-40 mx-auto flex max-w-xl items-start gap-3 rounded-lg p-4 text-sm font-medium text-white shadow-sm lg:bottom-6"
        style={{ background: "#14213D" }}>
        <CircleCheck size={19} className="mt-0.5 shrink-0" /><p className="flex-1">{notice}</p>
        <button type="button" aria-label="Dismiss notification" onClick={() => setNotice("")}><X size={17} /></button></div>}
    </div>
  );
}

const ASK_CHIPS = [
  "Why is the trial balance not balancing?",
  "Summarize this month's audit findings",
  "What tax is due and why?",
  "Which approvals are waiting?",
  "Explain the duplicate payment finding in simple Urdu/English",
];

function AskGeminiPanel({ st }: Any) {
  const [question, setQuestion] = useState("");
  const [turns, setTurns] = useState<Any[]>([]);
  const [copied, setCopied] = useState(-1);
  useEffect(() => { setTurns([]); setQuestion(""); }, [st.client.id]);
  const ask = useMutation({
    mutationFn: (q: string) => api.askGemini({ clientId: st.client.id, question: q }),
    onSuccess: (r, q) => { setTurns(t => [...t, { question: q, ...r }]); setQuestion(""); },
  });
  const submit = (q: string) => { const v = q.trim(); if (v.length >= 3 && !ask.isPending) ask.mutate(v); };
  const copy = async (text: string, i: number) => {
    try { await navigator.clipboard.writeText(text); setCopied(i); setTimeout(() => setCopied(-1), 2000); } catch { /* clipboard unavailable */ }
  };
  return <section aria-label="Ask Gemini" className="card p-5 sm:p-6" style={{ borderTop: "3px solid #2563EB" }}>
    <div className="flex flex-wrap items-start justify-between gap-2">
      <div>
        <p className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider" style={{ color: "#2563EB" }}>
          <Sparkles size={14} /> Ask Gemini</p>
        <h2 className="mt-1.5 text-lg font-semibold tracking-tight">Ask about {st.client.name}</h2>
        <p className="mt-0.5 text-sm" style={{ color: "var(--dim)" }}>
          Answers explain this client's real figures — trial balance, tax estimate, approvals, findings.
          Gemini reasons, the engine calculates, you approve. It cannot post, approve or file.</p>
      </div>
      {turns.length > 0 && <button type="button" className="btn btn-ghost !min-h-8 !px-3 text-xs"
        onClick={() => { setTurns([]); setCopied(-1); }}><Trash2 size={13} /> Clear</button>}
    </div>
    <form className="mt-4 flex gap-2" onSubmit={e => { e.preventDefault(); submit(question); }}>
      <label className="sr-only" htmlFor="ask-gemini">Ask Gemini about this client's finances</label>
      <span className="relative flex-1">
        <Sparkles size={15} className="pointer-events-none absolute left-3 top-3.5" style={{ color: "#2563EB" }} />
        <input {...FIELDS.askGemini.question} id="ask-gemini" className="!pl-9 text-sm"
          placeholder="Ask Gemini about this client's finances…" value={question}
          onChange={e => setQuestion(e.target.value)} />
      </span>
      <button type="submit" className="btn btn-primary shrink-0 px-4" disabled={ask.isPending || question.trim().length < 3}>
        <Send size={15} />{ask.isPending ? "Asking…" : "Ask"}</button>
    </form>
    <div className="mt-3 flex flex-wrap gap-2" aria-label="Suggested questions">
      {ASK_CHIPS.map(c => <button key={c} type="button" disabled={ask.isPending}
        className="btn btn-ghost !min-h-8 !px-3 !py-1 text-xs font-medium" onClick={() => submit(c)}>{c}</button>)}
    </div>
    {ask.isPending && <p role="status" className="mt-4 flex items-center gap-2 text-sm" style={{ color: "var(--dim)" }}>
      <span className="live-dot h-2 w-2 rounded-full" style={{ background: "#2563EB" }} />
      Reading {st.client.name}'s figures and preparing your answer…</p>}
    {ask.isError && <p role="alert" className="mt-4 flex items-start gap-2 rounded-lg p-3 text-sm"
      style={{ background: "rgba(220,38,38,.08)", color: "#DC2626" }}>
      <CircleAlert size={16} className="mt-0.5 shrink-0" />
      <span>Couldn't get an answer: {String((ask.error as Error)?.message ?? "something went wrong.")} Your question is still in the box — try again.</span></p>}
    {turns.length > 0 && <div className="mt-4 space-y-4" aria-label="Ask Gemini conversation">
      {turns.map((t: Any, i: number) => <article key={i} className="rounded-lg p-4" style={{ background: "var(--surface2)" }}>
        <p className="text-sm font-semibold">{t.question}</p>
        <p className="mt-2 whitespace-pre-wrap break-words text-sm leading-relaxed">{t.answer}</p>
        {t.figuresUsed?.length > 0 && <p className="mt-2.5 flex flex-wrap gap-1.5" aria-label="Figures used">
          {t.figuresUsed.map((f: string) => <span key={f} className="chip mono max-w-full break-words text-left" style={{ whiteSpace: "normal" }}>{f}</span>)}</p>}
        {t.suggestedNextStep && <p className="mt-2.5 text-sm" style={{ color: "var(--dim)" }}>
          <span className="font-semibold" style={{ color: "var(--text)" }}>Next step:</span> {t.suggestedNextStep}</p>}
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <span className="chip max-w-full break-words text-left leading-snug" style={t.providerKind === "gemini"
            ? { color: "#15803D", borderColor: "#15803D55", whiteSpace: "normal" }
            : { color: "#D97706", borderColor: "#D9770655", whiteSpace: "normal" }}>
            <Sparkles size={11} />{t.provider}</span>
          <button type="button" className="btn btn-ghost !min-h-8 !px-2.5 text-xs"
            aria-label={`Copy answer ${i + 1}`} onClick={() => copy(t.answer, i)}>
            {copied === i ? <Check size={13} /> : <Copy size={13} />}{copied === i ? "Copied" : "Copy"}</button>
        </div>
      </article>)}
    </div>}
  </section>;
}

function Command({ st, run, decide, instruction, setInstruction, pendingApprovals, latestWf, go, metaOf }: Any) {
  const profitSeries = st.series.map((s: Any) => ({ month: s.month, profit: s.revenue - s.expenses, revenue: s.revenue }));
  return <div className="rise space-y-4">
    <div>
      <h1 className="text-2xl font-semibold tracking-tight">Financial Command Center</h1>
      <p className="mt-1 text-sm" style={{ color: "var(--dim)" }}>Overview of your financial operations · <span style={{ color: "var(--text)" }} className="font-medium">{st.client.name}</span> · {st.client.sector} · {pendingApprovals.length} approval{pendingApprovals.length === 1 ? "" : "s"} waiting</p>
    </div>

    <AskGeminiPanel st={st} />

    {/* AI command panel */}
    <section className="card p-5 sm:p-6" style={{ borderTop: "3px solid #14213D" }}>
      <div className="max-w-3xl">
        <p className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider" style={{ color: "#2563EB" }}><Bot size={14} /> AI Command Center · 6 department agents · 50 specialist roles</p>
        <h2 className="mt-2 text-xl font-semibold tracking-tight">Assign work to your finance workforce</h2>
        <p className="mt-1 text-sm leading-relaxed" style={{ color: "var(--dim)" }}>One instruction, orchestrated across Accounting, Tax, Audit, FP&A, Compliance and Forensic — with verifiable calculations and your approval gate before anything posts or files.</p>
        <label className="sr-only" htmlFor="instruction">Instruction for FinPilot agents</label>
        <textarea {...FIELDS.runWorkflow.instruction} id="instruction" rows={3} value={instruction} onChange={e => setInstruction(e.target.value)}
          className="mt-4 text-sm leading-relaxed" />
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <button type="button" className="btn btn-primary px-5"
            disabled={run.isPending || instruction.trim().length < 3} onClick={() => run.mutate(instruction)}>
            <Play size={15} />{run.isPending ? "Agents working…" : "Run full close"}</button>
          <span className="text-xs" style={{ color: "var(--dim)" }}>All 6 departments · approval-gated</span>
        </div>
        <div className="mt-4 flex flex-wrap gap-2" aria-label="Suggested AI tasks">
          {PRESETS.slice(1).map((p, i) => <button key={p} type="button" disabled={run.isPending}
            className="btn btn-ghost !min-h-8 !px-3 !py-1 text-xs font-medium"
            onClick={() => { setInstruction(p); run.mutate(p); }}>{CHIP_LABELS[i]}</button>)}
        </div>
      </div>
    </section>

    {/* KPI cards */}
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-6">
      <Kpi label="Clients" value={String(st.kpis.totalClients)} sub="isolated books" grad="#2563EB" icon={Users} />
      <Kpi label="Transactions" value={st.kpis.processedTxns.toLocaleString()} sub="processed" grad="#15803D" icon={Receipt} />
      <Kpi label="Pending approvals" value={String(pendingApprovals.length)} sub="human gate · this client" grad="#D97706" icon={Hourglass} />
      <Kpi label="Open discrepancies" value={String(st.kpis.discrepancies)} sub="audit + forensic" grad="#2563EB" icon={AlertTriangle} />
      <Kpi label="Tax liability" value={short(st.kpis.taxLiability)} sub="deterministic engine" grad="#2563EB" icon={Calculator} />
      <Kpi label="Bank balance" value={short(st.kpis.bank)} sub={st.client.name.replace(" (Sample)", "")} grad="#2563EB" icon={Wallet} />
    </div>

    {/* AI workforce */}
    <section aria-label="AI workforce">
      <div className="mb-3 flex items-end justify-between"><div>
        <h2 className="text-base font-semibold tracking-tight">AI departments</h2>
        <p className="text-sm" style={{ color: "var(--dim)" }}>Six departments, each with its own specialists. Status reflects real workflow state.</p></div></div>
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {DEPT_TABS.map((d: Any) => { const status = deptStatus(d.dept, st, run); const sm = STATUS_META[status]; const Icon = d.icon; return (
          <article key={d.id} className="card card-hover p-4">
            <div className="flex items-start justify-between gap-2">
              <span className="grid h-9 w-9 place-items-center rounded-lg" style={{ background: "var(--surface2)", color: "var(--text)" }}><Icon size={18} /></span>
              <span className="chip" style={{ color: sm.color, borderColor: sm.color + "55" }}>
                <span className={`h-2 w-2 rounded-full ${status === "processing" ? "live-dot" : ""}`} style={{ background: sm.color }} />{sm.label}</span>
            </div>
            <h3 className="mt-3 text-sm font-semibold">{d.label}</h3>
            <p className="mt-0.5 text-sm" style={{ color: "var(--dim)" }}>{d.desc}</p>
            <p className="mt-3 flex items-center gap-1.5 text-xs" style={{ color: "var(--dim)" }}><Bot size={13} /> {(AGENTS[d.dept] ?? []).length} specialist roles</p>
            <div className="mt-3.5 flex gap-2">
              <button type="button" className="btn btn-primary flex-1 !py-1.5 text-[13px]" disabled={run.isPending} onClick={() => run.mutate(d.preset)}>
                <Play size={13} />{run.isPending ? "Working…" : "Run"}</button>
              <button type="button" className="btn btn-ghost flex-1 !py-1.5 text-[13px]" onClick={() => go(d.id)}>Open <ArrowUpRight size={14} /></button>
            </div>
          </article>); })}
      </div>
    </section>

    <div className="grid gap-4 xl:grid-cols-5">
      <div className="min-w-0 xl:col-span-3"><WorkflowTimeline wf={latestWf} running={run.isPending} metaOf={metaOf} /></div>
      <div className="min-w-0 space-y-4 xl:col-span-2">
        <Approvals list={pendingApprovals} decide={decide} />
        <Card title="Compliance deadlines" right={<button type="button" className="text-xs font-semibold" style={{ color: "#2563EB" }} onClick={() => go("compliance")}>View all</button>}>
          {st.deadlines.slice(0, 5).map((d: Any) => <div key={d.id} className="flex items-center justify-between gap-2 py-1.5 text-sm">
            <span>{d.title}<span className="block text-xs" style={{ color: "var(--dim)" }}>{d.authority} · due {d.dueDate}</span></span><Badge s={d.status} /></div>)}
          {!st.deadlines.length && <p className="text-sm" style={{ color: "var(--dim)" }}>No deadlines tracked.</p>}
        </Card>
        <Card title="Agent activity feed">
          <div className="max-h-64 space-y-3 overflow-y-auto">
            {st.audit.slice(0, 8).map((a: Any) => <div key={a.id} className="flex gap-2.5 text-sm">
              <span className="grid h-7 w-7 shrink-0 place-items-center rounded-md" style={{ background: "var(--surface2)", color: "var(--dim)" }}><Bot size={13} /></span>
              <span className="min-w-0"><span className="font-bold">{a.actor}</span> <span style={{ color: "var(--dim)" }}>· {a.action}</span>
              <span className="block truncate text-xs" style={{ color: "var(--dim)" }}>{a.detail}</span></span></div>)}
            {!st.audit.length && <p className="text-sm" style={{ color: "var(--dim)" }}>Run a workflow and agent activity appears here.</p>}
          </div>
        </Card>
      </div>
    </div>

    <div className="grid gap-4 lg:grid-cols-3">
      <Card title="Revenue vs expenses (posted ledger)" className="lg:col-span-1">
        <div className="h-56"><ResponsiveContainer><BarChart data={st.series}>
          <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" /><XAxis dataKey="month" tick={{ fontSize: 11, fill: "var(--dim)" }} />
          <YAxis tickFormatter={(v: number) => `${(v / 1e5).toFixed(0)}L`} tick={{ fontSize: 11, fill: "var(--dim)" }} />
          <Tooltip formatter={(v: Any) => pkr(Number(v))} contentStyle={{ background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 8, color: "var(--text)" }} />
          <Bar dataKey="revenue" name="Revenue" fill="#2563EB" radius={[3, 3, 0, 0]} /><Bar dataKey="expenses" name="Expenses" fill="#94A3B8" radius={[3, 3, 0, 0]} />
        </BarChart></ResponsiveContainer></div>
        <p className="flex gap-4 text-xs" style={{ color: "var(--dim)" }}><span><span style={{ color: "#2563EB" }}>●</span> Revenue</span><span><span style={{ color: "#94A3B8" }}>●</span> Expenses</span></p>
      </Card>
      <Card title="Profitability trend" className="lg:col-span-1">
        <div className="h-56"><ResponsiveContainer><AreaChart data={profitSeries}>
          <defs><linearGradient id="profitFill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#2563EB" stopOpacity={0.22} /><stop offset="100%" stopColor="#2563EB" stopOpacity={0.05} /></linearGradient></defs>
          <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" /><XAxis dataKey="month" tick={{ fontSize: 11, fill: "var(--dim)" }} />
          <YAxis tickFormatter={(v: number) => `${(v / 1e5).toFixed(0)}L`} tick={{ fontSize: 11, fill: "var(--dim)" }} />
          <Tooltip formatter={(v: Any) => pkr(Number(v))} contentStyle={{ background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 8, color: "var(--text)" }} />
          <Area type="monotone" dataKey="profit" name="Profit" stroke="#2563EB" strokeWidth={2} fill="url(#profitFill)" />
        </AreaChart></ResponsiveContainer></div>
        <p className="text-xs font-bold" style={{ color: "var(--dim)" }}>Net margin <span style={{ color: "#15803D" }}>{st.statements.netMargin}%</span> · forecast profit {short(st.forecast.nextProfit)}</p>
      </Card>
      <Card title="Recent financial operations" right={<button type="button" className="text-xs font-semibold" style={{ color: "#15803D" }} onClick={() => go("accounting")}>Ledger</button>}>
        {st.txns.slice(0, 7).map((t: Any) => <div key={t.id} className="flex items-center gap-2.5 py-1.5 text-sm">
          <span className="grid h-7 w-7 shrink-0 place-items-center rounded-md" style={{ background: "var(--surface2)", color: t.amount >= 0 ? "#15803D" : "var(--dim)" }}>
            {t.amount >= 0 ? <ArrowDownRight size={14} /> : <ArrowUpRight size={14} />}</span>
          <span className="min-w-0 flex-1"><span className="block truncate font-semibold">{t.description}</span>
            <span className="text-xs" style={{ color: "var(--dim)" }}>{t.date} · {t.category} · {t.status}</span></span>
          <span className="mono shrink-0 font-semibold" style={{ color: t.amount >= 0 ? "#15803D" : "var(--text)" }}>{t.amount >= 0 ? "+" : "−"}{short(Math.abs(t.amount)).replace("PKR ", "")}</span></div>)}
        {!st.txns.length && <p className="text-sm" style={{ color: "var(--dim)" }}>No operations yet.</p>}
      </Card>
    </div>
  </div>;
}

function WorkflowTimeline({ wf, running, metaOf }: Any) {
  if (!wf) return <Card title="Agent execution timeline">
    <Empty title={running ? "Orchestrator is delegating…" : "No workflow yet"}
      body={running ? "Department agents are picking up their tasks." : "Press “Run full close” — watch the orchestrator delegate across all six departments, reconcile the bank, calculate tax, and raise audit findings."} /></Card>;
  return <Card title="Agent execution timeline" right={<Badge s={wf.status} />}>
    <p className="mb-1 break-words text-sm font-semibold">“{wf.instruction}”</p>
    <p className="mb-4 break-words text-xs" style={{ color: "var(--dim)" }}>{wf.summary}</p>
    <ol>
      {wf.steps.map((s: Any, i: number) => { void metaOf(s.dept); return <li key={i} className="relative flex gap-3 pb-4">
        {i < wf.steps.length - 1 && <span className="absolute left-[15px] top-9 h-[calc(100%-28px)] w-0.5 rounded" style={{ background: "var(--border)" }} />}
        <span className="z-10 grid h-8 w-8 shrink-0 place-items-center rounded-full border" style={{ background: "var(--surface)", borderColor: "var(--border)", color: s.status === "done" ? "#15803D" : s.status === "attention" ? "#D97706" : "var(--dim)" }}>
          {s.status === "done" ? <Check size={15} /> : s.status === "attention" ? <AlertTriangle size={14} /> : <Hourglass size={14} />}</span>
        <div className="min-w-0 break-words text-sm">
          <p className="font-bold">{s.agent} <span className="chip ml-1">{s.dept}</span> <Badge s={s.status} /></p>
          <p style={{ color: "var(--dim)" }}>{s.action}</p><p className="mt-0.5">{s.result}</p>
        </div></li>; })}
    </ol>
  </Card>;
}

function Approvals({ list, decide }: { list: Any[]; decide: Any }) {
  const [confirmReject, setConfirmReject] = useState<Any>(null);
  return <Card title="Approval Center — human gate" right={<span className="chip" style={{ color: "#D97706", borderColor: "#D9770655" }}>{list.length} pending</span>}>
    {!list.length && <Empty title="Nothing waiting" body="Journal posting, tax filing, payments and regulatory actions always stop here first." />}
    {list.map((a: Any) => <div key={a.id} className="mb-3 rounded-lg p-4" style={{ background: "var(--surface2)" }}>
      <p className="text-sm font-bold">{a.title}</p>
      <p className="mt-1 break-words text-xs leading-relaxed" style={{ color: "var(--dim)" }}>{a.detail}</p>
      <p className="mono mt-2 text-lg font-semibold">{pkr(a.amount)}</p>
      <p className="mt-1 text-[11px]" style={{ color: "var(--dim)" }}>Authorizes only: {(a.resources ?? []).length ? a.resources.map((r: Any) => `${r.kind} #${r.id}`).join(", ") : "no bound resources"}</p>
      <div className="mt-3 flex gap-2">
        <button type="button" className="btn flex-1 !py-1.5 text-[13px] text-white" style={{ background: "#15803D" }} disabled={decide.isPending} onClick={() => decide.mutate({ approvalId: a.id, approve: true })}><Check size={15} /> Approve</button>
        <button type="button" className="btn btn-ghost flex-1 !py-2" disabled={decide.isPending} onClick={() => setConfirmReject(a)}><X size={15} /> Reject</button>
      </div></div>)}
    {confirmReject && <Confirm title="Reject this action?" confirmLabel="Yes, reject"
      body={`“${confirmReject.title}” (${pkr(confirmReject.amount)}) will be discarded and logged in the audit trail. Draft journals tied to it will not post.`}
      onCancel={() => setConfirmReject(null)}
      onConfirm={() => { decide.mutate({ approvalId: confirmReject.id, approve: false }); setConfirmReject(null); }} />}
  </Card>;
}

function Accounting({ st, search, run, invalidate, setNotice, meta }: Any) {
  const [form, setForm] = useState({ date: today(), description: "", counterparty: "", amount: "", kind: "expense", taxClass: "taxable", txnType: "other", hasDoc: false });
  const [statusFilter, setStatusFilter] = useState("all");
  const [sort, setSort] = useState<"date" | "amount">("date");
  const [page, setPage] = useState(0);
  const add = useMutation({ mutationFn: () => api.addTransaction({ clientId: st.client.id, date: form.date, description: form.description, counterparty: form.counterparty, amount: Number(form.amount), kind: form.kind as "income" | "expense", taxClass: form.taxClass as "taxable" | "exempt", txnType: form.txnType as Any, hasDoc: form.hasDoc, idempotencyKey: crypto.randomUUID() }),
    onSuccess: r => { setNotice(`Classified as ${r.category}. Draft journal created — approve it in Command Center to post.`); setForm({ ...form, description: "", counterparty: "", amount: "" }); invalidate(); },
    onError: e => setNotice(String((e as Error).message ?? e)) });
  const ledgerQuery = useQuery({ queryKey: ["ledger", st.client.id, search, statusFilter, sort, page],
    queryFn: () => api.listTransactions({ clientId: st.client.id, search, status: statusFilter as Any,
      sort: sort === "date" ? "date_desc" : "amount_desc", page, pageSize: 10 }) });
  const filtered = ledgerQuery.data?.rows ?? [];
  const pages = ledgerQuery.data?.pages ?? 1;
  const pageRows = filtered;
  const unmatched = st.bankLines.filter((b: Any) => !b.matchedTxnId);
  const matchLine = useMutation({ mutationFn: (a: { bankLineId: number; txnId: number | null }) => api.matchBankLine(a),
    onSuccess: r => { setNotice(r.message); invalidate(); }, onError: e => setNotice(String((e as Error).message ?? e)) });
  const reverse = useMutation({ mutationFn: (journalId: number) => api.reverseJournal({ journalId, date: today(), reason: "Correction requested from Accounting" }),
    onSuccess: r => { setNotice(`Reversal draft journal #${r.journalId} created — approve it in Command Center to post the correction.`); invalidate(); },
    onError: e => setNotice(String((e as Error).message ?? e)) });
  const [periodLabel, setPeriodLabel] = useState(thisMonth());
  const periodCtl = useMutation({ mutationFn: (closed: boolean) => api.setPeriodStatus({ clientId: st.client.id, label: periodLabel, closed }),
    onSuccess: r => { setNotice(r.message); invalidate(); }, onError: e => setNotice(String((e as Error).message ?? e)) });
  return <div className="rise space-y-4">
    <DeptHero meta={meta} run={run} intro="Invoice & receipt processing, automatic double-entry journals, general ledger, AP/AR, bank reconciliation, statements and month-end closing. Journals post only after your approval." />
    <AgentGrid dept="Accounting" meta={meta} status={deptStatus("Accounting", st, run)} st={st} setNotice={setNotice} />
    <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
      <Kpi label="Revenue (posted)" value={short(st.statements.revenue)} grad="#15803D" icon={TrendingUp} />
      <Kpi label="Net profit" value={short(st.statements.profit)} sub={`${st.statements.netMargin}% margin`} grad="#2563EB" icon={Sparkles} />
      <Kpi label="Receivables" value={short(st.statements.ar)} sub={`DSO ~${st.statements.dsoDays} days (30-day credit sales)`} grad="#2563EB" icon={ArrowDownRight} />
      <Kpi label="Payables" value={short(st.statements.ap)} sub={`${st.pendingTxns.length} docs pending`} grad="#D97706" icon={ArrowUpRight} />
    </div>
    <Card title="Add transaction — Bookkeeping Agent classifies & drafts journal">
      <form className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-6" onSubmit={e => { e.preventDefault(); if (form.description && form.counterparty && Number(form.amount) > 0) add.mutate(); else setNotice("Fill description, counterparty and a positive amount."); }}>
        <label className="text-xs font-bold">Date<input type="date" aria-label="Transaction date" value={form.date} onChange={e => setForm({ ...form, date: e.target.value })} /></label>
        <label className="text-xs font-bold lg:col-span-2">Description<input {...FIELDS.addTransaction.description} aria-label="Description" placeholder="e.g. Supplier stock purchase" value={form.description} onChange={e => setForm({ ...form, description: e.target.value })} /></label>
        <label className="text-xs font-bold">Counterparty<input {...FIELDS.addTransaction.counterparty} aria-label="Counterparty" placeholder="Vendor / customer" value={form.counterparty} onChange={e => setForm({ ...form, counterparty: e.target.value })} /></label>
        <label className="text-xs font-bold">Amount PKR<input {...FIELDS.addTransaction.amount} aria-label="Amount in PKR" placeholder="250000" value={form.amount} onChange={e => setForm({ ...form, amount: e.target.value })} /></label>
        <label className="text-xs font-bold">Type<select aria-label="Income or expense" value={form.kind} onChange={e => setForm({ ...form, kind: e.target.value })}><option value="expense">Expense</option><option value="income">Income</option></select></label>
        <label className="text-xs font-bold">Tax class<select aria-label="Tax class" value={form.taxClass} onChange={e => setForm({ ...form, taxClass: e.target.value })}><option value="taxable">Taxable</option><option value="exempt">Exempt</option></select></label>
        <label className="text-xs font-bold">Transaction type<select aria-label="Transaction type" value={form.txnType} onChange={e => setForm({ ...form, txnType: e.target.value })}>
          {[["other", "Other / classify"], ["cash_sale", "Cash sale"], ["bank_receipt", "Bank receipt"], ["credit_sale", "Credit sale"], ["cash_expense", "Cash expense"], ["bank_expense", "Bank expense"], ["credit_purchase", "Credit purchase"], ["transfer", "Transfer cash/bank"]].map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
        <label className="flex items-center gap-2 self-end text-xs font-bold"><input type="checkbox" className="!w-auto" aria-label="Supporting document available" checked={form.hasDoc} onChange={e => setForm({ ...form, hasDoc: e.target.checked })} /> Document evidence (input tax)</label>
        <button type="submit" className="btn btn-primary self-end" disabled={add.isPending}><Plus size={15} /> Add & classify</button>
      </form>
    </Card>
    <div className="grid gap-4 xl:grid-cols-2">
      <Card title={`Trial balance — Dr ${short(st.tbDebit)} = Cr ${short(st.tbCredit)}`} right={<Badge s={st.tbDebit === st.tbCredit ? "done" : "attention"} />}>
        <div className="scroll-x max-h-96 overflow-y-auto"><table><thead><tr><th>Code</th><th>Account</th><th>Type</th><th className="!text-right">Balance</th></tr></thead>
          <tbody>{st.trialBalance.map((x: Any) => <tr key={x.code}><td className="mono">{x.code}</td><td className="font-semibold">{x.name}</td><td style={{ color: "var(--dim)" }}>{x.type}</td>
            <td className="mono !text-right">{x.balance >= 0 ? `Dr ${pkr(x.balance)}` : `Cr ${pkr(-x.balance)}`}</td></tr>)}</tbody></table></div>
      </Card>
      <div className="space-y-4">
        <Card title="Financial statements (posted ledger)">
          {[["Revenue", st.statements.revenue], ["Expenses", -st.statements.expenses], ["Net profit", st.statements.profit], ["Total assets", st.statements.assets], ["Total liabilities", st.statements.liabilities], ["Equity + profit", st.statements.retainedWithProfit], ["Current ratio", st.statements.currentRatio]].map(([k, v]: Any) =>
            <div key={k} className="flex justify-between border-b py-2 text-sm last:border-0" style={{ borderColor: "var(--border)" }}><span style={{ color: "var(--dim)" }}>{k}</span><span className="mono font-semibold">{k === "Current ratio" ? `${v}×` : pkr(v)}</span></div>)}
        </Card>
        <Card title={`Bank reconciliation — ${st.bankLines.length - unmatched.length}/${st.bankLines.length} matched`}>
          <div className="mb-3 h-2.5 overflow-hidden rounded-full" style={{ background: "var(--surface2)" }}>
            <div className="h-full rounded-full transition-all" style={{ width: `${st.bankLines.length ? ((st.bankLines.length - unmatched.length) / st.bankLines.length) * 100 : 100}%`, background: "#2563EB" }} /></div>
          {unmatched.length ? unmatched.map((b: Any) => <div key={b.id} className="py-1.5 text-sm">
            <div className="flex justify-between gap-2">
              <span><AlertTriangle size={14} className="mr-1 inline" style={{ color: "#D97706" }} />{b.description}<span className="block text-xs" style={{ color: "var(--dim)" }}>{b.date} · {b.matchStatus}{b.matchConfidence ? ` · best candidate ${b.matchConfidence}%` : ""}{b.matchedBy ? ` · ${b.matchedBy}` : ""}</span></span>
              <span className="mono font-semibold">{pkr(b.amount)}</span></div>
            <label className="mt-1 block text-xs font-bold">Manual match to ledger transaction
              <select aria-label={`Match bank line ${b.id} to transaction`} defaultValue="" onChange={e => { if (e.target.value) matchLine.mutate({ bankLineId: b.id, txnId: Number(e.target.value) }); }}>
                <option value="">Select transaction…</option>
                {st.txns.filter((t: Any) => !st.bankLines.some((x: Any) => x.matchedTxnId === t.id)).slice(0, 40).map((t: Any) =>
                  <option key={t.id} value={t.id}>{t.date} · {t.description} · {pkr(t.amount)}</option>)}
              </select></label></div>)
            : <p className="text-sm" style={{ color: "var(--dim)" }}>All bank lines matched to ledger entries.</p>}
          {(st.reconRuns ?? []).length > 0 && <p className="mt-2 text-xs" style={{ color: "var(--dim)" }}>Last reconciliation run: {st.reconRuns[0].matched} matched, {st.reconRuns[0].unmatched} unmatched · {new Date(st.reconRuns[0].createdAt).toLocaleString()}</p>}
        </Card>
      </div>
    </div>
    <div className="grid gap-4 xl:grid-cols-2">
      <Card title={`AP / AR aging (as of ${st.aging?.asOfDate ?? ""}, by due date)`}>
        {[["Receivables (open invoices)", st.aging?.ar], ["Payables (open invoices)", st.aging?.ap]].map(([label, b]: Any) => b && <div key={label} className="py-1.5 text-sm">
          <p className="font-semibold">{label} · <span className="mono">{pkr(b.total)}</span></p>
          <p className="text-xs" style={{ color: "var(--dim)" }}>Current {pkr(b.current)} · 1–30d overdue {pkr(b.d1_30)} · 31–60d {pkr(b.d31_60)} · 61–90d {pkr(b.d61_90)} · 90d+ {pkr(b.over90)}</p></div>)}
        <p className="mt-1 text-xs" style={{ color: "var(--dim)" }}>Basis: {st.aging?.basis ?? "open invoices"}. Payments settle invoices only by explicit allocation below.</p>
      </Card>
      <ApArSubledger st={st} invalidate={invalidate} setNotice={setNotice} />
      <Card title="Accounting periods">
        <p className="text-sm" style={{ color: "var(--dim)" }}>Close a month to refuse journals dated inside it. Corrections then go through reversal journals in an open period.</p>
        <div className="mt-2.5 flex flex-wrap items-end gap-2">
          <label className="text-xs font-bold">Period (YYYY-MM)<input aria-label="Accounting period" value={periodLabel} onChange={e => setPeriodLabel(e.target.value)} placeholder="YYYY-MM" /></label>
          <button type="button" className="btn btn-ghost" disabled={periodCtl.isPending} onClick={() => periodCtl.mutate(true)}>Close period</button>
          <button type="button" className="btn btn-ghost" disabled={periodCtl.isPending} onClick={() => periodCtl.mutate(false)}>Reopen</button>
        </div>
        {(st.periods ?? []).map((x: Any) => <p key={x.id} className="mt-1.5 text-sm">{x.label} <Badge s={x.status} /></p>)}
      </Card>
    </div>
    <Card title={`General ledger${search ? ` — matching “${search}”` : ""} (${ledgerQuery.data?.total ?? st.txnCount} total, server-paginated)`}
      right={<div className="flex gap-2">
        <label className="sr-only" htmlFor="status-filter">Filter by status</label>
        <select id="status-filter" className="!w-auto !py-1.5 text-xs font-bold" value={statusFilter} onChange={e => { setStatusFilter(e.target.value); setPage(0); }}>
          <option value="all">All statuses</option><option value="posted">Posted</option><option value="pending">Pending</option><option value="reversed">Reversed</option></select>
        <label className="sr-only" htmlFor="sort-ledger">Sort ledger</label>
        <select id="sort-ledger" className="!w-auto !py-1.5 text-xs font-bold" value={sort} onChange={e => { setSort(e.target.value as "date" | "amount"); setPage(0); }}>
          <option value="date">Newest first</option><option value="amount">Largest first</option></select>
      </div>}>
      {pageRows.length ? <div className="scroll-x"><table><thead><tr><th>Date</th><th>Description</th><th>Counterparty</th><th>Category</th><th>Source</th><th>Status</th><th className="!text-right">Amount</th></tr></thead>
        <tbody>{pageRows.map((t: Any) => <tr key={t.id}><td className="mono whitespace-nowrap">{t.date}</td><td className="font-semibold">{t.description}{!t.hasDoc && <span className="chip ml-1" style={{ color: "#DC2626", borderColor: "rgba(220,38,38,.4)" }}>no doc</span>}</td>
          <td>{t.counterparty}</td><td>{t.category}</td><td style={{ color: "var(--dim)" }}>{t.source}</td><td><Badge s={t.status} /></td>
          <td className="mono !text-right font-semibold" style={{ color: t.amount >= 0 ? "#15803D" : undefined }}>{pkr(t.amount)}</td></tr>)}</tbody></table></div>
        : <Empty title="No transactions match" body="Try a different search or status filter, or add a transaction above." />}
      {pages > 1 && <div className="mt-3 flex items-center justify-between text-sm">
        <button type="button" className="btn btn-ghost !py-1.5" disabled={page === 0} onClick={() => setPage(page - 1)}>← Prev</button>
        <span style={{ color: "var(--dim)" }}>Page {page + 1} of {pages}</span>
        <button type="button" className="btn btn-ghost !py-1.5" disabled={page >= pages - 1} onClick={() => setPage(page + 1)}>Next →</button></div>}
    </Card>
    <Card title="Journal entries (double-entry, debit = credit enforced in code)">
      {st.journals.length ? <div className="space-y-2">{st.journals.slice(0, 12).map((j: Any) => <details key={j.id} className="rounded-lg p-3.5" style={{ background: "var(--surface2)" }}>
        <summary className="cursor-pointer text-sm font-semibold">{j.date} · {j.memo} <Badge s={j.status} /> <span className="mono float-right">{pkr(j.total)}</span></summary>
        <table className="mt-2"><tbody>{j.lines.map((l: Any) => <tr key={l.id}><td className="mono">{l.accountCode}</td><td>{l.accountName}</td>
          <td className="mono !text-right">{l.debit ? `Dr ${pkr(l.debit)}` : ""}</td><td className="mono !text-right">{l.credit ? `Cr ${pkr(l.credit)}` : ""}</td></tr>)}</tbody></table>
        {j.status === "posted" && <button type="button" className="btn btn-ghost mt-2 !py-1.5 text-xs" disabled={reverse.isPending}
          onClick={() => reverse.mutate(j.id)}>Reverse this journal (draft correction, approval-gated)</button>}
      </details>)}</div> : <Empty title="No journals yet" body="Run the accounting workflow — the Journal Entry Agent drafts balanced entries for your approval." />}
    </Card>
  </div>;
}

function Tax({ st, run, invalidate, setNotice, meta }: Any) {
  const [calc, setCalc] = useState({ annualSalary: 1800000, companyProfit: 5000000, taxableSales: 10000000, taxablePurchases: 6000000, registrationStatus: "unknown", clientId: st.client.id });
  const [result, setResult] = useState<Any>(null);
  const [rules, setRules] = useState({ salesTaxRate: st.rules.salesTaxRate, corporateRate: st.rules.corporateRate, whtServicesRate: st.rules.whtServicesRate, whtGoodsRate: st.rules.whtGoodsRate });
  const doCalc = useMutation({ mutationFn: () => api.calculateTax(calc), onSuccess: setResult, onError: e => setNotice(String((e as Error).message ?? e)) });
  const saveRules = useMutation({ mutationFn: () => api.updateRules(rules), onSuccess: () => { setNotice("Tax rules updated — deterministic engine now uses your versioned rates."); invalidate(); },
    onError: e => setNotice(String((e as Error).message ?? e)) });
  return <div className="rise space-y-4">
    <DeptHero meta={meta} run={run} intro="Pakistan-first tax ESTIMATES from a deterministic, versioned rules engine — never by LLM guessing, and not verified filing calculations. Validate rules against the current Finance Act. FBR/IRIS connector is a labeled sandbox until authorized credentials connect." />
    <AgentGrid dept="Tax" meta={meta} status={deptStatus("Tax", st, run)} st={st} setNotice={setNotice} />
    <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
      <Kpi label="Sales tax net payable" value={short(st.tax.salesTaxNet)} sub={`Out ${short(st.tax.outputTax)} − In ${short(st.tax.inputTax)}`} grad="#2563EB" icon={Receipt} />
      <Kpi label="Income tax" value={short(st.tax.corpTax)} sub={`@${st.rules.corporateRate}% of profit`} grad="#2563EB" icon={Calculator} />
      <Kpi label="Withholding tax" value={short(st.tax.wht)} sub={`services @${st.rules.whtServicesRate}%`} grad="#DC2626" icon={Landmark} />
      <Kpi label="Total payable" value={short(st.tax.totalPayable)} sub="approval-gated filing" grad="#D97706" icon={Hourglass} />
    </div>
    <Card title="Tax estimate breakdown — inputs, formulas, rule version">
      {(st.tax.breakdown ?? []).map((b: Any) => <div key={b.label} className="border-b py-2 text-sm last:border-0" style={{ borderColor: "var(--border)" }}>
        <div className="flex justify-between gap-2"><span className="font-medium">{b.label}</span><span className="mono font-semibold">{pkr(b.amount)}</span></div>
        <p className="text-xs" style={{ color: "var(--dim)" }}>{b.formula}</p></div>)}
      <p className="mt-2 text-xs font-semibold" style={{ color: "#D97706" }}>{st.tax.disclaimer} Rules: {st.tax.rulesVersion}</p>
    </Card>
    <div className="grid gap-4 lg:grid-cols-2">
      <Card title="Deterministic tax calculator (estimate)">
        <div className="grid gap-2.5 sm:grid-cols-2">
          {([["annualSalary", "Annual salary (PKR)"], ["companyProfit", "Company profit (PKR)"], ["taxableSales", "Taxable sales (PKR)"], ["taxablePurchases", "Taxable purchases (PKR)"]] as const).map(([k, label]) =>
            <label key={k} className="text-xs font-bold">{label}<input type="number" min="0" aria-label={label} value={calc[k]} onChange={e => setCalc({ ...calc, [k]: Number(e.target.value) })} /></label>)}
        </div>
        <label className="mt-2.5 block text-xs font-bold">Sales-tax registration (unknown is never assumed registered)
          <select aria-label="Calculator registration status" value={calc.registrationStatus} onChange={e => setCalc({ ...calc, registrationStatus: e.target.value })}>
            <option value="unknown">Unknown</option><option value="registered">Registered</option><option value="unregistered">Unregistered</option></select></label>
        <button type="button" className="btn btn-primary mt-3 w-full" disabled={doCalc.isPending} onClick={() => doCalc.mutate()}><Calculator size={15} />{doCalc.isPending ? "Calculating…" : "Calculate in code"}</button>
        {result && <div className="mt-3 space-y-1.5 rounded-lg p-4 text-sm" style={{ background: "var(--surface2)" }}>
          {[["Personal: salary tax (annual)", result.personalTaxPayable ?? result.salaryTax], ["Salary tax (monthly deduction)", result.monthlySalaryTax], ["Company: corporate tax", result.corporateTax], ["Company: sales tax net", result.salesTaxNet], ["Company total payable (excl. salary)", result.companyTaxPayable ?? result.totalPayable]].map(([k, v]: Any) =>
            <div key={k} className="flex justify-between"><span style={{ color: "var(--dim)" }}>{k}</span><span className="mono font-semibold">{pkr(v)}</span></div>)}
          {(result.breakdown ?? []).map((b: Any) => <p key={b.label} className="text-xs" style={{ color: "var(--dim)" }}>{b.label}: {b.formula} = <span className="mono">{pkr(b.amount)}</span></p>)}
          <p className="pt-1 text-xs" style={{ color: "var(--dim)" }}>Slabs: {result.slabs.map((s: Any) => s.upTo ? `≤${(s.upTo / 1e5).toFixed(0)}L @${s.rate}%` : `above @${s.rate}%`).join(" · ")}. {result.rulesVersion}. {result.disclaimer}</p>
        </div>}
      </Card>
      <Card title="Versioned tax rules (editable)">
        <div className="grid gap-2.5 sm:grid-cols-2">
          {([["salesTaxRate", "Sales tax %"], ["corporateRate", "Corporate / AOP %"], ["whtServicesRate", "WHT services %"], ["whtGoodsRate", "WHT goods %"]] as const).map(([k, label]) =>
            <label key={k} className="text-xs font-bold">{label}<input type="number" min="0" max="60" step="0.5" aria-label={label} value={rules[k]} onChange={e => setRules({ ...rules, [k]: Number(e.target.value) })} /></label>)}
        </div>
        <button type="button" className="btn btn-ghost mt-3 w-full" disabled={saveRules.isPending} onClick={() => saveRules.mutate()}>Save rules version</button>
        <p className="mt-3 rounded-lg p-3.5 text-xs leading-relaxed" style={{ background: "var(--surface2)", color: "var(--dim)" }}>
          Current: {st.rules.version}. Digital invoicing & IRIS submission activate only through officially authorized FBR mechanisms — sandbox mode never fakes a filing.</p>
      </Card>
    </div>
  </div>;
}

function Findings({ st, dept, run, invalidate, intro, meta, setNotice }: Any) {
  const resolve = useMutation({ mutationFn: (a: { findingId: number; status: "resolved" | "dismissed" | "open" }) => api.resolveFinding(a), onSuccess: invalidate });
  const [explanations, setExplanations] = useState<Record<number, Any>>({});
  const explain = useMutation({ mutationFn: (findingId: number) => api.explainFinding({ findingId }),
    onSuccess: (r, findingId) => setExplanations(prev => ({ ...prev, [findingId]: r })) });
  const [statusFilter, setStatusFilter] = useState("all");
  const list = st.findings.filter((f: Any) => f.dept === dept && (statusFilter === "all" || f.status === statusFilter));
  const open = list.filter((f: Any) => f.status === "open").length;
  return <div className="rise space-y-4">
    <DeptHero meta={meta} run={run} intro={intro} />
    <AgentGrid dept={dept} meta={meta} status={deptStatus(dept, st, run)} st={st} setNotice={setNotice} />
    <div className="grid grid-cols-3 gap-3">
      <Kpi label="Findings" value={String(list.length)} grad={meta.grad} icon={SearchCheck} />
      <Kpi label="Open" value={String(open)} sub="need review" grad="#D97706" icon={Hourglass} />
      <Kpi label="Resolved" value={String(list.length - open)} grad="#15803D" icon={CircleCheck} />
    </div>
    {dept === "Forensic" && st.ml && <Card title={`Anomaly model — ${st.ml.modelCard.name}`}>
      <p className="text-sm" style={{ color: "var(--dim)" }}>{st.ml.modelCard.type}. Features: {st.ml.modelCard.features.join(", ")}.
        Training data: {st.ml.modelCard.trainingData}. Evaluation: {st.ml.modelCard.evaluation}. {st.ml.modelCard.limitations}.</p>
      <p className="mt-1.5 text-sm">Top vendor concentration: <span className="font-semibold">{st.ml.vendorConcentration.topVendor || "—"} ({st.ml.vendorConcentration.topSharePct}% of spend, {st.ml.vendorConcentration.vendorCount} vendors)</span></p>
      {(st.ml.anomalies ?? []).slice(0, 5).map((a: Any) => <p key={a.txnId} className="mt-1 text-xs" style={{ color: "var(--dim)" }}>
        Txn #{a.txnId} score {a.score}/100 — {a.reasons.join("; ")}</p>)}
    </Card>}
    <div className="flex items-center gap-2 text-sm"><label className="text-xs font-bold" htmlFor={`finding-status-${dept}`}>Finding status</label>
      <select id={`finding-status-${dept}`} className="!w-auto !py-1.5 text-xs font-bold" value={statusFilter} onChange={e => setStatusFilter(e.target.value)}>
        <option value="all">All</option><option value="open">Open</option><option value="resolved">Resolved</option><option value="dismissed">Dismissed</option></select>
      <span style={{ color: "var(--dim)" }}>{dept} findings only</span></div>
    {!list.length && <Card><Empty title="No findings yet" body="Run the department workflow. Agents test duplicates, missing evidence, round amounts and outliers against the real ledger." /></Card>}
    {list.map((f: Any) => <article key={f.id} className="card card-hover relative overflow-hidden p-4 sm:p-5">
      <span className="absolute inset-y-0 left-0 w-[3px]" style={{ background: f.severity === "high" ? "#DC2626" : "#D97706" }} />
      <div className="flex flex-wrap items-center gap-2 pl-2"><Badge s={f.severity} /><span className="chip">{f.dept}</span><Badge s={f.status} />
        <span className="ml-auto text-xs font-bold" style={{ color: "var(--dim)" }}>Confidence {f.confidence}%</span></div>
      <h3 className="mt-2 pl-2 font-semibold">{f.title}</h3>
      <p className="mt-1 pl-2 text-sm" style={{ color: "var(--dim)" }}>{f.detail}</p>
      <p className="mono ml-2 mt-2 rounded-lg p-3 text-xs" style={{ background: "var(--surface2)" }}>Evidence: {f.evidence}</p>
      <div className="ml-2 mt-2.5 h-2 overflow-hidden rounded-full" style={{ background: "var(--surface2)" }}>
        <div className="h-full rounded-full" style={{ width: `${f.confidence}%`, background: f.severity === "high" ? "#DC2626" : "#D97706" }} /></div>
      {explanations[f.id] && <div className="ml-2 mt-3 rounded-lg p-3.5 text-sm" style={{ background: "var(--surface2)" }}>
        <p>{explanations[f.id].explanation}</p>
        {explanations[f.id].suggestedNextStep && <p className="mt-1.5 text-xs" style={{ color: "var(--dim)" }}>Next step: {explanations[f.id].suggestedNextStep}</p>}
        {explanations[f.id].caution && <p className="mt-1 text-xs" style={{ color: "var(--dim)" }}>Caution: {explanations[f.id].caution}</p>}
        <p className="mt-1.5 text-xs font-semibold" style={{ color: "var(--dim)" }}>Explained by {explanations[f.id].provider} — explanation only, finding unchanged.</p>
      </div>}
      <div className="ml-2 mt-3 flex flex-wrap gap-2">
        <button type="button" className="btn btn-ghost !py-2" disabled={explain.isPending} onClick={() => explain.mutate(f.id)}>
          <Sparkles size={14} /> {explain.isPending ? "Explaining…" : st.google?.gemini?.configured ? "Explain with Gemini" : "Explain finding"}</button>
      </div>
      {f.status === "open" && <div className="ml-2 mt-3 flex flex-wrap gap-2">
        <button type="button" className="btn !py-1.5 text-[13px] text-white" style={{ background: "#15803D" }} onClick={() => resolve.mutate({ findingId: f.id, status: "resolved" })}><Check size={14} /> Mark resolved</button>
        <button type="button" className="btn btn-ghost !py-2" onClick={() => resolve.mutate({ findingId: f.id, status: "dismissed" })}>Dismiss after review</button></div>}
    </article>)}
  </div>;
}

function Fpa({ st, run, meta, invalidate, setNotice }: Any) {
  const [scenario, setScenario] = useState(0);
  const chart = useMemo(() => [...st.series.map((s: Any) => ({ month: s.month, revenue: s.revenue, expenses: s.expenses })),
    { month: "Forecast", revenue: Math.round(st.forecast.revenue.next * (1 + scenario / 100)), expenses: st.forecast.expenses.next }], [st, scenario]);
  const COLORS = ["#2563EB", "#64748B", "#0F766E", "#94A3B8", "#1E40AF", "#475569", "#CBD5E1"];
  return <div className="rise space-y-4">
    <DeptHero meta={meta} run={run} intro="Budgets with variance analysis, forecasting (method chosen by holdout comparison, empirical band — not a validated prediction interval), profitability, ratios and scenarios." />
    <AgentGrid dept="FP&A" meta={meta} status={deptStatus("FP&A", st, run)} st={st} setNotice={setNotice} />
    <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
      <Kpi label="Forecast revenue" value={short(st.forecast.revenue.next)} sub={`${short(st.forecast.revenue.low)} – ${short(st.forecast.revenue.high)} empirical band`} grad="#2563EB" icon={TrendingUp} />
      <Kpi label="Forecast expenses" value={short(st.forecast.expenses.next)} sub={`R² ${st.forecast.revenue.r2}% trend fit`} grad="#2563EB" icon={ArrowUpRight} />
      <Kpi label="Forecast profit" value={short(st.forecast.nextProfit)} grad="#15803D" icon={Sparkles} />
      <Kpi label="Net margin" value={`${st.statements.netMargin}%`} sub={`Current ratio ${st.statements.currentRatio}×`} grad="#2563EB" icon={Scale} />
    </div>
    <Card title={`Scenario simulation — revenue ${scenario >= 0 ? "+" : ""}${scenario}%`}>
      <label className="text-xs font-bold">Revenue scenario slider
        <input type="range" min="-30" max="30" step="5" aria-label="Revenue scenario percent" value={scenario} onChange={e => setScenario(Number(e.target.value))} className="!border-0 !bg-transparent !p-0 accent-blue-600" /></label>
      <p className="mt-1 text-sm" style={{ color: "var(--dim)" }}>Scenario profit: <span className="mono text-base font-semibold" style={{ color: "#2563EB" }}>{pkr(Math.round(st.forecast.revenue.next * (1 + scenario / 100)) - st.forecast.expenses.next)}</span> · Budget vs actual tracked from posted ledger each month.</p>
      <div className="mt-3 h-64"><ResponsiveContainer><LineChart data={chart}>
        <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" /><XAxis dataKey="month" tick={{ fontSize: 11, fill: "var(--dim)" }} />
        <YAxis tickFormatter={(v: number) => `${(v / 1e5).toFixed(0)}L`} tick={{ fontSize: 11, fill: "var(--dim)" }} />
        <Tooltip formatter={(v: Any) => pkr(Number(v))} contentStyle={{ background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 8, color: "var(--text)" }} />
        <Line type="monotone" dataKey="revenue" name="Revenue" stroke="#2563EB" strokeWidth={2} dot={{ r: 3 }} /><Line type="monotone" dataKey="expenses" name="Expenses" stroke="#94A3B8" strokeWidth={2} dot={{ r: 3 }} />
      </LineChart></ResponsiveContainer></div>
    </Card>
    <BudgetCard st={st} invalidate={invalidate} setNotice={setNotice} />
    <Card title={`Expense mix — ${st.expenseMonth || "latest month"}`}>
      {st.expenseCats.length ? <div className="grid items-center gap-2 sm:grid-cols-2">
        <div className="h-52"><ResponsiveContainer><PieChart><Pie data={st.expenseCats} dataKey="value" nameKey="name" innerRadius={48} outerRadius={82} paddingAngle={2}>
          {st.expenseCats.map((_: Any, i: number) => <Cell key={i} fill={COLORS[i % COLORS.length]} />)}</Pie>
          <Tooltip formatter={(v: Any) => pkr(Number(v))} contentStyle={{ background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 8, color: "var(--text)" }} /></PieChart></ResponsiveContainer></div>
        <div>{st.expenseCats.map((c: Any, i: number) => <div key={c.name} className="flex justify-between py-1 text-sm">
          <span><span className="mr-2 inline-block h-2.5 w-2.5 rounded-full" style={{ background: COLORS[i % COLORS.length] }} />{c.name}</span><span className="mono font-semibold">{pkr(c.value)}</span></div>)}</div>
      </div> : <Empty title="No expenses posted yet" body="Post transactions through Accounting and the expense mix appears here." />}
    </Card>
  </div>;
}

function Compliance({ st, run, invalidate, meta, setNotice }: Any) {
  const [form, setForm] = useState({ title: "", authority: "FBR", dueDate: today(), recurrence: "none", assignee: "", checklist: "" });
  const [err, setErr] = useState("");
  const add = useMutation({ mutationFn: () => api.addDeadline({ clientId: st.client.id, ...form, recurrence: form.recurrence as Any }), onSuccess: () => { setForm({ ...form, title: "" }); invalidate(); },
    onError: e => setErr(String((e as Error).message ?? e)) });
  const toggle = useMutation({ mutationFn: (a: { deadlineId: number; filed: boolean }) => api.toggleDeadline(a), onSuccess: r => { invalidate(); if (r.nextDueDate) setErr(`Filed. Next recurring occurrence created: ${r.nextDueDate}.`); } });
  return <div className="rise space-y-4">
    <DeptHero meta={meta} run={run} intro="Regulatory deadline monitoring, statutory filing preparation, annual returns and document validation for SECP, FBR and provincial authorities — sandbox adapters until authorized access connects." />
    <AgentGrid dept="Compliance" meta={meta} status={deptStatus("Compliance", st, run)} st={st} setNotice={setNotice} />
    <Card title="Compliance calendar">
      {st.deadlines.length ? st.deadlines.map((d: Any) => <div key={d.id} className="flex flex-wrap items-center gap-2.5 border-b py-2.5 text-sm last:border-0" style={{ borderColor: "var(--border)" }}>
        <span className="grid h-8 w-8 shrink-0 place-items-center rounded-md" style={{ background: "var(--surface2)", color: d.status === "overdue" ? "#DC2626" : d.status === "filed" ? "#15803D" : "var(--dim)" }}><Clock size={15} /></span>
        <span className="min-w-0 flex-1 font-semibold">{d.title}<span className="block text-xs font-normal" style={{ color: "var(--dim)" }}>{d.authority} · due {d.dueDate}{d.recurrence && d.recurrence !== "none" ? ` · ${d.recurrence}` : ""}{d.assignee ? ` · ${d.assignee}` : ""}{d.checklist ? ` · checklist: ${d.checklist}` : ""}{d.evidenceRef ? ` · evidence: ${d.evidenceRef}` : ""}</span></span>
        <Badge s={d.status} />
        <button type="button" className="btn btn-ghost !px-3 !py-1.5 text-xs" onClick={() => toggle.mutate({ deadlineId: d.id, filed: d.status !== "filed" })}>
          {d.status === "filed" ? "Reopen" : "Mark filed"}</button></div>)
        : <Empty title="No deadlines tracked" body="Add your first FBR or SECP deadline below and agents will watch it." />}
      <form className="mt-3 grid gap-2.5 border-t pt-4 sm:grid-cols-4" style={{ borderColor: "var(--border)" }}
        onSubmit={e => { e.preventDefault(); if (form.title.trim().length >= 3) { setErr(""); add.mutate(); } else setErr("Give the deadline a title (at least 3 characters)."); }}>
        <label className="text-xs font-bold sm:col-span-2">New deadline<input {...FIELDS.addDeadline.title} aria-label="Deadline title" placeholder="e.g. SECP Form 29 — change of directors" value={form.title} onChange={e => setForm({ ...form, title: e.target.value })} /></label>
        <label className="text-xs font-bold">Authority<select aria-label="Authority" value={form.authority} onChange={e => setForm({ ...form, authority: e.target.value })}>
          {["FBR", "SECP", "PRA", "SRB", "KPRA", "BRA", "SBP"].map(a => <option key={a}>{a}</option>)}</select></label>
        <label className="text-xs font-bold">Due date<input type="date" aria-label="Due date" value={form.dueDate} onChange={e => setForm({ ...form, dueDate: e.target.value })} /></label>
        <label className="text-xs font-bold">Recurrence<select aria-label="Recurrence" value={form.recurrence} onChange={e => setForm({ ...form, recurrence: e.target.value })}>
          <option value="none">One-off</option><option value="monthly">Monthly</option><option value="quarterly">Quarterly</option><option value="annual">Annual</option></select></label>
        <label className="text-xs font-bold">Assignee<input {...FIELDS.addDeadline.assignee} aria-label="Assignee" placeholder="Responsible person" value={form.assignee} onChange={e => setForm({ ...form, assignee: e.target.value })} /></label>
        <label className="text-xs font-bold sm:col-span-2">Required documents checklist<input {...FIELDS.addDeadline.checklist} aria-label="Checklist" placeholder="e.g. sales register, purchase invoices, bank statement" value={form.checklist} onChange={e => setForm({ ...form, checklist: e.target.value })} /></label>
        <button type="submit" className="btn btn-primary self-end" disabled={add.isPending}><Plus size={15} /> Add deadline</button>
      </form>
      {err && <p role="alert" className="mt-2 text-sm font-semibold" style={{ color: "#DC2626" }}>{err}</p>}
    </Card>
  </div>;
}

function ClientsDocs({ st, invalidate, setNotice, setClientId }: Any) {
  const [client, setClient] = useState({ name: "", sector: "", entityType: "Private Limited (SECP)", ntn: "" });
  const [docText, setDocText] = useState("");
  const [csv, setCsv] = useState(`${today()},Supplier stock purchase,ABC Suppliers,-250000\n${today()},Sales receipt,Retail customer,480000`);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const addClient = useMutation({ mutationFn: () => api.addClient(client), onSuccess: r => { setNotice("Client created with isolated books. Add transactions or import CSV to begin."); setClientId(r.id); invalidate(); },
    onError: e => setNotice(String((e as Error).message ?? e)) });
  const extract = useMutation({ mutationFn: (a: Any) => api.extractDocument({ clientId: st.client.id, ...a }),
    onSuccess: r => { setNotice(`${r.vendor} · ${r.total ? pkr(r.total) : "total not read"} · ${r.date || "date not read"} · confidence ${r.confidence}% — ${r.message}`); invalidate(); },
    onError: e => setNotice(String((e as Error).message ?? e)) });
  const [csvType, setCsvType] = useState("other");
  const importCsv = useMutation({ mutationFn: () => api.importCsv({ clientId: st.client.id, csv, txnType: csvType as Any }),
    onSuccess: r => { setNotice(`CSV imported: ${r.imported} transactions queued for agents, ${r.skipped} rows skipped.`); invalidate(); },
    onError: e => setNotice(String((e as Error).message ?? e)) });
  const delSample = useMutation({ mutationFn: () => api.deleteSample({}), onSuccess: r => { setNotice(r.message); setClientId(0); invalidate(); } });
  const onFile = async (f: File) => {
    if (f.type.startsWith("image/") || f.type === "application/pdf" || /\.(pdf|jpe?g|png)$/i.test(f.name)) {
      const { dataBase64, mimeType } = await fileToBase64(f);
      extract.mutate({ name: f.name, text: "", fileBase64: dataBase64, fileMime: mimeType });
    } else {
      const text = await f.text();
      if (f.name.endsWith(".csv")) { setCsv(text); setNotice("CSV loaded below — press Import CSV."); }
      else extract.mutate({ name: f.name, text: text.slice(0, 20000), imageBase64: "", imageMime: "" });
    }
  };
  const AVATARS = ["#14213D", "#334155", "#1E40AF", "#475569"];
  return <div className="rise space-y-4">
    <div><h2 className="text-xl font-semibold tracking-tight">Clients & Document Center</h2>
      <p className="mt-1 text-sm" style={{ color: "var(--dim)" }}>Every client's books are strictly isolated — agents never cross client boundaries.</p></div>
    <div className="grid gap-3 md:grid-cols-3">
      {st.clients.map((c: Any, i: number) => <button key={c.id} type="button" onClick={() => setClientId(c.id)}
        className="card card-hover relative overflow-hidden p-4 text-left" aria-pressed={c.id === st.client.id}
        style={c.id === st.client.id ? { borderColor: "#2563EB", boxShadow: "0 0 0 1px #2563EB" } : undefined}>
        <span className="grid h-10 w-10 place-items-center rounded-lg text-[15px] font-semibold text-white" style={{ background: AVATARS[i % AVATARS.length] }}>{c.name.charAt(0)}</span>
        <p className="mt-2 font-semibold">{c.name} {c.isSample === 1 && <span className="chip" style={{ color: "#D97706", borderColor: "rgba(217,119,6,.4)" }}>Sample</span>}
          {c.id === st.client.id && <span className="chip ml-1" style={{ color: "#15803D", borderColor: "rgba(21,128,61,.4)" }}>Active</span>}</p>
        <p className="mt-1 text-xs leading-relaxed" style={{ color: "var(--dim)" }}>{c.sector}<br />{c.entityType} · NTN {c.ntn}<br />Financial year ends {c.fyEnd}</p>
      </button>)}
    </div>
    <div className="grid gap-4 lg:grid-cols-2">
      <Card title="Add real client">
        <form className="grid gap-2.5" onSubmit={e => { e.preventDefault(); if (client.name.trim() && client.sector.trim()) addClient.mutate(); else setNotice("Client name and sector are required."); }}>
          <label className="text-xs font-bold">Company name<input {...FIELDS.addClient.name} aria-label="Company name" placeholder="e.g. Ahmed Textiles (Pvt) Ltd" value={client.name} onChange={e => setClient({ ...client, name: e.target.value })} /></label>
          <label className="text-xs font-bold">Sector / city<input {...FIELDS.addClient.sector} aria-label="Sector" placeholder="Textiles — Faisalabad" value={client.sector} onChange={e => setClient({ ...client, sector: e.target.value })} /></label>
          <div className="grid grid-cols-2 gap-2.5">
            <label className="text-xs font-bold">Entity type<select aria-label="Entity type" value={client.entityType} onChange={e => setClient({ ...client, entityType: e.target.value })}>
              {["Private Limited (SECP)", "AOP / Partnership", "Sole Proprietor", "Public Limited", "NGO / Trust"].map(x => <option key={x}>{x}</option>)}</select></label>
            <label className="text-xs font-bold">NTN (optional)<input {...FIELDS.addClient.ntn} aria-label="NTN" value={client.ntn} onChange={e => setClient({ ...client, ntn: e.target.value })} /></label>
          </div>
          <button type="submit" className="btn btn-primary" disabled={addClient.isPending}><Plus size={15} /> Create client</button>
        </form>
        <button type="button" className="btn btn-ghost mt-3 w-full" disabled={delSample.isPending} onClick={() => setConfirmDelete(true)}><Trash2 size={15} /> Delete all sample data</button>
      </Card>
      <Card title="Document Intelligence — invoice / receipt extraction">
        <p className="mb-2.5 text-xs leading-relaxed" style={{ color: "var(--dim)" }}>Upload an invoice PDF/JPEG/PNG (original stored with SHA-256 hash as evidence) or paste invoice text. Extraction order: Google Document AI (scanned files) → Google Gemini → runtime LLM → deterministic fallback, each labelled on the document. Missing dates/totals are never invented — uncertain extractions go to human review. Extracted values become pending transactions and never post without approval.</p>
        <input ref={fileRef} type="file" accept="image/jpeg,image/png,application/pdf,.txt,.csv" className="hidden" aria-label="Upload document"
          onChange={e => { const f = e.target.files?.[0]; if (f) void onFile(f); }} />
        <button type="button" className="btn w-full border border-dashed !py-4 font-medium" style={{ borderColor: "var(--border)", color: "var(--dim)", background: "var(--surface2)" }}
          disabled={extract.isPending} onClick={() => fileRef.current?.click()}>
          <Upload size={18} />{extract.isPending ? "Extracting…" : "Upload invoice PDF / JPEG / PNG / text / CSV"}</button>
        <label className="mt-3 block text-xs font-bold">Or paste invoice text
          <textarea {...FIELDS.extractDocument.text} rows={4} aria-label="Invoice text" placeholder={"Vendor: Punjab Distributors\nInvoice PO-902\nTotal PKR 588,200"} value={docText} onChange={e => setDocText(e.target.value)} /></label>
        <button type="button" className="btn btn-primary mt-2 w-full" disabled={extract.isPending || docText.trim().length < 10}
          onClick={() => extract.mutate({ name: "Pasted invoice", text: docText, imageBase64: "", imageMime: "" })}>Extract with Document Agent</button>
        {st.docs.length > 0 && <div className="mt-3 space-y-1.5">{st.docs.slice(0, 5).map((d: Any) => {
          let ex: Any = {}; try { ex = JSON.parse(d.extracted); } catch { /* noop */ }
          return <div key={d.id} className="flex items-center justify-between gap-2 text-sm">
            <span className="flex items-center gap-2"><FileText size={15} style={{ color: "var(--dim)" }} /><span>{d.name}<span className="block text-xs" style={{ color: "var(--dim)" }}>{d.kind} · {ex.vendor ?? ""}{ex.provenance ? ` · ${ex.provenance}` : d.confidence ? ` · confidence ${d.confidence}%` : ""}{d.sha256 ? ` · sha256 ${String(d.sha256).slice(0, 10)}…` : ""}{d.mimeType ? ` · ${d.mimeType}` : ""}</span></span></span>
            <span className="mono font-semibold">{ex.total ? pkr(ex.total) : "—"}</span><Badge s={d.status} /></div>;
        })}</div>}
      </Card>
    </div>
    <DocumentReview st={st} invalidate={invalidate} setNotice={setNotice} />
    <BankImport st={st} invalidate={invalidate} setNotice={setNotice} />
    <ClientSettings st={st} invalidate={invalidate} setNotice={setNotice} />
    <Card title="Import transaction CSV — date,description,counterparty,amount (creates pending transactions)">
      <label className="sr-only" htmlFor="csv">CSV data</label>
      <textarea {...FIELDS.importCsv.csv} id="csv" rows={4} className="mono !text-xs" value={csv} onChange={e => setCsv(e.target.value)} />
      <div className="mt-2 flex flex-wrap items-end gap-2.5">
        <label className="text-xs font-bold">Classify imported rows as<select aria-label="CSV transaction type" value={csvType} onChange={e => setCsvType(e.target.value)}>
          {[["other", "Other / review each"], ["cash_sale", "Cash sales"], ["bank_receipt", "Bank receipts"], ["credit_sale", "Credit sales"], ["cash_expense", "Cash expenses"], ["bank_expense", "Bank expenses"], ["credit_purchase", "Credit purchases"], ["supplier_payment", "Supplier payments"], ["customer_receipt", "Customer receipts"]].map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
        <button type="button" className="btn btn-primary" disabled={importCsv.isPending} onClick={() => importCsv.mutate()}><Upload size={15} /> Import CSV</button>
        <span className="text-xs" style={{ color: "var(--dim)" }}>Rows land pending for review — no silent credit-sale/bank-payment assumption.</span>
      </div>
    </Card>
    {confirmDelete && <Confirm title="Delete all sample data?" confirmLabel="Yes, delete sample"
      body="Sample clients and their books will be removed permanently. Your real clients and their records are untouched."
      onCancel={() => setConfirmDelete(false)} onConfirm={() => { delSample.mutate(); setConfirmDelete(false); }} />}
  </div>;
}

function BankImport({ st, invalidate, setNotice }: Any) {
  const [csv, setCsv] = useState(`date,description,amount\n${today()},IBFT credit — customer payment,50000\n${today()},Cheque 4472 cleared,-12000`);
  const [cols, setCols] = useState({ dateCol: 0, descCol: 1, amountCol: 2 });
  const imp = useMutation({ mutationFn: () => api.importBankStatement({ clientId: st.client.id, filename: "bank-statement.csv", csv, ...cols }),
    onSuccess: r => { setNotice(`Bank statement imported: ${r.imported} bank lines, ${r.duplicates} duplicates skipped, ${r.skipped} invalid rows. No accounting transactions were created — match lines in Accounting.`); invalidate(); },
    onError: e => setNotice(String((e as Error).message ?? e)) });
  return <Card title="Import bank statement — bank lines only, never accounting transactions">
    <p className="mb-2.5 text-xs leading-relaxed" style={{ color: "var(--dim)" }}>Paste a statement CSV and map its columns. Duplicate lines are detected by fingerprint and skipped. Matching happens in AI Accounting (automatic + manual).</p>
    <label className="sr-only" htmlFor="bank-csv">Bank statement CSV</label>
    <textarea {...FIELDS.importBankStatement.csv} id="bank-csv" rows={4} className="mono !text-xs" value={csv} onChange={e => setCsv(e.target.value)} />
    <div className="mt-2.5 grid grid-cols-3 gap-2.5">
      {([["dateCol", "Date column #"], ["descCol", "Description column #"], ["amountCol", "Amount column #"]] as const).map(([k, label]) =>
        <label key={k} className="text-xs font-bold">{label}<input type="number" min="0" max="20" aria-label={label} value={cols[k]}
          onChange={e => setCols({ ...cols, [k]: Number(e.target.value) })} /></label>)}
    </div>
    <button type="button" className="btn btn-primary mt-2.5" disabled={imp.isPending} onClick={() => imp.mutate()}><Upload size={15} /> Import bank statement</button>
    {(st.bankImports ?? []).length > 0 && <p className="mt-2 text-xs" style={{ color: "var(--dim)" }}>
      Imports: {st.bankImports.slice(0, 3).map((b: Any) => `${b.filename} (${b.rowCount} lines, ${b.duplicateCount} dupes)`).join(" · ")}</p>}
  </Card>;
}

function ClientSettings({ st, invalidate, setNotice }: Any) {
  const [form, setForm] = useState({ fyStartMonth: st.client.fyStartMonth ?? 7, jurisdiction: st.client.jurisdiction ?? "Federal (FBR)", registrationStatus: st.client.registrationStatus ?? "unknown" });
  const save = useMutation({ mutationFn: () => api.updateClientSettings({ clientId: st.client.id, ...form }),
    onSuccess: () => { setNotice("Client financial-year and tax settings saved."); invalidate(); },
    onError: e => setNotice(String((e as Error).message ?? e)) });
  const [acct, setAcct] = useState({ code: "", name: "", type: "Expense", isCurrent: false });
  const addAcct = useMutation({ mutationFn: () => api.addAccount({ clientId: st.client.id, code: acct.code, name: acct.name, type: acct.type as Any, isCurrent: acct.isCurrent }),
    onSuccess: r => { setNotice(r.message); invalidate(); }, onError: e => setNotice(String((e as Error).message ?? e)) });
  return <div className="grid gap-4 lg:grid-cols-2">
    <Card title={`Client settings — ${st.client.name}`}>
      <div className="grid gap-2.5 sm:grid-cols-3">
        <label className="text-xs font-bold">Financial year starts (month)<input {...FIELDS.updateClientSettings.fyStartMonth} aria-label="Financial year start month" value={form.fyStartMonth}
          onChange={e => setForm({ ...form, fyStartMonth: Number(e.target.value) })} /></label>
        <label className="text-xs font-bold">Tax jurisdiction<input {...FIELDS.updateClientSettings.jurisdiction} aria-label="Tax jurisdiction" value={form.jurisdiction}
          onChange={e => setForm({ ...form, jurisdiction: e.target.value })} /></label>
        <label className="text-xs font-bold">Registration status<select aria-label="Registration status" value={form.registrationStatus}
          onChange={e => setForm({ ...form, registrationStatus: e.target.value })}>
          <option value="unknown">Unknown</option><option value="registered">Registered</option><option value="unregistered">Unregistered</option></select></label>
      </div>
      <button type="button" className="btn btn-ghost mt-2.5" disabled={save.isPending} onClick={() => save.mutate()}>Save client settings</button>
    </Card>
    <Card title={`Chart of accounts (${(st.accounts ?? []).length} accounts, customizable)`}>
      <div className="max-h-28 overflow-y-auto text-xs" style={{ color: "var(--dim)" }}>
        {(st.accounts ?? []).map((a: Any) => <span key={a.id} className="mr-2 inline-block py-0.5"><span className="mono">{a.code}</span> {a.name}</span>)}
      </div>
      <form className="mt-2.5 grid gap-2.5 sm:grid-cols-4" onSubmit={e => { e.preventDefault(); if (acct.code && acct.name) addAcct.mutate(); else setNotice("Account code and name are required."); }}>
        <label className="text-xs font-bold">Code<input {...FIELDS.addAccount.code} aria-label="New account code" placeholder="5100" value={acct.code} onChange={e => setAcct({ ...acct, code: e.target.value })} /></label>
        <label className="text-xs font-bold">Name<input {...FIELDS.addAccount.name} aria-label="New account name" placeholder="Depreciation" value={acct.name} onChange={e => setAcct({ ...acct, name: e.target.value })} /></label>
        <label className="text-xs font-bold">Type<select aria-label="New account type" value={acct.type} onChange={e => setAcct({ ...acct, type: e.target.value })}>
          {["Asset", "Liability", "Equity", "Revenue", "Expense"].map(t => <option key={t}>{t}</option>)}</select></label>
        <button type="submit" className="btn btn-ghost self-end" disabled={addAcct.isPending}><Plus size={15} /> Add account</button>
      </form>
    </Card>
  </div>;
}

function Reports({ st, setNotice, invalidate }: Any) {
  const [period, setPeriod] = useState({ from: "", to: "" });
  const gen = useMutation({ mutationFn: (kind: Any) => api.generateReport({ clientId: st.client.id, kind, from: period.from, to: period.to }),
    onSuccess: r => { saveDownload(r); setNotice(`Report downloaded: ${r.filename}`); },
    onError: e => setNotice(String((e as Error).message ?? e)) });
  const testConn = useMutation({ mutationFn: (name: string) => api.testIntegration({ name }),
    onSuccess: r => { setNotice(r.message); invalidate?.(); }, onError: e => setNotice(String((e as Error).message ?? e)) });
  const google = st.google ?? { gemini: { configured: false, model: "gemini-3.5-flash-lite", missing: ["GEMINI_API_KEY"] },
    documentAi: { configured: false, project: "", location: "us", processorIdLast4: "", missing: [] } };
  const googleRow = (name: string) => (st.integrations ?? []).find((i: Any) => i.name === name) ?? {};
  const googleCards = [
    { name: "Google Gemini", configured: google.gemini.configured, missing: google.gemini.missing ?? [],
      does: `Structured document extraction, instruction classification and findings explanation (${google.gemini.model}). Reads and reasons only — never calculates amounts, posts journals or approves.`,
      setup: "Your Gemini API key is connected in Muse secure storage and was live-verified on 2026-12-12 with gemini-3.5-flash-lite (real generateContent + structured invoice extraction). This app cannot read Muse-stored credentials — the in-app adapter activates when GEMINI_API_KEY is set in the server environment of a deployment (never in this app or chat). Keep the key restricted to the Gemini API and a budget alert on." },
    { name: "Google Document AI", configured: google.documentAi.configured, missing: google.documentAi.missing ?? [],
      does: `Invoice Parser OCR + entity extraction for scanned PDFs and images${google.documentAi.configured ? ` (project ${google.documentAi.project}, ${google.documentAi.location}, processor …${google.documentAi.processorIdLast4})` : ""}, mapped into document review with per-entity confidence.`,
      setup: "In Google Cloud Console: enable the Document AI API, create an Invoice Parser processor, note project / location / processor ID, create a service account with Document AI API User role, then set GOOGLE_CLOUD_PROJECT, GOOGLE_CLOUD_LOCATION, DOCUMENT_AI_PROCESSOR_ID and GOOGLE_SERVICE_ACCOUNT_JSON server-side." },
  ];
  const reports: [string, string, string, string][] = [
    ["trial_balance", "Trial Balance", "All account balances, Dr = Cr proof", "#15803D"],
    ["profit_loss", "Profit & Loss", "Period revenue, expenses, profit", "#2563EB"],
    ["balance_sheet", "Balance Sheet", "Assets, liabilities, equity, current ratio", "#2563EB"],
    ["cash_flow", "Cash Flow (Bank)", "Direct method from posted journals", "#2563EB"],
    ["tax_schedule", "Tax Schedule (Estimate)", "Breakdown with formulas — not a filing", "#DC2626"],
    ["audit_paper", "Audit Working Paper", "Evidence-linked findings", "#2563EB"],
    ["forecast", "Financial Forecast", "Trend + confidence interval", "#2563EB"],
    ["ledger_csv", "General Ledger (CSV)", "Complete ledger, all rows", "#D97706"],
    ["excel_csv", "Excel Ledger (CSV)", "Excel-compatible, complete rows", "#D97706"],
    ["pdf_report", "PDF Report", "Trial balance + P&L as PDF", "#334155"],
    ["ar_aging", "AR Aging", "Receivables by overdue bucket", "#2563EB"],
    ["ap_aging", "AP Aging", "Payables by overdue bucket", "#2563EB"],
    ["bank_rec", "Bank Reconciliation", "Match status + confidence evidence", "#2563EB"],
    ["expense_analysis", "Expense Analysis", "Posted expenses by category", "#2563EB"],
    ["revenue_analysis", "Revenue Analysis", "Posted revenue by category", "#2563EB"],
    ["budget_vs_actual", "Budget vs Actual", "FP&A variance by month/category", "#2563EB"],
  ];
  const integrations: [string, string, string][] = (st.integrations ?? []).map((i: Any) =>
    [i.name, String(i.status).replace(/_/g, " "), i.detail]);
  return <div className="rise space-y-4">
    <div><h2 className="text-xl font-semibold tracking-tight">Reports & Integration Center</h2>
      <p className="mt-1 text-sm" style={{ color: "var(--dim)" }}>Professional PDF documents for {st.client.name} (ledger exports stay CSV), generated from complete ledger queries (never the on-screen row limit). Individual invoices download as PDF from AI Accounting → AP / AR subledger.</p>
      <div className="mt-3 flex flex-wrap items-end gap-2.5">
        <label className="text-xs font-bold">Period from<input type="date" aria-label="Report period from" value={period.from} onChange={e => setPeriod({ ...period, from: e.target.value })} /></label>
        <label className="text-xs font-bold">Period to<input type="date" aria-label="Report period to" value={period.to} onChange={e => setPeriod({ ...period, to: e.target.value })} /></label>
        <span className="text-xs" style={{ color: "var(--dim)" }}>Leave blank for all history. P&L/cash flow are period-scoped; trial balance/balance sheet are as of period end.</span>
      </div></div>
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
      {reports.map(([kind, title, sub]) => <div key={kind} className="card card-hover p-4">
        <span className="grid h-9 w-9 place-items-center rounded-lg" style={{ background: "var(--surface2)", color: "var(--text)" }}><Receipt size={17} /></span>
        <p className="mt-2.5 font-semibold">{title}</p>
        <p className="text-xs" style={{ color: "var(--dim)" }}>{sub} · {st.client.name}</p>
        <button type="button" className="btn btn-ghost mt-3 w-full !py-2" disabled={gen.isPending} onClick={() => gen.mutate(kind)}
          aria-label={`Download ${title} as ${kind.includes("csv") ? "CSV" : "PDF"}`}>
          <Download size={15} /> {kind.includes("csv") ? "Download CSV" : "Download PDF"}</button></div>)}
    </div>
    <Card title="Integration Center — honest status, no fabricated connections">
      {integrations.map(([name, status, desc]) => <div key={name} className="flex flex-wrap items-center gap-2.5 border-b py-2.5 text-sm last:border-0" style={{ borderColor: "var(--border)" }}>
        <span className="grid h-8 w-8 shrink-0 place-items-center rounded-md" style={{ background: "var(--surface2)", color: status === "connected" ? "#15803D" : "#D97706" }}><Plug size={15} /></span>
        <span className="font-bold">{name}</span>
        <span className="chip" style={{ color: status === "connected" ? "#15803D" : "#D97706" }}>
          <span className="h-1.5 w-1.5 rounded-full" style={{ background: status === "connected" ? "#15803D" : "#D97706" }} />{status}</span>
        <span className="w-full text-xs sm:w-auto sm:flex-1" style={{ color: "var(--dim)" }}>{desc}</span>
        <button type="button" className="btn btn-ghost !px-3 !py-1.5 text-xs" disabled={testConn.isPending} onClick={() => testConn.mutate(name)}>Test status</button></div>)}
    </Card>
    <Card title="Google Cloud — Gemini + Document AI">
      <p className="mb-3 text-xs leading-relaxed" style={{ color: "var(--dim)" }}>
        Gemini reads and reasons, the deterministic engine calculates, a human approves.
        Status below is honest: “connected” appears only after a real in-app Google API call succeeds.
        The Gemini API key is connected in Muse secure storage and live-verified externally (2026-12-12, gemini-3.5-flash-lite),
        but this app cannot read Muse-stored credentials, so until GEMINI_API_KEY is set server-side in a deployment,
        extraction uses the runtime LLM layer and scanned PDFs route to human review — no in-app Google call is made or claimed.</p>
      <div className="grid gap-3 lg:grid-cols-2">
        {googleCards.map(g => { const row = googleRow(g.name); const status = String(row.status ?? "credentials_required").replace(/_/g, " ");
          return <div key={g.name} className="rounded-lg border p-4" style={{ borderColor: "var(--border)" }}>
            <div className="flex flex-wrap items-center gap-2">
              <span className="grid h-8 w-8 place-items-center rounded-md" style={{ background: "var(--surface2)", color: status === "connected" ? "#15803D" : "#D97706" }}><Sparkles size={15} /></span>
              <span className="font-bold">{g.name}</span>
              <span className="chip" style={{ color: status === "connected" ? "#15803D" : status === "error" ? "#DC2626" : "#D97706" }}>
                <span className="h-1.5 w-1.5 rounded-full" style={{ background: status === "connected" ? "#15803D" : status === "error" ? "#DC2626" : "#D97706" }} />{status}</span>
            </div>
            <p className="mt-2 text-sm" style={{ color: "var(--dim)" }}>{g.does}</p>
            {!g.configured && <p className="mt-2 text-xs" style={{ color: "var(--dim)" }}>
              Not configured yet — missing server-side: <span className="mono">{g.missing.join(", ")}</span></p>}
            {row.lastSyncAt && <p className="mt-2 text-xs" style={{ color: "var(--dim)" }}>Last successful Google API call: {new Date(row.lastSyncAt).toLocaleString()}</p>}
            {row.lastError && <p className="mt-2 text-xs" style={{ color: "#DC2626" }}>Last error: {row.lastError}</p>}
            <p className="mt-2 text-xs leading-relaxed" style={{ color: "var(--dim)" }}><span className="font-bold" style={{ color: "var(--text)" }}>Setup:</span> {g.setup}</p>
            <button type="button" className="btn btn-ghost mt-3 !px-3 !py-1.5 text-xs" disabled={testConn.isPending}
              onClick={() => testConn.mutate(g.name)}>{g.configured ? "Test connection (real API call)" : "Test status"}</button>
          </div>; })}
      </div>
    </Card>
    <div className="grid gap-4 lg:grid-cols-2">
      <Card title="Architecture — how FinPilot actually runs">
        <ol className="space-y-2.5 text-sm" style={{ color: "var(--dim)" }}>
          {["User instruction → Orchestrator plans & delegates to 6 department agents (50 specialist role labels map onto their tools — not 50 independent LLM agents)",
            "Document Intelligence extracts — Google Document AI / Gemini when configured, runtime LLM otherwise, always labelled with provenance; Transaction Intelligence classifies",
            "Deterministic Financial Engine: double-entry, ledger, statements, tax — integer PKR, reproducible",
            "Independent Validation Agent re-checks every balance",
            "Human Approval gate for posting, filing, payments",
            "Sandbox integration adapters (FBR/SECP) → final reports + full audit trail"].map((s, i) =>
            <li key={s} className="flex items-start gap-2.5">
              <span className="grid h-5 w-5 shrink-0 place-items-center rounded-full text-[11px] font-semibold" style={{ background: "var(--surface2)", color: "var(--dim)", border: "1px solid var(--border)" }}>{i + 1}</span>{s}</li>)}
        </ol>
        <p className="mt-3 flex gap-2 rounded-lg p-3.5 text-xs leading-relaxed" style={{ background: "var(--surface2)", color: "var(--dim)" }}><Scale size={15} className="shrink-0" /> Security: single-workspace prototype (runtime has viewer identity but no organization membership API — not production multi-tenancy). Owner/editor-gated approvals, client-scoped records, exact-resource approval binding, untrusted-document handling, complete audit log.</p>
      </Card>
      <Card title="Audit trail — who did what (searchable)">
        <AuditSearch st={st} />
        <div className="max-h-80 space-y-2.5 overflow-y-auto">
          {st.audit.map((a: Any) => <div key={a.id} className="flex gap-2.5 text-xs leading-relaxed">
            <span className="mt-0.5 grid h-7 w-7 shrink-0 place-items-center rounded-md" style={{ background: "var(--surface2)", color: "var(--dim)" }}><Bot size={13} /></span>
            <span><span className="font-bold">{a.actor}</span> · {a.action}{a.resource ? ` · ${a.resource}` : ""} · <span style={{ color: "var(--dim)" }}>{new Date(a.createdAt).toLocaleString()}{a.correlationId ? ` · ${a.correlationId}` : ""}</span>
            <span className="block" style={{ color: "var(--dim)" }}>{a.detail}</span></span></div>)}
          {!st.audit.length && <p className="text-sm" style={{ color: "var(--dim)" }}>No activity yet.</p>}
        </div>
      </Card>
    </div>
    <Card title="Workflow history">
      {st.workflows.length ? st.workflows.map((w: Any) => <div key={w.id} className="flex flex-wrap items-center gap-2.5 border-b py-2.5 text-sm last:border-0" style={{ borderColor: "var(--border)" }}>
        <span className="grid h-8 w-8 shrink-0 place-items-center rounded-md" style={{ background: "var(--surface2)", color: "var(--dim)" }}><Wallet size={15} /></span>
        <span className="min-w-0 flex-1 font-semibold">“{w.instruction}”<span className="block text-xs font-normal" style={{ color: "var(--dim)" }}>{w.summary}</span></span><Badge s={w.status} /></div>)
        : <Empty title="No workflows yet" body="Run a workflow from the Command Center and its history lands here." />}
    </Card>
  </div>;
}


function ApArSubledger({ st, invalidate, setNotice }: Any) {
  const [form, setForm] = useState({ kind: "receivable", counterparty: "", invoiceNo: "", description: "", issueDate: today(), dueDate: "", amount: "" });
  const [pay, setPay] = useState<Record<number, string>>({});
  const create = useMutation({ mutationFn: () => api.createInvoice({ clientId: st.client.id, kind: form.kind as Any,
      counterparty: form.counterparty, invoiceNo: form.invoiceNo, description: form.description,
      issueDate: form.issueDate, dueDate: form.dueDate, amount: Number(form.amount) }),
    onSuccess: r => { setNotice(`Invoice #${r.id} saved with a draft general-ledger journal. Approve it in Command Center before it enters posted AP/AR balances. Tax treatment remains unassessed.`); setForm({ ...form, counterparty: "", invoiceNo: "", description: "", amount: "" }); invalidate(); },
    onError: e => setNotice(String((e as Error).message ?? e)) });
  const allocate = useMutation({ mutationFn: (invoiceId: number) => api.recordAllocation({ invoiceId, amount: Number(pay[invoiceId]), paymentDate: today(), method: "bank" }),
    onSuccess: r => { setNotice(r.message); invalidate(); }, onError: e => setNotice(String((e as Error).message ?? e)) });
  const invoicePdf = useMutation({ mutationFn: (invoiceId: number) => api.downloadInvoicePdf({ invoiceId }),
    onSuccess: r => { saveDownload(r); setNotice(`Invoice PDF downloaded: ${r.filename}`); },
    onError: e => setNotice(String((e as Error).message ?? e)) });
  return <Card title="AP / AR subledger — invoices & explicit payment allocations">
    <form className="grid gap-2.5 sm:grid-cols-3" onSubmit={e => { e.preventDefault();
      if (form.counterparty && Number(form.amount) > 0) create.mutate(); else setNotice("Counterparty and positive amount required."); }}>
      <label className="text-xs font-bold">Type<select aria-label="Invoice type" value={form.kind} onChange={e => setForm({ ...form, kind: e.target.value })}>
        <option value="receivable">Customer invoice (AR)</option><option value="payable">Supplier bill (AP)</option></select></label>
      <label className="text-xs font-bold">Counterparty<input {...FIELDS.createInvoice.counterparty} aria-label="Invoice counterparty" value={form.counterparty} onChange={e => setForm({ ...form, counterparty: e.target.value })} /></label>
      <label className="text-xs font-bold">Invoice no.<input {...FIELDS.createInvoice.invoiceNo} aria-label="Invoice number" value={form.invoiceNo} onChange={e => setForm({ ...form, invoiceNo: e.target.value })} /></label>
      <label className="text-xs font-bold">Description / expense nature<input {...FIELDS.createInvoice.description} aria-label="Invoice description" placeholder="e.g. Office rent / software services" value={form.description} onChange={e => setForm({ ...form, description: e.target.value })} /></label>
      <label className="text-xs font-bold">Issue date<input type="date" aria-label="Issue date" value={form.issueDate} onChange={e => setForm({ ...form, issueDate: e.target.value })} /></label>
      <label className="text-xs font-bold">Due date<input type="date" aria-label="Invoice due date" value={form.dueDate} onChange={e => setForm({ ...form, dueDate: e.target.value })} /></label>
      <label className="text-xs font-bold">Amount PKR<input {...FIELDS.createInvoice.amount} aria-label="Invoice amount" value={form.amount} onChange={e => setForm({ ...form, amount: e.target.value })} /></label>
      <button type="submit" className="btn btn-primary" disabled={create.isPending}><Plus size={15} /> Add invoice</button>
    </form>
    {(st.invoices ?? []).length ? <div className="mt-3 space-y-2">{st.invoices.slice(0, 10).map((i: Any) => <div key={i.id} className="rounded-lg p-3 text-sm" style={{ background: "var(--surface2)" }}>
      <div className="flex flex-wrap items-center gap-2"><span className="chip">{i.kind}</span>
        <span className="font-semibold">{i.counterparty} {i.invoiceNo}</span><Badge s={i.status} />
        <span className="mono ml-auto font-semibold">Outstanding {pkr(i.outstanding)}</span>
        <button type="button" className="btn btn-ghost !px-3 !py-1.5 text-xs" disabled={invoicePdf.isPending}
          aria-label={`Download PDF for invoice ${i.invoiceNo || i.id} ${i.counterparty}`}
          onClick={() => invoicePdf.mutate(i.id)}><Download size={14} /> Invoice PDF</button></div>
      <p className="mt-0.5 text-xs" style={{ color: "var(--dim)" }}>Invoiced {pkr(i.amount)} · posted paid {pkr(i.paidAmount)} · due {i.dueDate} · ledger {i.transactionId ? `txn #${i.transactionId}` : "not linked"}</p>
      {(st.allocations ?? []).filter((a: Any) => a.invoiceId === i.id).map((a: Any) => <p key={a.id} className="mt-1 text-xs" style={{ color: "var(--dim)" }}>Allocation #{a.id}: {pkr(a.amount)} · {a.paymentDate} · {a.status}{a.journalId ? ` · journal #${a.journalId}` : ""}</p>)}
      {(st.allocations ?? []).some((a: Any) => a.invoiceId === i.id && a.status === "pending") && <p className="mt-1 text-xs font-medium" style={{ color: "var(--warning, #B7791F)" }}>Pending approval: {pkr((st.allocations ?? []).filter((a: Any) => a.invoiceId === i.id && a.status === "pending").reduce((sum: number, a: Any) => sum + a.amount, 0))}. These payments reserve allocation capacity but do not reduce posted outstanding until approved.</p>}
      {i.outstanding > 0 && (i.status === "open" || i.status === "partial") && <div className="mt-2 flex gap-2">
        <label className="sr-only" htmlFor={`pay-${i.id}`}>Payment amount for invoice {i.id}</label>
        <input {...FIELDS.recordAllocation.amount} id={`pay-${i.id}`} placeholder="Partial/full payment PKR" value={pay[i.id] ?? ""}
          onChange={e => setPay({ ...pay, [i.id]: e.target.value })} />
        <button type="button" className="btn btn-ghost shrink-0" disabled={allocate.isPending || !(Number(pay[i.id]) > 0)}
          onClick={() => allocate.mutate(i.id)}>Allocate payment</button></div>}
    </div>)}</div> : <p className="mt-2 text-sm" style={{ color: "var(--dim)" }}>No subledger invoices yet. Aging uses posted legacy invoice transactions; new invoices entered here are linked to approval-controlled ledger journals.</p>}
  </Card>;
}

function BudgetCard({ st, invalidate, setNotice }: Any) {
  const [form, setForm] = useState({ month: thisMonth(), category: "COGS", amount: "" });
  const save = useMutation({ mutationFn: () => api.setBudget({ clientId: st.client.id, month: form.month, category: form.category, amount: Number(form.amount) }),
    onSuccess: r => { setNotice(`Budget saved (version ${r.version}).`); invalidate(); }, onError: e => setNotice(String((e as Error).message ?? e)) });
  return <Card title="Budget vs actual">
    <form className="grid gap-2.5 sm:grid-cols-4" onSubmit={e => { e.preventDefault();
      if (Number(form.amount) >= 0 && form.amount !== "") save.mutate(); else setNotice("Enter a budget amount."); }}>
      <label className="text-xs font-bold">Month<input aria-label="Budget month" placeholder="YYYY-MM" value={form.month} onChange={e => setForm({ ...form, month: e.target.value })} /></label>
      <label className="text-xs font-bold">Category<select aria-label="Budget category" value={form.category} onChange={e => setForm({ ...form, category: e.target.value })}>
        {["Sales", "Services", "COGS", "Payroll", "Rent", "Utilities", "Transport", "Marketing", "Office", "Professional"].map(c => <option key={c}>{c}</option>)}</select></label>
      <label className="text-xs font-bold">Budget PKR<input {...FIELDS.setBudget.amount} aria-label="Budget amount" value={form.amount} onChange={e => setForm({ ...form, amount: e.target.value })} /></label>
      <button type="submit" className="btn btn-primary self-end" disabled={save.isPending}><Plus size={15} /> Save budget</button>
    </form>
    {(st.budgets ?? []).length ? <div className="scroll-x mt-3"><table><thead><tr><th>Month</th><th>Category</th><th className="!text-right">Budget</th><th className="!text-right">Actual</th><th className="!text-right">Variance</th></tr></thead>
      <tbody>{st.budgets.map((b: Any) => <tr key={b.id}><td className="mono">{b.month}</td><td className="font-semibold">{b.category} <span style={{ color: "var(--dim)" }}>v{b.version}</span></td>
        <td className="mono !text-right">{pkr(b.amount)}</td><td className="mono !text-right">{pkr(b.actual)}</td>
        <td className="mono !text-right" style={{ color: Math.abs(b.variancePct) >= 20 ? "#D97706" : undefined }}>{b.variancePct >= 0 ? "+" : ""}{b.variancePct}%</td></tr>)}</tbody></table></div>
      : <p className="mt-2 text-sm" style={{ color: "var(--dim)" }}>No budgets yet — set one above and variance against posted actuals appears here.</p>}
    <p className="mt-2 text-xs" style={{ color: "var(--dim)" }}>Forecast method: {st.forecast.revenue.method}. {st.forecast.revenue.bandNote}</p>
  </Card>;
}

function DocumentReview({ st, invalidate, setNotice }: Any) {
  const docs = (st.docs ?? []).filter((d: Any) => ["needs_review", "info_requested"].includes(d.reviewStatus) || d.status === "needs_review");
  const [sel, setSel] = useState(0);
  const doc = docs.find((d: Any) => d.id === sel) ?? docs[0];
  let ex: Any = {}; try { ex = doc ? JSON.parse(doc.extracted) : {}; } catch { /* noop */ }
  const [form, setForm] = useState({ vendor: "", total: "", date: "", kind: "expense", taxClass: "taxable" });
  const [fileUrl, setFileUrl] = useState("");
  const review = useMutation({ mutationFn: (decision: Any) => api.reviewDocument({ documentId: doc.id, decision,
      vendor: form.vendor || ex.vendor || "", total: Number(form.total || ex.total || 0), date: form.date || ex.date || "",
      kind: form.kind as Any, taxClass: form.taxClass as Any }),
    onSuccess: r => { setNotice(r.message); invalidate(); }, onError: e => setNotice(String((e as Error).message ?? e)) });
  const openFile = useMutation({ mutationFn: () => api.getDocumentFile({ documentId: doc.id }),
    onSuccess: r => setFileUrl(r.url), onError: e => setNotice(String((e as Error).message ?? e)) });
  if (!docs.length) return <Card title="Document review workspace"><p className="text-sm" style={{ color: "var(--dim)" }}>
    Nothing awaiting review. Uncertain extractions (missing date/total, arithmetic mismatch, scanned PDF) land here with the original preserved.</p></Card>;
  return <Card title={`Document review workspace — ${docs.length} awaiting review`}>
    <label className="text-xs font-bold">Document<select aria-label="Document to review" value={doc.id} onChange={e => { setSel(Number(e.target.value)); setFileUrl(""); setForm({ vendor: "", total: "", date: "", kind: "expense", taxClass: "taxable" }); }}>
      {docs.map((d: Any) => <option key={d.id} value={d.id}>#{d.id} {d.name} — confidence {d.confidence}%</option>)}</select></label>
    <div className="mt-3 grid gap-3 lg:grid-cols-2">
      <div className="rounded-lg p-3.5 text-sm" style={{ background: "var(--surface2)" }}>
        <p className="font-semibold">Extracted (correct before approving)</p>
        <p className="mt-1 text-xs leading-relaxed" style={{ color: "var(--dim)" }}>
          Vendor: {ex.vendor ?? "—"} · Total: {ex.total ? pkr(ex.total) : "not read"} · Date: {ex.date ?? "not read — none invented"}<br />
          Type: {ex.docType ?? d_kind(doc)} · Invoice: {ex.invoiceNo || "—"} · Currency: {ex.currency ?? "PKR"}<br />
          Original: {doc.mimeType || "text"} · sha256 {String(doc.sha256 || "").slice(0, 16)}… · extraction {doc.extractionVersion ?? "v1"}
          {ex.provenance && <><br />Provenance: {ex.provenance} — reviewed by human before posting</>}
          {(ex.googleEntities ?? []).length > 0 && <><br />Document AI entities: {ex.googleEntities.slice(0, 8).map((e: Any) => `${e.type} “${e.mentionText}” (${e.confidence}%)`).join(" · ")}</>}
          {(ex.googleNotes ?? []).length > 0 && <><br /><span style={{ color: "#D97706" }}>{ex.googleNotes.join("; ")}</span></>}
          {(ex.validationIssues ?? []).length > 0 && <><br /><span style={{ color: "#DC2626" }}>Validation: {ex.validationIssues.join("; ")}</span></>}
          {(ex.lineItems ?? []).length > 0 && <><br />Line items: {ex.lineItems.map((l: Any) => `${l.description} ${pkr(l.amount)}`).join(" · ")}</>}
        </p>
        {doc.blobKey && <button type="button" className="btn btn-ghost mt-2.5 !py-1.5 text-xs" disabled={openFile.isPending} onClick={() => openFile.mutate()}>View original file</button>}
        {fileUrl && (doc.mimeType?.startsWith("image/")
          ? <img src={fileUrl} alt={`Original document ${doc.name}`} className="mt-2 max-h-80 w-full rounded-lg object-contain" />
          : <p className="mt-2 text-xs"><a href={fileUrl} target="_blank" rel="noreferrer" className="font-semibold" style={{ color: "#2563EB" }}>Open original {doc.name} in a new tab</a></p>)}
      </div>
      <div className="grid content-start gap-2.5">
        <label className="text-xs font-bold">Vendor / customer<input {...FIELDS.reviewDocument.vendor} aria-label="Corrected vendor" placeholder={ex.vendor ?? ""} value={form.vendor} onChange={e => setForm({ ...form, vendor: e.target.value })} /></label>
        <label className="text-xs font-bold">Total PKR<input {...FIELDS.reviewDocument.total} aria-label="Corrected total" placeholder={ex.total ?? ""} value={form.total} onChange={e => setForm({ ...form, total: e.target.value })} /></label>
        <label className="text-xs font-bold">Date<input type="date" aria-label="Corrected date" value={form.date} onChange={e => setForm({ ...form, date: e.target.value })} /></label>
        <div className="grid grid-cols-2 gap-2.5">
          <label className="text-xs font-bold">Treatment<select aria-label="Accounting treatment" value={form.kind} onChange={e => setForm({ ...form, kind: e.target.value })}>
            <option value="expense">Expense (credit purchase)</option><option value="income">Income (credit sale)</option></select></label>
          <label className="text-xs font-bold">Tax treatment<select aria-label="Tax treatment" value={form.taxClass} onChange={e => setForm({ ...form, taxClass: e.target.value })}>
            <option value="taxable">Taxable</option><option value="exempt">Exempt</option></select></label>
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" className="btn flex-1 !py-1.5 text-[13px] text-white" style={{ background: "#15803D" }} disabled={review.isPending} onClick={() => review.mutate("approve")}>Approve → pending transaction</button>
          <button type="button" className="btn btn-ghost" disabled={review.isPending} onClick={() => review.mutate("request_info")}>Request info</button>
          <button type="button" className="btn btn-ghost" disabled={review.isPending} onClick={() => review.mutate("reject")}>Reject</button>
        </div>
      </div>
    </div>
  </Card>;
}
const d_kind = (doc: Any) => doc?.kind ?? "invoice";

function AuditSearch({ st }: Any) {
  const [q, setQ] = useState("");
  const search = useQuery({ queryKey: ["audit-search", st.client.id, q],
    queryFn: () => api.searchAuditLog({ clientId: st.client.id, query: q, limit: 20 }), enabled: q.trim().length >= 2 });
  return <div className="mb-3">
    <label className="sr-only" htmlFor="audit-search">Search audit log</label>
    <input {...FIELDS.searchAuditLog.query} id="audit-search" placeholder="Search actor, action, resource, correlation ID…" value={q} onChange={e => setQ(e.target.value)} />
    {q.trim().length >= 2 && <div className="mt-2 space-y-1.5 text-xs">
      {(search.data?.rows ?? []).map((a: Any) => <p key={a.id}><span className="font-bold">{a.actor}</span> · {a.action} · {a.resource} · {a.correlationId}
        <span className="block" style={{ color: "var(--dim)" }}>{a.detail}{a.prevState || a.newState ? ` (${a.prevState} → ${a.newState})` : ""}</span></p>)}
      {search.isSuccess && !(search.data?.rows ?? []).length && <p style={{ color: "var(--dim)" }}>No audit entries match.</p>}
    </div>}
  </div>;
}

function EmptyWorkspace({ light, onDone }: { light: boolean; onDone: () => void }) {
  const [form, setForm] = useState({ name: "", sector: "", entityType: "Private Limited (SECP)", ntn: "" });
  const [msg, setMsg] = useState("");
  const add = useMutation({ mutationFn: () => api.addClient(form), onSuccess: onDone, onError: e => setMsg(String((e as Error).message ?? e)) });
  const seed = useMutation({ mutationFn: () => api.seedSample({}), onSuccess: onDone, onError: e => setMsg(String((e as Error).message ?? e)) });
  return <div className={light ? "fp-light grid min-h-screen place-items-center px-4 py-10" : "grid min-h-screen place-items-center px-4 py-10"} style={{ background: "var(--bg)", color: "var(--text)" }}>
    <SafeAreaTopScrim backgroundColor="var(--bg)" />
    <div className="w-full max-w-md">
      <div className="card p-6">
        <span className="grid h-10 w-10 place-items-center rounded-lg text-base font-bold text-white" style={{ background: "#14213D" }}>F</span>
        <h1 className="mt-4 text-xl font-semibold tracking-tight">Welcome to FinPilot</h1>
        <p className="mt-1 text-sm leading-relaxed" style={{ color: "var(--dim)" }}>Autonomous accounting, tax, audit, FP&A, compliance and forensic accounting — with deterministic calculations and human approval.</p>
        <div className="mt-5 border-t pt-5" style={{ borderColor: "var(--border)" }}>
        <p className="text-sm" style={{ color: "var(--dim)" }}>Create your first real client, or load the labeled sample workspace to see the six departments work.</p>
        {msg && <p role="alert" className="mt-2 text-sm font-semibold" style={{ color: "#DC2626" }}>{msg}</p>}
        <form className="mt-4 grid gap-2.5" onSubmit={e => { e.preventDefault(); if (form.name.trim() && form.sector.trim()) add.mutate(); else setMsg("Company name and sector required."); }}>
          <label className="text-xs font-bold">Company name<input {...FIELDS.addClient.name} aria-label="Company name" value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} /></label>
          <label className="text-xs font-bold">Sector / city<input {...FIELDS.addClient.sector} aria-label="Sector" value={form.sector} onChange={e => setForm({ ...form, sector: e.target.value })} /></label>
          <button type="submit" className="btn btn-primary" disabled={add.isPending}>Create client</button>
        </form>
        <button type="button" className="btn btn-ghost mt-2 w-full" disabled={seed.isPending} onClick={() => seed.mutate()}>Load labeled sample workspace</button>
        </div>
      </div>
    </div>
  </div>;
}
