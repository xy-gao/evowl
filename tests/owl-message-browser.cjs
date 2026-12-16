// Check the real panel's transient speech without running model evaluations.
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const {pathToFileURL}=require('node:url');
const {resolve}=require('node:path');
(async()=>{
 const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||chromium.executablePath(),headless:true,args:['--no-sandbox']});
 try{
  for(const width of [320,375,450]){
   const page=await browser.newPage({viewport:{width:1360,height:1050}}),errors=[];
   page.on('pageerror',e=>errors.push(e.message));
   await page.clock.install();
   await page.goto(pathToFileURL(resolve('Evowl-Mission-Preview.html')).href);
   await page.waitForFunction(()=>window.previewReady);
   const panel=page.frames()[2];
   await page.clock.pauseAt(await page.evaluate(()=>new Date(Date.now()+1000).toISOString()));
   await page.evaluate(width=>{document.querySelector('.panes').style.gridTemplateColumns=`minmax(0,1fr) ${width}px`;},width);
   const geometry=()=>panel.evaluate(()=>{
    const rect=s=>{const r=document.querySelector(s).getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height,right:r.right,bottom:r.bottom};};
    return {nest:rect('#owl-nest'),connection:rect('#connection'),tabs:rect('.tabs')};
   });
   const before=await geometry();
   await panel.locator('.menu > summary').first().click();
   await panel.locator('#more-examples').click();
   assert.equal(await panel.locator('#owl-message').isVisible(),true);
   assert.deepEqual(await geometry(),before,'Speech does not move content or increase nest height');
   const speech=await panel.evaluate(()=>{
    const b=document.querySelector('#owl-message').getBoundingClientRect(),owl=document.querySelector('.owl-habitat').getBoundingClientRect(),p=document.querySelector('#owl-message-text'),a=document.querySelector('.owl-copy');
    return {x:b.x,right:b.right,y:b.y,bottom:b.bottom,owlRight:owl.right,copyVisibility:getComputedStyle(a).visibility,scroll:p.scrollHeight,available:p.clientHeight};
   });
   assert.ok(speech.x>=speech.owlRight,'The bubble sits to the right of the owl');
   assert.ok(speech.right<=before.nest.right&&speech.bottom<=before.nest.bottom,'Speech stays within the existing nest');
   assert.equal(speech.copyVisibility,'hidden');assert.ok(speech.available>25,'The message has readable space');
   if(width===375)await panel.locator('#owl-nest').screenshot({path:'/tmp/evowl-inline-speech.png'});
   await page.clock.fastForward(4499);
   assert.equal(await panel.locator('#owl-message').isVisible(),true);
   await page.clock.fastForward(1);
   assert.equal(await panel.locator('#owl-message').isVisible(),false);
   assert.deepEqual(await geometry(),before);
   assert.equal(await panel.locator('.owl-copy').evaluate(e=>getComputedStyle(e).visibility),'visible');
   await panel.locator('.menu > summary').first().click();
   await panel.locator('#delete-selected').click();
   assert.equal(await panel.locator('#owl-message-action').isVisible(),true);
   assert.deepEqual(await geometry(),before,'Undo also fits the existing space');
   await panel.locator('#owl-message-action').click();
   assert.equal(await panel.locator('.case-card').count(),7);
   await panel.locator('#owl-message-close').click();
   assert.equal(await panel.locator('#owl-message').isVisible(),false);
   assert.deepEqual(await geometry(),before);
   const overflow=await panel.evaluate(()=>document.documentElement.scrollWidth>document.documentElement.clientWidth);
   assert.equal(overflow,false);assert.deepEqual(errors,[]);
   await page.close();
  }
  console.log('PASS real Chromium: right-hand speech, unchanged layout at 320/375/450px, timed dismissal, restored status and working Undo.');
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exit(1)});
