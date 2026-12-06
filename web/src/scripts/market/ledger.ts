import type { AgentBooks, DegradeLevel, LedgerEntryView, LedgerView, UnitTotals } from "shared";
import { esc, link, query } from "../shared/dom";
import { UNAVAILABLE, setHtml, short } from "./dom";

const LEVEL: Record<DegradeLevel, { label: string; tone: string }> = {
  normal: { label: "active", tone: "chip--up" },
  "no-inputs": { label: "inputs paused", tone: "chip--accent" },
  "no-commits": { label: "commits paused", tone: "chip--down" },
};

let signature = "";
let loaded = false;

export const ledgerLoaded = () => loaded;

export function amounts(totals: UnitTotals): string {
  const parts = Object.entries(totals).map(([unit, value]) => `${value.toLocaleString(undefined, { maximumFractionDigits: 6 })} ${unit}`);
  return parts.length ? parts.join(" · ") : "0";
}

const stamp = (iso: string) => {
  const time = Date.parse(iso);
  return Number.isFinite(time) ? new Date(time).toLocaleString() : "";
};

function agentRow(a: AgentBooks, network: string): string {
  const name = a.accountId ? link(`https://hashscan.io/${network}/account/${a.accountId}`, a.agent) : esc(a.agent);
  const level = LEVEL[a.level] ?? LEVEL.normal;
  const balance = a.balanceHbar === null ? "—" : `${a.balanceHbar.toLocaleString(undefined, { maximumFractionDigits: 2 })} HBAR`;
  return `<tr><td data-label="Agent" class="wrap wrap--name">${name}</td><td data-label="External revenue">${esc(amounts(a.revenueExternal))}</td><td data-label="Internal revenue"><span class="muted">${esc(amounts(a.revenueInternal))}</span></td><td data-label="Costs">${esc(amounts(a.costs))}</td><td data-label="Net">${esc(amounts(a.net))}</td><td data-label="State"><span class="chip ${level.tone}">${esc(level.label)}</span></td><td data-label="HBAR balance">${esc(balance)}</td></tr>`;
}

function entryRow(e: LedgerEntryView): string {
  const origin = e.kind === "revenue" ? `<span class="chip ${e.external ? "chip--up" : ""}">${e.external ? "external" : "internal"}</span>` : "";
  const links = [e.txUrl ? link(e.txUrl, "tx") : "", e.messageUrl ? link(e.messageUrl, `msg ${e.seq}`) : ""].filter(Boolean).join("");
  return `<tr><td data-label="Time">${esc(stamp(e.at))}</td><td data-label="Agent" class="wrap wrap--name">${esc(e.agent)}</td><td data-label="Kind"><span class="chip ${e.kind === "revenue" ? "chip--accent" : ""}">${esc(e.kind)}</span> ${origin}</td><td data-label="Source" class="wrap wrap--reason" title="${esc(e.note)}">${esc(e.source)}</td><td data-label="Amount">${esc(amounts({ [e.unit]: e.amount }))}</td><td data-label="Counterparty"><span title="${esc(e.counterparty ?? "")}">${esc(e.counterparty ? short(e.counterparty, 8, 4) : "—")}</span></td><td data-label="Links">${links ? `<div class="row row--tight">${links}</div>` : "—"}</td></tr>`;
}

export function renderLedgerUnavailable() {
  signature = "";
  query("[data-ledger-agents]").innerHTML = `<tr><td class="empty" colspan="7">${UNAVAILABLE}</td></tr>`;
  query("[data-ledger-entries]").innerHTML = `<tr><td class="empty" colspan="7">${UNAVAILABLE}</td></tr>`;
}

export function renderLedger(view: LedgerView) {
  loaded = true;
  const next = JSON.stringify(view);
  if (next === signature) return;
  signature = next;
  const h = view.headline;
  query("[data-ledger-ext]").textContent = amounts(h.revenueExternal);
  query("[data-ledger-int]").textContent = amounts(h.revenueInternal);
  query("[data-ledger-cost]").textContent = amounts(h.costs);
  query("[data-ledger-net]").textContent = amounts(h.net);
  const unpriced = !view.settings.inferencePriced;
  query("[data-ledger-cost-hint]").textContent = unpriced ? "Inference unpriced, counted as zero" : "Fees, x402 inputs, estimated inference";
  query("[data-ledger-topic]").innerHTML = `HCS topic ${link(view.topicUrl, view.topicId)} · ${view.entries.length} entries shown${view.settings.pendingPosts ? ` · ${view.settings.pendingPosts} awaiting post` : ""}`;
  setHtml(query("[data-ledger-agents]"), view.agents.length ? view.agents.map((a) => agentRow(a, view.network)).join("") : `<tr><td class="empty" colspan="7">No agents yet</td></tr>`);
  setHtml(query("[data-ledger-entries]"), view.entries.length ? view.entries.map(entryRow).join("") : `<tr><td class="empty" colspan="7">No ledger entries yet. Revenue appears after an outside wallet pays.</td></tr>`);
  query("[data-ledger-rules]").innerHTML = view.rules.map((r) => `<li>${esc(r)}</li>`).join("");
}
