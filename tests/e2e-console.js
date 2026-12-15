const http = require('http');
const fs = require('fs');
const path = require('path');
const SC = path.resolve(__dirname,'..');
let PORT = 0;
const OUT = path.join(process.env.SAFECLOUD_SCREENSHOT_DIR || path.resolve(SC,'dist/screenshots'),'legacy-fixture');
const NOW = Date.now();
const WELCOME_HTML = require('../classes/Safecloud/JetPortal').welcome(false);

let enJson = {};
try { enJson = JSON.parse(fs.readFileSync(path.join(SC, 'text/Safecloud/content/en.json'), 'utf8')); } catch(e) {}

const MOCK = {
  '/Safecloud/api/status': { version:'4.6.0', port:PORT, editorPort:9443, drops:3, roots:12, hasRoots:true, storedBytes:888406016, uptimeSeconds:113580, adminToken:true, editorsAvailable:true, hostname:'gregs-macbook' },
  '/Safecloud/api/status-firstrun': { version:'4.6.0', port:PORT, editorPort:null, drops:0, roots:0, hasRoots:false, storedBytes:0, uptimeSeconds:42, adminToken:false, editorsAvailable:false, hostname:'new-install' },
  '/api/status': {
    session: { authenticated:true, lastActivity:NOW-120000 },
    activity: [
      { type:'sync', text:'Documents/report.docx updated', time:NOW-120000 },
      { type:'sync', text:'Projects synced across 2 devices', time:NOW-30000 },
      { type:'collab', text:'Team Design: alice edited banner.psd', time:NOW-300000 },
      { type:'backup', text:'Photos backed up (23 new files)', time:NOW-3600000 },
      { type:'sync', text:'Desktop/notes.md synced', time:NOW-7200000 }
    ]
  },
  '/api/folders': {
    folders: [
      { path:'/Users/greg/Documents', label:'Documents', type:'backup', size:352321536, fileCount:1847, lastSync:NOW-120000, dropCount:3, versioning:'Staggered (hourly first day, daily after)', ignore:'.DS_Store, *.tmp, .git/' },
      { path:'/Users/greg/Projects', label:'Projects', type:'sync', size:489291776, fileCount:12304, lastSync:NOW-30000, dropCount:3, ignore:'node_modules/, .git/, *.pyc, __pycache__/' },
      { path:'/Users/greg/Design/Team', label:'Team Design', type:'collaborate', size:134217728, fileCount:89, lastSync:NOW-300000, members:3, dropCount:3,
        collaborators: [
          { name:'You (owner)', access:'read-write', online:true },
          { name:'Alice Chen', access:'read-write', online:true },
          { name:'Bob Kim', access:'read-only', online:false }
        ]},
      { path:'/Users/greg/Photos', label:'Photos', type:'backup', size:2147483648, fileCount:8421, lastSync:NOW-3600000, dropCount:3, versioning:'Simple (keep last 5)' }
    ]
  },
  '/api/archives': { archives: [
    { name:'Backup Drive', path:'/Volumes/Samsung T7/backup.safecloud', size:3221225472, chunkCount:48210, dedupRatio:0.23 },
    { name:'Monthly Snapshot', path:'/Volumes/NAS/safecloud-dec.safecloud', size:1073741824, chunkCount:16100, dedupRatio:0.31 }
  ]},
  '/api/devices': { devices: [
    { name:"Greg's MacBook Pro", os:'macOS', status:'connected', sharedFolders:4, id:'dev-001' },
    { name:"Greg's iPhone", os:'iOS', status:'connected', sharedFolders:2, id:'dev-002' },
    { name:'Home NAS', os:'Linux', status:'connected', sharedFolders:4, id:'dev-003' },
    { name:'Office Desktop', os:'Windows', status:'offline', sharedFolders:3, id:'dev-004' }
  ]},
  '/api/volumes': { volumes: [{ name:'Samsung T7', attached:true }, { name:'NAS (home)', attached:true }] },
  '/api/contacts': {
    contacts: [
      { name:'Alice Chen', email:'alice@example.com', accepted:true, folders:['Team Design','Projects'], avatar:null },
      { name:'Bob Kim', email:'bob@company.co', accepted:true, folders:['Team Design'], avatar:null },
      { name:'Carol Martinez', email:'carol.m@gmail.com', accepted:false, folders:[], avatar:null },
      { name:'Dave Wilson', email:'dave@startup.io', accepted:true, folders:['Projects'], avatar:null },
      { name:'Eve Nakamura', email:'eve.n@university.edu', accepted:false, folders:[], avatar:null }
    ],
    // 182 days of contribution data (26 weeks)
    contributions: Array.from({length:182}, ()=>Math.random()<0.3?0:Math.floor(Math.random()*12))
  },
  '/api/history': {
    folders: ['Documents','Projects','Team Design','Photos'],
    commits: [
      { message:'report.docx updated', folder:'Documents', time:NOW-120000, size:245760, files:{added:0,modified:1,deleted:0} },
      { message:'3 files synced', folder:'Projects', time:NOW-30000, size:189440, files:{added:1,modified:2,deleted:0} },
      { message:'banner.psd edited by alice', folder:'Team Design', time:NOW-300000, size:4194304, files:{added:0,modified:1,deleted:0} },
      { message:'23 new photos backed up', folder:'Photos', time:NOW-3600000, size:94371840, files:{added:23,modified:0,deleted:0} },
      { message:'package.json + lock updated', folder:'Projects', time:NOW-7200000, size:524288, files:{added:0,modified:2,deleted:0} },
      { message:'Weekly snapshot', folder:'Documents', time:NOW-86400000, size:352321536, files:{added:12,modified:45,deleted:3} },
      { message:'New design assets from figma', folder:'Team Design', time:NOW-172800000, size:8388608, files:{added:8,modified:0,deleted:2} },
      { message:'Initial backup', folder:'Photos', time:NOW-604800000, size:2147483648, files:{added:8421,modified:0,deleted:0} }
    ]
  },
  '/api/network/info': {
    license:null, licenseValid:false, mode:'private',
    drops: { browserDrops:2, serverDrops:1, totalCapacityMB:5120, chunksStored:48210,
      list: [
        { dropId:'a1b2c3d4e5f6a1b2c3d4e5f6', type:'browser', capacityMB:1024, lastSeen:NOW-5000 },
        { dropId:'f6e5d4c3b2a1f6e5d4c3b2a1', type:'browser', capacityMB:2048, lastSeen:NOW-15000 },
        { dropId:'1234567890ab1234567890ab', type:'server', capacityMB:2048, lastSeen:NOW-2000 }
      ]
    },
    swarm:[], embedBase:'https://localhost:'+PORT
  }
};

