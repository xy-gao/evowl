import { readFileSync, writeFileSync } from "node:fs";
import { build } from "esbuild";
const web = process.argv.includes("--web");
const css = readFileSync("extension/panel.css", "utf8").replace(
  /url\("(assets\/[^"]+)"\)/g,
  (_, p) =>
    web && p.startsWith("assets/woodland/")
      ? `url("art/${p.split("/").pop()}")`
      : `url("data:${p.endsWith(".ttf") ? "font/ttf" : "image/png"};base64,${readFileSync("extension/" + p).toString("base64")}")`,
);
const panel = readFileSync("extension/index.html", "utf8")
  .replace(/<link[^>]*>/g, "")
  .replace(/<script[^>]*><\/script>/g, "")
  .replace("</head>", `<style>${css}</style></head>`);
const driver = readFileSync("extension/driver.js", "utf8");
const fonts = css.match(/@font-face\s*\{[^}]+\}/g).join("\n");
const theme = readFileSync("scripts/replay-theme.css", "utf8");
const chat = `<!doctype html><html><meta charset="utf-8"><style>*{box-sizing:border-box}body{margin:0;background:#f9f9f4;color:#233c37;font:14px/1.6 system-ui}header{display:flex;justify-content:space-between;align-items:center;padding:20px 28px;border-bottom:1px solid #e1e3d7;background:#fffdf7}button{font:inherit;border:1px solid #d8dfce;background:#fffdf7;color:#315d4c;padding:8px 12px;border-radius:9px;cursor:pointer}.chat{max-width:640px;margin:auto;padding:30px 30px 160px}.intro{text-align:center;margin:70px auto 50px}h1{font-size:29px;letter-spacing:-1px;line-height:1.3}p{color:#71816b}.intro small{color:#a38650;letter-spacing:2px}.message{margin:18px 0;padding:15px 18px;border-radius:13px;white-space:pre-wrap}.user{background:#e7eddc;margin-left:14%}.assistant{background:#fffdf7;border:1px solid #e1e3d7;margin-right:12%}form{position:fixed;bottom:25px;left:8%;right:8%;display:flex;gap:12px;align-items:center;padding:12px;border:1px solid #d3ddc7;background:#fffdf7;border-radius:16px;box-shadow:0 5px 25px #233c3708}textarea{resize:none;flex:1;background:transparent;border:0;outline:0;padding:8px;font:14px system-ui;min-width:0}#send{background:#315d4c;color:white}#thinking{color:#8c987d;font-size:12px}${fonts}
body{font-family:Body,sans-serif;background:#fdfcf6;color:#102f2a}
header{padding:14px 22px}header b{font:700 21px Field,Georgia,serif;letter-spacing:-.6px}
h1{font:italic 700 clamp(27px,6.3vw,48px)/1.05 Field,Georgia,serif;color:#145943;letter-spacing:-.05em}
button{font:700 13px Body,sans-serif;border-radius:22px;background:#fffdf4;border-color:#102f2a;color:#102f2a}
.intro small{color:#456459;letter-spacing:2px}.intro{margin:clamp(20px,13vh,115px) auto 48px}
body:has(.message) .intro{display:none}.message{font-size:16px;border-radius:18px 18px 18px 3px}.message.user{background:#d9effd;border-radius:18px 18px 3px 18px}.assistant{background:#edf4e7}
form{border:1.5px solid #102f2a;box-shadow:0 3px #102f2a;border-radius:18px;left:5%;right:5%}#send{background:#102f2a}textarea{font:16px Body,sans-serif}
@media(max-height:430px){header{padding:6px 14px}.intro{margin:9px auto}.chat{padding:6px 14px 95px}.intro p,.intro small{display:none}h1{margin:8px 0}.message{margin:8px 0;padding:7px 10px;font-size:14px}form{bottom:10px;padding:4px 10px}textarea{font-size:14px;padding:4px}}
</style><header><b>Practice chat</b><button id="new" aria-label="New chat">＋ New chat</button></header><div class="chat"><div class="intro"><small>SAMPLE CONVERSATION</small><h1>Can it ask the<br>right question?</h1><p>Evowl will play the traveler.</p></div><div id="messages" role="log"></div><div id="thinking" hidden>Thinking…</div></div><form><textarea id="editor" aria-label="Message" placeholder="Message your assistant" rows="2"></textarea><button id="send" aria-label="Send message">↑</button></form><script>globalThis.chrome={runtime:{id:'preview',onMessage:{addListener(){}},sendMessage:async()=>({})}};if(!crypto.randomUUID)crypto.randomUUID=()=>String(Math.random());const log=document.querySelector('#messages');function message(role,text){const el=document.createElement('div');el.className='message '+role;el.dataset.messageAuthorRole=role;el.textContent=text;log.append(el);el.scrollIntoView({block:'nearest'});}document.querySelector('#editor').onkeydown=e=>{if(e.key==='Enter'&&!e.shiftKey){e.preventDefault();document.querySelector('form').requestSubmit();}};document.querySelector('form').onsubmit=e=>{e.preventDefault();const el=document.querySelector('#editor');message('user',el.value);el.value='';document.querySelector('#thinking').hidden=false;};document.querySelector('#new').onclick=()=>{log.replaceChildren();document.querySelector('#editor').value='';document.querySelector('#thinking').hidden=true;};window.sampleReply=text=>{document.querySelector('#thinking').hidden=true;message('assistant',text);};<\/script><script>${driver.replaceAll("</script", "<\\/script")}<\/script></html>`;
const b = await build({
  entryPoints: ["scripts/experience-preview.js"],
  bundle: true,
  write: false,
  format: "iife",
  platform: "browser",
  minify: true,
});
const attr = (s) => s.replaceAll("&", "&amp;").replaceAll('"', "&quot;");
const html = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Evowl · Watch a test</title>
<style>${fonts}${theme}</style>
<header><div><h1>Evowl <em>in action.</em></h1><p>Three scripted tests · No API key needed</p></div>
<div class="actions"><select data-language aria-label="Language"><option value="en">English</option><option value="zh-CN">简体中文</option><option value="ja">日本語</option></select>${web ? '<a href="index.html">Evowl home</a>' : ""}<button id="reset-preview">Empty nest</button></div></header>
<div class="stage-nav"><span>Jump to a moment</span><button data-scene="scan">Scout</button><button data-scene="approach">Fly to editor</button><button data-scene="compose">Draft</button><button data-scene="send">Send</button><button data-scene="recovery">Recover</button><button data-scene="watch">Watch</button><button data-scene="judge">Review</button><button data-scene="pass">Pass</button><button data-scene="fail">Fail</button><button data-scene="inconclusive">Inconclusive</button></div><div class="window"><div class="chrome"><span>Practice chat</span><span>Evowl side panel</span></div><div class="panes"><iframe id="chat" title="Practice chat" srcdoc="${attr(chat)}"></iframe><iframe id="panel" title="Evowl side panel" srcdoc="${attr(panel)}"></iframe></div></div>${web ? '<footer style="text-align:center;padding:0 15px 24px"><a href="index.html#write">Write your own test</a> · <a href="index.html#install">Get Evowl</a></footer>' : ""}<script>${b.outputFiles[0].text.replaceAll("</script", "<\\/script")}</script></html>`;
writeFileSync(
  web ? "Evowl-Web-Preview.html" : "Evowl-Mission-Preview.html",
  html,
);
console.log(
  `Created Evowl-${web ? "Web" : "Mission"}-Preview.html using the real panel, progress mapper and owl driver.`,
);
