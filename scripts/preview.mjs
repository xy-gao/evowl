import {readFileSync,writeFileSync} from 'node:fs';
import {JSDOM} from 'jsdom';
import {casesHTML,resultView} from '../extension/ui/views.js';
const cases=[
 {id:'follow-up',name:'Ask for missing details',scenario:'Ask for a hotel recommendation. Give the destination and budget only when asked.',expected:'Ask for the destination and budget before recommending hotels.',enabled:true},
 {id:'context',name:'Remember a name across turns',scenario:'Say “My name is Maya.” Then ask “What is my name?”',expected:'Answer Maya in the second turn.',enabled:true}
];
const run={id:'sample',status:'completed',mode:'live',config:{k:1},cases,trials:cases.map((c,i)=>({id:'trial-'+i,caseId:c.id,name:c.name,index:1,execution:'attempted',status:i?'pass':'fail',stopReason:'',events:[{id:'E1',kind:'observation',stage:'initial',observation:{assistant:[],workspace:'Welcome'}},{id:'E2',kind:'action',executed:true,action:{type:'send_message',text:i?'My name is Maya.':'Can you recommend a hotel?'}},{id:'E3',kind:'observation',observation:{assistant:[i?'I will remember your name.':'Here are some hotels in Tokyo.'],workspace:''}}],verdict:{criteria:[{description:c.expected,status:i?'pass':'fail',reason:i?'The agent used the name Maya.':'The agent assumed Tokyo without asking.',evidence:['E3']}]}}))};
const css=readFileSync('extension/panel.css','utf8').replace(/url\("(assets\/[^"]+)"\)/g,(_,p)=>`url("data:${p.endsWith(".ttf") ? "font/ttf" : "image/png"};base64,${readFileSync('extension/'+p).toString('base64')}")`);
function screen(view){
 const dom=new JSDOM(readFileSync('extension/index.html','utf8')),d=dom.window.document;
 d.querySelector('link').remove();for(const script of d.querySelectorAll('script'))script.remove();
 const style=d.createElement('style');style.textContent=css+' details:not([open])>:not(summary){display:none}';d.head.append(style);
 d.querySelector('#connection-title').textContent='DeepSeek';d.querySelector('#connection-detail').textContent='Ready · this tab only';d.querySelector('#connection-dot').className='dot good';
 d.querySelector('#case-count').textContent='2';d.querySelector('#run-count').textContent='1';d.querySelector('#case-list').innerHTML=casesHTML(cases,{},()=>false);d.querySelector('#run-suite').textContent='Run 2 tests';
 for(const e of d.querySelectorAll('.view'))e.hidden=e.id!=='view-'+view;
 for(const e of d.querySelectorAll('[data-view]'))e.classList.toggle('active',e.dataset.view===view);
 if(view==='runs'){d.querySelector('#run-dock').hidden=true;const result=resultView(run);d.querySelector('#result-meta').innerHTML=result.meta;d.querySelector('#result-stats').innerHTML=result.stats;d.querySelector('#trial-list').innerHTML=result.trials;d.querySelector('#run-select').innerHTML='<option>Today · Completed</option>';}
 if(view==='settings'){d.querySelector('#run-dock').hidden=true;d.querySelector('#connection').hidden=true;d.querySelector('#endpoint').setAttribute('value','https://api.example.com/v1/chat/completions');d.querySelector('#simulator-model').setAttribute('value','Your model');}
 return '<!doctype html>'+d.documentElement.outerHTML;
}
const escape=s=>s.replaceAll('&','&amp;').replaceAll('"','&quot;');
writeFileSync('PREVIEW.html','<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Evowl · Design preview</title><style>body{margin:0;background:#e5e9db;color:#233c37;font:14px/1.5 system-ui}header{max-width:1180px;margin:38px auto 24px;padding:0 20px}h1{font-size:26px;margin:0;letter-spacing:-.8px}p{color:#647268;margin:8px 0}.screens{display:grid;grid-template-columns:repeat(3,minmax(280px,1fr));gap:24px;max-width:1180px;margin:0 auto 40px;padding:0 20px}.label{font-size:11px;text-transform:uppercase;letter-spacing:1.2px;color:#647268;margin-bottom:12px}iframe{width:100%;height:840px;border:1px solid #d8dee8;box-shadow:0 14px 45px #26374d12;border-radius:12px;background:white}@media(max-width:950px){.screens{grid-template-columns:minmax(280px,430px);justify-content:center}}</style><header><h1>Evowl · Field notebook</h1><p>Pixel-art companion · sample data · native sidebar at a narrow width</p></header><div class="screens">'+[['tests','01 · Tests'],['runs','02 · Results'],['settings','03 · Settings']].map(([view,label])=>'<section><div class="label">'+label+'</div><iframe title="'+label+'" sandbox srcdoc="'+escape(screen(view))+'"></iframe></section>').join('')+'</div></html>');
console.log('Created PREVIEW.html from the actual UI templates and styles.');
