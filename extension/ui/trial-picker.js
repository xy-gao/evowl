// Use the same numeric value in the sidebar and the scripted website replay.
// A custom draft stays local until Apply. The menu always has five presets.
export function bindTrialPicker(doc, onCommit) {
  const picker = doc.getElementById("trials");
  const dialog = doc.getElementById("trial-dialog");
  const input = doc.getElementById("trial-number");
  const apply = doc.getElementById("trial-apply");
  let committed = 1;

  function setCount(value) {
    const n = Number(value);
    committed = Number.isInteger(n) && n >= 1 && n <= 30 ? n : 1;
    // A hidden selected value keeps Custom… selectable again for edits.
    const previous = picker.querySelector("option[hidden]");
    if (committed > 5) {
      const option = previous || doc.createElement("option");
      option.hidden = true;
      option.value = String(committed);
      option.textContent = `${committed}×`;
      if (!previous) picker.append(option);
    } else previous?.remove();
    picker.value = String(committed);
  }
  function validate() {
    const valid = input.validity.valid && /^\d+$/.test(input.value);
    input.setAttribute("aria-invalid", String(!valid && !!input.value));
    apply.disabled = !valid;
    return valid;
  }
  picker.onchange = () => {
    if (picker.value === "custom") {
      picker.value = String(committed);
      input.value = committed > 5 ? String(committed) : "";
      validate();
      dialog.showModal();
      input.select();
      return;
    }
    setCount(picker.value);
    onCommit();
  };
  input.oninput = validate;
  doc.getElementById("trial-cancel").onclick = () => dialog.close();
  doc.getElementById("trial-form").onsubmit = (event) => {
    event.preventDefault();
    if (!validate() || picker.disabled) return;
    setCount(input.valueAsNumber);
    dialog.close();
    onCommit();
  };
  return setCount;
}
