'use strict';

var NetworkBootstrap = require('../classes/Safecloud/NetworkBootstrap');

var passed = 0, failed = 0;
function assert(cond, msg) {
    if (cond) { passed++; process.stdout.write('  \x1b[32m✓\x1b[0m ' + msg + '\n'); }
    else { failed++; process.stdout.write('  \x1b[31m✗\x1b[0m ' + msg + '\n'); }
}

// ─── init ────────────────────────────────────────────────────────────────────
console.log('\n── init ──');

NetworkBootstrap.init({});
assert(NetworkBootstrap.mode() === 'public', 'default mode is public');
assert(NetworkBootstrap.networkId() === 'safecloud-public-v1', 'default networkId');

NetworkBootstrap.init({ mode: 'private', privateJetUrl: 'https://my-jet.local:8080' });
assert(NetworkBootstrap.mode() === 'private', 'private mode set');

NetworkBootstrap.init({
    mode: 'hybrid',
    networkId: 'test-net',
    embedBase: 'https://embed.test.local',
    directoryTtlMs: 30000,
    connectTimeoutMs: 2000,
    maxRetries: 5
});
assert(NetworkBootstrap.mode() === 'hybrid', 'hybrid mode set');
assert(NetworkBootstrap.networkId() === 'test-net', 'custom networkId');

// ─── getJetList (public mode) ────────────────────────────────────────────────
console.log('\n── getJetList (public) ──');

NetworkBootstrap.init({
    mode: 'public',
    bootstrapList: [
        { url: 'https://jet1.test', region: 'us-east' },
        { url: 'https://jet2.test', region: 'eu-west' },
        { url: 'https://jet3.test', region: 'ap-southeast' }
    ]
});

var jets = NetworkBootstrap.getJetList();
assert(jets.length === 3, 'returns all 3 bootstrap jets');
assert(jets.every(function (j) { return j.url && j.region; }), 'all jets have url and region');

// Region preference
var regionJets = NetworkBootstrap.getJetList({ preferRegion: 'eu-west' });
assert(regionJets[0].region === 'eu-west', 'eu-west preferred first');

// ─── getJetList (private mode) ───────────────────────────────────────────────
console.log('\n── getJetList (private) ──');

NetworkBootstrap.init({ mode: 'private', privateJetUrl: 'https://my-jet.local:8080' });
var privateJets = NetworkBootstrap.getJetList();
assert(privateJets.length === 1, 'private mode returns 1 Jet');
assert(privateJets[0].url === 'https://my-jet.local:8080', 'private Jet URL correct');
assert(privateJets[0].region === 'local', 'private Jet region is local');

// Private mode without URL throws
NetworkBootstrap.init({ mode: 'private' });
var threw = false;
try { NetworkBootstrap.getJetList(); } catch (e) { threw = true; }
assert(threw, 'private mode without URL throws');

// ─── directory management ────────────────────────────────────────────────────
console.log('\n── directory ──');

NetworkBootstrap.init({
    mode: 'public',
    bootstrapList: [{ url: 'https://bootstrap.test', region: 'us-east' }],
    directoryTtlMs: 60000
});

assert(NetworkBootstrap.isDirectoryFresh() === false, 'no directory initially');

NetworkBootstrap.updateDirectory([
    { url: 'https://jet-a.test', region: 'us-east', jetId: 'aaa' },
    { url: 'https://jet-b.test', region: 'eu-west', jetId: 'bbb' },
    { url: 'https://jet-c.test', region: 'ap-southeast', jetId: 'ccc' }
]);

assert(NetworkBootstrap.isDirectoryFresh() === true, 'directory is fresh after update');

var withDir = NetworkBootstrap.getJetList();
assert(withDir.length === 4, '3 directory + 1 bootstrap (deduped)');

// Directory Jets should appear (in some order)
var urls = withDir.map(function (j) { return j.url; });
assert(urls.indexOf('https://jet-a.test') !== -1, 'directory jet-a present');
assert(urls.indexOf('https://jet-b.test') !== -1, 'directory jet-b present');
assert(urls.indexOf('https://jet-c.test') !== -1, 'directory jet-c present');
assert(urls.indexOf('https://bootstrap.test') !== -1, 'bootstrap jet still present');

// Invalid directory
NetworkBootstrap.updateDirectory('not an array');
// Should still have previous directory since invalid input is ignored
assert(NetworkBootstrap.isDirectoryFresh() === true, 'invalid update ignored');

// ─── cache management ────────────────────────────────────────────────────────
console.log('\n── cache ──');

NetworkBootstrap.init({
    mode: 'public',
    bootstrapList: [{ url: 'https://bootstrap.test', region: 'us-east' }]
});

NetworkBootstrap.cacheJet({ url: 'https://cached-1.test', region: 'us-west' });
NetworkBootstrap.cacheJet({ url: 'https://cached-2.test', region: 'eu-central' });
// Duplicate should be ignored
NetworkBootstrap.cacheJet({ url: 'https://cached-1.test', region: 'us-west' });

var cachedList = NetworkBootstrap.getJetList();
assert(cachedList.length === 3, '2 cached + 1 bootstrap');

