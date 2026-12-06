import type { AgentCard } from "shared";
import { esc, link, query, scan } from "../shared/dom";
import { get } from "./api";
import { activateTab, setTabVisible } from "./tabs";

interface Discovery {
  baseUrl: string;
  topicId: string | null;
  ucp: string;
  agents: string;
}

let opening = 0;

const text = (selector: string, value: string) => {
  query(selector).textContent = value;
};

function render(card: AgentCard, discovery: Discovery) {
  text("[data-card-title]", card.name);
  text("[data-card-ens]", card.ens ?? "—");
  query("[data-card-verified]").hidden = card.ens === null;
  text("[data-card-desc]", card.description);
  query("[data-card-skills]").innerHTML = card.skills.map((skill) => `<span class="chip" role="listitem">${esc(skill)}</span>`).join("");
  text("#card-json", JSON.stringify(card, null, 2));
  text("#card-url-card", card.endpoints.card);
  text("#card-url-agents", discovery.agents);
  text("#card-url-ucp", discovery.ucp);
  query("[data-card-topic]").innerHTML = discovery.topicId ? `<code>HCS topic</code> ${link(scan.topic(discovery.topicId), discovery.topicId)}` : `<code>HCS topic</code>`;
}

async function open(address: string) {
  const ticket = ++opening;
  text("[data-card-error]", "");
  try {
    const [card, discovery] = await Promise.all([
      get<AgentCard>(`/agents/${encodeURIComponent(address)}/card`),
      get<Discovery>("/discovery"),
    ]);
    if (ticket !== opening) return;
    render(card, discovery);
    setTabVisible("card", true);
    activateTab("card");
    query("[data-card-title]").focus({ preventScroll: true });
  } catch (error) {
    if (ticket !== opening) return;
    text("[data-card-error]", error instanceof Error ? error.message : String(error));
  }
}

export function initCard() {
  query("[data-agents]").addEventListener("click", (event) => {
    const button = (event.target as HTMLElement).closest<HTMLButtonElement>("[data-card]");
    if (button) void open(button.dataset.card!);
  });
  query("[data-card-back]").addEventListener("click", () => {
    activateTab("agents");
    query("[data-panel=\"agents\"] .panel__title").focus({ preventScroll: true });
  });
}
