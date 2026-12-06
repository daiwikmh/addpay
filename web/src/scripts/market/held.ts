import type { HeldWithdrawal, MarketState } from "shared";
import { esc, link, query, tusdc } from "../shared/dom";
import { post } from "./api";
import { agentName, setHtml } from "./dom";
import { run } from "./feedback";

const inflight = new Set<string>();
let signature = "";

function row(h: HeldWithdrawal): string {
  const id = esc(h.id);
  return `<tr><td data-label="Request">${h.url ? link(h.url, `#${h.id}`) : esc(`#${h.id}`)}</td><td data-label="Agent" class="wrap wrap--name">${esc(agentName(h.agent))}</td><td data-label="Amount">${tusdc(h.amount)}</td><td data-label="Reason" class="wrap wrap--reason">${esc(h.reason)}</td><td><div class="row row--tight"><button class="btn btn--primary" type="button" data-approve="${id}" data-focus="approve-${id}">Approve</button><button class="btn" type="button" data-cancel="${id}" data-focus="cancel-${id}">Cancel</button></div></td></tr>`;
}

export function renderHeld(state: MarketState) {
  if (inflight.size) return;
  const next = JSON.stringify(state.held);
  if (next === signature) return;
  signature = next;
  setHtml(query("[data-held-body]"), state.held.map(row).join(""));
}

export function initHeld(refresh: () => Promise<void>) {
  query("[data-held-body]").addEventListener("click", (event) => {
    const button = (event.target as HTMLElement).closest<HTMLButtonElement>("[data-approve],[data-cancel]");
    if (!button) return;
    const approve = button.dataset.approve !== undefined;
    const id = (approve ? button.dataset.approve : button.dataset.cancel)!;
    if (inflight.has(id)) return;
    const siblings = [...button.closest("tr")!.querySelectorAll<HTMLButtonElement>("button")];
    inflight.add(id);
    siblings.forEach((b) => b.setAttribute("aria-disabled", "true"));
    void run(button, () => post(`/held/${encodeURIComponent(id)}/${approve ? "approve" : "cancel"}`), approve ? "Approving…" : "Cancelling…").finally(() => {
      siblings.forEach((b) => b.removeAttribute("aria-disabled"));
      inflight.delete(id);
      signature = "";
      void refresh();
    });
  });
}
