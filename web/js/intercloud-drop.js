'use strict';
(()=>{
 const $=id=>document.getElementById(id);let pilot,P,timer,controller,running=false,busy=false,eligible=false,verified=0,pin;
 const status=s=>$('pilotStatus').textContent=s;
 function stop(){running=false;clearInterval(timer);controller?.abort();$('pilotStart').disabled=false;status('Not participating')}
 window.addEventListener('safecloud-pilot-eligible',async()=>{eligible=true;try{const r=await fetch('/intercloud',{cache:'no-store'});if(r.ok&&(await r.json()).state==='running')$('intercloudPilot').hidden=false}catch(_){}if(running)void poll()});
 window.addEventListener('safecloud-pilot-ineligible',()=>{eligible=false;if(running)status('Waiting for Drop registration')});
 $('pilotPrepare').onclick=async()=>{if(pilot)return;$('pilotPrepare').disabled=true;try{
  // Load the large canonical bundle only after explicit opt-in.
  await new Promise((resolve,reject)=>{const s=document.createElement('script');s.src='/Safecloud/player/js/intercloud-runtime.generated.js';s.onload=resolve;s.onerror=reject;document.head.append(s)});
  P=SafecloudIntercloud.Pilot;pilot=await P.createPilot();$('pilotKey').value=pilot.publicKey;$('pilotSetup').hidden=false;status('Give this public key to the operator for explicit enrollment.');
 }catch(_){status('Watcher runtime unavailable');$('pilotPrepare').disabled=false}};
 async function poll(){if(!running||!eligible||busy)return;busy=true;try{await P.contact(location.origin,pin,{pilot,signal:AbortSignal.any([controller.signal,AbortSignal.timeout(5000)])});if(running&&eligible){verified++;status('Verified exchange · '+verified+' observation'+(verified===1?'':'s'))}}catch(_){if(running&&eligible)status('Not verified — waiting for pinned Jet and operator enrollment')}finally{busy=false}}
 $('pilotStart').onclick=()=>{if(!pilot||running)return;try{pin=$('pilotPin').value.trim();P.pin(pin);running=true;controller=new AbortController();$('pilotStart').disabled=true;void poll();timer=setInterval(poll,5000)}catch(_){status('Enter a valid independently obtained Jet public key')}};
 $('pilotStop').onclick=stop;
 $('stop').addEventListener('click',()=>{stop();pilot?.close()});window.addEventListener('pagehide',()=>{stop();pilot?.close()});
})();
