// Only translate interface copy. Never write into form values, model messages or evidence.
export const storageKey = "evowl.displayLanguage";
export function defaultLanguage(win) {
  let saved;
  try {
    saved = win.localStorage.getItem(storageKey);
  } catch {}
  const value = saved || win.navigator?.language || "en";
  return /^zh/i.test(value) ? "zh-CN" : /^ja/i.test(value) ? "ja" : "en";
}
export function createLanguage(win, rows, format = () => undefined) {
  const dict = new Map(
    rows
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((row) => {
        const [key, zh, ja] = row.split("|");
        return [key, [zh, ja]];
      }),
  );
  let locale = defaultLanguage(win);
  const docs = new Set(),
    source = new WeakMap(),
    callbacks = new Set();
  function t(value) {
    if (!value || locale === "en") return value;
    const key = value.trim().replace(/\s+/g, " "),
      i = locale === "ja" ? 1 : 0;
    const output = dict.get(key)?.[i] ?? format(key, i, t);
    return output == null ? value : value.replace(value.trim(), () => output);
  }
  const attributes = ["title", "placeholder", "aria-label", "aria-valuetext"];
  const skip =
    "script,style,pre,code,textarea,option[data-literal],[data-literal],.case-name,.case-card details:not(.menu) p,.case-card ol,.live-event p,.criterion,.result-proof blockquote,.result-card h3,.result-technical p,.result-expected,.message,#messages,#connection-title";
  function change(node, attr) {
    const old = attr ? node.getAttribute(attr) : node.data;
    if (!old?.trim()) return;
    const key = attr || "text",
      row = source.get(node) || {},
      previous = row[key];
    const original = previous?.rendered === old ? previous.original : old;
    const rendered = t(original);
    row[key] = { original, rendered };
    source.set(node, row);
    if (rendered !== old) {
      if (attr) node.setAttribute(attr, rendered);
      else node.data = rendered;
    }
  }
  function scan(el) {
    if (el.nodeType === 1 && el.matches("script,style,pre,code,[data-literal]"))
      return;
    if (el.nodeType === 3) {
      if (
        el.parentElement &&
        (!el.parentElement.closest(skip) ||
          el.parentElement.matches(
            ".case-card p > strong,.result-expected > small",
          ))
      )
        change(el);
      return;
    }
    if (el.nodeType !== 1) return;
    for (const attr of attributes) if (el.hasAttribute(attr)) change(el, attr);
    if (el.matches("[data-language]")) {
      el.value = locale;
      return;
    }
    if (el.matches("textarea")) return;
    for (const child of el.childNodes) scan(child);
  }
  function refresh(doc) {
    doc.documentElement.lang = locale;
    scan(doc.body);
  }
  function set(lang, persist = true) {
    if (!["en", "zh-CN", "ja"].includes(lang)) return;
    if (persist)
      try {
        win.localStorage.setItem(storageKey, lang);
      } catch {}
    if (lang === locale) return;
    locale = lang;
    for (const doc of docs) refresh(doc);
    for (const f of callbacks) f(lang);
  }
  function attach(doc) {
    if (docs.has(doc)) return;
    docs.add(doc);
    refresh(doc);
    doc.addEventListener("change", (e) => {
      if (e.target.matches("[data-language]")) set(e.target.value);
    });
    new win.MutationObserver((changes) => {
      for (const m of changes) {
        if (m.type === "attributes") change(m.target, m.attributeName);
        else if (m.type === "characterData") scan(m.target);
        else for (const node of m.addedNodes) if (node.isConnected) scan(node);
      }
    }).observe(doc.body, {
      subtree: true,
      childList: true,
      characterData: true,
      attributeFilter: attributes,
    });
  }
  win.addEventListener("storage", (e) => {
    if (e.key === storageKey) set(e.newValue, false);
  });
  return {
    attach,
    t,
    set,
    lang: () => locale,
    onChange: (f) => callbacks.add(f),
  };
}
