'use strict';
// Browser file/directory handles are real origin-private File System API
// handles. Only the native picker dialogs are replaced for automation.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const express=require('express'),{once}=require('node:events');
const {launch}=require('../browser-launcher.cjs');
const web=path.resolve(__dirname,'../../web/archive');
const pass='a private folder password',second='a second volume phrase';
const sample=(name,text)=>({name,mimeType:'text/plain',buffer:Buffer.from(text)});
async function main(){
    const app=express();
    if(process.env.SAFECLOUD_SITE_ROOT)app.use(express.static(process.env.SAFECLOUD_SITE_ROOT));
    else{
        app.get('/files.html',(req,res)=>res.sendFile(path.join(web,'index.html')));
        app.use('/Safecloud/archive',express.static(web));
    }
    const server=app.listen(0,'127.0.0.1');await once(server,'listening');
    const url='http://127.0.0.1:'+server.address().port+'/files.html';
    let browser,p;
    const errors=[],transfers=[];
    try{
        browser=await launch();
        p=await browser.newPage({viewport:{width:1280,height:930},acceptDownloads:true});
        p.setDefaultTimeout(12000);
        p.on('pageerror',e=>errors.push(e.message));
        p.on('dialog',dialog=>dialog.accept());
        p.on('request',req=>{if(req.method()!=='GET')transfers.push(req.method());});
        await p.addInitScript(()=>{
            const root=()=>navigator.storage.getDirectory();
            window.showDirectoryPicker=async()=> (await root()).getDirectoryHandle(window.selectedDir||'Portfolio');
            window.showSaveFilePicker=async()=> (await root()).getFileHandle('Backup.safecloud',{create:true});
            window.showOpenFilePicker=async()=> [await (await root()).getFileHandle('Backup.safecloud')];
            window.writeNote=async function(name,text){
                const folder=await (await root()).getDirectoryHandle('Portfolio',{create:true});
                const w=await (await folder.getFileHandle(name,{create:true})).createWritable();
                await w.write(text);await w.close();
            };
            window.note=async(folder,file)=>{
                const dir=await (await root()).getDirectoryHandle(folder);
                return (await (await dir.getFileHandle(file)).getFile()).text();
            };
        });
        const $=id=>p.locator('[data-id="'+id+'"]');
        const cmd=id=>p.locator('[data-cmd="'+id+'"]:visible').first();
        const item=name=>p.locator('.sc-item').filter({hasText:name});
        const textarea=p.locator('textarea[aria-label="File contents"]');
        const edit=async(name,content)=>{
            await item(name).click();
            await p.getByRole('button',{name:'Edit text'}).click();
            if(content!==undefined){
                await textarea.fill(content);
                await p.getByRole('button',{name:'Apply changes'}).click();
            }else{
                await textarea.waitFor();
                const value=await textarea.inputValue();await p.keyboard.press('Escape');return value;
            }
        };
        const access=async method=>{
            await cmd('open').click();await cmd('access').click();
            await p.waitForFunction(value=>document.querySelector('[data-id=unlock-method]').value===value&&
                document.querySelector('[data-id=archive-details]').textContent.includes('Backup.safecloud'),method);
            await $('archive-details').filter({hasText:/device|Password/i}).waitFor();
        };
        const unlock=async password=>{
            if(password)await $('unlock-password').fill(password);
            await cmd('unlock').click();await $('browser').waitFor();
        };
        const replace=async password=>{
            await $('destination').selectOption('replace');
            if(password)await $('password').fill(password);
            await cmd('save').click();await $('success').waitFor();
        };
        await p.goto(url);
        await p.evaluate(async()=>{
            await writeNote('Letter.txt','The original letter.');
            await writeNote('Only in archive.txt','First draft.');
            const root=await navigator.storage.getDirectory();
            const dir=await root.getDirectoryHandle('Portfolio');
            await dir.getDirectoryHandle('Empty',{create:true});
            await root.getDirectoryHandle('Restored',{create:true});
        });
        await p.locator('[data-place="file"]').click();
        await cmd('folder').click();await item('Portfolio').click();await item('Empty').waitFor();
        await $('method').selectOption('device');
        assert(!await $('password').isVisible());
        await cmd('save').click();await $('success').waitFor();
        await p.reload();await access('device');await unlock();
        await item('Portfolio').click();await item('Empty').waitFor();
        assert.equal(await edit('Letter.txt'),'The original letter.');
        await p.evaluate(async()=>{
            const dir=await (await navigator.storage.getDirectory()).getDirectoryHandle('Portfolio');
            await dir.removeEntry('Only in archive.txt');
            await writeNote('Letter.txt','Different on disk.');
            await writeNote('Plans.txt','A new file.');
        });
        await cmd('sync').click();
        const row=name=>p.locator('.sc-sync-row').filter({hasText:name}).locator('select');
        assert.equal(await row('Letter.txt').inputValue(),'skip');
        assert.equal(await row('Only in archive.txt').inputValue(),'restore');
        assert.equal(await row('Plans.txt').inputValue(),'import');
        const shots=process.env.SAFECLOUD_SCREENSHOT_DIR;
        if(shots){
            fs.mkdirSync(shots,{recursive:true});
            for(const width of [1280,390]){
                await p.setViewportSize({width,height:900});
                assert(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
                await p.screenshot({path:path.join(shots,'archive-sync-'+width+'.png')});
            }
        }
        await p.getByRole('button',{name:'Apply selected changes'}).click();
        await item('Plans.txt').waitFor();
        assert.equal(await p.evaluate(()=>note('Portfolio','Letter.txt')),'Different on disk.');
        assert.equal(await p.evaluate(()=>note('Portfolio','Only in archive.txt')),'First draft.');
        assert.equal(await edit('Letter.txt'),'The original letter.');
        await edit('Letter.txt','Revised in the archive.');
        await cmd('sync').click();await row('Letter.txt').selectOption('restore');
        await p.getByRole('button',{name:'Apply selected changes'}).click();
        await p.getByText(/1 written to your folder/).waitFor();
        assert.equal(await p.evaluate(()=>note('Portfolio','Letter.txt')),'Revised in the archive.');
        await replace();
        await p.reload();await access('device');await unlock();
        await item('Portfolio').click();
        assert.equal(await edit('Letter.txt'),'Revised in the archive.');
        assert.equal(await edit('Plans.txt'),'A new file.');
        await p.evaluate(()=>{window.selectedDir='Restored';});
        await cmd('restore-folder').click();
        await p.getByText(/Saved the restored files/).waitFor();
        assert(await p.evaluate(async()=>{
            const dest=await (await navigator.storage.getDirectory()).getDirectoryHandle('Restored');
            for await(const dir of dest.values()){
                const file=await (await dir.getFileHandle('Plans.txt')).getFile();
                return (await file.text())==='A new file.'&&(await dir.getDirectoryHandle('Empty')).kind==='directory';
            }
        }));
        console.log('PASS Local device key after reload, empty folder, two-way sync, conflict review, edit, replace and restore.');
        await cmd('reset').click();
        await p.evaluate(async({pass,second})=>{
            const A=SafecloudArchive,S=SafecloudFileStorage;
            const volumes=[];
            for(const [label,password] of [['Films',pass],['Audio',second]]){
                const list=[];
                const result=await A.create([A.fromFile(new File([label+' plan'],label+'.txt'))],password,label,
                    {write:b=>list.push(b.slice()),close:()=>new File(list,label+'.safecloud')});
                volumes.push(...await A.inspect(A.asSource(result.saved)));
            }
            const handle=(await showOpenFilePicker())[0];
            await A.compose(volumes,await S.fileTarget(handle));
        },{pass,second});
        await p.reload();await access('password');await unlock(second);
        await item('Audio.txt').waitFor();assert.equal(await item('Films.txt').count(),0);
        await edit('Audio.txt','A new sound.');
        await replace(second);
        await p.reload();await access('password');await unlock(pass);
        assert.equal(await edit('Films.txt'),'Films plan');
        assert.equal(await item('Audio.txt').count(),0);
        await p.reload();await access('password');await unlock(second);
        assert.equal(await edit('Audio.txt'),'A new sound.');
        console.log('PASS Updating the second volume keeps the first locked and readable under its own password.');
        assert.deepEqual(errors,[]);assert.deepEqual(transfers,[]);
        // With the native pickers absent, ordinary inputs and downloads must work.
        await p.reload();await p.evaluate(()=>{delete window.showSaveFilePicker;});
        await p.locator('[data-place="file"]').click();
        await $('files').setInputFiles(sample('Copy.txt','Portable file'));
        await $('method').selectOption('password');await $('password').fill(pass);
        const [download]=await Promise.all([p.waitForEvent('download'),cmd('save').click()]);
        const f=fs.readFileSync(await download.path());
        assert(f.slice(-4).equals(Buffer.from('SFCL')));
        assert(!f.includes(Buffer.from('Copy.txt'))&&!f.includes(Buffer.from('Portable file')));
        assert.deepEqual(transfers,[]);assert.deepEqual(errors,[]);
        console.log('PASS The local-only path needs neither a Jet request nor an account.');
    }catch(error){
        if(p)console.error(await p.locator('[data-id=message]').textContent().catch(()=>''));
        throw error;
    }finally{
        server.close();server.closeAllConnections();await browser?.close();
    }
}
main().catch(e=>{console.error(e);process.exitCode=1;});
