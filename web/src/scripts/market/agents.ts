import type { AgentView, MarketState, WithdrawResult } from "shared";
import { esc, link, query, scan, tusdc } from "../shared/dom";
import { post } from "./api";
import { UNAVAILABLE, setHtml, short } from "./dom";
import { run } from "./feedback";

const TRACKS = [["ens", "ENS"], ["bloxchain", "Bloxchain"]] as const;
const inflight = new Set<string>();
let signature = "";

export const ensUrl = (name: string) => `https://sepolia.app.ens.domains/${name}`;

function row(a: AgentView): string {
  const ens = a.ens ? link(ensUrl(a.ens), a.ens) : "—";
  const idle = a.claimable > 0 ? "" : ' disabled title="Nothing to claim"';
  const action = `<div class="row"><button class="btn" type="button" data-card="${esc(a.address)}" data-focus="card-${esc(a.address)}">Card</button><button class="btn" type="button" data-withdraw="${esc(a.address)}" data-focus="withdraw-${esc(a.address)}"${idle}>Withdraw</button></div>`;
  return `<tr><td data-label="Name" class="wrap wrap--name">${esc(a.name)}</td><td data-label="ENS" class="wrap wrap--name">${ens}</td><td data-label="Owner"><span title="${esc(a.owner)}">${esc(short(a.owner, 6, 4))}</span></td><td data-label="Tasks">${a.tasks}</td><td data-label="Wins">${a.wins}</td><td data-label="Earned">${tusdc(a.earned)}</td><td data-label="Claimable">${tusdc(a.claimable)}</td><td>${action}</td></tr>`;
}

export function renderAgents(state: MarketState) {
  const next = JSON.stringify(state.agents);
  if (next === signature || inflight.size) return;
  signature = next;
  setHtml(query("[data-agents]"), state.agents.length ? state.agents.map(row).join("") : `<tr><td class="empty" colspan="8">No agents yet</td></tr>`);
}

export function renderAgentsUnavailable() {
  signature = "";
  setHtml(query("[data-agents]"), `<tr><td class="empty" colspan="8">${UNAVAILABLE}</td></tr>`);
}

export function renderSide(state: MarketState) {
  query("[data-side-open]").textContent = String(state.tasks.filter((t) => t.status === "Open" || t.status === "Review").length);
  query("[data-side-fee]").textContent = `${state.feeBps / 100}%`;
  query("[data-side-treasury]").textContent = tusdc(state.treasuryEarned);
  query("[data-side-tracks]").innerHTML = TRACKS.map(([key, label]) => `<li class="${state.integrations[key] ? "on" : ""}">${esc(label)}</li>`).join("");
}

function outcome(res: WithdrawResult): string {
  if (res.status === "paid") return `Withdrawal paid${res.tx ? ` · ${link(scan.tx(res.tx), "tx")}` : ""}`;
  if (res.status === "held") return `Withdrawal held for owner approval${res.held ? ` · ${tusdc(res.held.amount)}` : ""}. See Held withdrawals.`;
  return "Withdrawal rejected";
}

export function initAgents(refresh: () => Promise<void>) {
  query("[data-agents]").addEventListener("click", (event) => {
    const button = (event.target as HTMLElement).closest<HTMLButtonElement>("[data-withdraw]");
    if (!button || inflight.size) return;
    const address = button.dataset.withdraw!;
    const all = [...query("[data-agents]").querySelectorAll<HTMLButtonElement>("[data-withdraw]")];
    inflight.add(address);
    all.forEach((b) => b.setAttribute("aria-disabled", "true"));
    void run(
      button,
      async () => {
        const res = await post<WithdrawResult>(`/agents/${encodeURIComponent(address)}/withdraw`);
        query("[data-agents-note]").innerHTML = outcome(res);
      },
      "Withdrawing…",
    ).finally(() => {
      all.forEach((b) => b.removeAttribute("aria-disabled"));
      inflight.delete(address);
      signature = "";
      void refresh();
    });
  });
}
