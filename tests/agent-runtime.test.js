import test from 'node:test';
import assert from 'node:assert/strict';
import {completion} from '../extension/lib/llm.js';
import {ENGINE} from '../extension/vendor/agent-sdk.js';
const config={endpoint:'https://fixture.test/custom-route',apiTimeout:10,temperature:null};
test('all AI decisions use the bundled SDK; exact custom endpoints and text JSON remain compatible',async()=>{
 const previous=fetch,calls=[];globalThis.fetch=async(url,init)=>{calls.push({url,body:JSON.parse(init.body),init});return new Response(JSON.stringify({choices:[{message:{content:'{"connected":true}'},finish_reason:'stop'}]}),{headers:{'content-type':'application/json'}});};
 try{assert.equal(ENGINE.version,'7.1.1');assert.equal((await completion(config,'key','model','Return JSON.',{})).connected,true);assert.equal(calls[0].url,config.endpoint);assert.equal(calls[0].body.messages.length,2);assert.equal(calls[0].body.response_format,undefined);assert.equal(calls[0].init.credentials,'omit');assert.equal(calls[0].init.redirect,'error');assert.ok(!JSON.stringify(calls[0].body).includes('key'));}finally{globalThis.fetch=previous;}
});
test('native structured outputs validate schemas; HTTP 429 is never automatically retried or leaked',async()=>{
 const previous=fetch;let calls=0;globalThis.fetch=async()=>{calls++;return new Response('PRIVATE_PROVIDER_RESPONSE',{status:429});};
 try{await assert.rejects(()=>completion(config,'key','model','JSON',{}),e=>{assert.equal(e.code,'API_ERROR');assert.ok(!e.message.includes('PRIVATE_PROVIDER'));return true;});assert.equal(calls,1);
 globalThis.fetch=async(url,init)=>{assert.equal(JSON.parse(init.body).response_format.type,'json_object');return new Response(JSON.stringify({choices:[{message:{content:'{"connected":true}'}}]}),{headers:{'content-type':'application/json'}});};
 assert.equal((await completion({...config,nativeJSON:true},'key','model','JSON',{})).connected,true);
 }finally{globalThis.fetch=previous;}
});
test('role schemas reject invalid actions and abort signals prevent requests',async()=>{
 const previous=fetch;let calls=0;globalThis.fetch=async()=>{calls++;return new Response(JSON.stringify({choices:[{message:{content:'{"type":"send_message"}'}}]}),{headers:{'content-type':'application/json'}});};
 try{await assert.rejects(()=>completion(config,'key','model','You are the simulated USER',{},undefined,{role:'simulator'}),{code:'MODEL_FORMAT'});const controller=new AbortController();controller.abort('pause');await assert.rejects(()=>completion(config,'key','model','JSON',{},controller.signal),{code:'PAUSED'});assert.equal(calls,3);}finally{globalThis.fetch=previous;}
});

test('structured decisions run without dynamic Function compilation under extension CSP',async()=>{
 const oldFetch=fetch,oldFunction=globalThis.Function;let compilations=0;
 globalThis.Function=function(){compilations++;throw new Error('Blocked by CSP');};
 globalThis.fetch=async()=>new Response(JSON.stringify({choices:[{message:{content:'{"connected":true}'}}]}),{headers:{'content-type':'application/json'}});
 try{assert.equal((await completion(config,'key','model','JSON',{})).connected,true);assert.equal(compilations,0);}finally{globalThis.Function=oldFunction;globalThis.fetch=oldFetch;}
});
test('reasoning-model prose and code fences around the JSON answer are tolerated',async()=>{
 const previous=fetch;
 globalThis.fetch=async()=>new Response(JSON.stringify({choices:[{message:{content:'Let me think…\n```json\n{"connected":true}\n```\ndone'}}]}),{headers:{'content-type':'application/json'}});
 try{assert.equal((await completion(config,'key','model','JSON',{})).connected,true);}finally{globalThis.fetch=previous;}
});
test('a malformed answer is self-healed by feeding the rejected output back',async()=>{
 const previous=fetch;let calls=0;
 globalThis.fetch=async()=>{
  calls++;
  // First attempt is malformed; the repair pass returns a valid object.
  return new Response(JSON.stringify({choices:[{message:{content:calls===1?'not json at all':'{"connected":true}'}}]}),{headers:{'content-type':'application/json'}});
 };
 try{
  assert.equal((await completion(config,'key','model','JSON',{})).connected,true);
  assert.equal(calls,2);
 }finally{globalThis.fetch=previous;}
});

test("reasoning examples cannot become actions or enter the repair conversation",async t=>{
 const calls=[];
 t.mock.method(globalThis,"fetch",async(_,init)=>{
   calls.push(JSON.parse(init.body));
   const content='<think>{"type":"send_message","text":"wrong example"}</think> '+(calls.length===1?'invalid':'{"type":"finish","reason":"done"}');
   return new Response(JSON.stringify({choices:[{message:{content}}]}),{headers:{"content-type":"application/json"}});
 });
 assert.equal((await completion(config,"key","model","JSON",{},undefined,{role:"simulator"})).type,"finish");
 assert.equal(calls.length,2);
 assert.ok(!JSON.stringify(calls[1]).includes("wrong example"));
});
