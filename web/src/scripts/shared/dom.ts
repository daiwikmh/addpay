export function query<T extends HTMLElement>(selector: string, root: ParentNode = document): T {
  return root.querySelector<T>(selector)!;
}

export function tusdc(value: number): string {
  return `${value.toLocaleString(undefined, { maximumFractionDigits: 2 })} tUSDC`;
}

export function bps(value: number): string {
  return `${(value / 100).toFixed(value % 100 ? 1 : 0)}%`;
}

export function esc(text: string): string {
  return text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

const HASHSCAN = "https://hashscan.io/testnet";

export const scan = {
  tx: (hash: string) => `${HASHSCAN}/transaction/${hash}`,
  account: (id: string) => `${HASHSCAN}/account/${id}`,
  topic: (id: string) => `${HASHSCAN}/topic/${id}`,
  message: (id: string, seq: number) => `${HASHSCAN}/topic/${id}/message/${seq}`,
};

export function link(href: string, label: string): string {
  if (!/^https:\/\//i.test(href)) return esc(label);
  return `<a class="link" href="${esc(href)}" target="_blank" rel="noopener">${esc(label)}</a>`;
}

const errorEl = () => query("[data-error]");

export const showError = (error: unknown) => {
  errorEl().textContent = error instanceof Error ? error.message : String(error);
};

export const clearError = () => {
  errorEl().textContent = "";
};

export async function run(control: HTMLButtonElement, fn: () => Promise<unknown>, busy?: string) {
  const label = control.textContent;
  control.disabled = true;
  if (busy) control.textContent = busy;
  clearError();
  try {
    await fn();
  } catch (error) {
    showError(error);
  } finally {
    control.disabled = false;
    if (busy) control.textContent = label;
  }
}
