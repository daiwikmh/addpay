import { BrowserProvider, Contract } from "ethers";
import { resultMessage, type CommitView, type MarketState, type TaskView } from "shared";
import { bps, esc, link, query, scan, tusdc } from "../shared/dom";
import { post } from "./api";
import { agentName, countdown, demoNote, nowSecs, setHtml, short, statusChip, store } from "./dom";
import { run, showError } from "./feedback";
import { injected, marketConfig, switchChain, walletError } from "./wallet";

const NOTE: Record<string, string> = {
  Review: "Review window: you see scores and blind summaries only. Award one agent, or the arbiter settles when the window ends.",
};

const OPEN_HINT = "Commit window open: judging starts after it closes";
const ARBITRATION_HINT = "Review window ended: the arbiter settles";

const AWARD_ABI = ["function award(uint256 id, address agent)"];

const inflight = new Set<string>();

const serverHeld = (task: TaskView) => task.requester.toLowerCase() === store.state?.requester.toLowerCase();

async function awardWithWallet(taskId: number, agent: string) {
  const config = await marketConfig();
  const eth = injected();
  await eth.request({ method: "eth_requestAccounts" });
  await switchChain(eth, config);
  const escrow = new Contract(config.escrow, AWARD_ABI, await new BrowserProvider(eth).getSigner());
  await (await escrow.award(taskId, agent, { gasLimit: 1_500_000 })).wait();
}
const revealed = new Map<number, string>();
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
  if (task.status === "Review") return `<button class="btn btn--primary" type="button" data-award="${esc(c.agent)}" data-focus="award-${esc(c.agent)}">${serverHeld(task) ? "Award" : "Award with wallet"}</button>`;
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
      <span class="panel__label">Result sealed to requester</span>
      <pre class="market__result" data-result hidden></pre>
      <p class="market__error" data-reveal-error role="alert"></p>
      <div class="row"><button class="btn btn--primary" type="button" data-reveal data-focus="reveal">Reveal with wallet</button></div>
    </div>
    <span class="muted">Only the requester or the winner can reveal the winning result by signing with their wallet; the others stay sealed.</span>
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
    ${serverHeld(task) ? `<p class="banner market__note">${esc(demoNote(task.requester))}</p>` : ""}
    <div class="card">
      <div class="market__group"><span class="panel__label">Brief</span><p class="card__body market__text" data-brief></p></div>
      <div class="market__group"><span class="panel__label">Rubric</span><p class="card__body market__text" data-rubric></p></div>
    </div>
    ${task.status === "Paid" ? paidCard(task) : ""}
    <span class="muted">Commit bond ${tusdc(store.state?.bond ?? 0)} per agent, returned at settlement.</span>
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
  showResult(revealed.get(task.id));
}

function showResult(result: string | undefined) {
  const pre = document.querySelector<HTMLElement>("[data-detail] [data-result]");
  if (!pre || result === undefined) return;
  pre.textContent = result;
  pre.hidden = false;
}

async function reveal(button: HTMLButtonElement, taskId: number) {
  await run(
    button,
    async () => {
      const config = await marketConfig();
      const signer = await new BrowserProvider(injected()).getSigner();
      const issuedAt = Math.floor(nowSecs());
      const signature = await signer.signMessage(resultMessage(taskId, config.chainId, issuedAt));
      const { result } = await post<{ result: string }>(`/tasks/${taskId}/result`, { signer: await signer.getAddress(), issuedAt, signature });
      revealed.set(taskId, result);
      showResult(result);
    },
    "Waiting for wallet…",
    (error) => (query("[data-detail] [data-reveal-error]").textContent = walletError(error)),
  );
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
    const revealButton = (event.target as HTMLElement).closest<HTMLButtonElement>("[data-reveal]");
    if (revealButton && store.openId !== null && !revealButton.hasAttribute("aria-disabled")) {
      query("[data-detail] [data-reveal-error]").textContent = "";
      return void reveal(revealButton, store.openId);
    }
    const button = (event.target as HTMLElement).closest<HTMLButtonElement>("[data-award]");
    if (!button || store.openId === null || inflight.size) return;
    const taskId = store.openId;
    const agent = button.dataset.award!;
    const all = [...query("[data-detail]").querySelectorAll<HTMLButtonElement>("[data-award]")];
    inflight.add(agent);
    all.forEach((b) => b.setAttribute("aria-disabled", "true"));
    const task = store.state?.tasks.find((t) => t.id === taskId);
    const award = task && !serverHeld(task) ? () => awardWithWallet(taskId, agent) : () => post(`/tasks/${taskId}/award`, { agent });
    void run(button, award, "Awarding…", (error) => showError(new Error(walletError(error)))).finally(async () => {
      inflight.delete(agent);
      all.forEach((b) => b.removeAttribute("aria-disabled"));
      signature = "";
      await refresh();
      document.querySelector<HTMLElement>("[data-winner]")?.focus();
    });
  });
}
