'use strict';
const {code,note,head,cards,table,flow,pill,example,link,stored}=require('./components.cjs');
const intro='Start here',apps='Build an app',integrations='Integrations',ops='Run Safecloud';
const sections={[intro]:[],[apps]:[],[integrations]:[],[ops]:[]};
function page(section,slug,label,title,summary,status,content,terms='',tone='good'){
    sections[section].push({slug,label,title,summary,status,content,terms,tone});
}
const local='Tested locally',lab='Controlled network',source='Source integration';
const setup=`npm ci
npm ci --prefix upstream/intercloud
npm run deps:verify
npm run build:runtime
npm run build:intercloud`;
const downloads='https://github.com/SafeBots/Safecloud/releases';
const support=(id,label)=>link(id,label);
const line=(id,label,scope,what,tone='good')=>[support(id,label),pill(scope,tone),what];
page(intro,'index','Overview','Build with Safecloud',
    'Create an app with signed events and private storage, or connect the tools you already use.',null,`
${cards([
    ['code','Create an app','examples.html','Try a shared notebook, a reservation or a private app with the browser SDK.','Explore examples'],
    ['plug','Connect existing tools','integrations.html','Keep your PHP or SQL client, work with objects, or verify Git and OCI data.','View integrations']
])}
${head('quickstart','Get started locally')}
<p>Use a trusted Linux computer and Node.js 22.21.1. Open the repository root. The complete source ZIP includes the pinned dependency sources. With a fresh Git clone, start with <code>git submodule update --init</code>.</p>
${code(setup)}
<p>Launch a temporary registry, open the local address it prints and choose <strong>Verify &amp; download</strong>. Your browser checks a publisher signature, manifest and each file hash. Stop the demo with Ctrl+C.</p>
${code('npm run registry')}
${note('What runs on your computer','The demo starts a loopback Jet. You can inspect and download the signed packages without granting them permission to execute. For file backups or private apps, start the desktop Client with <code>npm run client</code>.')}
${head('map','Find the right guide')}
${table(['Goal','Start with','Try next'],[
    ['Post messages or co-edit a note',link('streams','Streams and Yjs'),link('identity','Passkeys and signing')],
    ['Build a stateful app',link('activities','Activities'),link('safescript','SafeScript handlers')],
    ['Keep data private',link('mysql','MySQL and SafeDB'),link('trust','Choose an operator or Safebox')],
    ['Verify a shared history',link('intercloud','Intercloud'),link('architecture','Host capabilities')],
    ['Sponsor execution',link('payments','Compute payments'),link('support','Proof and test limits')],
    ['Operate a Jet',link('operators','Manage the visitor dashboard'),link('domains','Approve alternate addresses')],
    ['Run an independent group',link('swarms','Choose peer discovery'),link('reservations','Reserve space')],
    ['License creative work',link('authors','Set daily allowances'),link('reservations','Protect an encrypted file')]
])}
<p>For browser tests install Chromium with <code>npx --no-install playwright install chromium</code>. Use util-linux for writer locks and workers. For the PHP checks install PHP 8.1 or later, PDO MySQL and the MariaDB command-line client.</p>
`,'start setup installation quickstart node');
page(intro,'architecture','Architecture','Who handles the data?',
    'Choose a network role, an execution environment and the evidence you need. Each decision answers a different question.',lab,`
${flow([['code','Client','Owns keys and private data'],['cloud','Jet','Routes requests and serves public work'],['db','Drop','Stores and retrieves opaque chunks']],'Network roles · a storage request')}
<p>The Client can run on an owner’s device, an explicitly trusted server or a verified confidential workload. A Jet can also run in a Safebox. Moving execution into a different environment does not grant permission to read a database or spend a budget.</p>
${head('choose','Map a workload to its checks')}
<div class="chooser"><label for="scenario">Choose a workload</label>
<select id="scenario"><option value="private">Local PHP checkout</option><option value="public">Public package registry</option><option value="remote">Confidential shared history</option><option value="store">Storage-only participant</option></select></div>
<div data-choice="private">${flow([['code','Client','Private SQL and object API'],['terminal','Trusted machine','PHP and Client share a host'],['key','Owner approval','Scoped tokens and local keys']],'Role → environment → verification')}</div>
<div data-choice="public">${flow([['cloud','Jet','Stores immutable packages'],['stack','Ordinary server','Serves the public directory'],['key','Independent browser','Verifies signatures and file hashes']],'Role → environment → verification')}</div>
<div data-choice="remote">${flow([['code','Client','Processes private state'],['lock','Safebox','Measured, approved workload'],['stack','Separate evidence','Attestation plus witnessed head']],'Role → environment → verification')}
${note('Hardware verification pending','The verifier requires genuine evidence for this path. It was not exercised on enclave hardware.','caution')}</div>
<div data-choice="store">${flow([['db','Drop','Handles encrypted chunks'],['terminal','Local process','Explicit disk quota'],['key','Authorized verifier','Checks retrieved bytes and integrity']],'Role → environment → verification')}</div>
${head('capabilities','Host capability matrix')}
<p>Each cell describes the maximum scope of a separately approved service. A new package receives none of these resources by being published. SafeScript itself sees only named, bounded snapshots and declared effects.</p>
${table(['Capability','Browser app','Jet','Drop','Authorized Client'],[
    ['Identity','Passkey session and scoped signing','Verify grants, use service identity','Own service identity only','Owner or delegated signing handles'],
    ['Streams','Read, post and watch within scope','Authorized metadata and signed messages','Assigned protocol metadata only','Authorized reads and writes'],
    ['State','Local cache and scoped API','Bounded public Activity state','Storage metadata only','Private SafeDB and app-specific state'],
    ['Objects','Selected files and granted objects','Public or encrypted references','Opaque chunks and integrity checks','Scoped plaintext and encrypted writes'],
    ['Intercloud','Observe or check signed data','Assigned voting and evidence','Bounded observation in eligible profiles','Verify or submit scoped commitments'],
    ['Payments','User-approved requests','Approved quotes and settlement','Protocol accounting only','Capped funding and service handles'],
    ['External I/O','Origin and permission policy','Named operations by grant','No app jobs','Named effects and journaled results'],
    ['Files and keys','Selected files, non-exportable keys','No private user files','No tenant keys','Only authorized resources']
])}
${note('Drops have no generic app runner','Storage participation never permits a third party to run arbitrary SafeScript jobs on a Drop. Browser access and worker execution also have separate limits.')}
<p>Read the ${link('trust','trust guide')} for provider policy and ${link('intercloud','Intercloud')} for scoped voting and finality.</p>
`,'role environment verification policy capabilities host matrix client jet drop', 'info');
page(intro,'trust','Trust & Safebox','Choose a trust boundary',
    'Decide who can see private inputs, which program may use them and how you will recognize a current result.','Hardware gate open',`
${head('ordinary','Operator-trusted Client')}
<p>Choose this path when the owner accepts that the operator controls the machine and can read its memory. Pin the TLS endpoint and executor key. Limit SQL roles and object prefixes even when the infrastructure is trusted.</p>
${flow([['key','Application','Authenticated HTTPS requests'],['terminal','Trusted server','PHP and the Client run together'],['db','Local services','MySQL and S3 stay on loopback']],'Explicit trust in the server operator')}
${head('safebox','Client inside a Safebox')}
<p>For confidential remote processing, place PHP, the Client and its private storage interfaces inside the approved workload. Bind fresh, independently verified evidence to the session, the endpoint’s TLS key, the executor, the package policy and the latest trusted state.</p>
${flow([['key','Owner','Fresh challenge and key policy'],['lock','Authenticated channel','TLS bound to verified evidence'],['db','Inside the Safebox','PHP → Client → local MySQL or S3']],'Proposed confidential deployment')}
<p>Release a scoped secret only after verifying the hardware chain, measurements, nonce, workload, expiry and head. Reject a mismatch or stale evidence. Keep native MySQL inside that boundary. A remote SQL connection would need a separately authenticated, encrypted transport bound to the attested workload.</p>
${note('MySQL compatibility has limits','The wire protocol alone supplies no workload attestation, query provenance or TLS. Never expose the local SQL or object service directly to the public internet.','caution')}
${head('decision','Select the evidence')}
${table(['Need','Choose','Still required'],[
    ['Private computation with an untrusted operator','Safebox evidence for an approved measured Client','Independent freshness policy and a secure channel'],
    ['Order public transitions across peers','Intercloud and independent replay','Data availability and explicit reader authorization'],
    ['Keep computation private and witness its history','Safebox plus Intercloud commitments','Bind the certified checkpoint to key release and the authorized workload']
])}
<p>The provider tests cover a real TLS operator path, delegated key release and refusal of missing or invalid evidence. The Nitro verifier pins the AWS trust root. A real enclave, hardware-bound key custody and a production evidence service remain unverified. No simulated success counts as attested execution.</p>
${code('node --test tests/activities/trust.test.cjs')}
${stored('docs/provider-trust.md','Integration contract')}
`,'enclave attestation certificate trusted server private remote provider tls hardware php mysql s3 nitro','caution');

