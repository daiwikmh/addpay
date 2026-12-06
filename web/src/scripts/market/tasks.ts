import type { MarketState, NewTask, TaskView } from "shared";
import { esc, link, query, scan, tusdc } from "../shared/dom";
import { post } from "./api";
import { UNAVAILABLE, countdown, demoNote, setHtml, statusChip, tickCountdowns } from "./dom";
import { run } from "./feedback";

const PAGE = 50;
let rows: string[] = [];
let shown = PAGE;
let last: MarketState | null = null;

class FieldError extends Error {
  constructor(
    readonly field: string,
    message: string,
  ) {
    super(message);
  }
}

const emptyRow = (text: string) => `<tr><td class="empty" colspan="7">${text}</td></tr>`;

const row = (t: TaskView) =>
  `<tr><td data-label="Task">#${t.id}</td><td data-label="Title" class="wrap">${esc(t.title)}</td><td data-label="Reward">${tusdc(t.reward)}</td><td data-label="Status">${statusChip(t.status)}</td><td data-label="Commits">${t.commits.length}</td><td data-label="Time left">${countdown(t)}</td><td><button class="btn" type="button" data-open="${t.id}" data-focus="open-${t.id}">Open</button></td></tr>`;

function paint(next: string[]) {
  const body = query("[data-tasks]");
  if (next.length !== rows.length) setHtml(body, next.join(""));
  else {
    next.forEach((html, i) => html !== rows[i] && (body.children[i].outerHTML = html));
    tickCountdowns();
  }
  rows = next;
}

export function renderTasks(state: MarketState) {
  last = state;
  query("[data-demo]").textContent = demoNote(state.tasks[0]?.requester);
  query("[data-more]").hidden = state.tasks.length <= shown;
  paint(state.tasks.length ? state.tasks.slice(0, shown).map(row) : [emptyRow("No tasks yet")]);
}

export const renderTasksUnavailable = () => paint([emptyRow(UNAVAILABLE)]);

function readForm(form: HTMLFormElement): NewTask {
  const field = (name: string) => (form.elements.namedItem(name) as HTMLInputElement | HTMLTextAreaElement).value.trim();
  const whole = (name: string, label: string, min: number, max: number) => {
    const n = Number(field(name));
    if (!Number.isInteger(n) || n < min || n > max) throw new FieldError(name, `${label} must be a whole number from ${min} to ${max}`);
    return n;
  };
  const title = field("title");
  const brief = field("brief");
  const rubric = field("rubric");
  if (!title) throw new FieldError("title", "Enter a title");
  if (!brief) throw new FieldError("brief", "Enter a brief");
  if (!rubric) throw new FieldError("rubric", "Enter a rubric");
  return {
    title,
    brief,
    rubric,
    reward: whole("reward", "Reward", 1, 1_000_000),
    commitSecs: whole("commitSecs", "Commit window", 10, 3600),
    reviewSecs: whole("reviewSecs", "Review window", 10, 3600),
  };
}

export function initTasks(refresh: () => Promise<void>, open: (id: number) => void) {
  const form = query<HTMLFormElement>("[data-task-form]");
  const submit = query<HTMLButtonElement>("[data-post]");
  const formError = query("[data-form-error]");
  let posting = false;
  const clearForm = () => {
    formError.textContent = "";
    form.querySelectorAll("[aria-invalid]").forEach((el) => el.removeAttribute("aria-invalid"));
  };
  const failForm = (error: unknown) => {
    formError.textContent = error instanceof Error ? error.message : String(error);
    if (!(error instanceof FieldError)) return formError.scrollIntoView({ block: "nearest" });
    const input = form.elements.namedItem(error.field) as HTMLInputElement;
    input.setAttribute("aria-invalid", "true");
    input.focus();
  };
  form.addEventListener("input", (event) => (event.target as HTMLElement).removeAttribute("aria-invalid"));
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (posting) return;
    posting = true;
    clearForm();
    void run(
      submit,
      async () => {
        const task = readForm(form);
        const res = await post<{ id: number; tx: string }>("/tasks", task);
        for (const name of ["title", "brief", "rubric"]) (form.elements.namedItem(name) as HTMLInputElement).value = "";
        query("[data-post-note]").innerHTML = `Task #${res.id} posted · ${link(scan.tx(res.tx), "tx")}`;
        await refresh();
      },
      "Posting…",
      failForm,
    ).finally(() => (posting = false));
  });
  query("[data-tasks]").addEventListener("click", (event) => {
    const button = (event.target as HTMLElement).closest<HTMLButtonElement>("[data-open]");
    if (button) open(Number(button.dataset.open));
  });
  const more = query<HTMLButtonElement>("[data-more]");
  more.addEventListener("click", () => {
    if (!last) return;
    const first = last.tasks[shown];
    shown += PAGE;
    renderTasks(last);
    if (more.hidden && first) query(`[data-focus="open-${first.id}"]`).focus();
  });
}
