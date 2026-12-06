import type { AgentView, MarketState, TaskStatus } from "shared";
import { esc } from "../shared/dom";

export const store = { state: null as MarketState | null, offset: 0, offsetSet: false, openId: null as number | null };

export const UNAVAILABLE = "Could not load. Retrying…";

export const nowSecs = () => Date.now() / 1000 + store.offset;

export const agentName = (address: string) => store.state?.agents.find((a) => a.address === address)?.name ?? short(address);

export const agentOf = (address: string): AgentView | undefined => store.state?.agents.find((a) => a.address === address);

export function short(text: string, head = 10, tail = 6): string {
  return text.length > head + tail + 1 ? `${text.slice(0, head)}…${text.slice(-tail)}` : text;
}

const TONE: Record<TaskStatus, string> = { Open: "chip--accent", Review: "chip--accent", Arbitration: "chip--accent", Paid: "chip--up", Refunded: "" };

export const statusChip = (status: TaskStatus) => `<span class="chip ${TONE[status]}">${esc(status)}</span>`;

export function countdown(task: { status: TaskStatus; commitDeadline: number; reviewDeadline: number }, empty = `<span class="muted">—</span>`): string {
  if (task.status === "Open") return `<span data-deadline="${task.commitDeadline}" data-phase="commit"></span>`;
  if (task.status === "Review") return `<span data-deadline="${task.reviewDeadline}" data-phase="review"></span>`;
  return empty;
}

export const demoNote = (requester?: string) =>
  `Demo: Award is signed by the server's requester account${requester ? ` (${short(requester, 6, 4)})` : ""}.`;

export function fmtLeft(secs: number): string {
  const s = Math.max(0, Math.ceil(secs));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

export function tickCountdowns() {
  for (const el of document.querySelectorAll<HTMLElement>("[data-deadline]")) {
    const left = Number(el.dataset.deadline) - nowSecs();
    el.textContent = left > 0 ? `${el.dataset.phase} ${fmtLeft(left)}` : `${el.dataset.phase} ended`;
  }
}

export function setHtml(el: HTMLElement, html: string) {
  const active = document.activeElement as HTMLElement | null;
  const focus = active && el.contains(active) ? active.dataset.focus : undefined;
  el.innerHTML = html;
  tickCountdowns();
  if (focus) el.querySelector<HTMLElement>(`[data-focus="${CSS.escape(focus)}"]`)?.focus();
}

export function observeOffset(serverNow: number) {
  const seen = serverNow - Date.now() / 1000;
  store.offset = store.offsetSet ? Math.min(store.offset, seen) : seen;
  store.offsetSet = true;
}