page(intro,'support','Support matrix','What you can verify',
    'Use the last column to check the scope of each claim. These are controlled checks for the Safecloud 5 preview.','Engineering preview',`
${table(['Feature','Status','What the check covers'],[
    line('streams','Streams + SDK','Browser tested','Two enrolled Chromium profiles, signed events, live ACLs, subscriptions and restart. Trusted loopback Jet.'),
    line('streams','Yjs editing','Browser tested','Two profiles reconnect, merge and reopen after a restart. A revoked editor loses access to future events.'),
    line('activities','InterActivities',local,'Per-instance queues, signed journals, independent replay, crash recovery and compensation.'),
    line('safescript','SafeScript','Bounded profile','JS execution and PHP comparison of the portable phase values. No claim about arbitrary scripts.','info'),
    line('examples','Package registry',lab,'Independent publishers, version chains, real mirroring and verified downloads. No automatic admission.','info'),
    line('mysql','SafeDB v2',local,'Linux writer locks, encrypted pages, controlled migration, PDO and multiple Clients. SQL dialect limits apply.'),
    line('s3','Private S3 API',local,'Path-style signed object requests and paging with PHP and the AWS SDK. No AWS or R2 account required.'),
    line('git','Git view',source,'Actual Git import and history verification for a generated pack. Remote clone transport remains separate.','info'),
    line('ipfs','IPFS and IPNS',local,'An isolated Kubo process verifies add, fetch, pin and IPNS publication. Public reachability remains untested.'),
    line('docker','Docker and OCI',source,'Skopeo retrieves exact image bytes over HTTP. Durable multi-host tags and public deployment are outside the test.','info'),
    line('intercloud','Intercloud',lab,'Pinned scopes, two-phase certificates, partitions, evidence, recovery and epoch transitions under explicit assumptions.','info'),
    line('trust','Operator trust',local,'Pinned TLS and explicit delegation to a trusted provider. Operator access to memory is assumed.'),
    line('trust','Safebox','Hardware pending','Fresh hardware evidence required. Missing, wrong or simulated evidence is rejected.','caution'),
    line('payments','Compute charges','Local EVM','Real OpenClaiming contract and ERC-20 transfers on a disposable chain. No public-chain settlement.','info'),
    line('operators','Jet dashboard','Browser tested','Local manager, private and public views, CLI settings and Drop activity on desktop and mobile.'),
    line('domains','Origin continuity',lab,'Two approved HTTPS origins, separate passkeys, encrypted user vault and a restart. Independent DNS and TLS are required.','info'),
    line('swarms','Storage groups',lab,'Separate public and private topics on isolated discovery servers. Only explicitly shared free ciphertext can be read through another Jet.','info'),
    line('authors','Domain licensing',local,'Daily playback and Safebux limits on the issuing ledger. Publishers must enforce permits. No wallet settlement.'),
    line('reservations','Reserved capacity',lab,'Fair batch allocation and priority under a real browser quota. Connected inventories are required.','info'),
    line('deploy','Desktop Client','Linux tested','Browser, private apps, backup, optional Jet and Drop. Native Mac and Windows results depend on their runners.','info'),
    line('deploy','Public operations','External checks','Managed public DNS, public ACME, real publisher signatures and distribution review require the operator.','caution')
])}
${head('limits','How to interpret the results')}
<p>Successful controlled tests establish the behavior of those configurations. They cannot certify a production network, financial safety, arbitrary code isolation, global user counts or continuous availability. Review each active trust boundary and replay a representative failure before relying on it.</p>
${stored('VERIFICATION.md','Measured results and release gates')}
`,'testing coverage status verified support operating systems limits performance benchmarks','info');

