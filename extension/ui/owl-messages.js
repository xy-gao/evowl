// Notifications live with the owl, independent of its execution/verdict state.
export function createOwlMessages(root) {
  const box = root.querySelector("#owl-message"),
    text = root.querySelector("#owl-message-text"),
    action = root.querySelector("#owl-message-action"),
    close = root.querySelector("#owl-message-close");
  let timer = null,
    current = null,
    generation = 0;
  function clear(channel) {
    if (channel && current?.channel !== channel) return;
    clearTimeout(timer);
    generation++;
    current = null;
    box.hidden = true;
    delete root.dataset.speaking;
    action.hidden = true;
    action.onclick = null;
  }
  function say(
    message,
    {
      error = false,
      duration = error ? 9000 : 4500,
      channel = "info",
      actionLabel = "",
      onAction,
    } = {},
  ) {
    if (!message) {
      clear(channel);
      return;
    }
    clearTimeout(timer);
    const token = ++generation;
    current = { channel };
    box.hidden = false;
    root.dataset.speaking = "true";
    box.dataset.kind = error ? "error" : "info";
    text.textContent = message;
    action.hidden = !onAction;
    action.textContent = actionLabel;
    action.disabled = false;
    action.onclick = onAction
      ? async () => {
          action.disabled = true;
          try {
            await onAction();
            if (generation === token) clear();
          } catch (e) {
            say(e.message || "I could not complete that change.", {
              error: true,
            });
          }
        }
      : null;
    if (duration > 0)
      timer = setTimeout(() => {
        if (generation === token) clear();
      }, duration);
  }
  const dismiss = () => clear();
  close.addEventListener("click", dismiss);
  return {
    say,
    clear,
    destroy() {
      clear();
      close.removeEventListener("click", dismiss);
    },
    get message() {
      return text.textContent;
    },
    get channel() {
      return current?.channel || null;
    },
  };
}
