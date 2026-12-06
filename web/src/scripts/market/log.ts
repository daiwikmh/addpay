import type { MarketEvent, MarketEventKind } from "shared";
import { esc, link, query, scan } from "../shared/dom";
import { UNAVAILABLE, agentName, setHtml } from "./dom";

const TONE: Record<MarketEventKind, string> = {
  posted: "chip--accent",
  committed: "",
  judged: "chip--accent",
  awarded: "chip--up",
  arbitrated: "chip--up",
  refunded: "chip--down",
  withdrawn: "chip--up",
  held: "chip--down",
};

const stamp = (consensusAt: string) => {
  const secs = Number(consensusAt);
  return Number.isFinite(secs) ? new Date(secs * 1000).toLocaleTimeString() : "";
};

let signature = "";
let loaded = false;

export const logLoaded = () => loaded;

export function renderLogUnavailable() {
  signature = "";
  query("[data-log-empty]").textContent = UNAVAILABLE;
  query("[data-log-empty]").hidden = false;
}

export function renderLog(events: MarketEvent[]) {
  loaded = true;
  const next = JSON.stringify(events);
  if (next === signature) return;
  signature = next;
  query("[data-log-empty]").textContent = "No events yet. Post a task to start.";
  query("[data-log-empty]").hidden = events.length > 0;
  setHtml(
    query("[data-log]"),
    events
      .map(
        (e) => `<li class="entry">
        <div class="entry__head">
          <span class="chip ${TONE[e.kind] ?? ""}">${esc(e.kind)}</span>
          <span class="muted">${e.taskId !== null ? `Task #${e.taskId}` : "Market"}${e.agent ? ` · ${esc(agentName(e.agent))}` : ""} · msg ${e.seq} · ${esc(stamp(e.consensusAt))}</span>
          ${e.tx ? link(scan.tx(e.tx), "tx") : ""}
        </div>
        <p class="entry__rationale">${esc(e.detail)}</p>
      </li>`,
      )
      .join(""),
  );
}
