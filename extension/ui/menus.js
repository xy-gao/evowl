// Dismiss only pop-up action menus; ordinary disclosure panels stay open.
export function installMenus(doc) {
  const close = (except = null) => {
    for (const menu of doc.querySelectorAll(".menu[open]"))
      if (menu !== except) menu.open = false;
  };
  const outside = (event) => {
    const menu = event.target.closest?.(".menu");
    close(menu);
  };
  const escape = (event) => {
    if (event.key !== "Escape") return;
    const open = [...doc.querySelectorAll(".menu[open]")];
    if (!open.length) return;
    const owner = open.find((menu) => menu.contains(doc.activeElement));
    close();
    owner?.querySelector("summary")?.focus();
    event.preventDefault();
  };
  const blur = () => close();
  doc.addEventListener("pointerdown", outside, true);
  doc.addEventListener("click", outside, true);
  doc.addEventListener("keydown", escape);
  doc.defaultView?.addEventListener("blur", blur);
  return {
    close,
    destroy() {
      doc.removeEventListener("pointerdown", outside, true);
      doc.removeEventListener("click", outside, true);
      doc.removeEventListener("keydown", escape);
      doc.defaultView?.removeEventListener("blur", blur);
    },
  };
}
