import { esc, link, query, scan } from "../shared/dom";
import { get, post } from "./api";
import { UNAVAILABLE, setHtml, short } from "./dom";
import { run } from "./feedback";
import { activeTab } from "./tabs";
import { ensUrl } from "./agents";

interface FleetAgent {
  name: string;
  address: string;
  ens: string | null;
  status: "active" | "retired";
  seed: boolean;
  parent: string | null;
  generation: number;
  mutation: "model" | "fallback" | null;
  tasks: number;
  wins: number;
  earned: number;
}

interface EvolveResult {
  at: number;
  dryRun: boolean;
  pruned: string[];
  regrown: { name: string; parent: string; mutation: string | null }[];
  errors: string[];
}

interface FleetView {
  parent: string | null;
  ensEnabled: boolean;
  params: { minTasks: number; minActive: number; maxActive: number };
  agents: FleetAgent[];
  lastEvolve: EvolveResult | null;
}

interface Resolved {
  ens: string | null;
  verified: boolean;
  accountsVerified: boolean;
  status?: string;
  registryChecks: { registry: string; id: string; verified: boolean }[];
  accounts: { chainId: number; account: string; verified: boolean; reason: string | null; expiresAt: number }[];
}

const NAME = /^[a-z][a-z0-9-]{1,30}[a-z0-9]$/;
let view: FleetView | null = null;
let busy = false;
let signature = "";
let planned = false;

const origin = (a: FleetAgent) => (a.seed ? "seed" : a.parent ? `${a.parent} · g${a.generation}${a.mutation ? ` · ${a.mutation}` : ""}` : "spawned");

const chip = (ok: boolean, yes: string, no: string) => `<span class="chip ${ok ? "chip--up" : "chip--down"}">${esc(ok ? yes : no)}</span>`;

function row(a: FleetAgent): string {
  const ens = a.ens ? link(ensUrl(a.ens), a.ens) : "—";
  const status = `<span class="chip ${a.status === "active" ? "chip--up" : ""}">${esc(a.status)}</span>`;
  const resolve = `<button class="btn" type="button" data-fleet-resolve="${esc(a.ens ?? "")}" data-focus="resolve-${esc(a.name)}"${a.ens ? "" : ' disabled title="No ENS name yet"'}>Resolve on ENS</button>`;
  const retire = `<button class="btn" type="button" data-fleet-retire="${esc(a.name)}" data-focus="retire-${esc(a.name)}"${a.status === "active" ? "" : " disabled"}>Retire</button>`;
  return `<tr><td data-label="Name" class="wrap wrap--name">${esc(a.name)}</td><td data-label="Address">${link(scan.address(a.address), short(a.address, 8, 4))}</td><td data-label="ENS" class="wrap wrap--name">${ens}</td><td data-label="Status">${status}</td><td data-label="Tasks">${a.tasks}</td><td data-label="Wins">${a.wins}</td><td data-label="Earned">${a.earned.toLocaleString(undefined, { maximumFractionDigits: 2 })} tUSDC</td><td data-label="Origin" class="wrap">${esc(origin(a))}</td><td><div class="row row--tight">${resolve}${retire}</div></td></tr>`;
}

function setBusy(on: boolean) {
  busy = on;
  document.querySelectorAll<HTMLButtonElement>("[data-panel=fleet] button").forEach((b) => (on ? b.setAttribute("aria-disabled", "true") : b.removeAttribute("aria-disabled")));
}

function lastLine(r: EvolveResult | null): string {
  if (!r) return "No evolve run yet";
  return `Last ${r.dryRun ? "dry run" : "run"} ${new Date(r.at * 1000).toLocaleString()}: retired ${r.pruned.length}, grown ${r.regrown.length}${r.errors.length ? `, errors ${r.errors.length}` : ""}`;
}

function render(next: FleetView) {
  view = next;
  query("[data-fleet-banner]").textContent = next.ensEnabled
    ? `ENS parent ${next.parent ?? "unset"} · ${next.agents.filter((a) => a.status === "active").length} active of ${next.params.maxActive} · pruning needs ${next.params.minTasks}+ tasks`
    : "ENS integration is off on this server; names and resolution are unavailable";
  query("[data-fleet-last]").textContent = lastLine(next.lastEvolve);
  const html = next.agents.length ? next.agents.map(row).join("") : `<tr><td class="empty" colspan="9">No agents yet</td></tr>`;
  const sig = JSON.stringify(next.agents);
  if (sig === signature || busy) return;
  signature = sig;
  setHtml(query("[data-fleet-body]"), html);
}

async function refresh() {
  try {
    render(await get<FleetView>("/fleet"));
  } catch {
    if (!view) setHtml(query("[data-fleet-body]"), `<tr><td class="empty" colspan="9">${UNAVAILABLE}</td></tr>`);
  }
}

function showPlan(r: EvolveResult) {
  const items = [
    ...r.pruned.map((n) => `<li>Retire <strong>${esc(n)}</strong></li>`),
    ...r.regrown.map((g) => `<li>Grow <strong>${esc(g.name)}</strong> from ${esc(g.parent)}${g.mutation ? ` (${esc(g.mutation)} mutation)` : ""}</li>`),
    ...r.errors.map((e) => `<li class="market__error">${esc(e)}</li>`),
  ];
  query("[data-fleet-plan]").innerHTML = items.length ? items.join("") : `<li class="muted">Nothing to change</li>`;
  planned = r.dryRun && (r.pruned.length > 0 || r.regrown.length > 0);
  query<HTMLButtonElement>("[data-fleet-confirm]").hidden = !planned;
}

