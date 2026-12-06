import { query } from "../shared/dom";

let fromPoll = false;

const errorEl = () => query("[data-error]");

export function showError(error: unknown, poll = false) {
  if (poll && errorEl().textContent && !fromPoll) return;
  errorEl().textContent = error instanceof Error ? error.message : String(error);
  fromPoll = poll;
}

export function clearError() {
  errorEl().textContent = "";
  fromPoll = false;
}

export function clearPollError() {
  if (fromPoll) clearError();
}

export async function run(control: HTMLButtonElement, fn: () => Promise<unknown>, busy?: string, fail: (error: unknown) => void = showError) {
  const label = control.textContent;
  control.setAttribute("aria-disabled", "true");
  if (busy) control.textContent = busy;
  clearError();
  try {
    await fn();
  } catch (error) {
    fail(error);
  } finally {
    control.removeAttribute("aria-disabled");
    if (busy) control.textContent = label;
  }
}
