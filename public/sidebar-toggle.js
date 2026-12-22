/* Fold the left menu away and bring it back. */
(() => {
  const key = "mymusics:menu-folded";
  const sidebar = document.querySelector("aside.sidebar");
  if (!sidebar) return;
  const create = (className, label, text) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = className;
    button.textContent = text;
    button.title = label;
    button.setAttribute("aria-label", label);
    return button;
  };
  const hide = create("menu-fold", "Hide menu", "«");
  const show = create("menu-unfold", "Show menu", "☰");
  sidebar.append(hide);
  document.body.append(show);
  const set = (folded) => document.documentElement.classList.toggle("menu-folded", folded);
  try { set(localStorage.getItem(key) === "yes"); } catch {}
  const choose = (folded, focus) => {
    set(folded);
    try { localStorage.setItem(key, folded ? "yes" : "no"); } catch {}
    focus.focus();
  };
  hide.addEventListener("click", () => choose(true, show));
  show.addEventListener("click", () => choose(false, hide));
})();
