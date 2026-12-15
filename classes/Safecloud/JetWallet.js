'use strict';
// A dedicated durable wallet avoids editing JSONC or loading jsonc-parser in SEA.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
function read(file){const st=fs.lstatSync(file);if(!st.isFile()||st.isSymbolicLink()||st.size>4096)throw Error('Invalid wallet identity file');if(process.platform!=='win32'&&(st.mode&0o077))throw Error('Jet wallet identity must have mode 600');const x=JSON.parse(fs.readFileSync(file,'utf8'));if(typeof x.privateKey!=='string'||!/^0x[a-f0-9]{64}$/.test(x.privateKey))throw Error('Invalid Jet wallet private key');return x.privateKey}
function loadOrCreate(file){
 try{return read(file)}catch(e){if(e.code!=='ENOENT')throw e}
 const dir=path.dirname(file);fs.mkdirSync(dir,{recursive:true,mode:0o700});const keygen=crypto.createECDH('secp256k1');keygen.generateKeys();const privateKey='0x'+keygen.getPrivateKey('hex').padStart(64,'0');const tmp=file+'.'+crypto.randomBytes(8).toString('hex')+'.tmp';
 try{const fd=fs.openSync(tmp,'wx',0o600);try{fs.writeFileSync(fd,JSON.stringify({v:1,privateKey})+'\n');fs.fsyncSync(fd)}finally{fs.closeSync(fd)}
  // An exclusive hard link installs the complete file without replacing an existing identity.
  try{fs.linkSync(tmp,file)}catch(e){if(e.code!=='EEXIST')throw e}
  if(process.platform!=='win32'){const d=fs.openSync(dir,'r');try{fs.fsyncSync(d)}finally{fs.closeSync(d)}}
  return read(file);
 }finally{try{fs.unlinkSync(tmp)}catch(_){}}
}
function bootstrap(Q,ethers){
 const configured=Q.Config.get(['Safecloud','jet','privateKey'],null);
 const configFile=Q.app.configPath||path.join(Q.app.DIR,'local','app.json');
 const key=configured||loadOrCreate(path.join(path.dirname(configFile),'jet-wallet.json'));
 const wallet=new ethers.Wallet(key);Q.Config.set(['Safecloud','jet','privateKey'],wallet.privateKey);Q.Config.set(['Safecloud','jet','address'],wallet.address);return wallet;
}
module.exports={loadOrCreate,bootstrap};
