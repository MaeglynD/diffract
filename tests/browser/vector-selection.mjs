const frame=document.querySelector('iframe'),result=document.querySelector('#result');
const query=selector=>frame.contentDocument.querySelector(selector);
const toggle=field=>query('[data-vector-toggle="'+field+'"]');

function expectMode(mode){
 const actual=JSON.parse(query('#app').dataset.settings).vectors;
 if(actual!==mode)throw Error('Expected '+mode+' vectors, got '+actual);
 for(const field of ['electric','magnetic']){
  const expected=mode==='both'||mode===field;
  if(toggle(field).getAttribute('aria-pressed')!==String(expected))throw Error('Incorrect '+field+' toggle for '+mode);
 }
}
function expectDefaults(){
 expectMode('none');
 if(JSON.parse(query('#app').dataset.settings).vectorScale!=='physical'||
    query('[data-option="vectorScale"][data-value="physical"]').getAttribute('aria-pressed')!=='true'){
  throw Error('A fresh page must use proportional arrow lengths');
 }
}

// Selection changes first mark a requested setup. Wait for the rendered one.
async function ready(id){
 const app=query('#app'),error=query('#error');
 const deadline=performance.now()+60000;
 while(app.dataset.experiment!==id||app.dataset.ready!=='true'){
  if(!error.hidden)throw Error(error.textContent);
  if(performance.now()>deadline)throw Error('Waiting for '+id);
  await new Promise(resolve=>setTimeout(resolve,50));
 }
}

let id='coupler';
async function load(reload=false){
 const loaded=new Promise(resolve=>frame.addEventListener('load',resolve,{once:true}));
 if(reload)frame.contentWindow.location.reload();
 else frame.src='../../#'+id;
 await loaded;
 await ready(id);
}
function choose(mode){
 for(const field of ['electric','magnetic']){
  const button=toggle(field),enabled=mode==='both'||mode===field;
  if(button.getAttribute('aria-pressed')!==String(enabled))button.click();
 }
 expectMode(mode);
}

try{
 await load();
 expectDefaults();
 for(const mode of ['electric','none','both','magnetic']){
  choose(mode);
  id=id==='coupler'?'tunnelling':'coupler';
  query('#experiments [data-experiment="'+id+'"]').click();
  await ready(id);
  expectMode(mode);
 }
 choose('both');
 query('[data-option="vectorScale"][data-value="readable"]').click();
 await load(true);
 expectDefaults();
 result.textContent='Passed all four E/B selections across setup changes. A fresh load and a reload both start with vectors off and proportional arrow lengths.';
 document.body.dataset.passed='true';
}catch(error){
 result.textContent=error.stack;
 document.body.dataset.passed='false';
}