NetworkBootstrap.uncacheJet('https://cached-1.test');
var afterUncache = NetworkBootstrap.getJetList();
assert(afterUncache.length === 2, '1 cached + 1 bootstrap after uncache');

// Cache null/undefined
NetworkBootstrap.cacheJet(null);
NetworkBootstrap.cacheJet({});
assert(NetworkBootstrap.getJetList().length === 2, 'null/empty cache ignored');

// ─── embed URL ───────────────────────────────────────────────────────────────
console.log('\n── embed URL ──');

NetworkBootstrap.init({ embedBase: 'https://embed.safecloud.test' });

var embedUrl = NetworkBootstrap.embedUrl('QmAbCdEf123');
assert(embedUrl === 'https://embed.safecloud.test/player/QmAbCdEf123', 'embed URL correct');

var customEmbed = NetworkBootstrap.embedUrl('QmXyz', { embedBase: 'https://custom.embed' });
assert(customEmbed === 'https://custom.embed/player/QmXyz', 'custom embed base works');

// Special characters in CID
var specialEmbed = NetworkBootstrap.embedUrl('cid/with spaces&chars');
assert(specialEmbed.indexOf('cid%2Fwith%20spaces%26chars') !== -1, 'special chars encoded');

// ─── embed snippet ───────────────────────────────────────────────────────────
console.log('\n── embed snippet ──');

var snippet = NetworkBootstrap.embedSnippet('QmTest123');
assert(snippet.indexOf('<iframe') !== -1, 'snippet is an iframe');
assert(snippet.indexOf('src="https://embed.safecloud.test/player/QmTest123"') !== -1, 'snippet src correct');
assert(snippet.indexOf('width="640"') !== -1, 'default width 640');
assert(snippet.indexOf('height="360"') !== -1, 'default height 360');
assert(snippet.indexOf('allowfullscreen') !== -1, 'allowfullscreen present');

var customSnippet = NetworkBootstrap.embedSnippet('QmTest', { width: 1920, height: 1080 });
assert(customSnippet.indexOf('width="1920"') !== -1, 'custom width');
assert(customSnippet.indexOf('height="1080"') !== -1, 'custom height');

// XSS in CID should be escaped
var xssSnippet = NetworkBootstrap.embedSnippet('"><script>alert(1)</script>');
assert(xssSnippet.indexOf('<script>') === -1, 'XSS in CID escaped');

// ─── serialize / restore ─────────────────────────────────────────────────────
console.log('\n── serialize / restore ──');

NetworkBootstrap.init({ mode: 'public', bootstrapList: [] });
NetworkBootstrap.cacheJet({ url: 'https://saved.test', region: 'us' });
NetworkBootstrap.updateDirectory([{ url: 'https://dir.test', region: 'eu', jetId: 'x' }]);

var snapshot = NetworkBootstrap.serialize();
assert(snapshot.cachedJets.length >= 1, 'snapshot has cached jets');
assert(snapshot.directory.length === 1, 'snapshot has directory');
assert(snapshot.networkId === 'safecloud-public-v1', 'snapshot has networkId');
assert(typeof snapshot.directoryFetchedAt === 'number', 'snapshot has timestamp');

// Clear and restore
NetworkBootstrap.init({ mode: 'public', bootstrapList: [] });
assert(NetworkBootstrap.getJetList().length === 0, 'clean after re-init');

NetworkBootstrap.restore(snapshot);
assert(NetworkBootstrap.getJetList().length >= 1, 'restored jets available');

// Restore null/undefined
NetworkBootstrap.restore(null);
NetworkBootstrap.restore(undefined);
assert(true, 'null/undefined restore handled');

// ─── stats ───────────────────────────────────────────────────────────────────
console.log('\n── stats ──');

NetworkBootstrap.init({
    mode: 'public',
    bootstrapList: [
        { url: 'https://a.test', region: 'us' },
        { url: 'https://b.test', region: 'eu' }
    ],
    embedBase: 'https://embed.test'
});

var stats = NetworkBootstrap.stats();
assert(stats.mode === 'public', 'stats mode');
assert(stats.bootstrapCount === 2, 'stats bootstrap count');
assert(stats.directoryCount === 0, 'stats directory count (empty)');
assert(stats.cachedJetCount === 0, 'stats cached count (empty)');
assert(stats.directoryFresh === false, 'stats directory not fresh');
assert(stats.embedBase === 'https://embed.test', 'stats embed base');
assert(stats.networkId === 'safecloud-public-v1', 'stats networkId');

// ─── bootstrapList accessor ─────────────────────────────────────────────────
console.log('\n── bootstrapList ──');

var bl = NetworkBootstrap.bootstrapList();
assert(bl.length === 2, 'bootstrapList returns copy');
bl.push({ url: 'injected' });
assert(NetworkBootstrap.bootstrapList().length === 2, 'mutation does not affect internal list');

console.log('\n' + '='.repeat(50));
console.log('NetworkBootstrap: ' + passed + ' passed, ' + failed + ' failed');
process.exit(failed > 0 ? 1 : 0);
