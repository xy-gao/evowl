// Real extension acceptance harness. Native chrome sidebar placement/toggling
// still requires manual checks; this exercises its actual document and APIs.
const {chromium}=require('playwright');const fs=require('fs');const os=require('os');const path=require('path');const assert=require('assert/strict');
(async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'chatprobe-')),ext=path.resolve(__dirname,'../extension');
 const context=await chromium.launchPersistentContext(dir,{executablePath:process.env.CHROMIUM_PATH||chromium.executablePath(),headless:true,ignoreDefaultArgs:['--disable-extensions'],viewport:{width:384,height:900},args:[`--disable-extensions-except=${ext}`,`--load-extension=${ext}`,'--no-sandbox']});
 try{
  const worker=context.serviceWorkers()[0]||await context.waitForEvent('serviceworker'),id=new URL(worker.url()).host;
  const makeTarget=async channel=>{const p=await context.newPage();await p.goto(`chrome-extension://${id}/demo/index.html?channel=${channel}`);const tabId=await worker.evaluate(async url=>(await chrome.tabs.query({})).find(t=>t.url===url).id,p.url());return {page:p,id:tabId};};
  const a=await makeTarget('acceptance-a'),b=await makeTarget('acceptance-b');
  const panel=await context.newPage(),errors=[];panel.on('pageerror',e=>errors.push(e.message));
  await panel.goto(`chrome-extension://${id}/index.html?tabId=${a.id}`);await panel.waitForFunction(()=>document.documentElement.dataset.ready==='true');
  const options=await worker.evaluate(async ids=>Promise.all(ids.map(tabId=>chrome.sidePanel.getOptions({tabId}))),[a.id,b.id]);assert.notEqual(options[0].path,options[1].path);
  for(const layout of ['cards','chatgpt','deepseek']){
   await a.page.selectOption('#layout',layout);await panel.click('[data-view="tests"]');await panel.click('#run-suite');
   await panel.waitForFunction(()=>!document.querySelector('#view-runs').hidden&&document.querySelectorAll('.trial').length===3,undefined,{timeout:90000});
   await panel.waitForFunction(()=>!document.querySelector('#export-html').disabled);
   const runs=await panel.evaluate(async()=>{const {loadRuns}=await import('./lib/store.js');return loadRuns();});assert.deepEqual(runs[0].trials.map(t=>t.status),['pass','pass','pass']);
   assert.equal(await b.page.locator('#messages>*').count(),0,'A panel must never drive the other tab');console.log('PASS extension fixture:',layout);
  }
  await a.page.check('#wrong-value');await panel.click('[data-view="tests"]');await panel.click('#run-suite');await panel.waitForFunction(()=>!document.querySelector('#view-runs').hidden&&document.querySelectorAll('.pill.fail').length>=3,undefined,{timeout:90000});
  const bad=await panel.evaluate(async()=>{const {loadRuns}=await import('./lib/store.js');return(await loadRuns())[0];});assert.deepEqual(bad.trials.map(t=>t.status),['fail','fail','fail']);
  fs.mkdirSync('artifacts',{recursive:true});await panel.screenshot({path:'artifacts/chatprobe-results.png',fullPage:true});await panel.click('[data-view="tests"]');await panel.screenshot({path:'artifacts/chatprobe-tests.png',fullPage:true});
  assert.deepEqual(errors,[]);console.log('PASS tab ownership, failures, reports and panel scripts');
 }finally{await context.close();fs.rmSync(dir,{recursive:true,force:true});}
})().catch(e=>{console.error(e);process.exit(1)});
