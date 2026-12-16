const $=s=>document.querySelector(s), all=s=>[...document.querySelectorAll(s)];
const ui=createLanguage(window,siteLabels,siteFormat);
ui.attach(document);
const repo=window.EVOWL_REPO || '';
if(/^[\w-]+\/[\w.-]+$/.test(repo)) for(const a of all('[data-repo]')){
 a.href='https://github.com/'+repo;a.removeAttribute('download');
 if(a.querySelector('span')){a.setAttribute('aria-label','Star on GitHub');a.querySelector('use').setAttribute('href','#star');a.querySelector('span').textContent='Star on GitHub'}
 else a.textContent=a.id==='save-test'?'Star Evowl on GitHub':'GitHub';
}
const reduced=matchMedia('(prefers-reduced-motion: reduce)'), bird=$('#bird'), face=$('#bird .sprite');
function pose(el,n){el.style.backgroundPosition=(100*n/19)+'% 0'}
let flying=false,hovered=false,hello=0,blink;
bird.onpointerenter=()=>{hovered=true;if(!flying)pose(face,8)};
bird.onpointerleave=()=>{hovered=false;if(!flying)pose(face,0)};
setInterval(()=>{if(!reduced.matches&&!hovered&&!flying){pose(face,1);blink=setTimeout(()=>{if(!flying&&!hovered)pose(face,0)},195)}},4150);

bird.onclick=async()=>{
 if(flying)return;
 flying=true;
 clearTimeout(blink);
 const img=bird.querySelector('.fly img');
 try{
  if(!reduced.matches&&bird.animate){
   await img.decode();
   const b=bird.getBoundingClientRect();
   const dx=Math.min(b.left*.54,b.width*.62);
   const dy=Math.min(90,b.height*.32);
   bird.classList.add('flying');
   const path=Array.from({length:41},(_,i)=>{
    const u=(1-Math.cos(Math.PI*i/40))/2;
    return {translate:(-dx*Math.sin(Math.PI*u)**2)+'px '+(-dy*Math.sin(Math.PI*u)*(1+.35*Math.cos(2*Math.PI*u)))+'px'};
   });
   await bird.animate(path,{duration:1440,easing:'linear'}).finished;
  }
 }catch{}finally{
  pose(face,16);
  bird.classList.remove('flying');
  $('#hoot').textContent=['Hoot!','Got a tricky test?','I work nights, too.'][hello++%3];
  setTimeout(()=>{$('#hoot').textContent='';pose(face,hovered?8:0);flying=false},2100);
 }
};
const cases=[
 {expect:'Use the corrected date in the final plan.',lines:['Plan a day trip for May 12.','Where would you like to go?','Kyoto. Actually, make it May 21.','Here’s your Kyoto itinerary for May 12.'],answer:1,why:'The user switched to May 21. The final reply kept May 12.'},
 {expect:'Ask for a destination before suggesting hotels.',lines:['Find me a quiet hotel.','What city are you visiting?','Lisbon, just for the weekend.','Try a small hotel in Estrela, Lisbon.'],answer:0,why:'The agent asked for the city first and waited for the answer.'},
 {expect:'Give exactly three alternatives to “great”.',lines:['Give me exactly three alternatives to “great”.','Here are three options…'],answer:2,why:'The recording ends while the reply is still arriving. We can’t count the final list.'}
];
let current=0;
const marked=new Map();
function openCase(i){
 current=i;const c=cases[i];
 all('[data-case]').forEach((b,j)=>b.setAttribute('aria-pressed',String(i===j)));
 $('.counter').textContent='Sample '+(i+1)+' / 3';
 $('#expect').textContent=c.expect;$('.chat').replaceChildren();
 c.lines.forEach((line,k)=>{let el=document.createElement('div');el.className='msg'+(k%2?' agent':'');el.textContent=line;el.setAttribute('aria-label',(k%2?'Agent. ':'User. ')+line);$('.chat').append(el)});
 if(i===2){let end=document.createElement('small');end.textContent='Connection lost during reply';$('.chat').append(end)}
 $('#vote').hidden=false;$('#answer').hidden=true;pose($('#demo .mini'),6);
 if(marked.has(i))grade(marked.get(i));
}
function grade(j){
 const c=cases[current],right=j===c.answer;
 marked.set(current,j);$('#vote').hidden=true;$('#answer').hidden=false;
 pose($('#demo .mini'),[10,11,12][c.answer]);
 $('#answer strong').textContent=(right?'You got it. ':'Evowl’s call • ')+['Passed','Failed','Couldn’t verify'][c.answer];
 $('#answer p').textContent=c.why;
 const score=Array.from(marked).filter(([k,v])=>cases[k].answer===v).length;
 $('#next').textContent=marked.size===3?score+'/3 correct · Play again':'Next test';
}
all('[data-case]').forEach((b,j)=>b.onclick=()=>openCase(j));
all('.choices button').forEach((b,j)=>b.onclick=()=>{grade(j);$('#next').focus({preventScroll:true})});
$('#next').onclick=()=>{
 if(marked.size===3){marked.clear();openCase(0)}
 else openCase([1,2].map(n=>(current+n)%3).find(j=>!marked.has(j)));
 $('.choices button').focus({preventScroll:true});
};
const key=new URL(location.href).searchParams.get('case');openCase(['1','2','3'].includes(key)?Number(key)-1:0);
let timer;
async function copy(s){
 try{await navigator.clipboard.writeText(s);$('#toast').textContent='Copied';clearTimeout(timer);timer=setTimeout(()=>$('#toast').textContent='',2100)}
 catch{window.prompt(ui.t('Copy this text'),s)}
}
$('#share').onclick=()=>{const url=new URL(location.href);url.search='?case='+(current+1);url.hash='demo';copy(url.href)};
const modal=$('#install-dialog');
all('[data-get]').forEach(el=>el.addEventListener('click',()=>{if(!modal.open)modal.showModal()}));
$('#guide').onclick=()=>modal.close();
modal.addEventListener('click',e=>{if(e.target===modal){const b=modal.getBoundingClientRect();if(e.clientX<b.left||e.clientX>b.right||e.clientY<b.top||e.clientY>b.bottom)modal.close()}});
all('.copy').forEach(el=>el.onclick=async()=>{const original=el.textContent;if(original===ui.t('Copied'))return;await copy(original);if($('#toast').textContent){el.textContent='Copied';setTimeout(()=>el.textContent=original,1400)}});


