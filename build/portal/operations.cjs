'use strict';
const {code,note,head,cards,table,flow,link,stored}=require('./components.cjs');
module.exports=function(page,ops){
    const lab='Controlled network',beta='Browser tested';
    page(ops,'operators','Jet administration','Manage a Jet from its host',
        'Give visitors a clear route to contribute. Keep permission to change the service with the person who launched it.',beta,`
${head('launch','Open the two views')}
<p>In the desktop Client choose <strong>Network → Start Jet</strong>. The optional service runs on loopback. <strong>Open Jet</strong> shows the visitor page. <strong>Manage Jet</strong> opens a separate local origin with operator controls. The first visitor can never claim ownership.</p>
${code('node bin/jet.js --port 8090 --manage')}
<p>From the source checkout this starts the visitor page at <code>http://localhost:8090/</code>. Keep the separate private link printed in your terminal to yourself. Close a standalone server with Ctrl+C. The private link expires when the manager stops.</p>
${head('visibility','Choose what people can see')}
${table(['View','What it shows'],[
    ['Public dashboard','Active storage connections, connected Drops, offered and used capacity, traffic and recent history. A connection is a socket. One person can use several.'],
    ['Private dashboard','A short introduction and a Launch a Drop button. Only an authorized operator sees local usage.'],
    ['Local manager','Visibility settings, alternate domains, passkey approvals, peer status and reserved storage.'],
    ['Remote operator','A passkey-protected view on an approved HTTPS origin. Changes require explicit rights configured by the launcher.']
])}
<p>Use <strong>Show usage to → Operators only</strong> to save the setting. Hiding aggregate data clears the graphs. Disable public reporting and managed registration first if they are enabled. An explicit startup flag pins visibility for the whole run.</p>
${code('node bin/jet.js --port 8090 --manage --dashboard private')}
${note('Separate choices','Hiding the graphs leaves the listener and Drop page reachable. Use a private network or an access proxy to restrict who can reach the website.')}
${head('drop','Contribute from a browser')}
<p>Visit the Jet directly and choose <strong>Launch a Drop</strong>. You can also open <code>/Drop</code> at that address, for example <code>https://foo-bar-jet.safecloud.network/Drop</code>. For the local server above, open <code>http://localhost:8090/Drop</code>. You can skip the public website entirely.</p>
<ol>
<li>Verify the Jet address and read its terms. Choose a maximum in MiB or GiB. Opening the page alone does not share storage.</li>
<li>Approve a passkey that supports WebAuthn PRF. Leave the tab open to serve encrypted chunks. The separate desktop <strong>Start Drop</strong> trial uses its own directory and a 64 MiB limit.</li>
<li>Bookmark the exact address. Choose <strong>Stop Drop</strong> to disconnect. Return in the same browser profile to use the saved chunks. Before switching addresses, review <a href="domains.html#drop-recovery">Drop recovery</a>.</li>
</ol>
${head('activity','Read the live Drop dashboard')}
<p>Switch between the last minute and the last five minutes. Point to a sample, use the arrow keys on the graph or open <strong>View measurements</strong> for the values. The transfer log lists recent reads and writes.</p>
${table(['Graph','What it measures'],[
    ['Traffic','New encrypted writes and data served per second.'],
    ['Totals','Space occupied in this browser and data served since launch. The storage panel also shows protected bytes and evictions.'],
    ['Safebux','The estimated rate per minute for reads with matching payment tokens. The six-decimal session estimate uses the Jet’s rate per MiB. A volunteer Jet pays zero.']
])}
<p>On a Jet with payments enabled, a pending authorization sets an upper limit. A claim request or transaction ID does not establish the amount paid. Verify the receipt in your wallet. See the ${link('payments','payment guide')}.</p>
${cards([
    ['key','Approve another domain','domains.html','Enroll a separate passkey before losing the first address.','Set up access'],
    ['stack','Protect priority space','reservations.html','Review competing requests from authors or publishers.','Allocate capacity']
])}
${stored('docs/jet-portal.md','CLI flags and configuration precedence')}
`,'owner localhost administration remote admin visibility statistics graph visitor Jet privileges Drop traffic earnings Safebux estimate');
    page(ops,'domains','Domains & passkeys','Keep access across domains',
        'A Jet can answer at several addresses. Each site uses its own browser credentials and needs explicit approval.',beta,`
${head('names','Use two independent addresses')}
<p>A public Jet can use a managed name such as <code>foo-bar-jet.safecloud.network</code> and an independent domain such as <code>jet.example.org</code>. Managed registration needs a deployed registrar, a trusted key and verified HTTPS. A Jet can operate entirely on its own domain.</p>
<ol>
<li>Set up DNS and a trusted certificate for each hostname. Test the listener and WebSocket upgrades. Use independent DNS if one address must work when the other zone fails.</li>
<li>Open <strong>Manage Jet → Domains and operator passkeys</strong>. Add the exact HTTPS origin. Listing it for visitors is optional.</li>
<li>Choose <strong>Create passkey</strong> on that domain. Compare the public enrollment fingerprint with your setup screen. Approve the matching record from the owner's manager.</li>
<li>Sign in to the operator page from both domains. Keep the manager link private and enroll a second authorized key before retiring the old one.</li>
</ol>
${note('Avoid accidental ownership','A DNS entry, a public visit or a newly created passkey alone grants no administrator access. A remote operator can only make explicitly allowed changes.')}
${head('vault','Link a user account separately')}
<p>Enable the account vault in <code>Safecloud.identity</code> and list the exact HTTPS origins. An initial empty <code>users</code> array allows public record creation without granting sign-in. App accounts and operator rights have separate lists.</p>
<ol>
<li>Open <strong>App account</strong> at <code>/Safecloud/account/</code> on each address. Enter the same account and owned stream. Create a passkey and save each public record.</li>
<li>The operator confirms the fingerprints, approves both records and their read scope in the account configuration, then restarts the Jet.</li>
<li>Sign in on both sites. Create a vault on the first. Get a linking code on the second. Confirm the exact destination and code on the first, then finish linking on the second.</li>
<li>Save an encrypted test note on one address and open that file on the other. Repeat with the first name offline. Keep separate data backups. Both names need access to the same Jet and stored key records.</li>
</ol>
<p>Applications that enable the account vault can enroll independent passkeys on approved origins. Each credential uses its own WebAuthn PRF output and HKDF-derived key to wrap a shared vault key. An authorized, short-lived transfer links another credential using ephemeral ECDH. The server stores encrypted wraps. Complete pairing while an enrolled credential is available.</p>
<p>Use a browser and authenticator with PRF support. A missing extension stops vault enrollment. Linking passkeys does not move a Drop’s IndexedDB database.</p>
${code('node tests/roadmap/jet-origins.cjs')}
<p>Run the integration check with Chromium and OpenSSL. It uses temporary HTTPS names and verifies access with the first origin unavailable after a restart.</p>
${stored('docs/account-continuity.md','Account pairing and recovery limits')}
${stored('docs/jet-registration.md','Managed naming, registrar and Caddy rollout')}
${head('drop-recovery','Recover a browser Drop')}
<p>Each browser profile keeps a separate IndexedDB database for each origin. The origin includes the scheme, hostname and port. If you control DNS, you can point the original hostname at a replacement server with valid HTTPS and the same Jet state. Changing a path leaves the origin intact. A different hostname opens separate storage.</p>
<p><strong>Optional beta.</strong> Configure <code>Safecloud.dropContinuity</code> with the exact HTTPS origins and permitted transfer directions. Keep the Jet’s recovery signing key on the server and back it up securely. The operator can authorize a new address without giving the old site’s passkey to the new one.</p>
<ol>
<li><strong>Before an outage</strong>, open the original <code>/Drop</code> and choose <strong>Save recovery page</strong>. Wait for confirmation before bookmarking the page. Safecloud verifies the public files it stores and records the Jet’s public key. Check which destinations you approve for copies.</li>
<li>Open a Drop at the approved destination with that site’s own passkey and a sufficient storage limit. A signed notice from the Jet can arrive at launch or later. The saved page checks the exact destination and a fresh signed challenge against the original key before sharing data.</li>
<li>If the embedded page needs a user gesture, choose <strong>Allow access to this Drop</strong>. Even if the browser grants Storage Access, it may keep IndexedDB separate. If the original inventory is missing from the frame, open <code>/Drop/recover</code> at the original address in a top-level window.</li>
<li>Choose <strong>Copy encrypted chunks</strong>. Keep the pages open as the copy runs. Use <strong>Pause copies</strong> to interrupt it and resume later. The destination verifies the chunks within its quota. The operation keeps the originals and gives the new copies ordinary storage priority. Passkeys, PRF secrets and reservation rights stay behind.</li>
</ol>
${note('Keep an independent backup','A browser can suspend a tab or remove the recovery page or its data. If your settings remain, save the page again while the original site is available. Persistent storage can reduce eviction. It cannot restore lost data or protect an address that someone else now controls. Never use a former domain after it changes hands.')}
<p>See the <a href="https://github.com/SafeBots/Safecloud/blob/HEAD/docs/drop-continuity.md">Drop recovery guide on GitHub</a> for setup and browser limits.</p>
`,'DNS backup name fallback WebAuthn passkey encrypted wrap credential PRF HKDF vault alias owner Drop recovery IndexedDB service worker Storage Access migration');
    page(ops,'swarms','Public & private groups','Connect independent Jets',
        'Choose the public group or use your own discovery servers and approved peers. A website address and group membership are separate decisions.',lab,`
${flow([['lock','Client','Encrypts each piece'],['cloud','Jet','Routes by address'],['stack','Drop','Stores ciphertext']],'Where a write goes')}
${head('public','Use the shared public group')}
<p>The public directory and reports use <code>safecloud-public-v1</code>. The optional storage topic uses <code>safecloud:jet:v1</code>. A new server stays on loopback with peering disabled. Public Jets can opt into peer discovery, managed naming and aggregate reporting independently.</p>
<p>Public HTTPS entry points are planned at <code>jet1.safecloud.network</code> through <code>jet4.safecloud.network</code>. The separate marketing website is <code>safecloud.tech</code>. A website outage leaves independently reachable Jets available. DNS, TLS, discovery and the actual storage servers still need to work.</p>
${head('private','Run a private group')}
<p>Run discovery on a LAN or VPN address you control. This UDP process uses only the bootstrap addresses you provide. Run the key command in each Jet's own data directory. Compare and exchange the printed public keys over an authenticated channel. Keep each seed private.</p>
${code('safecloud-jet --swarm-bootstrap 10.20.0.10:49737','Discovery host')}
${code('safecloud-jet --swarm-key','Each Jet')}
<p>Merge the following into <code>local/app.json</code>. Replace the address with your discovery host and the placeholder with the other Jet’s 64-character public key. Configure the other Jet with your key and the same group ID. Keep both HTTPS listeners private.</p>
${code(JSON.stringify({Safecloud:{network:{mode:'private'},swarm:{enabled:true,privateMesh:true,networkId:'private:film-cooperative',bootstrap:[{host:'10.20.0.10',port:49737}],trustedPeers:['OTHER_JET_PUBLIC_KEY'],shareCiphertext:true},requirePayment:false,requireGrants:false}},null,2),'local/app.json')}
${code('safecloud-jet --port 8090 --manage')}
<p>Verify the group and connected count in the operator dashboard. No default public seeds, directory entries or public status reports are used in this mode. A private Jet without an explicit group stays standalone.</p>
${head('clients','Choose the Client’s fallback addresses')}
<p>Stop the Client. Place this file in its data directory with the real Jet origins and restart it. The Network tab checks those addresses in order. The first reachable server is offered to the user. Verify the origin with the operator.</p>
${code(JSON.stringify({networkId:'private:film-cooperative',jets:['https://screen.example.org','https://studio.example.net']},null,2),'private-network.json')}
${head('pieces','Read through a second Jet')}
<p>A Jet stores its own root index. An uploaded free encrypted piece can be offered to peers only with explicit sharing enabled. The reader must allow peer lookup and supply its raw CID. Peer requests stop after one hop. The serving Jet checks the group and the piece address. The browser verifies and decrypts the result. This profile excludes private database records, streams, grants and paid transfers.</p>
${note('Availability','A peer read still depends on a live source and a connected Drop. Keep an independent backup. A second web address also needs independent DNS and a valid certificate.')}
${code('node tests/roadmap/private-swarm.cjs')}
${stored('docs/jet-swarms.md','Private bootstrap, peer limits and outage behavior')}
`,'independent network peer HyperDHT hyperswarm private company alternate address group shared retrieval');
    page(ops,'authors','Author licenses','License a work to a website',
        'Issue a signed certificate for one HTTPS origin, one content root and a fixed time window. Set separate daily playback and Safebux allowances.',beta,`
${head('license','Set a time window')}
<p>Open the local <strong>Client → Authors → New license</strong>. Enter a title, exact publisher origin, and a published CIDv1 or SHA-256 digest. The optional local hash picker reads a file up to 64 MiB. Choose the inclusive UTC start and exclusive UTC end.</p>
${table(['Daily allowance','How the ledger counts it'],[
    ['Playback minutes','Seconds authorized for all viewers of this work on this origin. Split segments at midnight UTC or the license end.'],
    ['Safebux cap','Integer millionths of a Safebux. Enter up to six decimal places. A zero cap permits only free requests.']
])}
<p>Sign and download the certificate. Share its public issuer key through a trusted channel. The private key stays with the issuer. Use <strong>Authorize playback</strong> to issue a short segment permit. The local SQLite ledger reserves both allowances in one transaction and checks each redemption once.</p>
${head('enforce','Integrate the publisher')}
<p>Verify the pinned issuer and certificate. Authenticate the publisher and validate the exact origin, root, segment, duration and charge against your trusted manifest. Ask the one authoritative ledger to redeem the permit before delivering bytes. A retry with the same request ID and terms returns the original decision. Use a new ID for new work.</p>
${note('What a cap means','An allowance controls authorizations. It does not debit a wallet or prevent a recipient copying media. Other players need an enforcement integration. Revoking a certificate stops new permissions on this ledger and leaves the day’s usage intact.')}
${code('node --test tests/roadmap/author.test.cjs\nnode tests/roadmap/author-client.cjs')}
<p>The browser test links a controlled HTTPS publisher to the issuer ledger, plays one audio segment and rejects a second redemption. Use ${link('reservations','storage reservations')} separately for ciphertext placement.</p>
${stored('docs/quickstart-author.md','Trusted issuer service example and backups')}
`,'authors publishers licensing certificates domains daily spending allowances playback minutes Safebux payment');
    page(ops,'reservations','Reserved storage','Reserve and use Drop space',
        'Divide capacity fairly across approved holders. Ordinary data can use the space until the holder actually writes.',lab,`
${head('request','Approve one batch together')}
<ol>
<li>The owner opens <strong>Manage Jet → Reserved storage</strong> and shares the storage Jet ID and public HTTPS address.</li>
<li>An author or publisher signs a request in <strong>Client → Authors</strong> and sends the JSON to that owner.</li>
<li>The owner checks the signing identities, pastes a JSON array of competing requests and reviews the exact bytes and expiration before approval.</li>
</ol>
${head('fair','How capacity is divided')}
<p>The standard pool uses 80% of each connected browser Drop’s encrypted byte limit. Existing grants keep their assigned slices. In one review, the Jet satisfies small requests first and divides remaining bytes equally across unsatisfied holders. Indivisible bytes go in public-key order. A public key can have one active grant. The operator controls admission.</p>
${table(['1 MiB browser Drop','Bytes'],[['Total quota','1,048,576'],['Available to reserve','838,860'],['Two equal requests for 1 MiB','419,430 each']])}
<p>Allocation alone does not evict anything. A holder’s actual upload can reclaim borrowed space from ordinary least-recently-used chunks. A protected piece stays protected while at least one valid grant covers it. Expiration, revocation or a smaller owner-selected quota can release space. Inventory is recalculated on registration and writes.</p>
${head('store','Store and recover a file')}
<p>For a folder or a large file, open <strong>Files</strong> or visit <code>/Backup</code> on your Jet. Select a Jet and choose <strong>Check space</strong>. A Jet with checkout enabled and room on its Drops can offer a Safebux reservation. Keep the link file and your unlock method.</p>
<p>The separate <strong>Authors → Store or retrieve a file</strong> form uses a manually approved request for one file up to 32 MiB. Enter the Jet address, request, file and password. The browser encrypts the name and data. Save the receipt and keep the password separately. Retrieve with those two items. A second Jet can only retrieve an explicitly shared piece under the ${link('swarms','peer rules')}.</p>
${note('Keep another copy','The allocator targets one protected copy on an assigned online browser Drop. A reservation grants priority. The owner can reduce storage, disconnect or clear it. Approval does not guarantee durability or settle a payment.')}
${code('node --test tests/roadmap/reservations.test.cjs tests/drop_quota_5.test.js\nnode tests/roadmap/reservations-live.cjs')}
${stored('docs/reservations.md','Allocation, eviction and signed publisher uploads')}
`,'reserve storage allocation publisher max min priority eviction quotas encrypted upload recovery');
};
