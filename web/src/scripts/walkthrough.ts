type Step = { name: string; description: string; next: string; tx: string | null };

const root = document.querySelector<HTMLElement>("[data-walk]");

if (root) {
  const steps = JSON.parse(root.dataset.walk ?? "[]") as Step[];
  const rows = [...root.querySelectorAll<HTMLElement>("[data-walk-step]")];
  const text = root.querySelector<HTMLElement>("[data-walk-text]")!;
  const tx = root.querySelector<HTMLAnchorElement>("[data-walk-tx]")!;
  const next = root.querySelector<HTMLButtonElement>("[data-walk-next]")!;
  let at = 0;

  const paint = () => {
    rows.forEach((row, i) => {
      row.classList.toggle("current", i === at);
      row.classList.toggle("done", i < at);
      row.querySelector(".walk__state")!.textContent = i < at ? "Done" : i === at ? "Now" : "Next";
    });
    text.textContent = steps[at].description;
    tx.hidden = !steps[at].tx;
    tx.href = steps[at].tx ?? "#";
    next.textContent = `${steps[at].next} →`;
  };

  next.addEventListener("click", () => {
    at = (at + 1) % steps.length;
    paint();
  });
  root.querySelector("[data-walk-reset]")!.addEventListener("click", () => {
    at = 0;
    paint();
  });
}
