#!/usr/bin/env node
'use strict';
// The tools an AI sees. It runs on the person's own computer and speaks over stdin.
const {Server}=require('@modelcontextprotocol/sdk/server/index.js');
const {StdioServerTransport}=require('@modelcontextprotocol/sdk/server/stdio.js');
const {CallToolRequestSchema,ListToolsRequestSchema}=require('@modelcontextprotocol/sdk/types.js');
const {z}=require('zod');
const {Vault,Problem,mb}=require('./vault');

const GUIDE=`Safecloud saves what people make, encrypted on their own computer, in a Safecloud folder that they own.
- Use save for files on their computer (give paths) or things made in this chat (give texts). It reads everything back before saying it's saved.
- save keeps files on this computer only. To send files to someone, use share, which puts an encrypted copy on a Jet, a Safecloud server.
- A shared copy is temporary. Always tell the person when it ends. Never call it a backup, and never tell them to delete their own copy.
- share makes two files: a link file and one with the words that open it. Tell the person to send them by different routes. Don't open either file or repeat what's in them.
- The first time something is saved, tell the person where their recovery words are and to copy them into a password manager. Never ask for the words, read that file or show it in chat. Lost words can't be recovered.
- Ask before sharing. Say what will be shared and where.
- Files are only as private as this chat: anything you've read here has already been seen by the AI.
- If someone needs live group chat, publishing to the public or paid storage, say this plugin doesn't do that yet and that the Safecloud app does more.`;

const name=z.string().min(1).describe('The save\'s name'),only=z.array(z.string()).max(200).optional().describe('Just these files or folders. Leave out for everything.');
const TOOLS={
    save:{title:'Save files',d:'Encrypts files and saves them in the person\'s own Safecloud folder on this computer.',ro:false,in:z.object({name:z.string().min(1).describe('A short name, like Holiday video'),
        paths:z.array(z.string()).max(200).default([]).describe('Files or folders on this computer, like ~/Movies/holiday.mp4'),
        texts:z.array(z.object({path:z.string().min(1).describe('A file name, like notes.md'),content:z.string(),encoding:z.enum(['utf8','base64']).optional()})).max(200).default([]).describe('Files made in this chat')})},
    my_saves:{title:'See my saves',d:'Lists what\'s saved, and how anything still being worked on is going.',ro:true,in:z.object({})},
    look_inside:{title:'See what\'s in a save',d:'Lists the files in a save, without their contents.',ro:true,in:z.object({name})},
    get_back:{title:'Get files back',d:'Copies files out of a save into a new folder. It never replaces anything.',ro:false,in:z.object({name,only})},
    share:{title:'Share files',d:'Puts an encrypted, temporary copy on a Jet so someone else can open it. Ask the person first.',ro:false,open:true,in:z.object({name,only})},
};
const LIST=Object.entries(TOOLS).map(([n,t])=>{const {$schema,...inputSchema}=z.toJSONSchema(t.in,{io:'input'});return {name:n,title:t.title,description:t.d,inputSchema,annotations:{title:t.title,readOnlyHint:t.ro,destructiveHint:false,openWorldHint:!!t.open}};});

function create(vault){
    const run={
        async save(a){
            const first=!require('node:fs').existsSync(vault.wordsFile),r=await vault.run('save',a.name,p=>vault.save(a,p));
            const note=first?{recovery_words:vault.wordsFile,tell_them:'Copy the words in that file into a password manager. Without them, nobody can open these saves.'}:{};
            return r.still_working?{...r,...note}:{...r,size:mb(r.bytes),checked:'Read back and matched',where:'On this computer only',...note};
        },
        async my_saves(){const busy=vault.progress();return {folder:vault.dir,saves:(await vault.list()).map(s=>({name:s.name,saved:s.saved,size:mb(s.bytes)})),...(busy.length?{in_progress:busy}:{}),sharing:vault.jet?`through ${vault.jet}`:'not set up'};},
        async look_inside(a){return {files:(await vault.inside(a.name)).map(f=>({path:f.path,size:mb(f.bytes)}))};},
        get_back:a=>vault.run('get back',a.name,p=>vault.getBack(a,p)),
        share:a=>vault.run('share',a.name,p=>vault.share(a,p)),
    };
    const s=new Server({name:'safecloud',title:'Safecloud',version:require('./package.json').version},{capabilities:{tools:{}},instructions:GUIDE});
    s.setRequestHandler(ListToolsRequestSchema,()=>({tools:LIST}));
    s.setRequestHandler(CallToolRequestSchema,async({params:{name:n,arguments:args}})=>{
        try{
            if(!Object.hasOwn(TOOLS,n))throw new Problem('No such tool.');
            const a=TOOLS[n].in.safeParse(args||{});if(!a.success)throw new Problem(a.error.issues.slice(0,4).map(i=>`${i.path.join('.')}: ${i.message}`).join('; '));
            return {content:[{type:'text',text:JSON.stringify(await run[n](a.data),null,1)}]};
        }catch(e){
            const known={ENOSPC:'This computer is out of space.',EACCES:'This computer won\'t let that file be opened. Check its permissions.',EPERM:'This computer won\'t let that file be opened. On a Mac, allow it in System Settings, Privacy & Security, Files and Folders.'}[e.code];
            if(!(e instanceof Problem)&&!known)console.error(e);
            return {isError:true,content:[{type:'text',text:e instanceof Problem?e.message:known||(e.message==='Incorrect password or damaged volume.'?'This save can\'t be opened with this computer\'s recovery words. It may be damaged or from another computer.':/^[A-Z][^{}]{5,200}\.$/.test(e.message)?e.message:'Something went wrong. Nothing you had was changed.')}]};
        }
    });
    return s;
}
if(require.main===module){
    const set=v=>v&&!/^\$\{.*\}$/.test(v)?v.trim():undefined;
    try{
        let jet=set(process.env.SAFECLOUD_JET);if(jet&&!/^https?:/i.test(jet))jet='https://'+jet;if(jet)jet=new URL(jet).origin;
        create(new Vault({dir:set(process.env.SAFECLOUD_FOLDER)?.replace(/^~(?=[\\/]|$)/,require('node:os').homedir()),jet})).connect(new StdioServerTransport());
    }catch(e){console.error('Safecloud couldn\'t start: '+e.message);process.exit(1);}
}
module.exports={create,GUIDE};
