import type { LedgerView, MarketEvent, MarketState } from "shared";
import { query, setExplorer } from "../shared/dom";
import { get } from "./api";
import { initAgents, renderAgents, renderAgentsUnavailable, renderSide } from "./agents";
import { initCard } from "./card";
import { initConnect } from "./connect";
import { initFleet } from "./fleet";
import { initDetail, renderDetail, resetDetail } from "./detail";
import { observeOffset, store, tickCountdowns } from "./dom";
import { clearPollError, showError } from "./feedback";
import { initHeld, renderHeld } from "./held";
import { ledgerLoaded, renderLedger, renderLedgerUnavailable } from "./ledger";
import { logLoaded, renderLog, renderLogUnavailable } from "./log";
import { initPost } from "./post";
import { activateTab, activeTab, initTabs, setTabVisible } from "./tabs";
import { initTasks, renderTasks, renderTasksUnavailable } from "./tasks";
import { marketConfig } from "./wallet";

let loading = false;
const failing = new Set<string>();

function failed(key: string, error: unknown) {
  failing.add(key);
  showError(error, true);
}

function recovered(key: string) {
  failing.delete(key);
  if (!failing.size) clearPollError();
}

async function refreshState() {
  if (loading) return;
  loading = true;
  try {
    const state = await get<MarketState>("/state");
    store.state = state;
    observeOffset(state.now);
    renderSide(state);
    renderTasks(state);
    renderDetail(state);
    renderAgents(state);
    renderHeld(state);
    setTabVisible("held", state.held.length > 0);
    if (state.held.length === 0 && activeTab() === "held") activateTab("agents");
    recovered("state");
  } catch (error) {
    failed("state", error);
    if (!store.state) {
      renderTasksUnavailable();
      renderAgentsUnavailable();
    }
  } finally {
    loading = false;
  }
}

async function refreshLog() {
  try {
    renderLog(await get<MarketEvent[]>("/log"));
    recovered("log");
  } catch (error) {
    failed("log", error);
    if (!logLoaded()) renderLogUnavailable();
  }
}

async function refreshLedger() {
  try {
    renderLedger(await get<LedgerView>("/ledger"));
    recovered("ledger");
  } catch (error) {
    failed("ledger", error);
    if (!ledgerLoaded()) renderLedgerUnavailable();
  }
}

const refresh = () => refreshState().then(refreshLog).then(refreshLedger);

function openTask(id: number) {
  store.openId = id;
  resetDetail();
  setTabVisible("detail", true);
  if (store.state) renderDetail(store.state);
  activateTab("detail");
  (document.querySelector<HTMLElement>("[data-title]") ?? query("[data-back]")).focus({ preventScroll: true });
}

initTabs();
initTasks(refresh, openTask);
initPost(refresh);
initDetail(refresh);
initAgents(refresh);
initHeld(refresh);
initCard();
initFleet();
initConnect();
query("[data-back]").addEventListener("click", () => {
  activateTab("tasks");
  query("[data-panel=\"tasks\"] .panel__title").focus({ preventScroll: true });
});
void marketConfig()
  .then((c) => setExplorer(c.explorer), () => undefined)
  .finally(refresh);
setInterval(() => document.visibilityState === "visible" && void refreshState(), 3000);
setInterval(() => document.visibilityState === "visible" && void refreshLog(), 5000);
setInterval(() => document.visibilityState === "visible" && void refreshLedger(), 5000);
setInterval(tickCountdowns, 1000);