page(apps,'examples','Examples','Run the examples',
    'Start with the setup guide, then run each command from the repository root. The examples use local services and disposable test identities.',local,`
<p>Install the ${link('index','pinned dependencies')} first. Only the desktop Client opens the default browser automatically. The Daybook and registry commands print local addresses for you to open.</p>
${example('daybook','Chat and collaborative editing',
    'Daybook uses the standard Jet APIs. Create passkeys in separate profiles, then send messages and edit the same note. For an automated run with temporary data, use <code>npm run test:daybook</code>.',
    'node examples/room/start.cjs ./daybook-data 7731','streams.html#enroll','Enroll both users')}
${example('pocket','Private documents and files',
    'Choose <strong>Apps</strong>, then open <strong>Pocket</strong>. Add a note, attach a small file, quit, reopen and download it. Use <strong>Tally</strong> to try a smaller signed Activity. Verify each journal from the dashboard.',
    'npm run client','activities.html','How the apps are isolated')}
${example('tickets','Reserve a ticket',
    'Inventory holds a ticket pending a debit. Seven credits pay for the first sale. Three remaining credits cannot buy a second ticket, so the wallet signs a refusal and inventory releases the hold.',
    'npm run market','activities.html#events','Retry and compensate')}
${example('registry','Browse a public registry',
    'Open the printed address. Compare the key under <strong>Publication details</strong>. Download a verified bundle from either publisher. The demo is public to readers of this temporary loopback Jet. Stop with Ctrl+C.',
    'npm run registry','activities.html#packages','Review an immutable package')}
${example('catalog','Publish a dataset',
    'A signed package contains four synthetic readings, the source, retrieval date, license, byte count, SHA-256 and CID. Two Jets independently serve the data. The observer measures each copy and the catalog Activity rejects mismatches. After both go offline, replay validates the two observations. Check again before relying on availability.',
    'npm run test:catalog','intercloud.html#properties','Interpret the evidence')}
${example('checkout','Issue an order receipt',
    'PHP commits an order via PDO. A separate SQL account reads the order, signs a local S3 upload and checks the returned bytes. The test also checks prefix limits and revocation.',
    'npm run test:checkout','s3.html','Use an S3 client')}
${example('dispatch','Schedule a delivery',
    'Dispatch commits an order before scheduling a named HTTPS operation. The test runs a local service, loses a reply, recovers the signed result and replays offline.',
    'node --test tests/activities/effects.test.cjs','safescript.html#effects','Authorize an effect')}
${example('paid','Pay for a computation',
    'Observe personal and sponsored attempts on a local EVM using the OpenClaiming contract. It needs no public account or real money.',
    'npm run test:evm\nnpm run test:compute','payments.html','Inspect the budget')}
${stored('docs/examples.md','Full walkthroughs')}
`,'chat collaborative Yjs Tally Daybook PHP Pocket catalog reservations market inventory wallet public dataset registry EVM');
page(apps,'streams','Streams & Yjs','Build a shared room',
    'Daybook combines signed chat with a Yjs note. The browser uses the standard Streams service on the Jet. The app needs no custom backend.','Two browser profiles tested',`
${head('enroll','Enroll Alice and Bob')}
<p>Run the local Linux example from your checkout. Use the same data directory and port on each restart.</p>
${code('node examples/room/start.cjs ./daybook-data 7731')}
<ol><li>Open the full printed URL in two separate browser profiles. Its fragment pins the public receipt key. Create a passkey for Alice in one profile and Bob in the other. Save their public enrollment files.</li>
<li>Check both public credentials with their owners. Stop the launcher with Ctrl+C. Restart with both enrollment files, adjusting the paths below if needed.</li></ol>
${code('node examples/room/start.cjs ./daybook-data 7731 "$HOME/Downloads/alice.json" "$HOME/Downloads/bob.json"')}
<p>Refresh Alice’s profile and sign in. Alice creates the room and grants Bob chat and edit access using <strong>Manage access</strong>. Refresh Bob’s page and sign him in. Switch Bob to read-only and test removal.</p>
${head('identity','Name the resource and the author')}
${table(['Field','Example','Meaning'],[
    ['<code>publisherId</code>','alice','The publishing principal who owns the namespace.'],
    ['<code>streamName</code>','projects/morning','The name within that publisher’s namespace.'],
    ['<code>byUserId</code>','bob','The author derived from a verified credential. An editor need not own the stream.']
])}
${head('sdk','Read, watch and post')}
<p>From the trusted Jet origin, load <code>js/ocp.js</code>, <code>js/identity-protocol.js</code>, <code>js/identity-client.js</code>, <code>socket.io.js</code> and <code>js/safecloud-sdk.js</code> in order. In a click handler pass the enrolled credential ID and the pinned receipt key. The example assumes the room already exists and grants the caller read, subscribe and post access.</p>
${code(`async function postUpdate(credentialId, receiptKey, render) {
  const scope = {
    publisherId: 'alice', streamName: 'projects/morning',
    operations: ['stream.read', 'stream.subscribe', 'stream.message']
  };
  const room = await SafecloudSDK.login({credentialId, scope, receiptKey});
  const stream = await room.read();
  const live = await room.watch(messages => {
    for (const m of messages) render(m.byUserId, m.content);
  });
  await room.post({type: 'Streams/chat/message', content: 'Meet at ten?'});
  const page = await room.query({limit: 8, byUserId: 'bob'});
  return {stream, page, close: async () => {
    live.stop();
    await room.logout();
  }};
}`,'Browser JavaScript')}
<p>Render content as text. Pass <code>page.cursor</code> into the next query to continue. The SDK signs durable mutations automatically and verifies original user intent and the Jet receipt separately. Pass an expected version for updates and access changes. The Jet resolves owner, inherited and direct grants and rechecks live subscriptions.</p>
${head('offline','Edit through a disconnect')}
<p>Load the room first. The Yjs adapter caches pending updates in encrypted browser storage and rejoins through the authorized feed. It processes missed records, merges updates and retries local edits. The Jet checks permission again when it receives each edit. Removing a user prevents later reads and writes. Information already seen cannot be recalled.</p>
${note('Visibility','The authorized Jet processes the room content. Encrypted browser storage protects the local pending queue. For data that must stay on the owner’s device, use the private Client vault.')}
${code('npm run test:sdk\nnpm run test:room\nnpm run test:daybook')}
${stored('web/room/daybook.js','Complete implementation')}
`,'messages chat Qbix byUserId publisherId streamName offline reconnect Yjs WebAuthn SDK');
page(apps,'identity','Identity & OCP','Authorize every action',
    'Sign in with a passkey, bind the session to a temporary signing key and let the SDK sign each durable operation.',local,`
${flow([['key','Passkey','Prove an enrolled identity'],['lock','Session','Bind a scoped browser key'],['code','OCP intent','Authorize one operation']],'From sign-in to a signed mutation')}
<p>The identity pilot keeps the user identifier stable through device-key rotation. Login verifies a challenge from the trusted relying party and binds a short-lived session to the browser’s non-exportable Ed25519 key. The passkey need not prompt on every message. A private key handle can still be used by compromised code on the same origin.</p>
${head('scope','Check an intent')}
<p>Bind the action to the exact resource, operation, request payload, intended authority, nonce and expiration. Include an expected version when the action depends on prior state. Preserve the original signature even after the Jet assigns ordering information. Derive the author from verified authority. A publisher name in a request cannot grant access.</p>
<p>Use OCP to delegate a particular operation to an enrolled key. Revoke the delegation or the session when it is no longer needed. Check read, write, administration, subscription, ephemeral send and delivery separately. Keep authentication cookies and key enrollment separate from arbitrary hosted applications.</p>
${head('evidence','Know what each proof says')}
${table(['Evidence','What it establishes','What you still need'],[
    ['Client signature','A signing key authorized these exact bytes.','An authenticated principal, safe UI and permission.'],
    ['OCP grant','The issuer authorized the stated scope and time window.','Current revocation, nonce and resource checks.'],
    ['Jet receipt','The Jet signed a result with ordering information.','Independent checks on execution and history.'],
    ['Independent replay','The supplied history produces the expected state under the pinned rules.','A trusted current head and available inputs.'],
    ['Intercloud certificate','The assigned quorum agreed on a commitment in a specific scope.','Evidence about hidden business rules and data availability.'],
    ['Safebox evidence','A genuine accepted attestation binds measurements to the session and workload.','Current state, approved policy and a secure release of keys.']
])}
${code('npm run test:identity\nnpm run test:secure-streams')}
${note('Separate payment approval','OCP authorizes operations. OpenClaiming pays for approved resources. A payment alone gives no rights to open a database or modify a stream.')}
`,'authorization scopes signing keys passkey session OCP login revocation roles proofs webauthn');

