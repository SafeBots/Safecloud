'use strict';

// Shared markup for the local operator, remote passkey operator, visitor
// dashboard and browser Drop. Dynamic measurements and hostnames are rendered
// by the browser using textContent. No external scripts, fonts or charts.
const paths = {
    arrow:'M4 12h16m-6-6 6 6-6 6',
    launch:'M5 19 19 5M7 5h12v12',
    gear:'M10 2h4l.55 2.53 1.7.71 2.16-1.39 2.74 2.74-1.39 2.16.71 1.7L23 11v3l-2.53.55-.71 1.7 1.39 2.16-2.74 2.74-2.16-1.39-1.7.71L14 23h-4l-.55-2.53-1.7-.71-2.16 1.39-2.74-2.74 1.39-2.16-.71-1.7L1 14v-3l2.53-.55.71-1.7-1.39-2.16 2.74-2.74 2.16 1.39 1.7-.71ZM15.5 12.5a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0',
    drop:'M12 2c-2 3-7.5 9-7.5 13a7.5 7.5 0 0 0 15 0C19.5 11 14 5 12 2ZM8.5 14.5a4 4 0 0 0 2.4 4',
    storage:'M4 6c0-4 16-4 16 0S4 10 4 6v12c0 4 16 4 16 0V6M4 12c0 4 16 4 16 0',
    client:'M3 4h18v13H3ZM8 21h8m-4-4v4',
    box:'M3 7.5 12 3l9 4.5V17l-9 5-9-5V7.5Zm0 0 9 5 9-5m-9 5V22M7 5.5l9 5',
    clock:'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM12 7v5l3 2',
    check:'m4 12 5 5L20 6',
    shield:'M12 2c-3 2-5 3-8 3v6c0 4.5 4 9 8 11 4-2 8-6.5 8-11V5c-3 0-5-1-8-3Zm-3 10 2 2 4-5',
    key:'M15 13a5 5 0 1 0-4-4L3 17v4h4v-3h3v-3Z',
    lock:'M5 10h14v11H5ZM8 10V7a4 4 0 1 1 8 0v3m-4 4v3',
    refresh:'M4 10a8 8 0 0 1 14-3l2 3m-5 0h5V5M4 14l2 3a8 8 0 0 0 14-3M9 14H4v5',
    trend:'M3 4v16h18M6 14l4-5 4 3 6-7',
    stop:'M6 6h12v12H6Z',
    out:'M10 4H4v16h6m-1-8h12m-5-5 5 5-5 5',
    cloud:'M7 18a5 5 0 1 1 0-10A6.5 6.5 0 0 1 19 10a4 4 0 1 1-1 8Z',
    reward:'M12 2a10 10 0 1 0 0 20 10 10 0 1 0 0-20M9 14c1 3 6 2 6 0 0-3-6-1-6-4 0-2 4-3 6-1m-3-3v12'
};
const icon = (id,size=19) => `<svg aria-hidden="true" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8"><path d="${paths[id]}"/></svg>`;
const assets = '/Safecloud/player/';
const script = name => `<script src="${assets+name}.js"></script>`;
const css = 'css/jet.css';
const footer = `<footer class="wrap"><span>Safecloud 5.0 beta</span><a href="/developers/index.html">${icon('gear',16)} Developers</a><a href="https://safecloud.tech/">About Safecloud ${icon('launch',14)}</a><a href="https://github.com/SafeBots/Safecloud">Source code ${icon('launch',14)}</a></footer>`;
function shell(title,body,js='',role='Jet') {
    const localOperator = role === 'Local operator', operator = role.endsWith('operator');
    return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="referrer" content="no-referrer">
<meta name="theme-color" content="#050d20">
<title>${title} · Safecloud</title>
<link rel="icon" href="${assets}safecloud.svg" type="image/svg+xml">
<link rel="stylesheet" href="${assets+css}">
</head>
<body data-role="${role}">
<a class="skip" href="#main">Skip to content</a>
<header><div class="wrap top">
<a class="brand" href="${localOperator?'#main':'/Safecloud/'}"><img width="39" height="39" src="${assets}safecloud.svg" alt="">Safecloud</a>
<span class="role">${role}</span>
${operator ? (localOperator?'<span class="local-tag">On this computer</span>':'<a class="back" href="/Safecloud/">Visitor view '+icon('arrow',16)+'</a>') :
`<nav aria-label="Jet navigation"><a href="/Safecloud/"${role==='Jet'?' aria-current="page"':''}>Overview</a>
<a href="/Drop"${role==='Drop'?' aria-current="page"':''}>Browser Drop</a>
<a href="/developers/index.html">${icon('gear',17)} Developers</a></nav>`}
</div></header>
<main class="wrap" id="main" tabindex="-1">${body}</main>
${localOperator?'<footer class="wrap"><span>Local management · Keep your operator link private.</span></footer>':footer}
${js}</body></html>`;
}

const stat = (id,label,ico,hint) => `<div class="stat"><div>${icon(ico,20)}<span>${label}</span></div><strong id="${id}">—</strong><small>${hint}</small></div>`;
const host = '<span class="host" data-host></span>';
const dashboard = (hidden=false) => `
<section id="telemetry" aria-label="Jet metrics"${hidden?' hidden':''}>
  <div class="row summary-title">
    <h2>Jet activity</h2>
    <div class="tools"><span class="update" id="updated">Waiting for data</span>
      <button class="quiet" id="pause" type="button">Pause</button>
      <button class="quiet" id="refresh" type="button" aria-label="Refresh measurements" title="Refresh measurements">${icon('refresh',18)}</button></div>
  </div>
  <div class="metrics">
    ${stat('clients','Client connections','client','Storage sockets, excluding Drops')}
    ${stat('drops','Connected Drops','drop','Online storage providers')}
    ${stat('capacityBytes','Offered capacity','storage','Reported by connected Drops')}
    ${stat('storedBytes','Storage used','box','Reported encrypted data')}
  </div>
  <div class="chart-card panel">
    <div class="row chart-head">
      <div class="switches" role="group" aria-label="Metric">
        <button data-chart="traffic" aria-pressed="true">Transfer</button>
        <button data-chart="storage" aria-pressed="false">Storage</button>
        <button data-chart="people" aria-pressed="false">Connections</button>
      </div>
      <div class="ranges" role="group" aria-label="Time range">
        <button data-range="5m" aria-pressed="true">5 min</button><button data-range="1h" aria-pressed="false">1 hr</button><button data-range="24h" aria-pressed="false">24 hr</button>
      </div>
    </div>
    <div id="series" class="series"></div>
    <div class="graph" id="plot"></div>
    <div class="row"><p id="graphHint" class="note"></p><span class="note" id="graphUnit"></span></div>
    <details class="measurements"><summary>View measurements</summary>
      <div class="table-scroll" tabindex="0" role="region" aria-label="Chart measurements"><table><thead id="tableHead"></thead><tbody id="tableBody"></tbody></table></div>
    </details>
  </div>
  <div class="row breakdown"><span>${icon('clock',16)} Uptime <strong id="uptimeSeconds">—</strong></span>
  <span>Active accounts <strong id="accounts">—</strong></span><span>Capacity in use <strong id="percentage">—</strong></span></div>
  <details class="explain"><summary>How to read these numbers</summary>
  <p>This Jet counts live storage connections, excluding registered Drop sockets. One person may have several connections. Active accounts count signed-in identities once per Jet when the identity service is enabled.</p>
  <p>Storage is self-reported. A connected Drop can leave at any time. Transfer totals count acknowledged encrypted bytes pushed to Drops and served back. Data uses binary units, with 1 GiB equal to 1,073,741,824 bytes.</p>
  <p>Graphs show actual samples, starting at launch or the last visibility change. The Jet keeps up to 24 hours in memory. Totals and graphs restart when visibility changes or the Jet restarts. Gaps mean no measurement was available.</p>
  </details>
</section>`;

// The illustration does not represent a specific number of participants.
const art = `<svg aria-hidden="true" class="jet-art" viewBox="0 0 440 248" fill="none">
<defs><linearGradient id="cloud" x2="0" y2="1"><stop stop-color="#fcfeff"/><stop offset="1" stop-color="#90c4ff"/></linearGradient>
<linearGradient id="wing" x2=".8" y2=".95"><stop stop-color="white"/><stop offset="1" stop-color="#b5d8ff"/></linearGradient>
<linearGradient id="wing2" x1=".3" y1=".1" x2="1" y2="1"><stop stop-color="#699fee"/><stop offset="1" stop-color="#266ed2"/></linearGradient></defs>
<g stroke="#85c6ff" opacity=".56">
<ellipse cx="217" cy="124" rx="198" ry="78" transform="rotate(-15 217 124)"/>
<ellipse cx="221" cy="124" rx="186" ry="114" stroke-dasharray="2 7" transform="rotate(10 221 124)"/>
<path d="M44 65q48 154 320 136" stroke-dasharray="4 6"/></g>
<g fill="#adf1ff"><circle cx="43" cy="130" r="3"/><circle cx="288" cy="18" r="3"/><circle cx="393" cy="186" r="4"/>
<path d="M108 28l2 9 9 2-9 2-2 9-2-9-9-2 9-2ZM342 143l2 7 7 2-7 2-2 7-2-7-7-2 7-2Z"/></g>
<path d="M99 189c-23 0-25-31-6-32 4-19 26-24 37-13 13-8 32 1 33 15 17 4 15 30-3 30Z" fill="url(#cloud)"/>
<path d="m112 197-4 9m17-9-4 9m17-9-4 9" stroke="#77d4ff" stroke-width="3.5" stroke-linecap="round"/>
<g class="plane"><path d="M128 100 320 43l-80 140-36-51Z" fill="url(#wing)"/>
<path d="M128 100 320 43 195 121Z" fill="#fbfeff"/>
<path d="m195 121 7 47 118-125Z" fill="url(#wing2)"/><path d="m202 168 15-40 20 9Z" fill="#5695de"/>
<path d="M215 124 320 43l-50 143Z" fill="url(#wing)"/></g>
<path d="M347 65q-14 18-14 27a14 14 0 0 0 28 0q0-9-14-27Z" fill="#54c3ff"/><path d="M340 89q-3 7 3 10" stroke="#bbf0ff" stroke-width="3" stroke-linecap="round"/></svg>`;
function welcome(isLocal,options={}) {
    const locked = options.dashboard === 'private';
    return shell('Jet overview',`
<section class="lead">
  <div><div class="kicker"><span class="signal" id="health">Safecloud Jet</span>${host}</div>
  <h1>Share storage <br>with this Jet.</h1>
  <p>A Drop uses space in your browser to store encrypted data. You choose the limit and when to stop.</p>
  <div class="actions"><a class="button" href="/Drop" aria-label="💧 Launch a browser Drop">${icon('drop',21)} Launch a Drop ${icon('arrow',18)}</a>
  <a class="text-link" href="/Backup">${icon('storage',18)} Back up files</a>
  <a class="text-link" href="#about">How it works</a>
  ${options.account?`<a class="text-link" href="/Safecloud/account/">${icon('key',18)} App account</a>`:''}</div></div>${art}
</section>
${isLocal?`<section class="panel local-tools"><h2>On this computer</h2><p>This Jet has the optional local console enabled.</p><div class="actions"><a class="button" href="/console/control-panel.html">Open Client</a><a href="/console/file-browser.html">Browse files</a></div></section>`:''}
<p class="warning" id="failure" role="status" hidden></p>
<section id="private" class="panel private"${locked?'':' hidden'}>${icon('lock',29)}<div><h2>Private dashboard</h2><p>The operator keeps this Jet’s usage private. You can still contribute storage from this browser.</p></div></section>
${locked?'':dashboard()}
<section class="panel addresses" id="addresses" hidden><h2>Other addresses for this Jet</h2>
<p>Save a second address in case one domain goes offline. Each domain uses its own passkeys and browser storage.</p>
<div class="actions" id="addressesList"></div></section>
<section class="panel" id="about"><h2>How a browser Drop works</h2>
<div class="explain-grid">
<div>${icon('key',23)}<h3>Set your limit</h3><p>Choose a storage allowance and confirm with a supported passkey. You keep control of your browser data.</p></div>
<div>${icon('shield',23)}<h3>Keep the tab open</h3><p>Your browser serves encrypted chunks while connected. Closing the tab stops service. Saved data may remain.</p></div>
<div>${icon('reward',23)}<h3>Check the terms</h3><p id="payments">Checking payment settings…</p><a href="/developers/payments.html">Read the payment guide ${icon('arrow',15)}</a></div>
</div></section>
${options.direct?`<details class="explain" id="local-help"><summary>Running this Jet yourself?</summary><p>Restart with <code>--manage</code> for a private local operator link. Use <code>--dashboard private</code> to hide the visitor graphs at startup. The public address never grants operator privileges.</p></details>`:''}
${options.address?`<details class="explain"><summary>Jet signing address</summary><p><code>${options.address}</code></p>${options.empty?'<p>At page load, none connected.</p>':''}</details>`:''}
<noscript><p>Enable JavaScript for live measurements and Drop setup.</p></noscript>`,script('js/jet-chart')+script('js/jet-welcome'));
}

function domains() {
    return `<details id="sites" class="panel sites" hidden>
<summary>Domains and operator passkeys</summary>
<p>Approve an HTTPS address you control. Point its DNS and HTTPS proxy at this Jet first. A new address starts with no sign-in rights.</p>
<form id="site-add"><label for="site-origin">New HTTPS origin</label>
<div class="actions"><input id="site-origin" required type="url" autocomplete="off" placeholder="https://jet.example.org" maxlength="270">
<button>Add domain</button><button type="button" id="sites-refresh" class="quiet">Refresh</button></div></form>
<p role="status" id="site-status"></p>
<div id="site-list"></div>
<p class="note">Keep a second address ready. Passkeys stay with their own domain, while both logins manage the same Jet. Only listed addresses appear on the visitor page.</p>
</details>`;
}

function enroll() {
    return shell('Set up a passkey',`<section class="panel sign-in sites">
    ${icon('key',32)}<h1>Set up an operator passkey</h1>
    <p id="domain"></p><p>Only proceed if you manage this Jet. This creates a passkey on your device. The Jet owner must approve its public record before you can sign in.</p>
    <div class="actions"><button id="create-key">Create passkey</button><a id="op-login" class="text-link" href="/Safecloud/">Sign in ${icon('arrow',17)}</a></div>
    <p id="error" role="status"></p><div id="record" hidden>
    <h2>Approve in the owner dashboard</h2>
    <p>Copy this public record into the matching domain. Only approve records you created. Check that the fingerprint matches on both screens.</p>
    <p>Fingerprint <code id="fingerprint"></code></p>
    <label for="record-data">Public passkey record</label>
    <textarea id="record-data" rows="5" spellcheck="false" readonly></textarea>
    <button id="copy-key" class="quiet">Copy public record</button></div>
    </section>`,script('js/jet-operator'),'Jet operator');
}

function operator({local=false,editable=false,path='',jetURL='',manageDomains=false,reservations=false}={}) {
    const label=local?'Local operator':'Jet operator';
    return shell(label,`
<section class="operator-heading"><div class="row"><h1>Jet dashboard</h1>
${local?'':`<form method="post" action="${path}/logout"><button class="quiet" type="submit">${icon('out')} Sign out</button></form>`}</div>
<div class="kicker"><span class="signal" id="health">Checking Jet…</span>${host}</div></section>
<p class="warning" id="failure" role="status" hidden></p>
<section class="panel settings" id="settings" hidden>
 <div><h2>Visitor dashboard <span id="visibility"></span></h2>
 <p id="scope"></p><p id="policy">${editable?'Only aggregate statistics are affected.':'Read-only operational dashboard. Change settings on the host.'}</p>
 <p class="note" id="payments"></p><p class="note" id="mesh-status" hidden></p></div>
 ${editable?`<form id="switch" hidden>
 <label for="mode">Show usage to</label><select id="mode"><option value="private">Operators only</option><option value="public">All visitors</option></select>
 <button type="submit" disabled>Save visibility</button></form>`:''}
 <p id="result" role="status"></p>
</section>
${manageDomains?domains():''}
${reservations?`<details class="panel sites" id="space" hidden>
<summary>Reserved storage</summary>
<p>Give authors or publishers priority on connected browser Drops. Ordinary chunks may use idle space until a holder needs it. A reservation cannot bring an offline Drop back online.</p>
<p>Jet ID for requests</p><div class="pair"><code id="storage-jet"></code><button type="button" class="quiet" id="copy-jet">Copy Jet ID</button></div>
<div class="row"><h3 id="pool-stats"></h3><button class="quiet" id="space-refresh">Refresh capacity</button></div>
<p id="space-detail"></p>
<div id="space-list"></div>
<form id="space-review"><label for="space-requests">Signed requests from the Client’s Authors tab</label>
<p>Paste one JSON request or an array. Review several together to share the remaining pool fairly. Verify each author’s public key before you approve.</p>
<textarea id="space-requests" rows="4" maxlength="90000" required spellcheck="false" autocomplete="off"></textarea>
<div class="actions"><button type="submit">Review allocation</button></div>
</form><p role="status" id="space-status"></p><div id="space-offers"></div>
<button id="space-approve" hidden>Approve allocation</button>
</details>`:''}
${dashboard(true)}
${local?`<div class="actions"><a class="text-link" href="${jetURL}/Safecloud/" rel="noopener noreferrer" target="_blank">Open visitor page ${icon('launch',16)}</a><a class="text-link" href="${jetURL}/Drop" rel="noopener noreferrer" target="_blank">Launch a Drop ${icon('launch',16)}</a></div>`:''}
<noscript><p>Enable JavaScript to load this dashboard.</p></noscript>`,script('js/jet-chart')+script('js/jet-welcome'),label);
}

function signIn() {
    return shell('Sign in',`<section class="panel sign-in">
    ${icon('key',32)}<h1>Jet operator</h1>
    <p>Use a pre-authorized passkey for this Jet. You can contribute storage without signing in.</p>
    <div class="actions"><button id="signin">Sign in with passkey</button><a class="text-link" href="/Drop">Launch a Drop ${icon('arrow',17)}</a></div>
    <p id="error" role="status"></p></section>`,script('js/jet-operator'),'Jet operator');
}

module.exports={shell,icon,stat,welcome,operator,signIn,enroll,host,script};
