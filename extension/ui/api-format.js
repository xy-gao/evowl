import { endpointOrigin, EvalError } from "../lib/core.js";
// Resolve only recognized URL suffixes. No discovery requests or provider fallback.
export const apiDefaults = {
  chat: "https://api.openai.com/v1/chat/completions",
  responses: "https://api.openai.com/v1/responses",
  anthropic: "https://api.anthropic.com/v1/messages",
};
const route = /\/(chat\/completions|responses|messages)\/*$/;
const paths = {
  chat: "/chat/completions",
  responses: "/responses",
  anthropic: "/messages",
};

// Expand only on explicit edits. The stored value is always an exact URL.
// Previously saved gateways keep working even when their path resembles a base.
function absoluteURL(raw) {
  const value = raw.trim();
  if (!value || /[\s\\]/.test(value) || /[?#]/.test(value)) {
    if (/[?#]/.test(value))
      throw new EvalError(
        "CONFIG",
        "Keep credentials out of the endpoint URL. Use the API key field.",
      );
    throw new EvalError("CONFIG", "Enter a valid base URL or API endpoint.");
  }
  if (/^https?:\/\//i.test(value)) return value;
  const local = /^(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:\/|$)/i;
  if (local.test(value)) return "http://" + value;
  // Unqualified names, credentials, relative paths and foreign schemes must
  // never become a different host just because a protocol was missing.
  if (!/^(?:[a-z0-9-]+\.)+[a-z0-9-]+(?::\d+)?(?:\/|$)/i.test(value))
    throw new EvalError("CONFIG", "Enter a valid base URL or API endpoint.");
  return "https://" + value;
}
export function inferFormat(endpoint, selected) {
  try {
    const url = new URL(absoluteURL(endpoint));
    const suffix = url.pathname.match(route)?.[1];
    if (suffix)
      return suffix === "messages"
        ? "anthropic"
        : suffix === "responses"
          ? "responses"
          : "chat";
    if (selected === "anthropic" && url.hostname === "api.openai.com")
      return "chat";
    if (
      url.hostname === "api.anthropic.com" ||
      /\/anthropic(?:\/v1)?\/*$/.test(url.pathname)
    )
      return "anthropic";
  } catch {}
  return null;
}

export function resolveEndpoint(raw, type = "chat", mode = "auto") {
  const endpoint = absoluteURL(raw);
  endpointOrigin(endpoint);
  const url = new URL(endpoint);
  const path = url.pathname.replace(/\/+$/, "");
  if (mode === "exact" || route.test(path)) return endpoint;
  if (!Object.hasOwn(paths, type))
    throw new EvalError(
      "CONFIG",
      "Unexpected model response. Check the API format and endpoint.",
    );
  const versioned = /\/v\d+(?:\.\d+)?(?:beta\d*|alpha\d*)?$/i.test(path);
  const base = !path || /\/(?:compatible-mode|anthropic|openai)$/i.test(path);
  const prefixOnly = /\/(?:api|v\d+beta\/openai)$/i.test(path);
  if (!base && !versioned && !prefixOnly && mode !== "base") return endpoint;
  url.pathname = path + (base && !prefixOnly ? "/v1" : "") + paths[type];
  return url.href;
}

export function endpointFor(endpoint, type) {
  const fallback = apiDefaults[type];
  const value = endpoint.trim();
  if (!value || Object.values(apiDefaults).includes(value.replace(/\/$/, "")))
    return fallback;
  try {
    const url = new URL(absoluteURL(value));
    if (
      ["https://api.anthropic.com", "https://api.openai.com"].includes(
        url.origin,
      ) &&
      (/^\/(?:v1\/*)?$/.test(url.pathname) || route.test(url.pathname)) &&
      (url.hostname === "api.anthropic.com") !== (type === "anthropic")
    )
      return fallback;
    if (!route.test(url.pathname)) return value;
  } catch {
    return value;
  }
  return value.replace(route, paths[type]);
}

export function showFormat(doc, type) {
  doc.getElementById("api-type").value = type;
  doc.getElementById("endpoint").placeholder = apiDefaults[type].replace(
    route,
    "",
  );
  doc.getElementById("json-options").hidden = type === "anthropic";
  doc.getElementById("temperature-options").hidden = type === "anthropic";
}

// Share URL preview and switching behavior with the offline replay. No model
// call, key handling or host permission request occurs during URL resolution.
export function bindEndpoint(doc, onEdit = () => {}) {
  const field = doc.getElementById("endpoint"),
    select = doc.getElementById("api-type"),
    info = doc.getElementById("endpoint-info"),
    preview = doc.getElementById("endpoint-preview"),
    toggle = doc.getElementById("endpoint-toggle");
  let mode = "auto",
    saved = null;
  const resolve = () =>
    resolveEndpoint(
      field.value,
      select.value,
      field.value === saved ? "exact" : mode,
    );
  function refresh(changedFormat = false) {
    info.hidden = true;
    preview.textContent = "";
    let resolved;
    try {
      resolved = resolve();
      const exact = resolveEndpoint(field.value, select.value, "exact");
      const base = resolveEndpoint(field.value, select.value, "base");
      toggle.hidden = base === exact;
      toggle.textContent =
        resolved === exact ? "Use as base URL" : "Use exact URL";
      if (resolved !== field.value.trim()) preview.textContent = resolved;
      info.hidden = !preview.textContent && toggle.hidden;
    } catch {
      return;
    }
    onEdit(new URL(resolved).origin, changedFormat);
  }
  field.oninput = () => {
    saved = null;
    mode = "auto";
    const inferred = inferFormat(field.value, select.value);
    if (inferred) showFormat(doc, inferred);
    refresh();
  };
  select.onchange = () => {
    const from = field.value;
    field.value = endpointFor(from, select.value);
    if (from !== field.value) {
      saved = null;
      mode = "auto";
    }
    showFormat(doc, select.value);
    refresh(from !== field.value);
  };
  toggle.onclick = () => {
    if (toggle.disabled) return;
    mode =
      resolve() === resolveEndpoint(field.value, select.value, "exact")
        ? "base"
        : "exact";
    saved = null;
    refresh();
    field.dispatchEvent(new doc.defaultView.Event("change", { bubbles: true }));
  };
  return {
    resolve,
    load(endpoint, type) {
      saved = field.value = endpoint;
      mode = "auto";
      showFormat(doc, type);
      info.hidden = true;
      preview.textContent = "";
    },
  };
}