const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  const p = url.pathname;
  if (p === '/' || p === '/Safecloud/') { res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'}); res.end(WELCOME_HTML); return; }
  if (p === '/Safecloud/first-run') { res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'}); res.end(WELCOME_HTML.replace('/Safecloud/api/status','/Safecloud/api/status-firstrun')); return; }
  if (MOCK[p]) { res.writeHead(200,{'Content-Type':'application/json'}); res.end(JSON.stringify(MOCK[p])); return; }
  if (p === '/text/Safecloud/content/en.json') { res.writeHead(200,{'Content-Type':'application/json'}); res.end(JSON.stringify(enJson)); return; }
  if (req.method === 'POST') { res.writeHead(200,{'Content-Type':'application/json'}); res.end('{"ok":true}'); return; }

  let filePath;
  if (p === '/Safecloud/admin/' || p === '/Safecloud/admin') filePath = path.join(SC,'web/console/control-panel.html');
  else if (p.startsWith('/Safecloud/author/')) filePath = path.join(SC,'web/console/author-panel.html');
  else if (p.startsWith('/Safecloud/player/')) filePath = path.join(SC,'web',p.replace('/Safecloud/player/',''));
  else filePath = path.join(SC,'web',p);

  if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
    const ext = path.extname(filePath);
    const types = {'.html':'text/html','.css':'text/css','.js':'application/javascript','.json':'application/json','.png':'image/png'};
    res.writeHead(200,{'Content-Type':(types[ext]||'application/octet-stream')+'; charset=utf-8'});
    fs.createReadStream(filePath).pipe(res);
  } else { res.writeHead(404); res.end('404: '+p); }
});

