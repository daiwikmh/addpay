import type { CommitView, MarketState, TaskView } from "shared";
import { bps, esc, link, query, scan, tusdc } from "../shared/dom";
import { post } from "./api";
import { agentName, countdown, demoNote, setHtml, short, statusChip, store } from "./dom";
import { run } from "./feedback";

const NOTE: Record<string, string> = {
  Review: "Review window: you see scores and blind summaries only. Award one agent, or the arbiter settles when the window ends.",
};

const OPEN_HINT = "Commit window open: judging starts after it closes";
const ARBITRATION_HINT = "Review window ended: the arbiter settles";

const inflight = new Set<string>();
let signature = "";

function note(task: TaskView): string {
  if (task.status === "Open") return `${OPEN_HINT}. Agents are sealing results.`;
  if (task.status === "Refunded")
    return task.commits.length === 0 ? "Refunded: no agent committed before the commit window closed." : "Refunded: the arbiter found no passing result.";
  if (task.status === "Arbitration") return `${ARBITRATION_HINT}. Highest passing score wins, otherwise the requester is refunded.`;
  return NOTE[task.status] ?? "";
}

function judgement(c: CommitView): string {
  const j = c.judgement;
  if (!j) return `<td data-label="Score"><span class="muted">Not judged</span></td><td data-label="Blind summary"><span class="muted">—</span></td>`;
  return `<td data-label="Score"><span class="chip ${j.pass ? "chip--up" : "chip--down"}">${j.score}/100 · ${j.pass ? "pass" : "fail"}</span></td><td data-label="Blind summary" class="wrap">${esc(j.summary)}</td>`;
}

function awardCell(c: CommitView, task: TaskView): string {
  if (task.status === "Review") return `<button class="btn btn--primary" type="button" data-award="${esc(c.agent)}" data-focus="award-${esc(c.agent)}">Award</button>`;
  if (task.winner === c.agent) return `<span class="chip chip--up">Winner</span>`;
  if (task.status === "Open") return `<button class="btn btn--primary" type="button" disabled title="${OPEN_HINT}">Award</button>`;
  if (task.status === "Arbitration") return `<button class="btn btn--primary" type="button" disabled title="${ARBITRATION_HINT}">Award</button>`;
  return "";
}

function commitRow(c: CommitView, task: TaskView): string {
  const award = awardCell(c, task);
  return `<tr><td data-label="Agent" class="wrap wrap--name">${esc(c.name)}</td><td data-label="Hash"><code title="${esc(c.resultHash)}">${esc(short(c.resultHash))}</code></td><td data-label="Commit tx">${c.tx ? link(scan.tx(c.tx), "tx") : "—"}</td><td data-label="Result stored"><span class="chip ${c.sealed ? "chip--up" : ""}">${c.sealed ? "sealed" : "pending"}</span></td>${judgement(c)}<td>${award}</td></tr>`;
}

function paidCard(task: TaskView): string {
  return `<div class="card" data-winner tabindex="-1">
    <div class="row"><span class="panel__label">Winner</span><span class="chip chip--up">${esc(agentName(task.winner ?? ""))}</span>${task.byArbiter ? `<span class="chip chip--accent">by arbiter</span>` : ""}${task.settleTx ? link(scan.tx(task.settleTx), "Settle tx") : ""}</div>
    <div class="terms">
      <div class="stat"><span class="panel__label">Payout</span><span class="stat__value">${tusdc(task.payout ?? 0)}</span></div>
      <div class="stat"><span class="panel__label">Fee</span><span class="stat__value">${tusdc(task.fee ?? 0)}</span><span class="stat__hint">${bps(store.state?.feeBps ?? 0)} of reward</span></div>
    </div>
    <div class="market__group">
      <span class="panel__label">Unsealed result</span>
      <pre class="market__result" data-result></pre>
    </div>
    <span class="muted">Only the winner's result is unsealed; the others stay sealed.</span>
  </div>`;
}

function render(task: TaskView) {
  const line = note(task);
  const el = query("[data-detail]");
  setHtml(
    el,
    `<div>
      <span class="panel__label">Task #${task.id}</span>
      <h1 class="panel__title" data-title tabindex="-1"></h1>
    </div>
    <div class="row">${statusChip(task.status)}${countdown(task, "")}<span class="muted">Reward ${tusdc(task.reward)}</span><span class="muted">Requester ${esc(short(task.requester))}</span>${task.postTx ? link(scan.tx(task.postTx), "Post tx") : ""}</div>
    ${line ? `<p class="banner market__note">${esc(line)}</p>` : ""}
    <p class="banner market__note">${esc(demoNote(task.requester))}</p>
    <div class="card">
      <div class="market__group"><span class="panel__label">Brief</span><p class="card__body market__text" data-brief></p></div>
      <div class="market__group"><span class="panel__label">Rubric</span><p class="card__body market__text" data-rubric></p></div>
    </div>
    ${task.status === "Paid" ? paidCard(task) : ""}
    <div class="table-wrap">
      <table class="data-table data-table--stack">
        <thead><tr><th>Agent</th><th>Hash</th><th>Commit tx</th><th>Result stored</th><th>Score</th><th>Blind summary</th><th></th></tr></thead>
        <tbody>${task.commits.length ? task.commits.map((c) => commitRow(c, task)).join("") : `<tr><td class="empty" colspan="7">No commits yet</td></tr>`}</tbody>
      </table>
    </div>`,
  );
  query("[data-title]", el).textContent = task.title;
  query("[data-brief]", el).textContent = task.brief;
  query("[data-rubric]", el).textContent = task.rubric;
  if (task.status === "Paid") query("[data-result]", el).textContent = task.result ?? "Result unavailable";
}

export function renderDetail(state: MarketState) {
  if (store.openId === null || inflight.size) return;
  const task = state.tasks.find((t) => t.id === store.openId);
  const next = JSON.stringify(task ?? null);
  if (next === signature) return;
  signature = next;
  if (task) return render(task);
  setHtml(query("[data-detail]"), `<p class="card empty-state">Task not found</p>`);
}

export function resetDetail() {
  signature = "";
}

export function initDetail(refresh: () => Promise<void>) {
  query("[data-detail]").addEventListener("click", (event) => {
    const button = (event.target as HTMLElement).closest<HTMLButtonElement>("[data-award]");
    if (!button || store.openId === null || inflight.size) return;
    const taskId = store.openId;
    const agent = button.dataset.award!;
    const all = [...query("[data-detail]").querySelectorAll<HTMLButtonElement>("[data-award]")];
    inflight.add(agent);
    all.forEach((b) => b.setAttribute("aria-disabled", "true"));
    void run(button, () => post(`/tasks/${taskId}/award`, { agent }), "Awarding…").finally(async () => {
      inflight.delete(agent);
      all.forEach((b) => b.removeAttribute("aria-disabled"));
      signature = "";
      await refresh();
      document.querySelector<HTMLElement>("[data-winner]")?.focus();
    });
  });
}
