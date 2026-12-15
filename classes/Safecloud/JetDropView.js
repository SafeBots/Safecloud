'use strict';
const {icon,shell,host,script}=require('./JetViews');

module.exports=function drop(recover=false) {
    const scripts=['q-runtime/js/jquery-3.7.1.min','q-runtime/js/handlebars-v4.0.10.min','q-runtime/js/Q','socket.io',
        'js/jet-drop-bootstrap','js/Safecloud','js/jet-chart',
        'js/drop-link','js/drop-inventory','js/drop-copy-client','js/drop-recovery','js/jet-drop'];
    if (!recover) scripts.push('js/intercloud-drop');
    return shell('Browser Drop',`
${recover?`<section class="panel recovery" id="resume">
 <div class="kicker">${icon('shield')} Saved recovery page ${host}</div>
 <h1>Reconnect your Drop</h1>
 <p>This saved page can reconnect the original storage to a different HTTPS address for the same Jet. Your passkey stays on this site.</p>
 <label for="rejoinAddress">Replacement Jet address</label>
 <input type="url" id="rejoinAddress" spellcheck="false" autocomplete="off" placeholder="https://jet.example.org">
 <div id="knownTargets" class="actions"></div>
 <button id="verifyJet">Verify Jet identity</button>
 <p role="status" id="rejoinResult">Check the new address with the Jet operator.</p>
</section>`:''}
<section id="setup"${recover?' hidden':''}>
  <div class="intro">
    <div class="kicker">${icon('drop')} Browser Drop ${host}</div>
    <h1>Share browser storage.</h1>
    <p>Choose how much space to offer this Jet. You can stop serving at any time.</p>
  </div>
  <div class="setup-grid">
    <div class="panel quota-card">
     <div class="row"><label for="quota">Storage limit</label><strong id="quotaValue">5 GiB</strong></div>
     <input id="quota" type="range" min="1" max="25" step="1" value="5" aria-describedby="available">
     <div class="row scale"><span id="minLimit">1 GiB</span><span id="maxLimit">25 GiB</span></div>
     <div class="units"><label for="storageUnit">Units</label><select id="storageUnit"><option value="GiB">GiB</option><option value="MiB">MiB</option></select></div>
     <p class="note" id="available">Browser quotas can change. Your limit is a maximum, not a reservation.</p>
     <div class="terms" id="message" role="status">Checking the Jet and your browser…</div>
     <a class="text-link" id="localLaunch" href="/Drop" hidden>Reopen on localhost ${icon('arrow',17)}</a>
     <button id="launch" disabled>${icon('key',20)} <span id="launchText">Set up passkey and launch</span></button>
     <p class="note">Use a passkey that supports WebAuthn PRF. Keep this tab open while serving.</p>
     <noscript>Enable JavaScript and reload to start your Drop.</noscript>
    </div>
    <aside class="guide">
      <h2>What you’re sharing</h2>
      <div>${icon('shield',24)}<div><h3>Encrypted chunks</h3><p>This Drop stores data in this browser’s storage for the Jet. You don’t need to share your personal folders.</p></div></div>
      <div>${icon('client',24)}<div><h3>Your connection</h3><p>While connected, the tab can upload and download chunks. Network and battery use depend on requests.</p></div></div>
      <div>${icon('storage',24)}<div><h3>Your space limit</h3><p>Reserved data has priority. Ordinary chunks can borrow free space. Lowering the limit removes older chunks when you launch again.</p></div></div>
      <div>${icon('clock',24)}<div><h3>Returning later</h3><p>Close this tab to stop. Return with the same browser profile and exact Jet address. A different hostname has separate storage.</p></div></div>
    </aside>
  </div>
</section>
<section id="live" hidden>
 <div class="row live-heading">
   <div class="kicker"><span class="signal" id="connection" role="status">Connecting…</span>${host}</div>
   <h1 tabindex="-1">Your Drop</h1>
   <div class="session">${icon('clock',16)} <span id="uptime">0s</span></div>
   <button id="stop" class="quiet">${icon('stop',17)} Stop Drop</button>
 </div>
 <div class="metrics performance">
   <section class="stat transfer-total">
     <div>${icon('trend')} Data served</div>
     <strong id="served">—</strong>
     <small><span id="chunks">0</span> <span id="chunkLabel">chunks served</span></small>
   </section>
   <section class="stat earnings">
     <div>${icon('reward')} <span id="earnedLabel">Safebux</span></div>
     <strong><span id="earned">—</span> <span class="currency">SBUX</span></strong>
     <small id="rewardRate">Checking Jet terms…</small>
   </section>
   <section class="stat inventory">
     <div>${icon('storage')} Stored</div>
     <strong id="stored">—</strong>
     <small id="storedCount">Checking inventory…</small>
   </section>
 </div>
 <div class="drop-grid">
   <section class="panel chart-card drop-chart">
    <div class="row chart-head">
      <h2>Live activity</h2>
      <div class="switches" role="group" aria-label="Chart metric">
       <button data-metric="rate" aria-pressed="true">Traffic</button>
       <button data-metric="drop" aria-pressed="false">Totals</button>
       <button data-metric="earnings" aria-pressed="false">Safebux</button>
      </div>
    </div>
    <div class="row drop-series">
      <div class="series" id="series"></div>
      <div class="ranges" role="group" aria-label="Chart history">
       <button data-window="1m" aria-pressed="true" aria-label="Last minute">1m</button>
       <button data-window="5m" aria-pressed="false" aria-label="Last five minutes">5m</button>
      </div>
    </div>
    <div class="graph" id="plot"></div>
    <div class="row"><p class="note" id="graphHint"></p><span id="graphUnit" class="note"></span></div>
    <p class="note" id="metricHelp"></p>
    <details class="measurements"><summary>View measurements</summary><div class="table-scroll" tabindex="0" role="region" aria-label="Drop measurements">
    <table><thead id="tableHead"></thead><tbody id="tableBody"></tbody></table></div></details>
   </section>
   <aside class="drop-side">
    <section class="panel storage-budget">
      <h2><label for="usage">Storage used</label></h2>
      <p><strong id="usageText"></strong></p>
      <progress id="usage" max="1" value="0"></progress>
      <p class="note" id="protected"></p>
      <p id="storageNotice" class="warning" role="status" hidden></p>
    </section>
    <section class="panel settlement">
      <h2>${icon('reward',21)} Safebux</h2>
      <p id="reward">Checking terms…</p>
      <div id="pending" hidden>
       <p><strong id="ceiling"></strong></p>
       <label class="note" for="claimProgress" id="claimThreshold"></label>
       <progress id="claimProgress" value="0" max="100"></progress>
      </div>
      <button id="claim" hidden disabled>Request a claim</button>
      <p id="claimMessage" role="status"></p>
      <a class="text-link" href="/developers/payments.html">How payments work ${icon('arrow',16)}</a>
    </section>
   </aside>
   <section class="panel event-log">
     <div class="row"><h2>Recent transfers</h2><small id="dropUpdate"></small></div>
     <p class="note" id="emptyLog">Writes and reads will appear here when this Drop receives traffic.</p>
     <ol id="transfers" aria-label="Most recent transfers first"></ol>
   </section>
   <section class="panel keep-drop">
     <h2>Return to this Drop</h2>
     <p>Keep this tab open to serve. Bookmark this exact link and use the same browser profile to reconnect.</p>
     <a id="returnLink" href="/Drop"></a>
     <details>
       <summary>Browser storage and identity</summary>
       <p>Your encrypted chunks stay in IndexedDB at this address. Another hostname, scheme or port has separate storage, even on the same Jet. Linking a passkey does not move the chunks.</p>
       <p id="persistence" role="status"></p>
       <button id="persist" class="quiet" hidden>Request persistent storage</button>
       <p class="note">Persistence can reduce automatic eviction. It cannot recover a lost domain or data you clear.</p>
       <p class="note" id="identity"></p><p class="note" id="proofs"></p>
     </details>
   </section>
 </div>
 <section id="handover" class="panel recovery" hidden>
   <div class="row"><h2>Drop recovery</h2><button id="checkLinks" class="quiet">Check for updates</button></div>
   <p id="linkStatus" role="status"></p>
   <p id="howLinks">Save the public Drop interface on this device. If this address stops working, the saved page can check another address approved by the same Jet.</p>
   <div class="actions">
     <button id="saveRecovery">Save recovery page</button>
     <a class="text-link" id="recoverLink" href="/Drop/recover" hidden>Open saved page ${icon('arrow',16)}</a>
     <button id="forgetRecovery" class="quiet" hidden>Remove recovery settings</button>
   </div>
   <p class="note">Use a browser you trust. Clearing site data or losing control of this domain can prevent recovery. Keep a separate backup.</p>
   <div id="copyOptions" hidden>
    <h3>Where copies are allowed</h3>
    <p>Choose which verified addresses can request a copy from this browser profile. Allow only destinations you trust.</p>
    <div id="allowedTargets"></div>
    <h3>Bring copies here</h3>
    <p>Choose a source and leave this tab open. Safecloud checks each encrypted batch and saves your progress. Keep both copies until you’ve tested recovery.</p>
    <p class="note">The other site must be approved by this Jet. Loading it may reveal your network address to its operator. Keys, leases and payments stay at the original address. New copies use ordinary free space here.</p>
    <div id="inboundCopies"></div>
   </div>
 </section>
 <section id="intercloudPilot" class="panel" hidden><h2>Intercloud public pilot</h2>
 <p>Optionally sign public observations. No application data, finality or rewards. Your temporary watcher key expires on reload.</p>
 <button id="pilotPrepare" class="quiet">Prepare watcher</button>
 <div id="pilotSetup" hidden><label for="pilotKey">Your public key for the Jet operator</label>
 <textarea id="pilotKey" readonly rows="3"></textarea>
 <label for="pilotPin">Jet public key from an independent trusted source</label>
 <textarea id="pilotPin" rows="3"></textarea>
 <button id="pilotStart">Start observations</button> <button id="pilotStop" class="quiet">Stop observations</button></div>
 <p id="pilotStatus" role="status">Not participating</p></section>
</section>`, scripts.map(script).join('\n'),'Drop').replace('</head>','<link rel="stylesheet" href="/Safecloud/player/css/drop-recovery.css"></head>');
};
