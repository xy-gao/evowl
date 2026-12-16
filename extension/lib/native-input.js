import { EvalError } from "./core.js";

// Browser input is scoped to one explicit tab. No model can supply a CDP
// command, a script or a different target. Attach only for an actual repair.
export function nativeInput({ tabId, origin, signal, onTrace }) {
  let attached = false,
    pending = null,
    closed = false;
  const emit = (kind, data = {}) => {
    try {
      onTrace?.({ kind, at: Date.now(), ...data });
    } catch {}
  };
  const requests = new Map();
  let networkListener = null,
    networkEnabled = false,
    nextRequest = 1;
  const network = async () => {
    if (!onTrace || !chrome.debugger.onEvent?.addListener) {
      emit("network_coverage", { enabled: false });
      return;
    }
    networkListener = (source, method, p) => {
      if (source.tabId !== tabId) return;
      if (
        method === "Network.requestWillBeSent" &&
        ["Fetch", "XHR", "WebSocket"].includes(p.type)
      ) {
        const id = "R" + nextRequest++;
        requests.set(p.requestId, id);
        if (requests.size > 80) requests.delete(requests.keys().next().value);
        let sameOrigin = false;
        try {
          sameOrigin = new URL(p.request.url).origin === origin;
        } catch {}
        emit("network_request", {
          id,
          method: [
            "GET",
            "POST",
            "PUT",
            "PATCH",
            "DELETE",
            "HEAD",
            "OPTIONS",
            "CONNECT",
            "TRACE",
          ].includes(p.request.method)
            ? p.request.method
            : "OTHER",
          type: p.type,
          sameOrigin,
        });
      } else if (
        method === "Network.responseReceived" &&
        requests.has(p.requestId)
      )
        emit("network_response", {
          id: requests.get(p.requestId),
          status: p.response.status,
          type: p.type,
        });
      else if (method === "Network.loadingFailed" && requests.has(p.requestId))
        emit("network_failure", {
          id: requests.get(p.requestId),
          canceled: !!p.canceled,
        });
      else if (method === "Network.webSocketFrameSent")
        emit("websocket_send", { bytes: p.response?.payloadData?.length || 0 });
    };
    chrome.debugger.onEvent.addListener(networkListener);
    try {
      await bound(
        chrome.debugger.sendCommand({ tabId }, "Network.enable"),
        700,
      );
      networkEnabled = true;
      emit("network_coverage", { enabled: true });
    } catch {
      emit("network_coverage", { enabled: false });
    }
  };
  emit("native_capability", { available: !!chrome.debugger?.attach });
  const stopped = () =>
    signal?.reason instanceof Error
      ? signal.reason
      : new EvalError("STOPPED", "Browser input stopped.");
  const bound = (promise, ms = 5000, abortable = true) =>
    new Promise((resolve, reject) => {
      let settled = false;
      const done = (fn, value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener("abort", abort);
        fn(value);
      };
      const abort = () => done(reject, stopped());
      const timer = setTimeout(
        () =>
          done(
            reject,
            new EvalError(
              "NATIVE_INPUT",
              "Browser input did not respond within its time limit.",
            ),
          ),
        ms,
      );
      if (abortable) {
        if (signal?.aborted) abort();
        else signal?.addEventListener("abort", abort, { once: true });
      }
      Promise.resolve(promise).then(
        (v) => done(resolve, v),
        (e) => done(reject, e),
      );
    });
  const check = async () => {
    if (closed || signal?.aborted) throw stopped();
    const tab = await bound(chrome.tabs.get(tabId).catch(() => null));
    if (!tab) throw new EvalError("PAGE", "This chat tab was closed.");
    if (new URL(tab.url).origin !== origin)
      throw new EvalError("PAGE_CHANGED", "The chat changed websites.");
  };
  async function attach() {
    await check();
    if (!chrome.debugger?.attach)
      throw new EvalError(
        "NATIVE_INPUT",
        "Browser input is unavailable. Reload the updated extension and check its permissions.",
      );
    if (!attached) {
      emit("native_attach", { status: "started" });
      pending ??= chrome.debugger.attach({ tabId }, "1.3").then(() => {
        if (closed || signal?.aborted) {
          chrome.debugger.detach({ tabId }).catch(() => {});
          throw stopped();
        }
        attached = true;
        emit("native_attach", { status: "ready" });
      });
      try {
        await bound(pending);
        if (!networkListener) await network();
      } catch (error) {
        if (signal?.aborted || closed) throw stopped();
        pending = null;
        emit("native_attach", { status: "failed" });
        throw new EvalError(
          "NATIVE_INPUT",
          "Browser input could not connect to this tab. Close its DevTools and try again.",
        );
      }
    }
    await check();
  }
  const send = async (method, params) => {
    await check();
    emit("native_command", {
      method,
      status: "started",
      ...(method === "Input.insertText" ? { length: params.text.length } : {}),
      ...(method === "Input.dispatchKeyEvent"
        ? {
            key: params.key,
            ctrl: !!(params.modifiers & 2),
            meta: !!(params.modifiers & 4),
          }
        : {}),
    });
    try {
      const result = await bound(
        chrome.debugger.sendCommand({ tabId }, method, params),
      );
      emit("native_command", { method, status: "completed" });
      return result;
    } catch {
      emit("native_command", { method, status: "failed" });
      if (signal?.aborted || closed) throw stopped();
      throw new EvalError(
        "NATIVE_INPUT",
        "The browser input connection ended. Check this chat before starting again.",
      );
    }
  };
  const api = {
    available: !!chrome.debugger?.attach,
    async insert(text, prepare, verify) {
      await attach();
      const target = await prepare();
      if (target.status !== "ready") return target;
      if (target.pointer) {
        const focused = await api.click(async () => target, verify);
        if (focused.status !== "dispatched") return focused;
      }
      await check();
      if (!(await verify(target)).valid)
        throw new EvalError("DRAFT", "The message box changed before typing.");
      await send("Input.insertText", { text });
      return { status: "typed" };
    },
    async click(prepare, verify) {
      await attach();
      const target = await prepare();
      if (target.status !== "ready") return target;
      await check();
      if (!(await verify(target)).valid)
        throw new EvalError(
          "STALE_CONTROL",
          "The Send control moved before clicking.",
        );
      await send("Input.dispatchMouseEvent", {
        type: "mouseMoved",
        x: target.x,
        y: target.y,
      });
      if (!(await verify(target)).valid)
        throw new EvalError(
          "STALE_CONTROL",
          "Send moved while approaching it.",
        );
      await send("Input.dispatchMouseEvent", {
        type: "mousePressed",
        x: target.x,
        y: target.y,
        button: "left",
        clickCount: 1,
      });
      await bound(
        chrome.debugger.sendCommand({ tabId }, "Input.dispatchMouseEvent", {
          type: "mouseReleased",
          x: target.x,
          y: target.y,
          button: "left",
          clickCount: 1,
        }),
        1000,
        false,
      );
      return { status: "dispatched" };
    },
    async key(key, prepare, verify) {
      const allowed = {
        End: { key: "End", code: "End", windowsVirtualKeyCode: 35 },
        ArrowRight: {
          key: "ArrowRight",
          code: "ArrowRight",
          windowsVirtualKeyCode: 39,
        },
        Enter: { key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 },
        ControlEnter: {
          key: "Enter",
          code: "Enter",
          windowsVirtualKeyCode: 13,
          modifiers: 2,
        },
        MetaEnter: {
          key: "Enter",
          code: "Enter",
          windowsVirtualKeyCode: 13,
          modifiers: 4,
        },
      };
      if (!allowed[key])
        throw new EvalError("EXECUTOR_FORMAT", "Unsupported chat key.");
      await attach();
      const target = await prepare();
      if (target.status !== "ready") return target;
      await check();
      if (!(await verify(target)).valid)
        throw new EvalError(
          "DRAFT",
          "The message box changed before the keypress.",
        );
      await send("Input.dispatchKeyEvent", {
        type: "keyDown",
        ...allowed[key],
        ...(key === "Enter" ? { text: "\r", unmodifiedText: "\r" } : {}),
      });
      // KeyUp never triggers a new command in our loop. It releases the key,
      // even when Stop arrived between browser events.
      await bound(
        chrome.debugger.sendCommand({ tabId }, "Input.dispatchKeyEvent", {
          type: "keyUp",
          ...allowed[key],
        }),
        1000,
        false,
      );
      return { status: "dispatched" };
    },
    async close() {
      closed = true;
      if (networkListener) {
        chrome.debugger.onEvent?.removeListener?.(networkListener);
        networkListener = null;
      }
      if (networkEnabled) {
        emit("network_coverage", { enabled: false });
        networkEnabled = false;
      }
      if (attached) {
        attached = false;
        emit("native_detach");
        await bound(chrome.debugger.detach({ tabId }), 1000, false).catch(
          () => {},
        );
      }
    },
  };
  const abort = () => {
    api.close().catch(() => {});
  };
  signal?.addEventListener("abort", abort, { once: true });
  const originalClose = api.close;
  api.close = async () => {
    signal?.removeEventListener("abort", abort);
    return originalClose();
  };
  return api;
}
