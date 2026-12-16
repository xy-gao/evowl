import {readFileSync} from 'node:fs';
import {JSDOM,VirtualConsole} from 'jsdom';
export const extRoot=new URL('../extension/',import.meta.url);
export const read=p=>readFileSync(new URL(p,extRoot),'utf8');
export function mount(html,url='https://chat.example.test/'){
 const listeners=[];const dom=new JSDOM(html,{url,runScripts:'outside-only',pretendToBeVisual:true,virtualConsole:new VirtualConsole()});
 dom.window.structuredClone=globalThis.structuredClone;
 dom.window.CSS={escape:s=>s.replace(/[^a-zA-Z0-9_-]/g,c=>'\\'+c)};
 dom.window.chrome={runtime:{id:'test-extension',onMessage:{addListener:f=>listeners.push(f)},sendMessage:async()=>({})}};
 dom.window.HTMLElement.prototype.getClientRects=function(){return this.hidden||this.closest('[hidden]')||this.style.display==='none'?[]:[{x:0,y:500,width:200,height:50}];};
 dom.window.HTMLElement.prototype.scrollIntoView=function(){};
 dom.window.eval(read('driver.js'));
 const command=m=>dom.window.__chatprobeDriverV3.command(m);
 return {dom,listeners,command,close:()=>{dom.window.__chatprobeDriverV3.disconnect();dom.window.close();}};
}
export async function demo(layout='cards',url='chrome-extension://test-extension/demo/index.html?channel=test-channel'){
 const page=mount(read('demo/index.html'),url);page.dom.window.eval(read('demo/demo.js'));
 if(layout!=='cards'){page.dom.window.document.querySelector('#layout').value=layout;page.dom.window.document.querySelector('#layout').dispatchEvent(new page.dom.window.Event('change'));}
 await page.command({op:'configure',profile:{mode:'auto',frameId:0}});return page;
}
export const pause=ms=>new Promise(r=>setTimeout(r,ms));
