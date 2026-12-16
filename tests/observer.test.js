import test from 'node:test';
import assert from 'node:assert/strict';
import {mount,demo,pause} from './helpers.js';

test('auto-detects a ChatGPT-style rich editor and a DeepSeek-style textarea without selectors',async()=>{
 for(const layout of ['chatgpt','deepseek','cards']){const p=await demo(layout);try{const r=await p.command({op:'probe'});assert.equal(r.confidence,'detected');assert.equal(r.inputReady,true);assert.equal(r.hasNewChat,true);assert.ok(r.profile.input);assert.ok(r.profile.send);}finally{p.close();}}
});
test('search fields are rejected and equally plausible editors ask for teaching',async()=>{
 const p=mount('<nav><input aria-label="Search"></nav><main><textarea placeholder="Message assistant A"></textarea><textarea placeholder="Message assistant B"></textarea></main>');
 try{assert.equal((await p.command({op:'probe'})).confidence,'ambiguous');const r=await p.command({op:'configure',profile:{input:'textarea:nth-of-type(2)'}});assert.equal(r.confidence,'taught');}finally{p.close();}
});
test('observer captures updates to existing tables and cards without an assistant selector',async()=>{
 const p=mount('<nav><span id="clock" data-clock>10:01</span></nav><main><textarea placeholder="Message"></textarea><button aria-label="Send">↑</button><h2>Product comparison</h2><table><tr><th>Model</th><th>Price</th></tr><tr><td>A</td><td id="price">¥100</td></tr></table></main>');
 try{await p.command({op:'configure',profile:{mode:'auto'}});await p.command({op:'begin',action:{text:'Compare products'}});p.dom.window.document.querySelector('#price').textContent='¥80';p.dom.window.document.querySelector('#clock').textContent='10:02';const r=await p.command({op:'snapshot'});assert.equal(r.responseChanged,true);assert.ok(r.workspace.includes('¥80'));assert.ok(r.workspace.includes('Model'));assert.ok(!r.workspace.includes('10:02'));assert.ok(r.changes.some(c=>c.kind==='updated'&&c.previous.includes('¥100')));}finally{p.close();}
});
test('known user echoes are excluded and assistant evidence remains',async()=>{
 const p=mount('<textarea placeholder="Message"></textarea><div id="log"></div>');try{await p.command({op:'configure'});await p.command({op:'begin',action:{text:'Hello'}});p.dom.window.document.querySelector('#log').innerHTML='<div data-role="user"><p>Hello</p></div>';let r=await p.command({op:'snapshot'});assert.equal(r.responseChanged,false);p.dom.window.document.querySelector('#log').innerHTML+='<div data-role="assistant"><p>Welcome!</p></div>';r=await p.command({op:'snapshot'});assert.equal(r.responseChanged,true);assert.ok(r.workspace.includes('Welcome!'));assert.ok(!r.workspace.includes('[user] Hello'));}finally{p.close();}
});
test('ephemeral visible notices are retained after removal',async()=>{
 const p=mount('<textarea placeholder="Message"></textarea><div id="out"></div>');try{await p.command({op:'configure'});await p.command({op:'begin'});p.dom.window.document.querySelector('#out').innerHTML='<p role="alert">Task rejected: missing information</p>';await pause(190);p.dom.window.document.querySelector('#out').replaceChildren();await pause(190);const r=await p.command({op:'snapshot'});assert.ok(r.changes.some(c=>c.text.includes('Task rejected')&&c.kind==='removed'));}finally{p.close();}
});
test('supports open shadow-root editors with saved locators',async()=>{
 const p=mount('<div id="host"></div>');try{const host=p.dom.window.document.querySelector('#host');host.attachShadow({mode:'open'}).innerHTML='<textarea id="editor" placeholder="Message"></textarea><button aria-label="Send message">Send</button>';const r=await p.command({op:'probe'});assert.equal(r.confidence,'detected');assert.ok(r.profile.input.includes(' >>> '));const learned=await p.command({op:'configure',profile:{input:r.profile.input}});assert.equal(learned.confidence,'taught');}finally{p.close();}
});
test('action receipts prevent duplicate sends and stale controls are rejected',async()=>{
 const p=await demo();try{
 const action={type:'send_message',text:'My name is Maya.'};await p.command({op:'act',action,actionId:'same-action'});await pause(350);await p.command({op:'act',action,actionId:'same-action'});assert.equal(p.dom.window.document.querySelectorAll('[data-role="user"]').length,1);
 const out=p.dom.window.document.querySelector('#workspace');out.innerHTML='<button id="choice">Option A</button>';const r=await p.command({op:'snapshot'});const c=r.controls.find(c=>c.label==='Option A');out.querySelector('button').textContent='Option B';await assert.rejects(()=>p.command({op:'act',action:{type:'click',ref:c.ref},actionId:'stale'}),/UI actions are disabled/);
 }finally{p.close();}
});
test('rich editor sends through an enabled button and refuses to overwrite drafts',async()=>{
 const p=await demo('chatgpt');try{await p.command({op:'act',action:{type:'send_message',text:'Reply with exactly: TEST_OK'},actionId:'rich'});await pause(400);const r=await p.command({op:'snapshot'});assert.ok(r.assistant.includes('TEST_OK'));p.dom.window.document.querySelector('#prompt-textarea').textContent='My draft';await assert.rejects(()=>p.command({op:'act',action:{type:'send_message',text:'overwrite'},actionId:'draft'}),/draft/);}finally{p.close();}
});
test('password values and hidden page text do not enter observation',async()=>{
 const p=mount('<textarea placeholder="Message"></textarea><input type="password" value="SECRET_PASSWORD"><div hidden>HIDDEN_SECRET</div><p>Visible answer</p>');try{await p.command({op:'configure'});const text=JSON.stringify(await p.command({op:'snapshot'}));assert.ok(!text.includes('SECRET_PASSWORD'));assert.ok(!text.includes('HIDDEN_SECRET'));assert.ok(text.includes('Visible answer'));}finally{p.close();}
});
test('bounded extraction retains the latest content on long chat pages',async()=>{
 const old=Array.from({length:220},(_,i)=>`<p>Old message ${i}</p>`).join('');const p=mount('<textarea placeholder="Message"></textarea><main id="log">'+old+'</main>');
 try{await p.command({op:'configure'});await p.command({op:'begin',action:{text:'new question'}});p.dom.window.document.querySelector('#log').insertAdjacentHTML('beforeend','<p>THE_LATEST_ANSWER</p>');const r=await p.command({op:'snapshot'});assert.equal(r.truncated,true);assert.ok(r.workspace.includes('THE_LATEST_ANSWER'));assert.equal(r.responseChanged,true);}finally{p.close();}
});
test('a new trial clears cached removed text after an AI-bound New chat action',async()=>{
 const p=mount('<button id="new" aria-label="New chat">New chat</button><main><textarea aria-label="Message"></textarea><div id="log"></div></main>');
 try{
  const doc=p.dom.window.document;doc.querySelector('#new').onclick=()=>doc.querySelector('#log').replaceChildren();
  await p.command({op:'startTrial',trialId:'first-trial'});await p.command({op:'begin',action:{text:'A'}});
  doc.querySelector('#log').innerHTML='<p>CASE_ONE_RESPONSE_A</p>';await p.command({op:'snapshot'});
  await p.command({op:'clickSaved',binding:{selector:'#new',label:'New chat'}});
  const stale=await p.command({op:'snapshot'});assert.ok(JSON.stringify(stale).includes('CASE_ONE_RESPONSE_A'),'Reproduces stale removed content before boundary');
  const clean=await p.command({op:'startTrial',trialId:'second-trial'});assert.equal(clean.trialId,'second-trial');assert.ok(!JSON.stringify(clean).includes('CASE_ONE_RESPONSE_A'));assert.equal(clean.changes.length,0);assert.equal(clean.responseChanged,false);
  await pause(200);assert.ok(!JSON.stringify(await p.command({op:'snapshot'})).includes('CASE_ONE_RESPONSE_A'),'Pending observer records must not repopulate old evidence');
 }finally{p.close();}
});
test('trial boundaries clear previous values in reused UI nodes while keeping action receipts',async()=>{
 const p=await demo();try{
  const doc=p.dom.window.document;await p.command({op:'startTrial',trialId:'one'});
  await p.command({op:'act',action:{type:'send_message',text:'Reply with exactly: TEST_OK'},actionId:'preserved-receipt'});await pause(350);
  const workspace=doc.querySelector('#workspace');workspace.innerHTML='<p id="shared">OLD_TRIAL_VALUE</p>';await p.command({op:'snapshot'});
  workspace.querySelector('#shared').textContent='Ready for a new question';
  const clean=await p.command({op:'startTrial',trialId:'two'});assert.ok(!JSON.stringify(clean.changes).includes('OLD_TRIAL_VALUE'));assert.equal(clean.changes.length,0);
  assert.equal((await p.command({op:'receipt',actionId:'preserved-receipt'})).status,'done');
  await p.command({op:'begin',action:{text:'B'}});workspace.querySelector('#shared').textContent='NEW_TRIAL_VALUE';
  const next=await p.command({op:'snapshot'});assert.ok(next.changes.some(c=>c.previous==='Ready for a new question'&&c.text==='NEW_TRIAL_VALUE'));
  const same=await p.command({op:'startTrial',trialId:'two'});assert.ok(same.changes.some(c=>c.text==='NEW_TRIAL_VALUE'),'Same-trial initialization is idempotent');
 }finally{p.close();}
});
