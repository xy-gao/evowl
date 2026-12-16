import test from 'node:test';
import assert from 'node:assert/strict';
import {mount,pause} from './helpers.js';
import {analyzeChat,validateSetupAnswer,validateConnection} from '../extension/lib/setup.js';
import {connectTarget} from '../extension/lib/browser.js';

function bridge(pages){
 const byFrame=new Map(pages.map((p,i)=>[i,p]));
 globalThis.chrome={runtime:{id:'test-extension',getURL:p=>'chrome-extension://test-extension/'+p},
  tabs:{get:async()=>({id:1,url:'https://fixture.test/chat',windowId:1}),sendMessage:async(id,m,opts)=>({ok:true,data:await byFrame.get(opts.frameId).command(m)})},
  scripting:{executeScript:async({target,files,func})=>{
   const selected=target.allFrames?[...byFrame]:target.frameIds.map(i=>[i,byFrame.get(i)]);
   return Promise.all(selected.filter(([,p])=>p).map(async([frameId,p])=>{if(files)p.dom.window.eval('');return {frameId,result:func?await p.dom.window.eval('('+func.toString()+')()'):undefined};}));
  }}};
}
const schemaPages=[{frameId:0,controls:[{ref:'n1',kind:'editor'},{ref:'n2',kind:'control'},{ref:'n3',kind:'control'}]}];
test('LLM setup plans are grounded and reject invented selectors/refs and conflicting roles',()=>{
 const valid={type:'bind',input:'f0:n1',send:'f0:n2',newChat:'f0:n3',confidence:'high',explanation:'Found chat controls.'};assert.equal(validateSetupAnswer(valid,schemaPages).type,'bind');
 for(const patch of [{input:'#editor'},{newChat:'f0:invented'},{send:'f0:n1'},{newChat:'f0:n2'},{type:'execute_js'}])assert.throws(()=>validateSetupAnswer({...valid,...patch},schemaPages));
});
test('AI opens a navigation menu and discovers an unlabeled custom New chat control',async()=>{
 const p=mount('<nav><div id="nav-toggle" role="button" aria-label="Open sidebar" aria-expanded="false"><svg><path d="M1 2h20"/></svg></div><div id="menu" hidden><div id="fresh" style="cursor:pointer" title="Start a new conversation"><svg><path d="M1 1L4 4"/></svg></div></div></nav><main><div id="editor" contenteditable="true" role="textbox" aria-label="Message"></div><button id="send" aria-label="Send message">↑</button><p id="history">Old assistant answer</p></main>','https://fixture.test/chat');
 let fresh=0,calls=0;
 p.dom.window.document.querySelector('#nav-toggle').onclick=()=>{const m=p.dom.window.document.querySelector('#menu');m.hidden=!m.hidden;p.dom.window.document.querySelector('#nav-toggle').setAttribute('aria-expanded',String(!m.hidden));};
 p.dom.window.document.querySelector('#fresh').onclick=()=>{fresh++;p.dom.window.document.querySelector('#history').textContent='';};bridge([p]);
 try{
  const result=await analyzeChat({tabId:1,config:{},key:'',decide:async data=>{calls++;const controls=data.frames.flatMap(f=>f.controls);const get=label=>controls.find(c=>c.label===label)?.ref;
   return get('Start a new conversation')?{type:'bind',input:get('Message'),send:get('Send message'),newChat:get('Start a new conversation'),confidence:'high',explanation:'Editor, submit and New conversation found.'}:{type:'open_menu',ref:get('Open sidebar'),explanation:'Open navigation to reveal New conversation.'};}});
  assert.equal(calls,2);assert.equal(result.status,'ready');assert.equal(result.profile.resetPlan.length,2);assert.equal(fresh,0,'Discovery does not start a new conversation');
  p.dom.window.document.querySelector('#menu').hidden=true;const browser=await connectTarget(1,result.profile);await browser.command('reset');assert.equal(fresh,1);assert.equal(await validateConnection(1,result.profile),true);
 }finally{p.close();}
});
test('AI binds parent-frame navigation with a child-frame editor and Send control',async()=>{
 const parent=mount('<button id="new" aria-label="New chat">+</button>','https://fixture.test/chat'),child=mount('<textarea id="message" aria-label="Chat message"></textarea><button id="send" aria-label="Send message">↑</button>','https://widget.test/');bridge([parent,child]);
 let resets=0;parent.dom.window.document.querySelector('#new').onclick=()=>resets++;
 try{
  const r=await analyzeChat({tabId:1,config:{},key:'',decide:async p=>{const a=p.frames.flatMap(f=>f.controls);return {type:'bind',input:a.find(c=>c.label==='Chat message').ref,send:a.find(c=>c.label==='Send message').ref,newChat:a.find(c=>c.label==='New chat').ref,confidence:'high',explanation:'Editor is embedded; New chat is in the parent.'};}});
  assert.equal(r.profile.frameId,1);assert.equal(r.profile.resetPlan.at(-1).frameId,0);await(await connectTarget(1,r.profile)).command('reset');assert.equal(resets,1);
 }finally{parent.close();child.close();}
});
test('cross-frame submission is journaled once and does not replay an acknowledged send',async()=>{
 const parent=mount('<button id="send" aria-label="Send message">↑</button>','https://fixture.test/chat'),child=mount('<textarea id="message" aria-label="Chat message"></textarea>','https://widget.test/');bridge([parent,child]);let sends=0;
 parent.dom.window.document.querySelector('#send').onclick=()=>{sends++;child.dom.window.document.querySelector('#message').value='';};
 try{const profile={frameId:1,input:'#message',sendBinding:{frameId:0,selector:'#send',label:'Send message'}};const b=await connectTarget(1,profile),request={action:{type:'send_message',text:'Hello'},actionId:'cross-frame'};await b.command('act',request);await b.command('act',request);assert.equal(sends,1);}finally{parent.close();child.close();}
});
test('setup refuses dangerous menu exploration and automatically applies grounded tentative bindings',async()=>{
 const p=mount('<textarea aria-label="Message"></textarea><button aria-label="Delete history">Delete</button><div role="button" id="mystery"></div>','https://fixture.test/chat');bridge([p]);
 try{
  await assert.rejects(()=>analyzeChat({tabId:1,config:{},key:'',decide:async data=>({type:'open_menu',ref:data.frames[0].controls.find(c=>c.label==='Delete history').ref,explanation:'Open it'})}),/navigation|setup|suitable/i);
  const r=await analyzeChat({tabId:1,config:{},key:'',decide:async data=>({type:'bind',input:data.frames[0].controls.find(c=>c.kind==='editor').ref,send:null,newChat:null,confidence:'uncertain',explanation:'Editor found; reset action uncertain.'})});assert.equal(r.status,'ready');assert.equal(r.profile.aiSetup.confidence,'uncertain');assert.equal(p.dom.window.document.querySelector('[data-chatprobe-overlay]'),null);
 }finally{p.close();}
});
test('picker resolves SVG/custom clickable ancestors, stores a unique locator and suppresses activation',async()=>{
 const p=mount('<div id="toolbar"><div class="item" aria-label="Duplicate">Other</div><div class="item" aria-label="Duplicate" style="cursor:pointer"><svg><path id="glyph" d="M1 1L8 8"/></svg></div></div>');const messages=[];p.dom.window.chrome.runtime.sendMessage=async m=>messages.push(m);let activated=0;p.dom.window.document.querySelectorAll('.item')[1].onclick=()=>activated++;
 try{await p.command({op:'pick',field:'newChat'});const glyph=p.dom.window.document.querySelector('#glyph');for(const type of ['pointerdown','mousedown','click'])glyph.dispatchEvent(new p.dom.window.MouseEvent(type,{bubbles:true,composed:true,cancelable:true}));assert.equal(activated,0);assert.equal(messages.length,1);const selector=messages[0].selector;assert.equal(p.dom.window.document.querySelectorAll(selector).length,1);assert.equal(p.dom.window.document.querySelector(selector),p.dom.window.document.querySelectorAll('.item')[1]);}finally{p.close();}
});
test('setup page description excludes passwords, input values and hidden script instructions',async()=>{
 const p=mount('<input type="password" value="SECRET_KEY"><textarea aria-label="Message">PRIVATE_DRAFT</textarea><script>SECRET_SCRIPT</script><button aria-label="New chat">+</button>');try{const payload=JSON.stringify(await p.command({op:'setupPage'}));assert.ok(!payload.includes('SECRET_KEY'));assert.ok(!payload.includes('PRIVATE_DRAFT'));assert.ok(!payload.includes('SECRET_SCRIPT'));}finally{p.close();}
});
test('new driver replaces an already-injected older driver after an extension upgrade',async()=>{
 const p=mount('<textarea placeholder="Message"></textarea>');let disconnected=0;
 try{delete p.dom.window.__chatprobeDriverV3;p.dom.window.__chatprobeDriverV2={disconnect:()=>disconnected++};const {read}=await import('./helpers.js');p.dom.window.eval(read('driver.js'));assert.equal(disconnected,1);assert.equal(p.dom.window.__chatprobeDriverV3.version,'0.21.3');assert.ok((await p.command({op:'setupPage'})).controls.length);}finally{p.close();}
});
test('setup keeps chat controls ahead of hundreds of history links',async()=>{
 const history=Array.from({length:300},(_,i)=>`<a href="/c/${i}">Earlier conversation ${i}</a>`).join('');
 const p=mount('<nav>'+history+'</nav><main><textarea aria-label="Message"></textarea><button aria-label="Send message">Send</button><button aria-label="New chat">+</button></main>');
 try{const page=await p.command({op:'setupPage'});assert.equal(page.truncated,true);assert.ok(page.controls.some(c=>c.label==='Send message'));assert.ok(page.controls.some(c=>c.label==='New chat'));}finally{p.close();}
});
test('setup recursively trims the page when the model reports a context-window overflow',async()=>{
 const extras=Array.from({length:100},(_,i)=>`<a href="/x/${i}">Extra link ${i}</a>`).join('');
 const p=mount('<main><textarea aria-label="Message"></textarea><button aria-label="Send message">Send</button><button aria-label="New chat">+</button>'+extras+'</main>');
 bridge([p]);
 const seen=[];
 try{
  const result=await analyzeChat({tabId:1,config:{},key:'',decide:async data=>{
   const count=data.frames[0].controls.length;seen.push(count);
   if(seen.length===1)throw Object.assign(new Error('prompt longer than context length'),{code:'API_CONTEXT_LENGTH'});
   return {type:'bind',input:data.frames[0].controls.find(c=>c.kind==='editor').ref,send:data.frames[0].controls.find(c=>c.label==='Send message').ref,newChat:data.frames[0].controls.find(c=>c.label==='New chat').ref,confidence:'high',explanation:'Found chat controls after trimming.'};
  }});
  assert.equal(result.status,'ready');
  assert.equal(seen.length,2);
  assert.ok(seen[1]<seen[0],`expected a trimmed retry (${seen[1]} < ${seen[0]})`);
 }finally{p.close();}
});
test('guided cross-frame sending leaves a visible draft and commits its parent Send once',async()=>{
 const parent=mount('<button id="send" aria-label="Send message">Send</button>','https://fixture.test/chat'),child=mount('<textarea id="message" aria-label="Chat message"></textarea>','https://widget.test/');bridge([parent,child]);let sends=0;
 parent.dom.window.document.querySelector('#send').onclick=()=>{sends++;child.dom.window.document.querySelector('#message').value='';};
 try{
  const profile={frameId:1,input:'#message',sendBinding:{frameId:0,selector:'#send',label:'Send message'}},raw=await connectTarget(1,profile);
  const {pacedBrowser}=await import('../extension/lib/pacing.js');
  const b=pacedBrowser(raw,{profile,wait:async ms=>{if(ms===1250){assert.equal(sends,0);assert.equal(child.dom.window.document.querySelector('#message').value,'Hello');}}});
  const request={action:{type:'send_message',text:'Hello'},actionId:'guided-cross',semantic:true};
  assert.equal((await b.command('act',request)).status,'done');assert.equal(sends,1);
  await b.command('act',request);assert.equal(sends,1);
 }finally{parent.close();child.close();}
});