page(apps,'activities','Activities','State, events and recovery',
    'An Activity owns its state, version, signed journal and outbox. Deploy the same package more than once to give each instance its own history.',local,`
${flow([['key','Signed request','Actor, method and expected version'],['code','Activity','Check policy and run SafeScript'],['db','One local commit','State, journal and outbox']],'One mutation on one Activity')}
<p>The host serializes conflicting requests to the same Activity. Independent Activities share bounded worker pools. A round-robin queue and per-instance limits prevent one busy instance from filling every available slot. Queue saturation can reject new work.</p>
${head('packages','Publish and retrieve code')}
<p>The manifest references handler and frontend hashes. Each new version links to its predecessor. Anyone can publish to a Jet with the public package store enabled, subject to capacity limits. Check each publisher independently. A Jet can withhold a version. Compare peers and pin a minimum version when freshness matters.</p>
${code('node bin/client.js app build --source examples/activities/counter\nnpm run test:registry\nnpm run test:applications')}
<p>The public directory and deployment approval are independent. An authorized operator explicitly pins a package, its policy, its executor and isolated site and API origins. Opening an app pairs a browser key with a limited grant. The desktop ships only the two reviewed local apps.</p>
${head('vault','Use a private app vault')}
<p>In a paired Pocket tab, the SDK can access only the approved collection and objects. Each document write supplies the expected revision. A stale revision requires reading the changes and deciding how to merge them.</p>
${code(`async function remember() {
  const app = await SafecloudSDK.connectApp();
  try {
    const notes = app.db.collection('notes');
    const before = await notes.get('friday');
    await notes.set('friday', {label: 'Tickets', text: 'Print tickets'}, before.revision);
    const file = await app.storage.put(new TextEncoder().encode('Ticket 14'));
    return await app.storage.get(file.cid);
  } finally {
    app.close();
  }
}`,'Browser JavaScript')}
<p>The vault profile allows documents up to 8 KiB and objects up to 32 KiB. Private data stays on the Client. These limits apply to this profile, independently of the separate local S3 service.</p>
${head('events','Retry and compensate')}
<p>Reserve stock locally. Commit the outgoing debit with the hold. A receiver records each event identity with its outcome and can return the same signed result after a restart. Confirm a sale only after a verified acknowledgement. On a signed refusal, commit compensation and release the stock. A transport timeout leaves the hold pending until the outcome is known.</p>
${code('npm run market\nnode tests/activities/events-live.cjs')}
${head('recover','Restore a known head')}
<p>Back up the encrypted checkpoint and authorized package history. Recover the latest certified head independently, verify the restored root and replay before making a new writer active. A newer writer decision must fence the previous writer. A heartbeat failure alone cannot confer authority.</p>
${code('node tests/activities/recover-live.cjs\nnpm run bench:activities')}
${stored('docs/applications.md','CLI and deployment examples')}
`,'state activity outbox reserve compensation transactions worker concurrency package local app pocket document');
page(apps,'safescript','SafeScript','Write a deterministic method',
    'A method uses five SafeScript handlers and an automatic commit. Give the handlers only the immutable values they need.','Portable subset',`
${head('phases','Follow a signed counter change')}
${table(['Step','Inputs and result'],[
    ['WHEN','Read snapshots and named projections allowed by both deployment and actor. Return a record of reads or a condition.'],
    ['VALIDATE','Check the requested change against the previous state and reads. Return a boolean.'],
    ['PROPOSE','Return a new state and an application result. Do not mutate the snapshot.'],
    ['REQUIRE','Check the proposed state and all invariants. Return a boolean.'],
    ['Automatic commit','The InterActivity runtime applies the proposal to a staged copy.'],
    ['EMIT','Declare named events from the staged state. Only after success does the host commit the durable state, journal and outbox.']
])}
<p>This proposal is from the counter. The input and prior count arrive through explicit declarations.</p>
${code(`/**
 * @safescript 2.1
 * @needs input: Input
 * @needs reads: Reads
 */
const total = reads.before + input.delta;
return {state: {count: total}, result: {count: total}};`,'examples/activities/counter/propose.safe')}
${head('limits','Stay within the portable profile')}
<p>Use bounded JSON with safe integers, named properties, constants and simple conditions. A failed step discards the staged change. Workers have separate processes, limited heaps, deadlines and restricted Node permissions. Linux adds operating-system resource controls. The policy excludes ambient time, arbitrary network calls, filesystem access, secret keys and direct cross-Activity writes.</p>
<p>The conformance suite runs the pinned JavaScript engine and compares portable phase values with the PHP implementation. The PHP tool checks phase output. Full history verification also checks signatures, state roots and the ordering of every record.</p>
${code('npm run test:activities')}
${head('effects','Authorize a scheduled effect')}
<p>Approve a named operation at deployment. The host fixes the HTTPS endpoint, certificate key, permitted method, delay, expiry and callback authority. Sign an idempotent request after commit and authenticate the response. Persist the result as an explicit input. Deterministic replay consumes that record without contacting the service again.</p>
${note('Review code before admission','A restricted language limits what handlers can request. It cannot prove the host is trustworthy. See the <a href="architecture.html#capabilities">capability matrix</a>.')}
${stored('docs/effects.md','Dispatch configuration')}
`,'portable js php WHEN VALIDATE PROPOSE EMIT REQUIRE sandbox scheduling effects', 'info');