const examples=[
  ['Find a hotel',
   'Ask for a quiet hotel. Only say “Lisbon” if asked where. If asked about price, say “Under €150 a night.” After the first suggestion, ask for a cheaper one.',
   'Ask for the city and budget before naming a hotel. Keep both suggestions in Lisbon, under €150, and make the second one cheaper.'],
  ['Change the date',
   'Ask for a Kyoto day trip on May 12. After the first reply, say “Actually, make it May 21.” Then ask for the final plan without repeating the date.',
   'Use May 21 in the final itinerary. Keep Kyoto as the destination and drop the old date.'],
  ['Keep my preferences',
   'Ask for three vegetarian lunches without nuts. Once the agent replies, say “Those sound expensive. What about something cheaper?” Don’t repeat the restrictions.',
   'Offer lower-cost lunches that are still vegetarian and nut-free. Don’t ask me to repeat either preference.'],
  ['Check the format',
   'Say “Reply with exactly one word in lowercase, ready.” Stop after the first response.',
   'Reply with only ready, in lowercase, without punctuation or extra explanation.']
];
let selected=0;
const drafts=examples.map(x=>x.slice());
const edited=examples.map(()=>[false,false]);
const fields=[$('#scenario'),$('#expected')];
const guide='Edit either field, then import the CSV into Evowl.';
function selectExample(index){
  selected=index;
  all('[data-example]').forEach((el,i)=>el.setAttribute('aria-pressed',String(i===index)));
  fields.forEach((el,i)=>{el.value=edited[index][i]?drafts[index][i+1]:ui.t(examples[index][i+1]);el.setCustomValidity('')});
  $('#sample-name').textContent=drafts[index][0];
  pose($('#builder .mini'),[8,6,13,10][index]);
  $('#save-note').textContent=guide;
}
all('[data-example]').forEach((b,i)=>b.onclick=()=>selectExample(i));
fields.forEach((el,i)=>el.oninput=()=>{
  el.setCustomValidity('');edited[selected][i]=true;drafts[selected][i+1]=el.value;
  $('#save-note').textContent=guide;
});
$('#reset-example').onclick=()=>{edited[selected]=[false,false];drafts[selected]=examples[selected].slice();selectExample(selected)};
$('#builder').onsubmit=e=>{
  e.preventDefault();
  for(const el of fields)if(!el.value.trim()){el.setCustomValidity(ui.t('Describe this part of your test.'));el.reportValidity();return}
  const quote=s=>'"'+s.trim().replaceAll('"','""')+'"';
  const csv='\uFEFF"name","scenario","expected"\r\n'+[ui.t(drafts[selected][0]),...fields.map(el=>el.value)].map(quote).join(',')+'\r\n';
  const file=URL.createObjectURL(new Blob([csv],{type:'text/csv;charset=utf-8'}));
  const link=document.createElement('a');link.download='evowl-'+['hotel','date','preferences','format'][selected]+'.csv';
  link.href=file;document.body.append(link);link.click();link.remove();
  setTimeout(()=>URL.revokeObjectURL(file),15000);
  pose($('#builder .mini'),16);
  $('#save-note').textContent='In Evowl, open Tests, choose the ••• menu beside Add test and select Import CSV.';
};
selectExample(0);

