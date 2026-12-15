'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {execFileSync}=require('node:child_process');
module.exports=function certificate() {
    const dir=fs.mkdtempSync(path.join(os.tmpdir(),'sc5-tls-'));
    try {
        const file=path.join(dir,'cert.pem'),secret=path.join(dir,'key.pem');
        execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-days','1','-nodes','-keyout',secret,
            '-out',file,'-subj','/CN=localhost','-addext','subjectAltName=IP:127.0.0.1'],{stdio:'pipe'});
        return {cert:fs.readFileSync(file),key:fs.readFileSync(secret),minVersion:'TLSv1.3'};
    } finally {fs.rmSync(dir,{recursive:true,force:true});}
};
