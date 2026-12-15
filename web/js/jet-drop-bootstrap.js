'use strict';
(()=>{
 if(!window.Q)return;
 Q.info=Q.info||{};Q.info.baseUrl=location.origin;Q.info.nodeUrl=location.origin;Q.info.app='SafecloudDrop';
 const original=Q.pluginBaseUrl;
 Q.pluginBaseUrl=name=>name==='Q'?location.origin+'/Safecloud/player/q-runtime':name==='Safecloud'?location.origin+'/Safecloud/player':original.call(Q,name);
 Q.interpolateUrl.substitutions.Q=Q.pluginBaseUrl('Q');Q.interpolateUrl.substitutions.Safecloud=Q.pluginBaseUrl('Safecloud');
 // This standalone page has no PHP session endpoint. Use Q's supported
 // configuration and the bundled translations rather than /action.php.
 Q.ready.options.skipNonce=true;
 Q.Text.dir=location.origin+'/Safecloud/player/text';
 // This standalone Drop ships one Safecloud catalog. Use it even if the
 // browser advertises a different locale or omits its language entirely.
 if(Q.Text.languageLocaleString!=='en')Q.Text.setLanguage('en');
 // The pinned Platform contains these primitives but omits lazy declarations.
 // Register the existing methods here without changing the upstream runtime.
 const raw=Q.Method.define({signRaw:new Q.Method(),verifyRaw:new Q.Method()},
  Q.pluginBaseUrl('Q')+'/js/methods/Q/Crypto',()=>[Q]);
 for(const name of Object.keys(raw))if(!Q.Crypto[name])Q.Crypto[name]=raw[name];
 function methods(names,group){const m={};names.forEach(n=>m[n]=new Q.Method());return Q.Method.define(m,Q.pluginBaseUrl('Q')+'/js/methods/Q/Data/'+group,()=>[Q],{require:'_internal'})}
 if(!Q.Data.Prolly)Q.Data.Prolly=methods(['build','get','set','delete','diff'],'Prolly');
 if(!Q.Data.Bloom)Q.Data.Bloom=methods(['create','fromBase64','fromBytes','fromElements'],'Bloom');
 Q.Config=Q.Config||{get:(path,def)=>def};
})();