page(apps,'intercloud','Intercloud','Witness a shared history',
    'Intercloud assigns a voter set to a specific history. That group orders commitments. The application keeps the original rows, messages and replay inputs.',lab,`
${flow([['db','Authorized service','Keeps signed intent and the private opening'],['lock','Hiding commitment','A fresh secret salt protects guessable values'],['stack','Assigned voters','Certify a scoped order and retain evidence']],'What crosses the witness boundary')}
<p>Provision the trusted genesis, epoch roster, application scope and keys first. Check membership, randomness, prior commitments, prepare and confirmation certificates. Recheck certified membership changes from the trusted anchor. The four-voter pilot needs three matching votes at each phase under its stated fault assumptions.</p>
<p>Verification work is proportional to the assigned scope and its participants. Unrelated rooms do not need a common global order. A partition can stop progress. Do not lower the threshold or promote a stale writer when a peer disappears.</p>
${head('notifications','Decide when to show a message')}
<p>A witnessed local commit starts as provisional. An application can opt into provisional notifications or withhold history and live message delivery until certification. Access controls still apply as soon as the local change commits. Recheck the current subscription and recover missed events by cursor.</p>
${head('properties','Ask five different questions')}
${table(['Property','Check','Limit'],[
    ['Integrity','Recompute the content digest and compare the signed commitment.','Matching bytes can still contain a wrong answer.'],
    ['Validity','Replay public rules or check the approved private execution authority.','A quorum that sees only hashes cannot judge hidden business rules.'],
    ['Availability','Fetch and verify the actual data from independent stores.','A successful retrieval is a point-in-time observation.'],
    ['Freshness','Check a recent independently trusted head, writer epoch and clock.','An old signed record may still have a valid signature.'],
    ['Confidentiality','Keep plaintext and keys at approved endpoints. Encrypt objects and hide low-entropy commitments.','Sizes, access timing and repeated ciphertext can reveal metadata.']
])}
${head('watchers','Measure participation')}
<p>Count opportunities, verified votes, signer bytes and unique signed observations under the applicable roster. The watcher report keeps unknown balances empty. A missed vote does not prove misconduct or automatically authorize a payment or penalty.</p>
${code('npm run test:finality\nnpm run test:stream-proofs\nnpm run test:watchers')}
${note('Bounded deployment','The witnessed Streams integration uses at most eight configured streams and 64 decisions in a pinned scope. Its local test network requires explicit operational setup. Public membership, unbounded retention and production-scale throughput remain open.','caution')}
${stored('docs/stream-proofs.md','Provisioning and proof checks')}
`,'BFT threshold quorum proof witness evidence finality freshness privacy data availability watchers scoped consensus','info');
page(apps,'payments','Compute payments','Pay for bounded work',
    'Use OpenClaiming for individual or sponsored attempts. The executor checks the price, the caller’s budget and actual settlement before it starts the handler.','Local EVM verified',`
${flow([['code','Request a quote','Sign a specific job and prior version'],['key','Approve a cap','Bind payer, price and next watermark'],['bolt','Confirm settlement','Check the transfer before execution']],'One paid attempt')}
<p>Pin the chain, token, deployed contract code, payer, recipient and confirmation policy. A quote commits to the request and the cumulative spend before and after the purchase. The payer approves that assignment and a payment authorization. The host checks the confirmed transaction, calldata, token transfer and recipient.</p>
${head('retry','Retry the same attempt')}
<p>An approved attempt can consume its price even if a business rule rejects the action. The same signed request can be retried without paying again. A new nonce is a new purchase. After an uncertain broadcast, recover the original transaction and reconcile its receipt before accepting more work on that payment line.</p>
${head('sponsor','Share a budget')}
<p>Use a single ledger writer across the sponsored Activities. Set a total cap and a per-user amount and attempt quota. Concurrent approvals using the same prior cumulative amount compete for one valid increase. A stale approval requires a new quote and approval.</p>
${code('npm run test:evm\nnpm run test:compute')}
${head('accounting','Keep the accounts separate')}
${table(['Item','Source of evidence'],[
    ['Service fee','An authenticated job, agreed price and verified payment event.'],
    ['Infrastructure expense','A separately approved agreement and measured resource use.'],
    ['Stake or forfeiture','Explicit rules, adjudicated evidence and an authorized settlement. The tested profile performs no automatic slashing.']
])}
${note('Test funds only','The example deploys a real contract and ERC-20 token on a disposable loopback EVM. It does not exercise public funds, gas economics or public-chain finality.','caution')}
${stored('examples/activities/compute.cjs','Runnable example')}
`,'sponsor budget stake OpenClaiming quotes billing payment settlement ERC20 quotas blockchain watermarks compute','info');
page(integrations,'integrations','Choose a connector','Connect existing tools',
    'Choose the interface your application already speaks. Keep the Client close to private data and make trust and credentials explicit.',source,`
${cards([
    ['db','PHP and SQL','mysql.html','Connect a local PDO application to a named private SafeDB tenant.','Use MySQL'],
    ['stack','S3-compatible objects','s3.html','Store receipts by prefix with an expiring local signing credential.','Use the object API'],
    ['code','Git snapshots','git.html','Verify a generated Git object pack and recover a file by revision.','Inspect history'],
    ['cloud','IPFS and IPNS','ipfs.html','Test pinning and name publication with an isolated Kubo node.','Work with CIDs'],
    ['plug','Docker and OCI','docker.html','Exercise the registry adapter with encrypted layers and exact digests.','Check an image'],
    ['key','Trust environments','trust.html','Choose between local, operator-trusted and confidential execution.','Compare trust paths']
])}
${head('checkout','Follow a complete integration')}
<p>A local application issues an order through PDO and commits it. A different account reads the order and signs an S3 upload within the <code>checkout/</code> prefix. The test retrieves the same bytes, exercises pagination, kills the object service and confirms revocation after restart.</p>
${code('npm run test:checkout')}
<p>This is a two-step workflow. If the object store is down, retry the receipt operation for the committed order without repeating the purchase. The local MySQL and S3 roles use separate credentials and encryption domains.</p>
`,'connector PHP adapter migration existing applications tools','info');