function showResolved(name: string, r: Resolved) {
  query("[data-fleet-resolved]").hidden = false;
  query("[data-fleet-resolve-error]").textContent = "";
  query("[data-fleet-resolved-name]").textContent = r.ens ?? name;
  const status = query("[data-fleet-resolved-status]");
  status.textContent = r.status ?? "no status record";
  status.className = `chip ${r.status === "active" ? "chip--up" : ""}`;
  const registry = r.registryChecks.length
    ? r.registryChecks.map((c) => `<li class="fleet__check">${chip(c.verified, "linked", "not linked")}<code>${esc(short(c.registry, 18, 8))} · ${esc(c.id)}</code></li>`).join("")
    : `<li class="muted">No registry links resolvable on this name</li>`;
  const accounts = r.accounts.length
    ? r.accounts
        .map((a) => `<li class="fleet__check">${chip(a.verified, "consent verified", a.reason ?? "unverified")}<code>chain ${a.chainId} · ${esc(short(a.account, 8, 6))}</code>${a.expiresAt ? `<span class="muted">expires ${esc(new Date(a.expiresAt * 1000).toLocaleDateString())}</span>` : ""}</li>`)
        .join("")
    : `<li class="muted">No accounts listed on this name</li>`;
  query("[data-fleet-registry]").innerHTML = registry;
  query("[data-fleet-accounts]").innerHTML = accounts;
}

function showResolveError(name: string, error: unknown) {
  query("[data-fleet-resolved]").hidden = false;
  query("[data-fleet-resolved-name]").textContent = name;
  query("[data-fleet-resolved-status]").textContent = "";
  query("[data-fleet-registry]").innerHTML = "";
  query("[data-fleet-accounts]").innerHTML = "";
  query("[data-fleet-resolve-error]").textContent = error instanceof Error ? error.message : String(error);
}

export function initFleet() {
  const form = query<HTMLFormElement>("[data-fleet-form]");
  const formError = query("[data-fleet-form-error]");
  const field = (name: string) => (form.elements.namedItem(name) as HTMLInputElement | HTMLTextAreaElement).value.trim();
  const guard = (fn: () => Promise<unknown>, control: HTMLButtonElement, label: string, fail?: (e: unknown) => void) => {
    if (busy) return;
    setBusy(true);
    void run(control, fn, label, fail).finally(() => {
      setBusy(false);
      signature = "";
      void refresh();
    });
  };

  query<HTMLButtonElement>("[data-fleet-dry]").addEventListener("click", (event) => {
    const button = event.currentTarget as HTMLButtonElement;
    guard(async () => showPlan(await post<EvolveResult>("/fleet/evolve", { dryRun: true })), button, "Planning…");
  });
  query<HTMLButtonElement>("[data-fleet-confirm]").addEventListener("click", (event) => {
    const button = event.currentTarget as HTMLButtonElement;
    if (!planned) return;
    guard(async () => {
      const result = await post<EvolveResult>("/fleet/evolve", { dryRun: false });
      planned = false;
      button.hidden = true;
      showPlan({ ...result, dryRun: false });
    }, button, "Evolving…");
  });
  query("[data-fleet-body]").addEventListener("click", (event) => {
    const target = event.target as HTMLElement;
    const resolve = target.closest<HTMLButtonElement>("[data-fleet-resolve]");
    const retire = target.closest<HTMLButtonElement>("[data-fleet-retire]");
    if (resolve?.dataset.fleetResolve) {
      const name = resolve.dataset.fleetResolve;
      guard(async () => showResolved(name, await get<Resolved>(`/ens/${encodeURIComponent(name)}`)), resolve, "Resolving…", (e) => showResolveError(name, e));
    }
    if (retire && !retire.disabled) {
      const name = retire.dataset.fleetRetire!;
      guard(async () => {
        await post("/fleet/retire", { name });
        planned = false;
        query<HTMLButtonElement>("[data-fleet-confirm]").hidden = true;
      }, retire, "Retiring…");
    }
  });
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    formError.textContent = "";
    const name = field("name");
    const prompt = field("prompt");
    const skills = field("skills").split(",").map((s) => s.trim()).filter(Boolean);
    if (!NAME.test(name) || name.includes("--")) return void (formError.textContent = "Name: 3-32 characters, lowercase letters, digits and single hyphens");
    if (prompt.length < 10 || prompt.length > 600) return void (formError.textContent = "Prompt must be 10-600 characters");
    if (skills.length > 6 || skills.some((s) => !/^[a-z0-9][a-z0-9 -]{0,39}$/i.test(s))) return void (formError.textContent = "Skills: up to 6, letters, digits, spaces and hyphens");
    guard(
      async () => {
        const res = await post<{ name: string; address: string }>("/fleet/spawn", { name, prompt, skills });
        form.reset();
        query("[data-fleet-note]").textContent = `Spawned ${res.name} at ${res.address}. Its ENS name appears after the next sync.`;
      },
      query<HTMLButtonElement>("[data-fleet-spawn]"),
      "Spawning…",
      (e) => (formError.textContent = e instanceof Error ? e.message : String(e)),
    );
  });
  query("[data-tab=fleet]").addEventListener("click", () => void refresh());
  setInterval(() => document.visibilityState === "visible" && activeTab() === "fleet" && !busy && void refresh(), 4000);
}
