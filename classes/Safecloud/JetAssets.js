'use strict';
const sea=require('node:sea'),path=require('node:path');
module.exports=function(){return (req,res,next)=>{
 if(!sea.isSea()||!['GET','HEAD'].includes(req.method))return next();
 let name;try{name=decodeURIComponent(req.path).replace(/^\/Safecloud\/player\//i,'/').replace(/^\//,'')}catch(_){return res.sendStatus(400)}
 // Force the public Drop aliases to the live route, never an old simulation.
 if(!name||/(^|\/)drop-panel\.html$/i.test(name)||/[\\\x00]/.test(name)||name.split('/').some(x=>!x||x==='.'||x==='..'))return next();
 const ext=path.extname(name).toLowerCase();if(!ext)return next();let data;
 try{data=Buffer.from(sea.getAsset('web/'+name))}catch(_){return next()}
 res.setHeader('Cache-Control','public, max-age=300');res.setHeader('X-Content-Type-Options','nosniff');res.type(ext==='.mjs'?'application/javascript':ext);res.send(data);
}};