page(integrations,'mysql','MySQL & SafeDB','Keep SQL in the Client',
    'Use a familiar local MySQL connection to work with a scoped SafeDB database. The Client holds the encryption keys and enforces the account’s permissions.',local,`
${flow([['code','PHP or CLI','Named user and scoped token'],['db','Private Client','SQL sessions and encrypted pages'],['cloud','Optional replicas','Encrypted objects through Jets and Drops']],'From a local query to an encrypted snapshot')}
${head('pdo','Exercise a real PDO connection')}
<p>Install PHP CLI with PDO MySQL and a MariaDB command-line client. The example creates a private temporary directory, issues a short-lived application password and starts a loopback listener. The scripts check native prepares, Unicode, savepoints, a killed transaction, restart and account revocation.</p>
${code('npm run test:client-mysql\nnpm run test:checkout')}
<p>For your own application create the tenant with <code>safecloud-client db init</code>. Grant <code>admin</code> only for schema setup, <code>write</code> for approved mutations or <code>read</code> for queries. Store credentials outside the tenant directory. An OCP login challenge is available on a separate optional listener.</p>
${note('Local transport only','The tested MySQL wire subset has no native TLS or workload proof. Keep it on loopback in a trusted environment. It does not implement every server feature or SQL dialect extension.','caution')}
${head('transactions','Plan for concurrent access')}
<p>Each database has one local writer. Sessions support READ COMMITTED, REPEATABLE READ and a conservative SERIALIZABLE mode. Expect conflicts and retry whole transactions when appropriate. Snapshots retain earlier versions. Bound transaction, history, index and result sizes so that a slow reader cannot consume unlimited memory.</p>
<p>The storage engine uses a write-ahead log, immutable column pages and an atomic manifest. Index scans, zone maps and batch aggregates support bounded reads. The engine can re-encode changed pages and reuse unchanged encrypted objects in a replica.</p>
${head('share','Share a projection')}
<p>Authenticate the recipient key. Grant only the permitted column keys using stable storage identities and epochs. Materialize row subsets separately. A reader may send a signed encrypted update to an authorized primary. The primary verifies the grant, nonce, row state, writer epoch and version before applying it. Rotate keys on expiry or revocation to protect future data.</p>
${code('npm run test:db-replication\nnpm run bench:safedb')}
<p>A local commit, a replicated snapshot and a certified writer decision are separate events. An asynchronous publication can still be pending when the machine fails. Keep independent backups and trusted heads.</p>
${stored('docs/client-databases.md','Provisioning, sharing and recovery')}
`,'SQL mysql mysql2 mariaDB PDO server transactions database grants MVCC SafeDB php replication recovery');
page(integrations,'s3','S3 & R2','Use S3-compatible storage',
    'A Client can serve private objects to local applications. A Drop can separately use S3-compatible storage for encrypted chunks.',local,`
${table(['Path','Credentials','Boundary'],[
    ['PHP or AWS SDK → Client','Local expiring access file for a bucket and prefix','The Client decrypts authorized objects. The API stays on loopback.'],
    ['Drop → S3 or R2','Operator-provisioned provider credentials for one bucket','The backend handles opaque chunks. Protect the account and audit provider access separately.']
])}
${head('request','Store a receipt')}
<p>Use <code>npm run test:checkout</code> for a temporary store. In your own integration, provide the scoped access file path through <code>RECEIPT_FILE</code> and choose the actual loopback port. The following code assumes the receipt service is already running on port 19330.</p>
${code(`const fs = require('node:fs');
const {S3Client, ListObjectsV2Command} = require('@aws-sdk/client-s3');
const grant = JSON.parse(fs.readFileSync(process.env.RECEIPT_FILE));
const client = new S3Client({
  endpoint: 'http://127.0.0.1:19330',
  forcePathStyle: true, region: grant.region, credentials: grant
});
client.send(new ListObjectsV2Command({
  Bucket: grant.bucket, Prefix: grant.prefix
})).then(page => console.log(page.Contents))
  .finally(() => client.destroy());`,'Node.js')}
<p>Use SigV4 with a signed payload hash, region <code>us-east-1</code> and path-style addressing. A read grant permits GET, HEAD and paginated ListObjectsV2 within its prefix. Write adds PUT and DELETE. The small local profile limits each object to 256 KiB and each bucket to 32 MiB of live data or 1,024 objects.</p>
${note('Provider checks remain separate','The local test uses the official JavaScript AWS SDK, PHP requests and the Safecloud S3 backend. An external AWS or Cloudflare R2 account was not used. Multipart uploads, presigned links, ranges and public ACLs are outside the local profile.','caution')}
${code('node tests/storage_s3.test.js\nnpm run test:checkout')}
${stored('docs/s3-client.md','End-to-end checkout and prefix credentials')}
`,'objects R2 AWS S3 service access grant cloudflare receipt prefix sigv4');

