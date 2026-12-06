const folder = document.querySelector<HTMLElement>(".folder")!;
const cover = folder.querySelector<HTMLButtonElement>(".folder__cover")!;
const toggle = folder.querySelector<HTMLButtonElement>(".folder__toggle")!;
const sheet = folder.querySelector<HTMLElement>(".folder__sheet")!;
const nav = document.querySelector<HTMLElement>(".l-nav")!;
const menu = document.querySelector<HTMLButtonElement>(".l-menu")!;
const links = [...document.querySelectorAll<HTMLAnchorElement>(".l-links a")];

function setOpen(open: boolean) {
  folder.dataset.open = String(open);
  cover.setAttribute("aria-expanded", String(open));
  cover.tabIndex = open ? -1 : 0;
  toggle.setAttribute("aria-expanded", String(open));
  toggle.firstElementChild!.textContent = open ? "Close the settlement" : "Open the settlement";
  toggle.lastElementChild!.textContent = open ? "×" : "↗";
  sheet.inert = !open;
  sheet.setAttribute("aria-hidden", String(!open));
}

cover.addEventListener("click", () => {
  setOpen(true);
  toggle.focus({ preventScroll: true });
});
toggle.addEventListener("click", () => setOpen(folder.dataset.open !== "true"));
sheet.querySelector(".sheet__close")!.addEventListener("click", () => {
  setOpen(false);
  toggle.focus({ preventScroll: true });
});
folder.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && folder.dataset.open === "true") {
    setOpen(false);
    toggle.focus({ preventScroll: true });
  }
});

function setMenu(open: boolean) {
  nav.classList.toggle("menu-open", open);
  menu.setAttribute("aria-expanded", String(open));
  menu.setAttribute("aria-label", open ? "Close menu" : "Open menu");
}

menu.addEventListener("click", () => setMenu(!nav.classList.contains("menu-open")));
links.forEach((link) => link.addEventListener("click", () => setMenu(false)));
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && nav.classList.contains("menu-open")) {
    setMenu(false);
    menu.focus();
  }
});

const observer = new IntersectionObserver(
  (entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      links.forEach((link) => {
        const current = link.hash === `#${entry.target.id}`;
        link.classList.toggle("active", current);
        if (current) link.setAttribute("aria-current", "location");
        else link.removeAttribute("aria-current");
      });
    }
  },
  { rootMargin: "-20% 0px -50% 0px" },
);
links.forEach((link) => {
  const section = document.getElementById(link.hash.slice(1));
  if (section) observer.observe(section);
});
import "./walkthrough";
