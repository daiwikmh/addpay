import { query } from "../shared/dom";

function selectAll(target: HTMLElement) {
  const range = document.createRange();
  range.selectNodeContents(target);
  const selection = window.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
}

async function copy(button: HTMLButtonElement) {
  const target = query(`#${button.dataset.copy}`);
  const status = query<HTMLElement>(".connect__status", button.parentElement!);
  try {
    await navigator.clipboard.writeText(target.textContent ?? "");
    status.textContent = "Copied";
  } catch {
    selectAll(target);
    target.focus();
    status.textContent = "Copy blocked. Text selected: press Ctrl+C or Cmd+C.";
  }
}

export function initConnect() {
  document.querySelectorAll<HTMLButtonElement>("[data-copy]").forEach((button) => button.addEventListener("click", () => void copy(button)));
}