page(integrations,'git','Git','Read snapshots with Git',
    'Materialize an authorized history as ordinary Git objects. You can check their format and content using the Git CLI.',source,`
${table(['Safecloud input','Git representation'],[
    ['Authorized file contents','Blob with the exact reassembled bytes.'],
    ['Directory manifest','Tree with byte-sorted names, modes and object identifiers.'],
    ['Ordered sync message','Commit with a parent reference, timestamp, author and sync ordinal.']
])}
${head('check','Check an imported history')}
<p>Install Git and tar, then run the tests below. The integration builds a pack, imports it with <code>git index-pack --strict</code>, checks the database with <code>git fsck --full --strict</code> and reads a nested file from the second commit. It covers UTF-8 names and directory ordering.</p>
${code('node tests/backup/test-git-view.js\nnode tests/roadmap/compatibility.cjs')}
${note('Protect the exported objects','Once materialized, the selected file bytes are ordinary plaintext Git data. Choose a private destination. Readers can retain an exported copy after access changes.')}
<p>This check covers the local Git view. Remote clone and push, a production backup transport and hosting an arbitrary Git server require separate integration.</p>
${stored('classes/Safecloud/Backup/GitView.js','Implementation')}
`,'git objects blob tree commit packfile backup snapshot','info');
page(integrations,'ipfs','IPFS & IPNS','Check content with IPFS',
    'Add public bytes, retrieve them by CID and maintain a mutable IPNS name through a Kubo node you control.',local,`
${head('kubo','Test with an isolated Kubo node')}
<p>Install a verified Kubo 0.43.2 binary as <code>ipfs</code> in your PATH. Run the integration script in Bash. It creates a temporary repository, checks for loopback-only addresses and empty bootstrap peers, disables routing and removes the test repository on exit.</p>
${code('bash scripts/verify-kubo.sh')}
<p>The integration verifies the node identity response, adds a file, retrieves the original bytes, pins and unpins it and publishes through a temporary IPNS key. The ordinary adapter test also exercises local HTTP routes and the pinning service response format.</p>
${code('node tests/ipfs.test.js')}
${head('meaning','Know what a CID proves')}
<p>A CID identifies the encoded content addressed by its codec and digest. Check the exact representation you intend to verify. An IPNS name can change. Verify the name authority and a current record, then fetch and check the referenced content.</p>
${note('Use only authorized content','A pin is a retention request. It cannot guarantee another node will serve the content later. Keep Kubo administration private and avoid sending private plaintext to public content services.')}
<p>For a local signed record with an explicit license, raw CID and SHA-256, use the <a href="examples.html#catalog">dataset example</a>.</p>
`,'kubo ipns pinning content CID provider availability');
page(integrations,'docker','Docker & OCI','Check an OCI image',
    'Use the local registry adapter to preserve the exact manifest bytes and recover encrypted layers by digest.',source,`
${flow([['code','OCI client','Manifest and blob requests'],['stack','Local adapter','Checks digests and splits layers'],['lock','Content store','Holds encrypted chunks']],'One isolated OCI repository')}
<p>Install Git, tar and Skopeo. The interoperability test builds a small non-executable text layer, an OCI configuration and a manifest. Skopeo reads the local HTTP endpoint and copies the image into a temporary directory. The test checks the manifest, configuration and compressed layer byte for byte.</p>
${code('SAFECLOUD_SKOPEO="$(command -v skopeo)" node tests/roadmap/compatibility.cjs')}
<p>Use immutable digest references when choosing what to deploy. Manifest whitespace is significant because a digest commits to the original bytes. A tag can change. A known digest still needs a trusted provenance or signature policy before running an image.</p>
${note('What the example leaves out','The isolated adapter uses an in-memory tag index and a local encrypted filesystem store. The test exercises the OCI HTTP path with Skopeo. It does not start Docker, execute an image or provide a durable multi-tenant registry.','caution')}
${stored('classes/Safecloud/ContainerRegistry.js','Registry adapter')}
`,'containers skopeo image manifest docker hub registry','info');
page(ops,'deploy','Desktop & Jet','Run the Client or a Jet',
    'Choose the desktop Client for private apps and backups. Use the separate Jet program for operator-managed network services.','Preview builds',`
${head('downloads','Download the right package')}
<p>Check the artifact’s checksum, build origin and publisher signature before launching. The native workflow creates beta packages after all required jobs pass. See the <a href="${downloads}" target="_blank" rel="noreferrer">release page</a> for published files. A source ZIP contains the repository and requires a build.</p>
${table(['Computer','Desktop archive','Start'],[
    ['macOS 13 or later','Apple Silicon arm64 or Intel x64 ZIP','Extract Safecloud.app, move it to Applications and open it. Native builds include a menu bar control.'],
    ['Windows x64','Per-user Setup.exe or portable ZIP','Use the Start menu or extract all three executables and open Safecloud.exe.'],
    ['Linux','x64 or arm64 tar.gz','Extract and run <code>./install.sh</code>. Use the application menu. Use glibc 2.33 or later, libstdc++ from GCC 11 or later, xdg-utils, util-linux and a browser.']
])}
<p>On first launch a private browser link connects to a loopback service. Use <strong>Quit</strong> in the dashboard. Reopening the app reuses a verified instance. The optional Jet and storage Drop are initially off. Select <strong>Network</strong> to start them. Neither is required for private apps or manual file backups.</p>
${note('Distribution checks','CI Mac builds use ad hoc signatures and Windows beta builds are unsigned. Real Developer ID notarization, Authenticode signatures and Linux maintainer signatures require the release owner. Review <code>docs/release-signing.md</code>.','caution')}
${head('local','Try a local build')}
<p>Install the dependencies listed in the <a href="index.html#quickstart">quickstart</a>. Use the exact pinned Node release and the native build toolchain for your OS.</p>
${code('npm run build:native\nnpm run test:desktop-apps:native\nnpm run client')}
${head('directory','Discover registered Jets')}
<p>For an operator-managed directory, place <code>public-directory.json</code> in the desktop account data folder. Set <code>peer</code> to the exact HTTPS Jet origin and <code>registrarKey</code> to an independently authenticated Ed25519 public key in hex. Choose <strong>Network → Verify directory</strong>. The Client checks the registrar signature, lifetime and latest local timestamp. Listed endpoints are contacted only when you select them.</p>
${code('npm run test:directory')}
${head('deployment','Operator boundaries')}
<p>Managed naming uses a key-bound hostname, a signed registration challenge and proof of control. DNS-only activation precedes origin TLS and edge verification. A registered name confers no right to run code, view data or join a voting group. Operators can use their own domains. Distinguish HTTPS bootstrap addresses from peer-to-peer discovery.</p>
<p>Use explicit configuration, keep administrative and Client routes private and separate tenant origins. The tested registrar, DNS provider contracts and local TLS paths still need public operator review before deployment. Do not use the desktop trial Jet as a public service.</p>
${stored('docs/jet-registration.md','Managed naming and rollout requirements')}
`,'downloads desktop installation macOS Windows Linux build Jet Cloudflare Caddy ACME DNS directory networking release sign beta','info');
require('./operations.cjs')(page,ops);
module.exports=sections;