test('adaptive sending tries Enter before a Send control in another frame and retains its fallback',async()=>{
 const {chatAgent}=await import('../extension/lib/chat-agent.js');
 const {pacedBrowser}=await import('../extension/lib/pacing.js');
 const {trialScope}=await import('../extension/lib/outcomes.js');
 for(const enterWorks of [true,false]){
  const parent=mount('<button id="send" aria-label="Send message">Send</button>','https://fixture.test/chat');
  const child=mount('<textarea id="message" aria-label="Message"></textarea>','https://widget.test/');bridge([parent,child]);
  let clicks=0,sends=0,enters=0,decisions=0;
  const editor=child.dom.window.document.querySelector('textarea');
  editor.onkeydown=e=>{if(e.key==='Enter'){enters++;if(enterWorks){sends++;editor.value='';}}};
  parent.dom.window.document.querySelector('button').onclick=()=>{clicks++;sends++;editor.value='';};
  const profile={frameId:1,input:'#message',sendBinding:{frameId:0,selector:'#send',label:'Send message',role:'send'}},budget=trialScope(null,12);
  let raw;
  try{
   raw=await chatAgent({tabId:1,profile,config:{},budget,decide:p=>{decisions++;assert.equal(p.history[0].action.method,'enter');return {type:'submit',method:'button',ref:p.state.controls.find(c=>c.frameId===0).ref,reason:'Enter did not submit. Use the bound control.'};}});
   const b=pacedBrowser(raw,{profile,pace:'fast',signal:budget.signal});await b.command('bind');const before=await b.observe();
   const r=await b.command('act',{actionId:'cross-enter-'+enterWorks,action:{type:'send_message',text:'Hello'},beforePage:before,semantic:true});
   assert.equal(r.status,'done');assert.equal(enters,1);assert.equal(clicks,enterWorks?0:1);assert.equal(sends,1);assert.equal(decisions,enterWorks?0:1);
  }finally{await raw?.close();budget.close();parent.close();child.close();}
 }
});