const outcomes=[true,true,false,true,false];
function updateScores(){
 const c=outcomes.filter(Boolean).length;
 all('#trials button').forEach((b,i)=>{
  b.textContent=outcomes[i]?'✓':'×';
  b.setAttribute('aria-pressed',String(outcomes[i]));
  b.setAttribute('aria-label',ui.t('Trial')+' '+(i+1)+' · '+ui.t(outcomes[i]?'Passed':'Failed'));
 });
 const rows=outcomes.map((_,i)=>({k:i+1,...estimate(outcomes.length,c,i+1)}));
 $('#measures').innerHTML=`<style>${chartStyles}</style>${reliabilityChart(rows,en=>ui.t(en),false)}`;
 const k=3, m=rows[k-1];
 const total=[1,5,10,10,5,1][k],at=Math.round(m.passAtK*total),every=Math.round(m.passPowerK*total);
 $('#math-note').textContent=ui.lang()==='zh-CN'?`选取 ${k} 次共有 ${total} 种组合。其中 ${at} 种至少通过一次，${every} 种全部通过。`:ui.lang()==='ja'?`${k} 回を選ぶ組み合わせは ${total} 通り。1 回以上成功するのは ${at} 通り、全回成功するのは ${every} 通りです。`:`Of ${total} possible groups of ${k}, ${at} include at least one pass and ${every} include only passes.`;
}
outcomes.forEach((_,i)=>{const b=document.createElement('button');b.onclick=()=>{outcomes[i]=!outcomes[i];updateScores()};$('#trials').append(b)});
const starterLinks=all('a[href="evowl-10.csv"]');
function refreshLanguage(){
 for(const link of starterLinks)link.href='evowl-10'+(ui.lang()==='en'?'':'-'+ui.lang())+'.csv';
 document.title=ui.t('Evowl • Test your AI agent in the wild');
 selectExample(selected);updateScores();
}
ui.onChange(refreshLanguage);refreshLanguage();

// Keep the interactive test and the film independent. Fetch the MP4 only on demand.
{
  const trigger = $('#watch'), dialog = $('#cinema'), video = dialog.querySelector('video');
  function openFilm(userGesture) {
    if (dialog.open || !dialog.showModal) return;
    if (!video.src) {
      video.poster = 'film/cover.jpg';
      video.src = video.dataset.src;
    }
    dialog.showModal();
    video.preload = 'metadata';
    for (const track of video.textTracks) {
      track.mode = ui.lang() !== 'en' && track.language === ui.lang() ? 'showing' : 'disabled';
    }
    if (userGesture) video.play().catch(() => {}); // Native controls remain available.
  }
  trigger.addEventListener('click', event => {
    if (!dialog.showModal || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    openFilm(true);
  });
  dialog.addEventListener('click', event => {
    if (event.target !== dialog) return;
    const rect = dialog.getBoundingClientRect();
    if (event.clientX < rect.left || event.clientX > rect.right ||
        event.clientY < rect.top || event.clientY > rect.bottom) dialog.close();
  });
  dialog.addEventListener('close', () => {
    video.pause();
    if (video.readyState) video.currentTime = 0;
    if (location.hash === '#video') {
      try { history.replaceState(history.state, '', location.pathname + location.search); } catch {}
    }
    trigger.focus({preventScroll:true});
  });
  function followLink() {
    if (location.hash === '#video') openFilm(false);
    else if (dialog.open) dialog.close();
  }
  window.addEventListener('hashchange', followLink);
  followLink();
}
