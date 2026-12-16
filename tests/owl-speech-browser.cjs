const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url');
const { resolve } = require('node:path');
(async () => {
  const browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH || chromium.executablePath(),headless:true,args:['--no-sandbox']});
  try {
    const page = await browser.newPage({viewport:{width:1360,height:1050}}), errors=[];
    page.on('pageerror', e => errors.push(e.message));
    await page.goto(pathToFileURL(resolve('Evowl-Mission-Preview.html')).href);
    await page.waitForFunction(() => window.previewReady);
    const chat = page.frames()[1];
    await chat.evaluate(() => {
      window.speechFrames = [];
      const fill = CanvasRenderingContext2D.prototype.fillText;
      CanvasRenderingContext2D.prototype.fillText = function(text,x,y,...args) {
        if (text === 'I am reading your reply.') window.speechFrames.push({x,y,at:Date.now()});
        return fill.call(this,text,x,y,...args);
      };
      window.speechUntil = Date.now() + 2400;
      window.__chatprobeDriverV3.command({op:'owl',state:'watch',session:'speech-test',speech:{text:'I am reading your reply.',until:window.speechUntil}});
    });
    await chat.waitForFunction(() => window.speechFrames.length > 5);
    const before = await chat.evaluate(() => window.speechFrames.at(-1));
    await chat.evaluate(() => window.__chatprobeDriverV3.command({op:'owl',state:'compose',session:'speech-test',targets:{input:'#editor'},speech:{text:'I am reading your reply.',until:window.speechUntil}}));
    await page.waitForTimeout(700);
    const after = await chat.evaluate(() => window.speechFrames.at(-1));
    assert.ok(Math.abs(after.y-before.y)>60,'Bubble follows the owl to its next position');
    assert.ok(after.x>=8 && after.x<850,'Bubble remains inside the page');
    await page.waitForTimeout(2000);
    const expired = await chat.evaluate(() => ({last:window.speechFrames.at(-1).at,until:window.speechUntil,count:window.speechFrames.length}));
    assert.ok(expired.last < expired.until + 50,'Bubble expires at its original deadline');
    await page.waitForTimeout(200);
    assert.equal(await chat.evaluate(() => window.speechFrames.length),expired.count,'Expired speech does not reappear after a phase update');
    assert.deepEqual(errors,[]);
    console.log('PASS Chromium: speech follows the page owl, stays in view and expires across phase changes.');
  } finally { await browser.close(); }
})().catch(e => {console.error(e);process.exit(1);});
