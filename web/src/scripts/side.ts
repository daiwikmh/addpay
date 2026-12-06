const KEY = "side-collapsed";
const root = document.documentElement;

function store(collapsed: boolean) {
  try {
    collapsed ? localStorage.setItem(KEY, "1") : localStorage.removeItem(KEY);
  } catch {}
}

function sync(toggle: HTMLButtonElement) {
  const collapsed = root.classList.contains("side-collapsed");
  toggle.setAttribute("aria-expanded", String(!collapsed));
  toggle.setAttribute("aria-label", collapsed ? "Expand sidebar" : "Collapse sidebar");
  toggle.dataset.tip = collapsed ? "Expand sidebar" : "Collapse sidebar";
}

function syncStatusTitle(status: HTMLElement) {
  const facts = Array.from(status.querySelectorAll("dl div"), (row) => `${row.querySelector("dt")?.textContent}: ${row.querySelector("dd")?.textContent}`);
  status.title = ["Live · Hedera testnet", ...facts].join("\n");
}

export function initSideToggle() {
  const toggle = document.querySelector<HTMLButtonElement>("[data-side-toggle]")!;
  const status = document.querySelector<HTMLElement>(".side__status")!;
  sync(toggle);
  syncStatusTitle(status);
  new MutationObserver(() => syncStatusTitle(status)).observe(status, { childList: true, characterData: true, subtree: true });
  toggle.addEventListener("click", () => {
    store(root.classList.toggle("side-collapsed"));
    sync(toggle);
  });
}
