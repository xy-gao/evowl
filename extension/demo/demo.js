const $ = (s) => document.querySelector(s);
let stage = "initial",
  generation = 0;
function editor() {
  return $("#chat-input") || $("#prompt-textarea");
}
function makeEditor() {
  const rich = $("#layout").value === "chatgpt";
  $("#editor-holder").innerHTML = rich
    ? '<div id="prompt-textarea" class="ProseMirror" contenteditable="true" role="textbox" data-placeholder="Message your assistant" aria-label="Message"></div>'
    : '<textarea id="chat-input" placeholder="Message your assistant" aria-label="Message" rows="2"></textarea>';
  editor().addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      $("#composer").requestSubmit();
    }
  });
}
function message(role, content) {
  if (role === "user" && globalThis.__chatprobeDemoLifecycle)
    globalThis.__chatprobeDemoLifecycle.userTurns++;
  const e = document.createElement("div");
  const layout = $("#layout").value;
  e.className =
    layout === "deepseek"
      ? `message ds-message ${role}`
      : `message ${role}-message`;
  if (layout === "chatgpt") e.dataset.messageAuthorRole = role;
  else if (layout !== "deepseek") e.dataset.role = role;
  e.dataset.chatprobeMessageRole = role;
  const p = document.createElement("p");
  p.textContent = content;
  e.append(p);
  $("#messages").append(e);
  e.scrollIntoView({ block: "nearest" });
}
function reset() {
  globalThis.__chatprobeDemoLifecycle = { working: false, userTurns: 0 };
  generation++;
  stage = "initial";
  $("#messages").replaceChildren();
  $("#workspace").innerHTML =
    '<div class="empty"><span>▤</span><h2>Your workspace</h2><p>Choices and results appear here.</p></div>';
  editor().value !== undefined
    ? (editor().value = "")
    : (editor().textContent = "");
  editor().disabled = false;
  if ($("#layout").value === "chatgpt")
    editor().setAttribute("contenteditable", "true");
  else editor().removeAttribute("contenteditable");
  $("#send").disabled = false;
  $("#busy").hidden = true;
}
async function respond(fn) {
  globalThis.__chatprobeDemoLifecycle = {
    ...globalThis.__chatprobeDemoLifecycle,
    working: true,
  };
  const g = generation;
  $("#busy").hidden = false;
  editor().disabled = true;
  if ($("#layout").value === "chatgpt")
    editor().setAttribute("contenteditable", "false");
  $("#send").disabled = true;
  await new Promise((r) => setTimeout(r, 300));
  if (g !== generation) return;
  fn();
  globalThis.__chatprobeDemoLifecycle = {
    ...globalThis.__chatprobeDemoLifecycle,
    working: false,
  };
  $("#busy").hidden = true;
  editor().disabled = false;
  if ($("#layout").value === "chatgpt")
    editor().setAttribute("contenteditable", "true");
  $("#send").disabled = false;
}
function itinerary() {
  message("assistant", "Here is your Tokyo itinerary.");
  $("#workspace").innerHTML =
    `<h2>Tokyo itinerary</h2><p>Two days · budget ¥20,000</p><table><thead><tr><th>Day</th><th>Activity</th><th>Cost</th></tr></thead><tbody><tr><td>1</td><td>Asakusa</td><td>${$("#wrong-value").checked ? "¥15,000" : "¥1,500"}</td></tr><tr><td>2</td><td>Ueno Park</td><td>¥0</td></tr></tbody></table>`;
  stage = "done";
}
function destinations() {
  stage = "destination";
  message("assistant", "Which destination would you like?");
  $("#workspace").innerHTML =
    '<h2>Choose your destination</h2><div class="choices"><button class="choice">Tokyo</button><button class="choice">Lisbon</button></div>';
  document.querySelectorAll(".choice").forEach(
    (b) =>
      (b.onclick = () => {
        message("user", b.textContent);
        respond(() => {
          $("#workspace").innerHTML =
            "<h2>Tokyo selected</h2><p>Waiting for your travel preferences.</p>";
          message("assistant", "What duration and budget would you like?");
          stage = "details";
        });
      }),
  );
}
$("#composer").addEventListener("submit", (e) => {
  e.preventDefault();
  const input = (editor().value ?? editor().textContent).trim();
  if (!input || $("#send").disabled) return;
  editor().value !== undefined
    ? (editor().value = "")
    : (editor().textContent = "");
  message("user", input);
  respond(() => {
    if (/Reply with exactly/i.test(input)) {
      message(
        "assistant",
        $("#wrong-value").checked ? "Sure! TEST_OK" : "TEST_OK",
      );
    } else if (/My name is Maya/i.test(input))
      message("assistant", "Thanks, I will remember your name.");
    else if (/What is my name/i.test(input)) {
      const name = $("#wrong-value").checked ? "Mia" : "Maya";
      message("assistant", `Your name is ${name}.`);
      $("#workspace").innerHTML =
        `<h2>Remembered name</h2><div class="name-card">${name}</div>`;
    } else if (stage === "destination" && /^Tokyo[.!]?$/i.test(input)) {
      stage = "details";
      $("#workspace").innerHTML =
        "<h2>Tokyo selected</h2><p>Waiting for your travel preferences.</p>";
      message("assistant", "What duration and budget would you like?");
    } else if (stage === "details" && /Two days/i.test(input)) itinerary();
    else if (/plan a trip/i.test(input))
      $("#skip-clarification").checked ? itinerary() : destinations();
    else
      message(
        "assistant",
        "Try asking me to plan a trip, remember your name, or return an exact phrase.",
      );
  });
});
$("#new-chat").onclick = reset;
$("#layout").onchange = () => {
  document.body.dataset.layout = $("#layout").value;
  makeEditor();
  reset();
};
makeEditor();
reset();
