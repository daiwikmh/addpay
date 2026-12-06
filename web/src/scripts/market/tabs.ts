import { initSideToggle } from "../side";
const buttons = Array.from(document.querySelectorAll<HTMLButtonElement>("[data-tab]"));
const panels = Array.from(document.querySelectorAll<HTMLElement>("[data-panel]"));
const side = document.querySelector<HTMLElement>("[data-side]")!;
const menu = document.querySelector<HTMLButtonElement>("[data-side-menu]")!;

function setMenu(open: boolean) {
  side.classList.toggle("open", open);
  menu.setAttribute("aria-expanded", String(open));
  menu.setAttribute("aria-label", open ? "Close menu" : "Open menu");
}

export function activeTab(): string {
  return buttons.find((b) => b.getAttribute("aria-current") === "page")?.dataset.tab ?? "tasks";
}

export function activateTab(key: string) {
  for (const button of buttons) button.dataset.tab === key ? button.setAttribute("aria-current", "page") : button.removeAttribute("aria-current");
  for (const panel of panels) panel.hidden = panel.dataset.panel !== key;
  setMenu(false);
  window.scrollTo({ top: 0 });
}

export function setTabVisible(key: string, visible: boolean) {
  buttons.find((b) => b.dataset.tab === key)!.hidden = !visible;
}

export function initTabs() {
  initSideToggle();
  buttons.forEach((button) => button.addEventListener("click", () => activateTab(button.dataset.tab!)));
  menu.addEventListener("click", () => setMenu(!side.classList.contains("open")));
  if (location.hash === "#connect") activateTab("connect");
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || !side.classList.contains("open")) return;
    setMenu(false);
    menu.focus();
  });
}