async function run() {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  PORT = server.address().port;
  console.log(`Server on http://localhost:${PORT}`);
  fs.mkdirSync(OUT, {recursive:true});

  const browser = await require('./browser-launcher.cjs').launch();

  const shots = [
    // Welcome
    {name:'s01-welcome', url:'/Safecloud/', w:1280, h:900},
    {name:'s02-welcome-mobile', url:'/Safecloud/', w:390, h:844},
    {name:'s03-firstrun', url:'/Safecloud/first-run', w:1280, h:900, full:true},
    // Overview
    {name:'s04-overview', url:'/Safecloud/admin/', w:1280, h:900, full:true},
    {name:'s05-overview-dark', url:'/Safecloud/admin/', w:1280, h:900, full:true, dark:true},
    {name:'s06-overview-mobile', url:'/Safecloud/admin/', w:390, h:844, full:true},
    // Sync
    {name:'s07-sync', url:'/Safecloud/admin/', w:1280, h:900, tab:'sync', full:true},
    {name:'s08-sync-expanded', url:'/Safecloud/admin/', w:1280, h:900, tab:'sync', expand:2, full:true},
    {name:'s09-sync-dark', url:'/Safecloud/admin/', w:1280, h:900, tab:'sync', dark:true, full:true},
    // Contacts
    {name:'s10-contacts', url:'/Safecloud/admin/', w:1280, h:900, tab:'contacts', full:true},
    {name:'s11-contacts-dark', url:'/Safecloud/admin/', w:1280, h:900, tab:'contacts', dark:true, full:true},
    {name:'s12-contacts-mobile', url:'/Safecloud/admin/', w:390, h:844, tab:'contacts', full:true},
    // History
    {name:'s13-history', url:'/Safecloud/admin/', w:1280, h:900, tab:'history', full:true},
    {name:'s14-history-dark', url:'/Safecloud/admin/', w:1280, h:900, tab:'history', dark:true, full:true},
    {name:'s15-history-diff', url:'/Safecloud/admin/', w:1280, h:900, tab:'history', clickDiff:true, full:true},
    // Archives
    {name:'s16-archives', url:'/Safecloud/admin/', w:1280, h:900, tab:'archives', full:true},
    // Devices + link
    {name:'s17-devices-link', url:'/Safecloud/admin/', w:1280, h:900, tab:'devices', clickLink:true, full:true},
    // Network
    {name:'s18-network', url:'/Safecloud/admin/', w:1280, h:900, tab:'network', full:true},
    // Settings
    {name:'s19-settings', url:'/Safecloud/admin/', w:1280, h:900, tab:'settings', full:true},
    {name:'s20-settings-dark', url:'/Safecloud/admin/', w:1280, h:900, tab:'settings', dark:true, full:true},
    // Author panel
    {name:'s21-author', url:'/Safecloud/author/panel', w:1280, h:900},
    // File browser
    {name:'s22-filebrowser', url:'/Safecloud/player/console/file-browser.html', w:1280, h:900},
    // Drop dashboard
    {name:'s23-drop', url:'/Safecloud/player/console/drop-panel.html', w:1280, h:900, full:true},
    // Sheets editor
    {name:'s24-sheets', url:'/sheets.html', w:1280, h:900},
    // Collab editor
    {name:'s25-collab', url:'/collab.html', w:1280, h:900},
    // Embed player
    {name:'s26-player', url:'/Safecloud/player/embed.html', w:1280, h:900},
    // Onboarding
    {name:'s27-onboard-drop', url:'/onboard-drop.html', w:1280, h:900, full:true},
    {name:'s28-onboard-viewer', url:'/onboard-viewer.html', w:1280, h:900, full:true},
    // Mobile sync
    {name:'s29-sync-mobile', url:'/Safecloud/admin/', w:390, h:844, tab:'sync', full:true},
    // Mobile history
    {name:'s30-history-mobile', url:'/Safecloud/admin/', w:390, h:844, tab:'history', full:true},
  ];

  for (const sh of shots) {
    const ctx = await browser.newContext({
      viewport:{width:sh.w,height:sh.h},
      deviceScaleFactor:2,
      colorScheme:sh.dark?'dark':'light'
    });
    await ctx.route('**/*',route=> {
      const url=new URL(route.request().url());
      return url.origin==='http://localhost:'+PORT ? route.continue() : route.abort();
    });
    const page = await ctx.newPage();
    page.setDefaultTimeout(4000);
    try { await page.goto(`http://localhost:${PORT}${sh.url}`,{waitUntil:'networkidle',timeout:8000}); await page.waitForTimeout(1500); } catch(e) {}
    if (sh.tab) { try { await page.click(`[data-tab="${sh.tab}"]`); await page.waitForTimeout(800); } catch(e) {} }
    if (sh.expand !== undefined) { try { const rows = await page.$$('.folder-expand'); if(rows[sh.expand]) { await rows[sh.expand].click(); await page.waitForTimeout(500); } } catch(e) {} }
    if (sh.clickLink) { try { await page.click('text=+ Link a device'); await page.waitForTimeout(500); } catch(e) {} }
    if (sh.clickDiff) { try { const rows = await page.$$('.commit-row'); if(rows[0]) { await rows[0].click(); await page.waitForTimeout(500); } } catch(e) {} }
    await page.screenshot({path:path.join(OUT,`${sh.name}.png`),fullPage:sh.full||false});
    console.log(`  ✓ ${sh.name}`);
    await ctx.close();
  }

  await browser.close();
  server.close();
  console.log(`\nDone. ${shots.length} screenshots in ${OUT}/`);
}
run().catch(e=>{console.error(e);process.exit(1)});
