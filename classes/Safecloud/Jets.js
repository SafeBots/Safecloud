"use strict";
/* jshint node:true */
/**
 * Q.Safecloud.Jets — Jet server (Node.js).
 *
 * Exposes:
 *   Q.Safecloud.Jets.listen(options)          — start HTTP + socket.io
 *   Q.Safecloud.Jets.callDrop(drop,...)       — emit to a Drop socket, await ack
 *   Q.Safecloud.Jets.selectDrops(cids, opts)  — delegate to Q.Safecloud.Router
 *   Q.Safecloud.Jets.verifySubtreeGrant(...)  — OCP Role A verification
 *   Q.Safecloud.Jets.verifyStreamAccess(...)  — Streams read-level gate
 *   Q.Safecloud.Jets.buildMerkleProofs(...)   — attach proofs to get responses
 *   Q.Safecloud.Jets._checkPayerBalance(...)  — ERC-20 balance pre-screen
 *   Q.Safecloud.Jets._evmProvider(chainId)    — lazy ethers provider
 *   Q.Safecloud.Jets._reconcileDropInventory  — Prolly tree reconciliation
 *   Q.Safecloud.Jets._attachBloomFilter       — deserialise + cache Bloom filter
 *   Q.Safecloud.Jets.WasmRunner               — WASM execution engine
 *   Q.Safecloud.Jets.WasmRunner.execute(opts) — run a handler, return envelope+receipt
 *   Q.Safecloud.Jets.WasmRunner.executeByRoute(appCid,method,path,opts) — route-based
 *   Q.Safecloud.Jets.WasmRunner.executeByName(appCid,name,opts)  — named handler
 *   Q.Safecloud.Jets.WasmRunner.loadManifest(appCid) — fetch+cache app manifest
 *   Q.Safecloud.Jets.WasmRunner.walkChain(appCid,limit) — walk receipt chain
 *
 * Internal state (module-private):
 *   Q.Safecloud.Drops            — dropId → drop record
 *   _socketToDropId       — socketId → dropId
 *   _dropProllyStores     — dropId → in-memory Prolly node store
 *   _providers            — chainId → ethers.JsonRpcProvider
 *   _balanceCache         — chainId → payer → token → { balance, cachedAt }
 *   _cidIndex             — rootCid → { linkPath → Array<cidString> }  (from PUT)
 *
 * @class Q.Safecloud.Jets
 * @static
 */

var Q         = require('Q');

// Q.Data — same missing-wiring bug as Q.Crypto below: classes/Q/Data.js
// fully implements canonicalize/RAWtoDER/DERToRAW/digest/etc. but never
// self-attaches to the global Q.Data, and nothing else requires it either.
// Q.Crypto/Crypto.js only keeps a private local reference to it, which does
// NOT satisfy Client.js's own top-level `var Data = Q.Data;` capture (below)
// or OpenClaim.js's runtime `Q.Data.canonicalize(...)` calls — both need the
// global. Must run before require('./Client').
if (!Q.Data) {
    Q.Data = require('Q/Data');
}

// Q.Crypto / Q.Crypto.OpenClaim / Q.Crypto.OpenClaim.EVM — nothing in the
// platform ever requires classes/Q/Crypto.js on its own, so Q.Crypto was
// always undefined server-side, even though the file fully implements
// ES256/EIP712 sign/verify/delegate. Client.js (required below) captures
// `Q.Crypto` into a top-level local var at its own require-time, so this
// must run first, before require('./Client'). Without it, every delegation
// check in this file (and in Client.js) throws "Cannot read properties of
// undefined (reading 'verify'/'OpenClaim')".
if (!Q.Crypto) {
    Q.Crypto = require('Q/Crypto');
}
if (!Q.Crypto.OpenClaim) {
    require('Q/Crypto/OpenClaim'); // self-attaches Q.Crypto.OpenClaim
}
if (!Q.Crypto.OpenClaim.EVM) {
    try {
        require('Q/Crypto/OpenClaim/EVM'); // self-attaches Q.Crypto.OpenClaim.EVM
    } catch (e) {
        // EVM payment-token verification unavailable — non-fatal, see below
    }
}

var ethers;
try {
    ethers = require('ethers');
} catch (e) {
    throw new Error(
        'Safecloud: "ethers" package not found. Run `npm install` in the Safecloud plugin directory.\n'
        + '  cd plugins/Safecloud && npm install\n'
        + '  (ethers is required even in signature-only mode for wallet generation and token signing)'
    );
}
var _bounded    = require('./Jets/_bounded.js');
var WasmRunner  = require('./Jets/WasmRunner');
var crypto      = require('crypto');
var express     = require('express');

// Server-side Safe layer helpers (same plugin, sibling files)
var Safecloud_Client = require('./Client');
var Safecloud_Drops  = require('./Drops');

// JetSwarm (Jet-to-Jet peering) is optional/experimental (Safecloud.swarm.enabled,
// default false) and depends on hyperswarm, which pulls in the native udx-native
// addon. That native addon can fail to load (missing prebuilt binary for this
// platform, no build toolchain, etc.) — since swarm is opt-in, that failure must
// not take down the rest of Safecloud (ethers, ES256/EIP712, single-Jet mode).
var JetSwarm;
try {
    JetSwarm = require('./JetSwarm');
} catch (e) {
    JetSwarm = null;
    Q.log('Q.Safecloud.Jets: JetSwarm unavailable (' + e.message + ') — '
        + 'swarm/peering disabled; single-Jet mode is unaffected', 'Safecloud');
}

// Safecloud 3.3 — IPFS/IPNS support (optional, default off)
// Both modules are always required so they are available for listen() to
// initialise; they no-op when Safecloud.ipfs.enabled is false.
var Safecloud_Ipfs;
var Safecloud_Ipns;
try {
    Safecloud_Ipfs = require('./Ipfs');
    Safecloud_Ipns = require('./Ipns');
} catch (e) {
    Safecloud_Ipfs = null;
    Safecloud_Ipns = null;
    Q.log('Q.Safecloud.Jets: IPFS/IPNS modules unavailable (' + e.message + ') — '
        + 'IPFS pinning disabled', 'Safecloud');
}

// Safecloud 3.4 — S3-compatible Drop storage backend (optional, default off)
// Loaded lazily in listen() when Safecloud.storage.backend !== "indexeddb".
// LOCAL_DROP_ID is the synthetic drop record used when the Jet itself stores
// chunks via the configured backend instead of routing to browser Drop nodes.
var LOCAL_DROP_ID = '__local_s3__';

// Platform dependencies — loaded lazily where noted
// var Streams = Q.require('Streams');  // lazy: only when streamId present

Q.makeEventEmitter(Safecloud_Jets);
module.exports = Safecloud_Jets;

// ── Server-fragment store (split-entropy, Patent #1 trusted server T) ────
// The Jet holds one random entropy fragment per rootCid — NOT a decryption
// key. The fragment is one of two HKDF inputs; the other travels in the URL.
// Neither alone decrypts anything. The Jet releases its fragment via HTTP,
// optionally gated by rate limiting, payment proof, or device attestation.
// In-memory for now; production: persist to DB with TTL.
// rootCid → hex string. Bounded so a long-running Jet doesn't accumulate
// fragments from every video ever uploaded.
var _serverFragments = new _bounded.BoundedMap({ max: 100000, ttlMs: 604800000 }); // 7d TTL

// ── Root key store (pay-per-minute, Safecloud 3.5) ────────────────────────
// For pay-per-minute / pay-per-second streams the Jet holds the stream root
// encryption key server-side.  Unlike _serverFragments (which is HKDF input
// only), this IS the full key — it must never leave the Jet.  The Jet issues
// only per-chunk *derived* keys (see KeyIssuance.deriveChunkKey) to paying
// clients, so individual chunk keys cannot reconstruct the root.
// rootCid → { key: Buffer(32), accessModel: AccessModel }
// ── Root key store: 3.7 in-memory fallback, 4.0 upgrades to SQLite ───────
// _rightsManager is set to a RightsManagement instance during listen() when
// Safecloud 4.0 mode is active.  When null the in-memory BoundedMap is used.
var _rootKeyStore   = new _bounded.BoundedMap({ max: 50000, ttlMs: 2592000000 }); // 30d TTL
var _rightsManager  = null; // set in listen() for 4.0

// ── Pay-per-minute modules (Safecloud 3.5) ────────────────────────────────
var SafecloudAccess       = require('./Access');
var SafecloudKeyIssuance  = require('./KeyIssuance');

// ── Rights management (Safecloud 4.0) ────────────────────────────────────
var RightsManagement;
try { RightsManagement = require('./RightsManagement'); }
catch (e) { RightsManagement = null; }

// ── Admin control panel (Safecloud 3.8) ──────────────────────────────────
var ControlPanel;
try { ControlPanel = require('./ControlPanel'); }
catch (e) { ControlPanel = null; }

// ── Author control panel (Safecloud 4.1) ─────────────────────────────────
var AuthorPanel;
try { AuthorPanel = require('./AuthorPanel'); }
catch (e) { AuthorPanel = null; }

// ── Welcome panel (Safecloud 4.6) ─────────────────────────────────────
var WelcomePanel;
try { WelcomePanel = require('./WelcomePanel'); }
catch (e) { WelcomePanel = null; }

// ── OCP Delegation (Safecloud 4.1) ──────────────────────────────────────
var Delegation;
try { Delegation = require('./Delegation'); }
catch (e) { Delegation = null; }
var _delegation = null; // set in listen() when rights are enabled

// ─────────────────────────────────────────────────────────────────────────────
// Constructor / namespace object
// ─────────────────────────────────────────────────────────────────────────────

function Safecloud_Jets() {}

/**
 * Registry of currently-connected Drops.
 * Key: dropId  Value: drop record (schema below)
 *
 * Drop record schema:
 * {
 *   dropId:        String,
 *   socketId:      String,          // socket.io id — changes on reconnect
 *   socket:        Object,          // raw socket.io socket
 *   clientId:      String|null,
 *   userId:        String|null,     // null for anonymous Drops
 *   evmAddress:    String|null,     // BSC wallet address
 *   delegation:    Object|null,     // OCP safecloud:session-delegation claim
 *   publicKey:     String|null,     // base64 P-256 public key (65-byte raw or 91-byte SPKI)
 *   storage:       { GB: Number },
 *   used:          Number,          // bytes currently occupied
 *   prollyRoot:    String|null,     // Drop's last announced Prolly root
 *   bloomFilter:   Object|null,     // deserialized Bloom filter (in-memory)
 *   reliabilityScore: Number,       // [0,1] EMA
 *   offlineSince:  Number|null,     // Date.now() when last disconnected
 *   registeredAt:  Number,          // Date.now()
 *   reconnectedAt: Number           // Date.now()
 * }
 *
 * @property {Object} drops
 * @static
 */
Safecloud_Jets.drops = {};

// ─── Module-private state ─────────────────────────────────────────────────────

/** @private socketId → dropId */
var _socketToDropId = {};

/** @private dropId → { get(hash)->node|null, put(hash,node)->void } */
var _dropProllyStores = {};


/** @private chainId (CAIP-2) → ethers.JsonRpcProvider */
var _providers = {};

/** @private Jet EVM wallet — used to sign payment tokens sent to Drops */
var _jetWallet = null;

/**
 * Initialise (or return cached) the Jet's ethers.Wallet for payment signing.
 * The private key is read from Safecloud.jet.privateKey in config.
 * If not configured, payment tokens remain unsigned (Phase 3 fallback).
 * @private
 */
function _getJetWallet() {
    if (_jetWallet) { return _jetWallet; }
    var privKey = Q.Config.get(['Safecloud', 'jet', 'privateKey'], null);
    if (!privKey) { return null; }
    try {
        _jetWallet = new ethers.Wallet(privKey);
        return _jetWallet;
    } catch (e) {
        Q.log('Q.Safecloud.Jets: invalid jet.privateKey — payment tokens will be unsigned: '
            + e.message, 'Safecloud');
        return null;
    }
}

/**
 * Sign an EIP-712 Payment struct and return the { stm, sig } OCP envelope.
 *
 * EIP-712 domain + types mirror OpenClaiming.sol Payment struct exactly.
 * The payer is the Jet's EVM address (jetWallet.address).
 * The payee (recipients) is the Drop's EVM address.
 *
 * @param {Object} stm     Payment statement (unsigned)
 * @param {String} dropEVM Drop's EVM address (the payee / recipient)
 * @return {Promise<{stm, sig}>|{stm, sig}}  signed OCP envelope, or stub if no wallet
 * @private
 */
function _signPaymentToken(stm, dropEVM) {
    var wallet = _getJetWallet();
    if (!wallet || typeof ethers === 'undefined') {
        // No wallet configured — return unsigned stub (Drop will skip sig check)
        return Promise.resolve({ stm: stm, sig: [] });
    }

    var ocAddress = stm.contract ||
        Q.Config.get(['Users', 'web3', 'contracts', 'Safecloud/openclaiming',
            _chainIdToHex(stm.chainId || SAFEBUX_CHAIN)], OC_ADDRESS);

    // keccak256(abi.encode([dropEVM])) — the recipientsHash
    var dropAddrBytes  = Buffer.from(dropEVM.toLowerCase().replace(/^0x/i,'').padStart(40,'0'), 'hex');
    var dropAddrPadded = Buffer.concat([Buffer.alloc(12, 0), dropAddrBytes]);
    var abiEncoded     = Buffer.concat([
        Buffer.from('0000000000000000000000000000000000000000000000000000000000000020', 'hex'),
        Buffer.from('0000000000000000000000000000000000000000000000000000000000000001', 'hex'),
        dropAddrPadded
    ]);
    var recipientsHash = ethers.keccak256(abiEncoded);

    // EIP-712 domain — byte-exact against OpenClaiming.sol:
    // NAME_HASH = keccak256("OpenClaiming"), VERSION "1".
    var domain = {
        name:              'OpenClaiming',
        version:           '1',
        chainId:           typeof stm.chainId === 'number'
                               ? stm.chainId
                               : parseInt((stm.chainId || SAFEBUX_CHAIN).replace('eip155:', ''), 10),
        verifyingContract: ocAddress
    };

    // EIP-712 types — byte-exact against PAYMENTS_TYPEHASH:
    // Payment(address payer,address token,bytes32 recipientsHash,
    //         uint256 max,uint256 line,uint256 nbf,uint256 exp,
    //         address contract)
    var types = {
        Payment: [
            { name: 'payer',          type: 'address' },
            { name: 'token',          type: 'address' },
            { name: 'recipientsHash', type: 'bytes32' },
            { name: 'max',            type: 'uint256' },
            { name: 'line',           type: 'uint256' },
            { name: 'nbf',            type: 'uint256' },
            { name: 'exp',            type: 'uint256' },
            { name: 'contract',       type: 'address' }
        ]
    };

    // Values — must exactly match on-chain struct. The signed 'contract'
    // field is validated == address(this) by the rail (wallet-visible
    // binding on top of the domain's verifyingContract).
    var value = {
        payer:          wallet.address,
        token:          stm.token          || ethers.ZeroAddress,
        recipientsHash: recipientsHash,
        max:            BigInt(stm.max     || '0'),
        line:           BigInt(stm.line    || '0'),
        nbf:            BigInt(stm.nbf     || '0'),
        exp:            BigInt(stm.exp     || '0'),
        contract:       ocAddress
    };

    // Update stm with computed fields
    var signedStm = Object.assign({}, stm, {
        payer:          wallet.address,
        recipientsHash: recipientsHash,
        contract:       ocAddress
    });

    return wallet.signTypedData(domain, types, value).then(function (sigHex) {
        // OCP sig array: [ { format: 'EIP712', signature: hex } ]
        return {
            stm: signedStm,
            sig: [{ format: 'EIP712', signature: sigHex }]
        };
    }).catch(function (err) {
        Q.log('Q.Safecloud.Jets: payment signing failed: ' + err.message, 'Safecloud');
        return { stm: signedStm, sig: [] };
    });
}

/**
 * Balance cache.
 * _balanceCache[chainId][payerAddress][tokenAddress] = { balance: BigInt, cachedAt: Number }
 * @private
 */
// Flattened balance cache: "chainId:payer:token" → { balance, cachedAt }.
// Bounded so a Jet serving many payers can't grow without limit.
var _balanceCache = new _bounded.BoundedMap({ max: 50000, ttlMs: 300000 }); // 5min TTL matches the check interval

/**
 * CID index.
 * _cidIndex[rootCid][linkPath] = Array<String>  — CIDs for a given link path, from PUT.
 * e.g. _cidIndex["bafy..."]["track/data"] = [cid0, cid1, ...]
 * Lost on Jet restart; clients retry. Required by buildMerkleProofs().
 * @private
 */
// _cidIndex is persisted to local/ so a Jet restart doesn't lose the upload
// index (which otherwise forces clients to re-PUT metadata). Reads use the
// plain .data object exactly as before; writes call _cidIndexPersist.markDirty().
var _cidIndexPath = (function () {
    try { return require('Q').app.DIR + '/local/Safecloud.cidIndex.json'; }
    catch (e) { return require('path').join(require('os').tmpdir(), 'Safecloud.cidIndex.json'); }
})();
var _cidIndexPersist = new _bounded.PersistentIndex(_cidIndexPath, { debounceMs: 2000 });
var _cidIndex = _cidIndexPersist.data;

/** @private Grace-period sweep interval handle */
var _graceSweepInterval = null;

/** @private Cached listen() result for idempotency */
var _listenResult = null;

// ─── Constants ───────────────────────────────────────────────────────────────

var GRACE_MS_DEFAULT          = 60000;
var BALANCE_CACHE_TTL_DEFAULT = 3600000;
// Kept tight — this is also the default for latency-sensitive calls like
// GET, where a slow Drop should fail over to another one quickly rather
// than stall playback. PUT uses its own, much more generous budget below
// (PUT_TIMEOUT_BASE_MS), since it isn't latency-sensitive the same way
// and a spurious timeout there just means silently discarding a chunk the
// Drop may well still be in the middle of successfully storing.
var CALL_DROP_TIMEOUT_DEFAULT = 10000;
// Drops/put.js writes chunks to IndexedDB sequentially ("to keep quota
// accounting consistent"), so a batch of N chunks genuinely takes longer
// than a flat timeout as N grows. Observed: 116 chunks took ~11s end to
// end — just over the old flat 10s CALL_DROP_TIMEOUT_DEFAULT — causing
// callDrop to reject as "timeout" a moment before the Drop's own success
// announce arrived, so the Cloud saw "no Drops stored any chunks" even
// though the Drop had genuinely stored everything.
//
// That first fix (this same per-chunk scaling, previously piggybacking on
// CALL_DROP_TIMEOUT_DEFAULT as its base) still wasn't generous enough —
// confirmed live: even a 19-chunk RETRY batch timed out at the 10s base,
// let alone the original 124-chunk batch at the old 150ms/chunk slope.
// The Drop can genuinely be slower than either constant assumed (a
// heavily loaded machine, larger chunks, first-run IndexedDB overhead,
// etc.) — PUT_TIMEOUT_BASE_MS is now its own constant, well above
// CALL_DROP_TIMEOUT_DEFAULT, specifically so raising it doesn't also
// loosen the GET path's failover latency.
var PUT_TIMEOUT_BASE_MS       = 30000;
var PUT_TIMEOUT_PER_CHUNK_MS  = 300;
var REPLICATION_DEFAULT       = 2;
var PER_CHUNK_WEI_DEFAULT     = '1000';

// ── Safebux is the ONLY accepted payment token for Safecloud ─────────────────
// All payments (Cloud→Jet and Jet→Drop) must be denominated in Safebux.
// The token address is set at deploy time via Safecloud.safebux.address config.
// The chain is BSC mainnet (eip155:56) initially; additional chains added as
// OpenClaiming is deployed there (currently: BSC + Ethereum).
// OC_ADDRESS: canonical OpenClaiming contract (same on all EVM chains)
// PLACEHOLDER — replace with the OpenClaiming address after deployment, or
// (preferred) set Users.web3.contracts["Safecloud/openclaiming"][chainHex]
// in local/app.json, which overrides this fallback everywhere.
var OC_ADDRESS                = '0x99999febd42cad798fe10ab0b1c563002fc99999';
var SAFEBUX_CHAIN             = 'eip155:56';   // BSC mainnet default

// Revenue split defaults (basis points out of 10000):
//
// Two economic models, same infrastructure:
//
//   CONSUMPTION (video streaming, paid content):
//     Viewer pays. Content creator keeps 90%, infra earns 10%.
//     SPLIT_CREATOR:  90% — content royalty (→ manifest.revenue.incomeContract)
//     SPLIT_INFRA:    10% — subdivided by the Jet between itself and its Drops
//                           (default: 6% Jet / 4% Drop, adjustable via
//                           _dropOfferPrice reliability curve)
//     Active when manifest carries revenue.incomeContract or creatorAddress.
//
//   STORAGE (Safebox backup, encrypted archives):
//     Owner pays to store their own data. No creator royalty — the author IS
//     the customer. 100% to infra. Active when no revenue metadata in manifest.
//
// manifest.revenue.split overrides per-channel (author/publisher can adjust).
var SPLIT_CREATOR_BP          = 9000;
var SPLIT_PROTOCOL_BP         =  200;
// Infra share = 10000 - SPLIT_CREATOR_BP - SPLIT_PROTOCOL_BP = 800 bps (8%).
// Subdivided by the Jet between itself and its Drops.
var SPLIT_DROP_BP             = 500;   // within infra: ~5% of total to Drop
var SPLIT_JET_BP              = 300;   // within infra: ~3% of total to Jet
var SPLIT_TOTAL_BP            = 10000;

// Protocol treasury — receives SPLIT_PROTOCOL_BP share
// Set to Safebots treasury address before mainnet launch
var PROTOCOL_TREASURY         = Q.Config.get(
    ['Safecloud', 'safebux', 'treasury'],
    '0x0000000000000000000000000000000000000000'
);

var ERC20_ABI = [
    'function balanceOf(address) view returns (uint256)',
    'function availableToday(address) view returns (uint256)',
    'function allowance(address owner, address spender) view returns (uint256)'
];

// ─────────────────────────────────────────────────────────────────────────────
// Internal helpers — implement first (no dependencies on public methods)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Return (or create) an in-memory Prolly node store for a Drop.
 * The store is a plain { hash: node } object wrapped with promise-returning
 * get/put, matching the interface expected by Q.Data.Prolly.
 *
 * @method _storeForDrop
 * @private
 * @param {String} dropId
 * @return {{ get: Function, put: Function }}
 */
Safecloud_Jets._storeForDrop = function (dropId) {
    if (!_dropProllyStores[dropId]) {
        var nodes = {};
        _dropProllyStores[dropId] = {
            get: function (hash) { return Promise.resolve(nodes[hash] || null); },
            put: function (hash, node) { nodes[hash] = node; return Promise.resolve(); }
        };
    }
    return _dropProllyStores[dropId];
};

/**
 * Lazy-initialise (and cache) an ethers.JsonRpcProvider for a CAIP-2 chainId.
 *
 * Config path: Q.Config.get(['Safecloud', 'evm', 'provider', chainId], defaultRpcUrl)
 *
 * @method _evmProvider
 * @private
 * @param {String} chainId  CAIP-2 string, e.g. 'eip155:56'
 * @return {ethers.JsonRpcProvider}
 */
/**
 * Convert CAIP-2 chainId ('eip155:56') to hex ('0x38') for Users.web3.chains lookup.
 * Accepts either format and returns hex.
 */
function _chainIdToHex(chainId) {
    if (typeof chainId === 'string' && chainId.indexOf('eip155:') === 0) {
        var num = parseInt(chainId.slice(7), 10);
        return '0x' + num.toString(16);
    }
    return chainId; // already hex or numeric string
}

/**
 * Convert hex chainId ('0x38') to CAIP-2 ('eip155:56').
 */
function _chainIdToCaip2(chainId) {
    if (typeof chainId === 'string' && chainId.indexOf('0x') === 0) {
        return 'eip155:' + parseInt(chainId, 16);
    }
    return chainId;
}

Safecloud_Jets._evmProvider = function (chainId) {
    var caip2 = _chainIdToCaip2(chainId);
    if (_providers[caip2]) { return _providers[caip2]; }

    var hexId = _chainIdToHex(chainId);

    // Read from Users.web3.chains[hexId].rpcUrl, fall back to publicRPC
    var chainConf = Q.Config.get(['Users', 'web3', 'chains', hexId], null);
    var rpcUrl = (chainConf && (chainConf.rpcUrl || chainConf.publicRPC)) || null;

    // Also accept explicit override at ['Safecloud', 'evm', 'provider', hexId]
    rpcUrl = Q.Config.get(['Safecloud', 'evm', 'provider', hexId], rpcUrl);

    if (!rpcUrl) {
        throw new Error('Q.Safecloud.Jets._evmProvider: no RPC URL for chainId ' + chainId +
            '. Configure Users.web3.chains.' + hexId + '.rpcUrl');
    }
    _providers[caip2] = new ethers.JsonRpcProvider(rpcUrl);
    return _providers[caip2];
};

/**
 * Pre-screen payer ERC-20 (or native) balance before accepting a payment token.
 * Results are cached per (chainId, payer, token) for up to balanceCacheTtlMs.
 *
 * This is advisory — the definitive check is on-chain at paymentsExecute().
 * Returns true if balance >= amount (BigInt comparison).
 *
 * @method _checkPayerBalance
 * @private
 * @param {String} payer      EVM address
 * @param {String} token      ERC-20 address, or address(0) for native coin
 * @param {String} amount     Token units as a decimal string
 * @param {String} chainId    CAIP-2 string
 * @return {Promise<Boolean>}
 */
/**
 * Pre-flight check for a payment token using OpenClaiming.lineAvailable().
 *
 * Calls lineAvailable(payer, line, claimMax) on the OpenClaiming contract —
 * a pure view function that returns how much is still collectable on this
 * specific payment line, accounting for the line's max and already-spent amount.
 *
 * This is the correct check because:
 * - balanceOf can be drained by other transactions (TOCTOU)
 * - lineAvailable reflects the line.max ceiling minus line.spent
 * - line.spent only increases when paymentsExecute is called on THIS token
 * - So lineAvailable represents what can actually still be collected
 *
 * For line 0 (DEFAULT_LINE) with claimMax > 0, returns claimMax minus what
 * has already been spent on this line.
 *
 * Falls back to balanceOf if OpenClaiming contract is unreachable.
 *
 * @method _checkPayerBalance
 * @param {String} payer     EVM address
 * @param {String} token     ERC-20 token address
 * @param {String} amount    Required amount as decimal string
 * @param {String} chainId   CAIP-2 string
 * @param {Number} [line=0]  OpenClaiming line id (default = DEFAULT_LINE)
 * @param {String} [claimMax='0'] Payment token's max field (0 = unlimited)
 */
Safecloud_Jets._checkPayerBalance = function (payer, token, amount, chainId, line, claimMax) {
    var ttl  = Q.Config.get(['Safecloud', 'drop', 'balanceCacheTtlMs'], BALANCE_CACHE_TTL_DEFAULT);
    var now  = Date.now();
    var lineId    = (line != null) ? line : 0;
    var maxField  = claimMax || '0';
    var cacheKey  = payer + ':' + lineId + ':' + maxField;

    var _bcKey = chainId + ':' + payer + ':' + cacheKey;
    var cached = _balanceCache.get(_bcKey);
    if (cached && (now - cached.cachedAt) < ttl) {
        return Promise.resolve(cached.balance >= BigInt(amount));
    }

    var provider  = Safecloud_Jets._evmProvider(chainId);
    var hexId     = _chainIdToHex(chainId);
    // Look up OC contract address from Users.web3.contracts (same pattern as Users plugin)
    var ocAddress = Q.Config.get(['Users', 'web3', 'contracts', 'Safecloud/openclaiming', hexId],
                   Q.Config.get(['Safecloud', 'openclaiming', 'address', hexId],
                   Q.Config.get(['Safecloud', 'openclaiming', 'address'], OC_ADDRESS)));

    // OpenClaiming.lineAvailable(address account, uint256 line, uint256 claimMax)
    //   → uint256  (remaining collectable amount on this line)
    //
    // QUIRK (see references/OpenClaiming.sol): for line 0 the view returns
    // claimMax WITHOUT subtracting lines[payer][0].spent, while execution
    // DOES enforce max − spent. This pre-flight is therefore optimistic on
    // the default line; settlement-time truth comes from the public
    // lines(payer, 0) getter (max, spent, open).
    var OC_ABI_LINE = [
        'function lineAvailable(address account, uint256 line, uint256 claimMax) view returns (uint256)'
    ];
    var ocContract = new ethers.Contract(ocAddress, OC_ABI_LINE, provider);

    return ocContract.lineAvailable(payer, BigInt(lineId), BigInt(maxField))
        .then(function (available) {
            _balanceCache.set(_bcKey, { balance: available, cachedAt: now });
            return available >= BigInt(amount);
        })
        .catch(function () {
            // Fallback: try availableToday on token contract, then raw balanceOf
            var erc20 = new ethers.Contract(token, ERC20_ABI, provider);
            return erc20.availableToday(payer).then(function (avail) {
                _balanceCache.set(_bcKey, { balance: avail, cachedAt: now });
                return avail >= BigInt(amount);
            }).catch(function () {
                return erc20.balanceOf(payer).then(function (bal) {
                    return bal >= BigInt(amount);
                });
            });
        });
};

/**
 * Emit a socket.io event to a Drop and await the ack.
 * Rejects after timeoutMs (default 10 000 ms).
 *
 * @method callDrop
 * @param {Object} drop        Drop record (must have .socket)
 * @param {String} method      Socket event name, e.g. 'Safecloud/drop/get'
 * @param {Object} payload     Payload to send
 * @param {Number} [timeoutMs] Default 10 000
 * @return {Promise<Object>}   Resolves with ack result, rejects on timeout/error
 */
Safecloud_Jets.callDrop = function (drop, method, payload, timeoutMs) {
    timeoutMs = timeoutMs || CALL_DROP_TIMEOUT_DEFAULT;

    // Safecloud 3.4 — local storage bypass: when the drop record has no socket
    // but is marked as a local drop (storage.backend is "s3" or similar), route
    // the chunk I/O directly through Drops._store instead of socket.io.
    if (drop && drop._local && Safecloud_Drops._store) {
        if (method === 'Safecloud/drop/put') {
            return Safecloud_Drops.putChunks((payload && Array.isArray(payload.chunks))
                ? payload.chunks : []);
        }
        if (method === 'Safecloud/drop/get') {
            return Safecloud_Drops.getChunks((payload && Array.isArray(payload.cids))
                ? payload.cids : []);
        }
        if (method === 'Safecloud/drop/challenge') {
            var challengeCid = payload && payload.cid;
            if (!challengeCid) {
                return Promise.resolve(null);
            }
            return Safecloud_Drops._store.get(challengeCid).then(function (buf) {
                if (!buf) { return null; }
                // Deserialise just enough for the challenge response
                try {
                    // Wire format: IV_LEN(4) | IV | TAG_LEN(4) | TAG | CIPHERTEXT
                    if (buf.length < 8) { return null; }
                    var off = 0;
                    var ivLen  = buf.readUInt32BE(off); off += 4 + ivLen;
                    var tagLen = buf.readUInt32BE(off); off += 4;
                    var tagBuf = buf.slice(off, off + tagLen); off += tagLen;
                    var ctBuf  = buf.slice(off);
                    return {
                        cid:        challengeCid,
                        ciphertext: ctBuf.toString('base64'),
                        tag:        tagBuf.toString('base64')
                    };
                } catch (e) { return null; }
            });
        }
        return Promise.reject(new Error(
            'Q.Safecloud.Jets.callDrop: unsupported method for local drop: ' + method));
    }

    if (!drop || !drop.socket) {
        return Promise.reject(new Error('Q.Safecloud.Jets.callDrop: drop has no socket (disconnected?)'));
    }
    return new Promise(function (resolve, reject) {
        var timer = setTimeout(function () {
            reject(new Error('Q.Safecloud.Jets.callDrop: timeout waiting for ' + method + ' from ' + drop.dropId));
        }, timeoutMs);

        try {
            drop.socket.emit(method, payload, function (err, result) {
                clearTimeout(timer);
                if (err) { return reject(typeof err === 'object' && err.error ? new Error(err.error.message) : err); }
                resolve(result);
            });
        } catch(e) {
            clearTimeout(timer);
            reject(e);
        }
    });
};

/**
 * Select Drops to serve a request.
 * v1: round-robin over online Drops (offlineSince === null).
 * Delegates to Q.Safecloud.Router.selectForGet / selectForPut when Router is set.
 *
 * @method selectDrops
 * @param {Array}  cids
 * @param {Object} [options]  { replicationFactor, exclude, forGet }
 * @return {Promise<Array>}   Array of drop records
 */
/**
 * _dropOfferPrice — reliability-adjusted per-chunk offer price for a Drop.
 * High-reliability Drops (score→1.0) get the full publisher price.
 * Lower-reliability Drops get less, which may fall below their minPerChunkWei.
 * Formula: offerPrice = publisherPrice × (0.5 + 0.5 × reliabilityScore)
 * Score 1.0 → 100% of publisher price
 * Score 0.5 → 75% of publisher price
 * Score 0.0 → 50% of publisher price
 * @param {Object} drop           Drop record
 * @param {String} publisherPrice perChunkWei from manifest metadata
 * @return {BigInt}
 * @private
 */
/**
 * Parse an untrusted decimal string into BigInt, falling back to a default.
 * Client-supplied numbers (Drop registration prices, payment fields) must
 * never be handed to BigInt() directly: a non-numeric value throws, and an
 * exception inside a routing filter takes down every request on the Jet.
 * @private
 */
function _safeBigInt(v, def) {
    try {
        if (v === null || v === undefined || v === '') { return BigInt(def); }
        if (typeof v === 'number') {
            if (!Number.isFinite(v) || v < 0) { return BigInt(def); }
            return BigInt(Math.floor(v));
        }
        if (typeof v !== 'string' && typeof v !== 'bigint') { return BigInt(def); }
        if (typeof v === 'string' && !/^[0-9]+$/.test(v.trim())) { return BigInt(def); }
        return BigInt(typeof v === 'string' ? v.trim() : v);
    } catch (e) {
        try { return BigInt(def); } catch (e2) { return 0n; }
    }
}

function _dropOfferPrice(drop, publisherPrice) {
    var pubWei = _safeBigInt(publisherPrice, PER_CHUNK_WEI_DEFAULT);
    var score  = typeof drop.reliabilityScore === 'number'
        ? Math.min(1, Math.max(0, drop.reliabilityScore)) : 0.5;
    var factor = 0.5 + 0.5 * score;
    return BigInt(Math.floor(Number(pubWei) * factor));
}

Safecloud_Jets.selectDrops = function (cids, options) {
    options = options || {};
    if (options.forGet && Q.Safecloud.Router && Q.Safecloud.Router.selectForGet) {
        var cid = cids[0]; // primary CID for get
        return Q.Safecloud.Router.selectForGet(cid, options).then(function (drop) {
            return drop ? [drop] : [];
        });
    }
    if (!options.forGet && Q.Safecloud.Router && Q.Safecloud.Router.selectForPut) {
        return Q.Safecloud.Router.selectForPut(cids, options);
    }

    // v1 fallback: round-robin with price filter
    var rf             = options.replicationFactor || REPLICATION_DEFAULT;
    var exclude        = options.exclude || [];
    var publisherPrice = options.publisherPrice || PER_CHUNK_WEI_DEFAULT;

    var online  = Object.keys(Safecloud_Jets.drops).filter(function (id) {
        var d = Safecloud_Jets.drops[id];
        if (d.offlineSince !== null) { return false; }
        if (exclude.indexOf(id) >= 0) { return false; }
        // Price filter: only route to Drops whose minPerChunkWei <= offerPrice
        var offer    = _dropOfferPrice(d, publisherPrice);
        var minPrice = _safeBigInt(d.minPerChunkWei, PER_CHUNK_WEI_DEFAULT);
        return offer >= minPrice;
    });
    // Shuffle for load distribution, then take up to rf unique drops
    var shuffled = online.slice().sort(function () { return Math.random() - 0.5; });
    var selected = shuffled.slice(0, Math.min(rf, shuffled.length))
                           .map(function (id) { return Safecloud_Jets.drops[id]; });
    return Promise.resolve(selected);
};

/**
 * Verify that OCP Role A grants cover a subtree identified by link path.
 *
 * For a GET request: verifies grants cover the requested link path.
 * For a PUT request: verifies grants authorize writing to the link path.
 *
 * Each grant must satisfy:
 *   1. grant.statement.label starts with 'safecloud.'
 *   2. ctx.link is an ancestor-or-equal of requestedLink
 *   3. ctx.rootCid === rootCid (if rootCid provided)
 *   4. ctx.exp not exceeded
 *   5. ctx.readLevel >= required (for GET)
 *   6. ECDSA signature valid
 *
 * Also accepts legacy grants with ctx.start/ctx.end for backward compatibility.
 *
 * Returns { ok: true } or { ok: false, unauthorized: [link], reason: String }
 *
 * @method verifySubtreeGrant
 * @param {Array}       grants          OCP Role A grant objects (secret stripped)
 * @param {String|null} rootCid         Merkle root; null on upload
 * @param {Array}       requestedLink   Link path, e.g. ["track","data","0","1"]
 * @param {Object|null} manifest        Manifest object (for link coverage checks)
 * @return {Promise<{ok: Boolean, unauthorized: Array, reason: String}>}
 */
Safecloud_Jets.verifySubtreeGrant = function (grants, rootCid, requestedLink, manifest) {
    if (!Array.isArray(grants) || !grants.length) {
        // Non-array input (a string has .length but no .filter) is treated as
        // "no grants" rather than being allowed to throw — an uncaught throw
        // inside a socket handler would take down the entire Jet process.
        // No grants — access control is separate from payment. Grants gate
        // WHO MAY SEE private content; payment gates WHO PAID. Public content
        // (the common case, and every demo) needs no grants even when
        // requirePayment is true. Only requireGrants forces them.
        var _requireGrants = Q.Config.get(['Safecloud', 'requireGrants'], false);
        if (!_requireGrants) {
            return Promise.resolve({ ok: true });
        }
        return Promise.resolve({
            ok: false,
            unauthorized: [requestedLink],
            reason: 'No grants provided'
        });
    }

    var now = Math.floor(Date.now() / 1000);

    // Find candidates: grants whose link covers requestedLink
    var candidates = grants.filter(function (grant) {
        if (!grant || !grant.statement || !grant.proof) { return false; }
        var stmt = grant.statement;
        if (!stmt.label || stmt.label.indexOf('safecloud.') !== 0) { return false; }
        var ctx;
        try { ctx = JSON.parse(stmt.context); } catch (e) { return false; }
        if (rootCid && ctx.rootCid && ctx.rootCid !== rootCid) { return false; }
        if (ctx.exp && ctx.exp > 0 && now > ctx.exp) { return false; }

        // Link path coverage check (new model)
        if (ctx.link && Array.isArray(ctx.link)) {
            return _isAncestorOrEqual(ctx.link, requestedLink);
        }
        // Legacy: ctx.start/ctx.end — accept if requestedLink is data track
        if (typeof ctx.start === 'number' && typeof ctx.end === 'number') {
            return requestedLink[0] === 'track' && requestedLink[1] === 'data';
        }
        return false;
    });

    if (!candidates.length) {
        return Promise.resolve({
            ok: false,
            unauthorized: [requestedLink],
            reason: 'No grant covers link path ' + JSON.stringify(requestedLink)
        });
    }

    // Try each candidate cryptographically
    function tryCandidates(ci) {
        if (ci >= candidates.length) {
            return Promise.resolve({
                ok: false,
                unauthorized: [requestedLink],
                reason: 'Grant crypto verification failed for ' + JSON.stringify(requestedLink)
            });
        }
        // For link-based grants pass a representative chunk index from the subtree
        var repIndex = manifest ? _leafRangeStart(requestedLink, manifest) : 0;
        return Safecloud_Client.verifyGrant(candidates[ci], rootCid, repIndex, manifest)
            .then(function (ok) {
                if (ok) { return { ok: true }; }
                return tryCandidates(ci + 1);
            });
    }

    return tryCandidates(0);
};

// ── Server-side tree helpers ──────────────────────────────────────────────────

/** Capitalise the first letter of a string (used for storage backend class names). */
function _capitalise(s) {
    if (!s || typeof s !== 'string') { return ''; }
    return s.charAt(0).toUpperCase() + s.slice(1);
}

function _isAncestorOrEqual(pathA, pathB) {
    if (!pathA || pathA.length > pathB.length) { return false; }
    for (var i = 0; i < pathA.length; i++) {
        if (String(pathA[i]) !== String(pathB[i])) { return false; }
    }
    return true;
}

function _chunkLinkPath(absIndex, manifest) {
    var treeN     = (manifest && manifest.treeN)     || 2;
    var treeDepth = (manifest && manifest.treeDepth) ||
                    Math.max(1, Math.ceil(Math.log((manifest && manifest.chunkCount) || 1) / Math.log(treeN)));
    var path = ['track', 'data'];
    var n    = Math.pow(treeN, treeDepth);
    var idx  = absIndex;
    for (var d = 0; d < treeDepth; d++) {
        n = n / treeN;
        path.push(String(Math.floor(idx / n)));
        idx = idx % n;
    }
    return path;
}

function _leafRangeStart(linkPath, manifest) {
    var treeN     = (manifest && manifest.treeN)     || 2;
    var treeDepth = (manifest && manifest.treeDepth) || 1;
    var total     = Math.pow(treeN, treeDepth);
    var nodeSegs  = (linkPath || []).slice(2);
    var start     = 0, width = total;
    for (var i = 0; i < nodeSegs.length; i++) {
        width = width / treeN;
        // Untrusted segment — clamp rather than propagate NaN (see
        // _chunkRangeForLink for why).
        var seg = parseInt(nodeSegs[i], 10);
        if (!Number.isFinite(seg) || seg < 0) { seg = 0; }
        else if (seg > treeN - 1)             { seg = treeN - 1; }
        start = start + seg * width;
    }
    return Number.isFinite(start) ? Math.floor(start) : 0;
}


/**
 * Compute {start, end} chunk range for a link path within a manifest.
 * @param {Array}  link     e.g. ["track","data","0","1"]
 * @param {Object} manifest { treeN, treeDepth, chunkCount }
 * @return {Object} { start, end }
 */
Safecloud_Jets._chunkRangeForLink = function (link, manifest) {
    var treeN     = (manifest && manifest.treeN)     || 2;
    var treeDepth = (manifest && manifest.treeDepth) || 1;
    var total     = Math.pow(treeN, treeDepth);
    var nodeSegs  = (link || []).slice(2);
    var start = 0, width = total;
    for (var i = 0; i < nodeSegs.length; i++) {
        width = width / treeN;
        // Link paths arrive from clients. A non-numeric or out-of-range
        // segment must not poison the arithmetic with NaN — downstream this
        // becomes Array.slice(NaN) and silently returns the wrong chunks.
        // Clamp to a valid branch index instead.
        var seg = parseInt(nodeSegs[i], 10);
        if (!Number.isFinite(seg) || seg < 0)      { seg = 0; }
        else if (seg > treeN - 1)                  { seg = treeN - 1; }
        start += seg * width;
    }
    var end = Math.min(Math.floor(start + width),
        (manifest && manifest.chunkCount) || total);
    if (!Number.isFinite(start)) { start = 0; }
    if (!Number.isFinite(end))   { end = 0; }
    return { start: Math.floor(start), end: Math.max(Math.floor(start), end) };
};

/**
 * Check Streams read/admin access for a Cloud user on a specific stream.
 * Anonymous users (userId === null) pass unconditionally.
 *
 * @method verifyStreamAccess
 * @param {String|null} userId
 * @param {String}      publisherId
 * @param {String}      streamName
 * @param {String}      level       Streams level word, e.g. 'content', 'invite'
 * @param {Function}    callback    fn(err, Boolean)
 */
Safecloud_Jets.verifyStreamAccess = function (userId, publisherId, streamName, level, callback) {
    if (!userId) {
        // Anonymous — OCP grants are the sole gate
        return callback(null, true);
    }
    // PLATFORM: Q.require('Streams') — lazy to avoid loading if Streams not installed
    var Streams;
    try { Streams = Q.require('Streams'); } catch (e) {
        // Streams plugin not installed — skip check
        return callback(null, true);
    }
    Streams.fetchOne(userId, publisherId, streamName, function (err, stream) {
        if (err || !stream) { return callback(null, false); }
        var method = (level === 'invite' || level === 'manage' || level === 'close')
            ? 'testAdminLevel'
            : 'testReadLevel';
        stream[method](level, function (err2, allowed) {
            callback(err2 || null, !!allowed);
        });
    });
};

/**
 * Build Merkle inclusion proofs for a requested chunk range.
 * Requires _cidIndex[rootCid] to be populated (set during PUT).
 * Returns null proofs if the index is missing (Jet restart scenario).
 *
 * @method buildMerkleProofs
 * @param {String} rootCid
 * @param {Array}  requestedCids  CID strings in the requested order
 * @param {Number} start          First absolute chunk index
 * @return {Promise<Array>}       Array of proof arrays [{hex, side}] | null per chunk
 */
/**
 * Build Merkle inclusion proofs for a set of CIDs within a link path subtree.
 *
 * Uses Q.Data.Merkle.nodeProof(rootCid, linkPath) when available (N-ary tree).
 * Falls back to Q.Data.Merkle.proof(leaves, index) for flat trees.
 * Returns null proofs if the index is missing (Jet restart scenario).
 *
 * @method buildMerkleProofs
 * @param {String} rootCid
 * @param {Array}  requestedCids   CID strings in subtree order
 * @param {Array}  link            Link path, e.g. ["track","data","0"]
 * @return {Promise<Array>}        Array of proof objects | null per chunk
 */
Safecloud_Jets.buildMerkleProofs = function (rootCid, requestedCids, link) {
    var Merkle = Q.Data && Q.Data.Merkle;
    if (!Merkle) {
        return Promise.resolve(requestedCids.map(function () { return null; }));
    }

    // Prefer N-ary nodeProof if available
    if (typeof Merkle.nodeProof === 'function') {
        return Promise.all(requestedCids.map(function (cid, relIdx) {
            // Look up the actual leaf link path for this CID via the _cidIndex
            // so we can request the correct proof path.
            // For leaf-level requests (link IS the leaf), use link directly.
            // For subtree requests, compute leaf path from absolute chunk position.
            var flatCids = _cidIndex[rootCid] && _cidIndex[rootCid]['track/data'];
            var absIdx   = flatCids ? flatCids.indexOf(cid) : -1;
            var leafLink;
            if (absIdx >= 0) {
                // Build leaf path from absolute index using _cidIndex tree params
                var tN = (_cidIndex[rootCid]['_treeN'])     || 2;
                var tD = (_cidIndex[rootCid]['_treeDepth']) || 1;
                var tc = flatCids.length;
                leafLink = _chunkLinkPath(absIdx, { treeN: tN, treeDepth: tD, chunkCount: tc });
            } else {
                leafLink = link; // fallback: use link as-is (likely already a leaf)
            }
            return Merkle.nodeProof(rootCid, leafLink)
                .catch(function () { return null; });
        }));
    }

    // Fallback: flat proof against the data track CID array
    var linkKey = (link || ['track','data']).join('/');
    var leaves  = _cidIndex[rootCid] && _cidIndex[rootCid][linkKey];
    if (!leaves || typeof Merkle.proof !== 'function') {
        return Promise.resolve(requestedCids.map(function () { return null; }));
    }
    return Promise.all(requestedCids.map(function (cid, relIdx) {
        return Merkle.proof(leaves, relIdx).catch(function () { return null; });
    }));
};

/**
 * Compare Drop's reported Prolly root against the Jet's stored root.
 * Emits 'dropColdSync', 'dropSync', or nothing.
 *
 * @method _reconcileDropInventory
 * @private
 * @param {Object} drop        Drop record
 * @param {String|null} prollyRoot  Root reported by Drop
 * @return {void}
 */
Safecloud_Jets._reconcileDropInventory = function (drop, prollyRoot) {
    var store = Safecloud_Jets._storeForDrop(drop.dropId);

    if (!drop.prollyRoot) {
        // Jet has no prior state for this Drop — cold sync
        drop.prollyRoot = prollyRoot;
        Safecloud_Jets.emit('dropColdSync', drop, prollyRoot);
        return;
    }
    if (drop.prollyRoot === prollyRoot) {
        // Roots match — no action needed
        return;
    }
    // Roots differ — compute diff via Q.Data.Prolly
    // PLATFORM: Q.Data.Prolly.diff(rootA, rootB, store)
    var Prolly = Q.Data && Q.Data.Prolly;
    if (!Prolly || typeof Prolly.diff !== 'function') {
        drop.prollyRoot = prollyRoot;
        Safecloud_Jets.emit('dropColdSync', drop, prollyRoot);
        return;
    }
    Prolly.diff(drop.prollyRoot, prollyRoot, store).then(function (changes) {
        drop.prollyRoot = prollyRoot;
        Safecloud_Jets.emit('dropSync', drop, changes);
    }).catch(function (err) {
        Q.log('Q.Safecloud.Jets._reconcileDropInventory: Prolly.diff error: ' + err, 'Safecloud');
        drop.prollyRoot = prollyRoot;
        Safecloud_Jets.emit('dropColdSync', drop, prollyRoot);
    });
};

/**
 * Deserialise a base64 Bloom filter and store it on the drop record.
 *
 * @method _attachBloomFilter
 * @private
 * @param {Object} drop
 * @param {String} bloomFilterB64  base64 serialised Bloom filter
 * @return {void}
 */
Safecloud_Jets._attachBloomFilter = function (drop, bloomFilterB64) {
    // PLATFORM: Q.Data.Bloom — deserialise
    var Bloom = Q.Data && Q.Data.Bloom;
    if (!Bloom || typeof Bloom.deserialize !== 'function') {
        drop.bloomFilter = null;
        return;
    }
    try {
        drop.bloomFilter = Bloom.deserialize(bloomFilterB64);
        Safecloud_Jets.emit('dropBloom', drop, drop.bloomFilter);
    } catch (e) {
        drop.bloomFilter = null;
        Q.log('Q.Safecloud.Jets._attachBloomFilter: deserialise error: ' + e, 'Safecloud');
    }
};

// ─────────────────────────────────────────────────────────────────────────────
// PHP → Node internal message handler
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Handle POST /Q/node messages from PHP.
 * Registered by listen() on server.attached.express.
 *
 * Handled methods:
 *   Safecloud/drop/slash          — slash a Drop's stake
 *   Safecloud/payment/collect     — relay payment tokens to Assets plugin
 *
 * @method _requestHandler
 * @private
 */
function Safecloud_Jets_request_handler(req, res, next) {
    if (!req.internal || !req.validated) { return next(); }
    var parsed = req.body;
    if (!parsed || !parsed['Q/method']) { return next(); }

    switch (parsed['Q/method']) {

        case 'Safecloud/drop/slash': {
            var dropId = parsed.dropId;
            var reason = parsed.reason || 'Proof of Corruption';
            var drop   = Safecloud_Jets.drops[dropId];
            if (drop && drop.socket) {
                drop.socket.emit('Safecloud/drop/slashed', { reason: reason });
            }
            Safecloud_Jets.emit('dropSlash', drop || { dropId: dropId }, { reason: reason });
            res.json({ ok: true });
            break;
        }

        case 'Safecloud/payment/collect': {
            // PLATFORM: Q.Assets.OpenClaim — delegated to PHP/Assets plugin
            // Jets just acknowledge receipt; Assets plugin does the on-chain call.
            Q.log('Safecloud/payment/collect received for drop: ' + parsed.dropId, 'Safecloud');
            res.json({ ok: true });
            break;
        }

        default:
            return next();
    }
}

// ─────────────────────────────────────────────────────────────────────────────
// Q.Safecloud.Jets.listen()
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Start the Jet server.
 *
 * Sequence:
 *   1. Q.listen() → Express server (or reuse existing)
 *   2. Register POST /Q/node handler
 *   3. Users.Socket.listen() → socket.io server on /Safecloud/ namespace
 *   4. Register HTTP routes: GET /Safecloud/cloud/chunk/:cid, GET /Safecloud/cloud/subtree/:rootCid, PUT /Safecloud/cloud/subtree
 *   5. Start grace-period sweep interval
 *   6. Initialise Q.Safecloud.Router (hyperswarm peer discovery)
 *
 * Idempotent — returns cached result on repeat calls.
 *
 * @method listen
 * @static
 * @param {Object} [options]
 * @return {{ internal: Object, socket: Object }}
 */
Safecloud_Jets.listen = function (options) {
    // Flush the persisted CID index on graceful shutdown so the latest state
    // survives a restart. Registered once; idempotent across repeated listen().
    if (!Safecloud_Jets._shutdownHooked) {
        Safecloud_Jets._shutdownHooked = true;
        ['SIGTERM', 'SIGINT'].forEach(function (sig) {
            process.on(sig, function () {
                try { _cidIndexPersist.flushSync(); } catch (e) {}
                process.exit(0);
            });
        });
    }
    if (_listenResult) { return _listenResult; }

    options = Q.extend({}, Safecloud_Jets.listen.options, options);

    // ── 0. Turnkey wallet bootstrap ───────────────────────────────────────────
    // A Jet without a signing key serves unsigned tokens (Drops serve on
    // trust). To make `npm run jet` a complete setup step, generate a
    // wallet on first start, persist it to local/app.json, and print the
    // address with funding instructions. Never overwrites an existing key.
    if (!Q.Config.get(['Safecloud', 'jet', 'privateKey'], null)) {
        try {
            var newWallet = ethers.Wallet.createRandom();
            var appJsonPath = Q.app.DIR + '/local/app.json';
            var fs2 = require('fs');
            var jsonc = require('jsonc-parser');
            var existingText = '{}';
            try { existingText = fs2.readFileSync(appJsonPath, 'utf8'); }
            catch (eRead) { /* file doesn't exist yet — fine, we'll create it */ }

            // Qbix app.json files commonly contain // and /* */ comments, which
            // JSON.parse rejects. jsonc-parser tolerates those for reading, and its
            // modify()/applyEdits() pair patches just the one path we care about —
            // every other key, comment, and formatting choice in the file survives
            // untouched. This is much safer than parse-mutate-stringify, which would
            // silently destroy the rest of the file's content on any parse hiccup.
            var parseErrors = [];
            var current = jsonc.parse(existingText, parseErrors, { allowTrailingComma: true });
            if (parseErrors.length) {
                throw new Error('local/app.json has invalid JSON syntax near offset '
                    + parseErrors[0].offset + ' — fix it manually, then restart, '
                    + 'so Safecloud can persist the generated wallet there');
            }
            var existingPrivateKey = current && current.Safecloud
                && current.Safecloud.jet && current.Safecloud.jet.privateKey;
            if (!existingPrivateKey) {
                var formattingOptions = { tabSize: 4, insertSpaces: false, eol: '\n' };
                var updatedText = jsonc.applyEdits(existingText, jsonc.modify(
                    existingText, ['Safecloud', 'jet', 'privateKey'],
                    newWallet.privateKey, { formattingOptions: formattingOptions }));
                updatedText = jsonc.applyEdits(updatedText, jsonc.modify(
                    updatedText, ['Safecloud', 'jet', 'address'],
                    newWallet.address, { formattingOptions: formattingOptions }));
                fs2.writeFileSync(appJsonPath, updatedText, { mode: 0o600 });
                Q.Config.set(['Safecloud', 'jet', 'privateKey'], newWallet.privateKey);
                Q.Config.set(['Safecloud', 'jet', 'address'],    newWallet.address);
                Q.log('════════════════════════════════════════════════════', 'Safecloud');
                Q.log('Q.Safecloud.Jets: generated new Jet wallet', 'Safecloud');
                Q.log('  address: ' + newWallet.address, 'Safecloud');
                Q.log('  saved to local/app.json (mode 600) — BACK IT UP', 'Safecloud');
                Q.log('  fund with ~0.01 BNB for settlement gas', 'Safecloud');
                Q.log('════════════════════════════════════════════════════', 'Safecloud');
            }
        } catch (eGen) {
            Q.log('Q.Safecloud.Jets: wallet bootstrap failed (' + eGen.message
                + ') — running unsigned; set Safecloud.jet.privateKey manually',
                'Safecloud');
        }
    }

    // ── 1. Internal HTTP server ───────────────────────────────────────────────
    var server = Q.listen();
    // Ensure JSON bodies are parsed for our POST endpoints (sponsor, faucet).
    // Harmless if a parser is already installed upstream.
    try { server.attached.express.use(express.json({ limit: '8mb' })); }
    catch (eJson) { /* parser may already be present */ }
    server.attached.express.post('/Q/node', Safecloud_Jets_request_handler);

    // ── 0b. Auto-settlement cron ─────────────────────────────────────────────
    // Every settleIntervalSec (default 15 min), re-fire the fire-and-forget
    // settlers over the retained cloud tokens. Both settlers dedup by
    // signature hash, so re-firing is idempotent; failed settlements retry
    // on the next tick. Only runs when the pending count is nonzero and a
    // signing wallet exists.
    var settleIntervalSec = Q.Config.get(
        ['Safecloud', 'jet', 'settleIntervalSec'], 900);
    if (settleIntervalSec > 0) {
        setInterval(function () {
            try {
                var envs = Object.keys(_cloudTokens).map(function (k) {
                    return _cloudTokens[k];
                });
                if (!envs.length || !_settlementReady()) { return; }
                _settlePolicyTokens(envs);
                // Legacy dual-token author shares ride the same retention
                var withIncome = envs.filter(function (e) {
                    return e && e.revenue && e.revenue.incomeContract;
                });
                if (withIncome.length) {
                    _relayAuthorTokens(withIncome, withIncome[0].revenue);
                }
            } catch (e) {
                Q.log('Q.Safecloud.Jets: auto-settle tick failed: ' + e.message,
                    'Safecloud');
            }
        }, settleIntervalSec * 1000).unref();
    }

    // ── 0c. Testnet faucet (config-gated, OFF by default) ────────────────────
    // POST /Safecloud/faucet { address } → transfers faucetWei of Safebux
    // from the Jet wallet. Enable only on testnet:
    //   Safecloud.faucet = { enabled: true, wei: "1000000", perIpPerDay: 3 }
    // ip → [timestamps]; bounded + 24h TTL so it can't grow without bound.
    var _faucetHits = new _bounded.BoundedMap({ max: 50000, ttlMs: 86400000 });
    server.attached.express.post('/Safecloud/faucet', function (req, res) {
        if (!Q.Config.get(['Safecloud', 'faucet', 'enabled'], false)) {
            return res.status(404).json({ error: 'faucet disabled' });
        }
        var addr = req.body && req.body.address;
        if (!addr || !/^0x[0-9a-fA-F]{40}$/.test(addr)) {
            return res.status(400).json({ error: 'address required' });
        }
        var ip  = req.ip || 'unknown';
        var now = Date.now();
        var cap = Q.Config.get(['Safecloud', 'faucet', 'perIpPerDay'], 3);
        var hits = (_faucetHits.get(ip) || []).filter(function (t) {
            return now - t < 86400000;
        });
        _faucetHits.set(ip, hits);
        if (hits.length >= cap) {
            return res.status(429).json({ error: 'rate limited' });
        }
        if (!_settlementReady()) {
            return res.status(503).json({ error: 'faucet not configured' });
        }
        var wallet = _getJetWallet();
        var sbux   = Q.Config.get(['Safecloud', 'safebux', 'address'], null);
        hits.push(now); _faucetHits.set(ip, hits);
        var wei = _safeBigInt(
            Q.Config.get(['Safecloud', 'faucet', 'wei'], '1000000'), '1000000');
        try {
            var provider = Safecloud_Jets._evmProvider(SAFEBUX_CHAIN);
            var erc20 = new ethers.Contract(sbux,
                ['function transfer(address,uint256) returns (bool)'],
                wallet.connect(provider));
            erc20.transfer(addr, wei).then(function (tx) {
                res.json({ ok: true, tx: tx.hash, wei: wei.toString() });
            }).catch(function () {
                res.status(500).json({ error: 'transfer failed' });
            });
        } catch (e) {
            Q.log('Q.Safecloud.Jets: faucet error: ' + e.message, 'Safecloud');
            res.status(500).json({ error: 'faucet error' });
        }
    });

    // ── 0c2. Sponsorship — POST /Safecloud/sponsor/token ─────────────────────
    // The web2 bridge: this server signs a payment token AS PAYER for one of
    // its viewers. The viewer never appears on-chain — their channel is
    // line = keccak(viewerId), an opaque number only this sponsor can
    // decode. Config:
    //   Safecloud.sponsor = { enabled: true, maxWeiPerViewer: "100000",
    //                         privateKey: null }   // null → Jet wallet signs
    // Body: { viewerId, token?, recipientsHash?, policy?, maxWei? }
    // Returns a signed envelope the player attaches as its payment.
    // viewerId → cumulative max granted. Monotonic watermark (anti-over-grant).
    // Bounded so it can't grow forever; TTL is long (7d) so an active viewer is
    // never evicted mid-session, and the on-chain contract is the real ceiling
    // regardless. Evicting a stale viewer at worst re-allows the base grant.
    var _sponsorWatermarks = new _bounded.BoundedMap({ max: 200000, ttlMs: 604800000 });
    server.attached.express.post('/Safecloud/sponsor/token', function (req, res) {
      try {
        if (!Q.Config.get(['Safecloud', 'sponsor', 'enabled'], false)) {
            return res.status(404).json({ error: 'sponsorship disabled' });
        }
        var b = req.body || {};
        // viewerId is used as a map key and hashed into the line number —
        // require a sane, bounded string.
        if (!b.viewerId || typeof b.viewerId !== 'string'
                || b.viewerId.length > 256) {
            return res.status(400).json({ error: 'viewerId required' });
        }
        // maxWei is untrusted client input: a non-numeric value handed to
        // BigInt() throws inside the handler, which leaks a stack trace and
        // returns 500 instead of a clean error.
        if (b.maxWei !== undefined && b.maxWei !== null
                && !/^[0-9]+$/.test(String(b.maxWei).trim())) {
            return res.status(400).json({ error: 'maxWei must be a decimal string' });
        }
        var spKey  = Q.Config.get(['Safecloud', 'sponsor', 'privateKey'], null);
        var wallet = spKey ? new ethers.Wallet(spKey) : _getJetWallet();
        if (!wallet) {
            return res.status(503).json({ error: 'no sponsor wallet' });
        }
        var cap = BigInt(Q.Config.get(
            ['Safecloud', 'sponsor', 'maxWeiPerViewer'], '100000'));
        var prev = BigInt(_sponsorWatermarks.get(b.viewerId) || '0');
        var want = b.maxWei ? BigInt(b.maxWei) : (prev + 1000n);
        if (want > cap) {
            return res.status(402).json({
                error: 'sponsorship cap reached',
                cap: cap.toString(),
                granted: prev.toString()
            });
        }
        if (want <= prev) { want = prev; } // watermarks are monotonic
        _sponsorWatermarks.set(b.viewerId, want.toString());

        var chainHex = _chainIdToHex(SAFEBUX_CHAIN);
        var ocAddr = Q.Config.get(['Users', 'web3', 'contracts',
            'Safecloud/openclaiming', chainHex], OC_ADDRESS);
        var sbux = b.token ||
            Q.Config.get(['Safecloud', 'safebux', 'address'], null) ||
            '0x' + '00'.repeat(20);
        // Per-viewer channel: opaque line number
        var line = BigInt(ethers.keccak256(
            ethers.toUtf8Bytes('safecloud.sponsor.' + b.viewerId)));
        var now = Math.floor(Date.now() / 1000);
        var stm = {
            payer:          wallet.address,
            token:          sbux,
            recipientsHash: b.recipientsHash || ethers.ZeroHash,
            max:            want.toString(),
            line:           line.toString(),
            nbf:            0,
            exp:            now + 7 * 86400,
            chainId:        Number(SAFEBUX_CHAIN.split(':')[1] || 56),
            contract:       ocAddr
        };
        if (b.policy) { stm.policy = b.policy; }
        wallet.signTypedData(
            { name: 'OpenClaiming', version: '1',
              chainId: stm.chainId, verifyingContract: ocAddr },
            { Payment: [
                { name: 'payer',          type: 'address' },
                { name: 'token',          type: 'address' },
                { name: 'recipientsHash', type: 'bytes32' },
                { name: 'max',            type: 'uint256' },
                { name: 'line',           type: 'uint256' },
                { name: 'nbf',            type: 'uint256' },
                { name: 'exp',            type: 'uint256' },
                { name: 'contract',       type: 'address' }
            ] },
            { payer: stm.payer, token: stm.token,
              recipientsHash: stm.recipientsHash,
              max: BigInt(stm.max), line: BigInt(stm.line),
              nbf: 0n, exp: BigInt(stm.exp), contract: ocAddr }
        ).then(function (sig) {
            res.json({ stm: stm, sig: [{ signature: sig }],
                       granted: want.toString(), cap: cap.toString() });
        }).catch(function () {
            res.status(500).json({ error: 'signing failed' });
        });
      } catch (eSp) {
        // Never leak internals (stack traces, file paths) to a caller.
        Q.log('Q.Safecloud.Jets: sponsor endpoint error: ' + eSp.message, 'Safecloud');
        res.status(400).json({ error: 'bad request' });
      }
    });

    // ── 0d. Jet dashboard — GET /Safecloud/dashboard ─────────────────────────
    server.attached.express.get('/Safecloud/dashboard', function (req, res) {
        var wallet = _getJetWallet();
        var dropRows = Object.keys(Safecloud_Jets.drops).map(function (id) {
            var d = Safecloud_Jets.drops[id] || {};
            return '<tr><td>' + id.slice(0, 12) + '…</td><td>'
                + (d.evmAddress ? d.evmAddress.slice(0, 10) + '…' : '—')
                + '</td><td>' + ((d.storage && d.storage.GB) || 0) + ' GB</td><td>'
                + (d.reliabilityScore == null ? '—'
                    : (d.reliabilityScore === 0.5 ? 'new'
                       : (d.reliabilityScore * 100).toFixed(0) + '%'))
                + '</td><td>' + (!d.offlineSince ? '🟢' : '⚫') + '</td></tr>';
        }).join('');
        var pending = Object.keys(_cloudTokens).length;
        res.set('Content-Type', 'text/html').send('<!doctype html><html><head>'
            + '<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
            + '<title>Jet Dashboard</title><style>'
            + 'body{font-family:system-ui;background:#0d1117;color:#e6edf3;margin:0;padding:24px}'
            + 'h1{font-size:1.3rem}.card{background:#161b22;border:1px solid #30363d;'
            + 'border-radius:10px;padding:16px;margin:12px 0}'
            + '.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:12px}'
            + '.big{font-size:1.6rem;font-weight:600}.dim{color:#8b949e;font-size:.85rem}'
            + 'table{width:100%;border-collapse:collapse;font-size:.9rem}'
            + 'td,th{padding:6px 8px;border-bottom:1px solid #21262d;text-align:left}'
            + 'code{background:#21262d;padding:2px 6px;border-radius:4px}'
            + '</style></head><body><h1>⬡ Safecloud Jet</h1>'
            + '<div class="grid">'
            + '<div class="card"><div class="dim">Jet address</div><div><code id="addr">'
            + (wallet ? wallet.address : 'no wallet') + '</code></div></div>'
            + '<div class="card"><div class="dim">Connected Drops</div><div class="big">'
            + Object.keys(Safecloud_Jets.drops).length + '</div></div>'
            + '<div class="card"><div class="dim">Pending settlements</div><div class="big">'
            + pending + '</div></div>'
            + '<div class="card"><div class="dim">Gas / Earnings</div>'
            + '<div class="big" id="gas">…</div><div class="dim" id="earned"></div></div>'
            + '</div>'
            + '<div class="card"><div class="dim" style="margin-bottom:8px">Drops</div>'
            + '<table><tr><th>ID</th><th>EVM</th><th>Storage</th><th>Reliability</th><th></th></tr>'
            + (dropRows || '<tr><td colspan="5" class="dim">none connected</td></tr>')
            + '</table></div>'
            + '<script>fetch("/Safecloud/health").then(function(r){return r.json()})'
            + '.then(function(h){'
            + 'document.getElementById("gas").textContent=h.gasWei?'
            + '(Number(h.gasWei)/1e18).toFixed(4)+" BNB":"—";'
            + 'if(h.gasLow){document.getElementById("gas").style.color="#f85149"}'
            + '});</script></body></html>');
    });

    // ── 1b. /health — operator monitoring endpoint ────────────────────────────
    server.attached.express.get('/Safecloud/health', function (req, res) {
        var wallet = _getJetWallet();
        var health = {
            ok:          true,
            jetAddress:  wallet ? wallet.address : null,
            signing:     !!wallet,
            drops:       Object.keys(Safecloud_Jets.drops || {}).length,
            uptime:      process.uptime(),
            openclaiming: Q.Config.get(['Safecloud', 'openclaiming', 'address'], null),
            safebux:     Q.Config.get(['Safecloud', 'safebux', 'address'], null),
            requirePayment: Q.Config.get(['Safecloud', 'requirePayment'], false)
        };
        // Gas balance check (async, best-effort — reply carries a promise flag)
        if (wallet) {
            try {
                var provider = Safecloud_Jets._evmProvider(SAFEBUX_CHAIN);
                provider.getBalance(wallet.address).then(function (bal) {
                    health.gasWei = bal.toString();
                    health.gasLow = bal < 2000000000000000n; // < 0.002 BNB
                    res.json(health);
                }).catch(function () { health.gasWei = null; res.json(health); });
                return;
            } catch (eBal) { /* fall through */ }
        }
        res.json(health);
    });

    // ── 2. socket.io via Users.Socket.listen ─────────────────────────────────
    // Must attach to the app's public-facing server (same host:port Streams.js
    // and Users.js use for the "/Q" namespace), not the Q/nodeInternal default
    // that a bare Q.listen()/Users.Socket.listen() call would resolve to —
    // otherwise browsers can never reach the "/Safecloud/cloud" namespace and
    // get "Invalid namespace", even though the namespace really did register
    // (just on a server nothing outside 127.0.0.1 can connect to).
    var Users;
    try { Users = Q.require('Users'); } catch (e) {
        throw new Error('Q.Safecloud.Jets.listen: requires the Users plugin. ' + e.message);
    }
    var pubHost = Q.Config.get(['Safecloud', 'node', 'host'],
        Q.Config.get(['Q', 'node', 'host'], null));
    var pubPort = Q.Config.get(['Safecloud', 'node', 'port'],
        Q.Config.get(['Q', 'node', 'port'], null));
    var socket = Users.Socket.listen(Q.extend({
        host:  pubHost,
        port:  pubPort,
        https: Q.Config.get(['Q', 'node', 'https'], false) || {}
    }, options));

    // ── 3. /Safecloud/ namespace handlers ──────────────────────────────────────────
    socket.io.of('/Safecloud/cloud').on('connection', function (client) {
        // client.capability — set by Q.Socket middleware (userId may be null for anon Drops)
        var userId = client.capability && client.capability.userId || null;

        Q.log('Safecloud client connected: ' + client.id + (userId ? ' user:' + userId : ' (anon)'), 'Safecloud');

        /**
         * Register a socket handler with a crash guard.
         *
         * socket.io invokes handlers synchronously; an exception thrown
         * inside one is an UNCAUGHT exception that terminates the Node
         * process — i.e. a single malformed message from any anonymous
         * client would take down the Jet, every connected Drop, and every
         * viewer. Individual handlers validate their input, but this guard
         * makes that class of bug non-fatal by construction: the caller
         * gets an InternalError ack and the Jet keeps serving.
         * @private
         */
        function on(event, handler) {
            client.on(event, function (payload, ack) {
                try {
                    handler(payload, ack);
                } catch (e) {
                    Q.log('Q.Safecloud.Jets: handler ' + event + ' threw: '
                        + (e && e.message) + '\n' + (e && e.stack), 'Safecloud');
                    if (typeof ack === 'function') {
                        ack({ error: { code: 'InternalError',
                                       message: 'request could not be processed' } });
                    }
                }
            });
        }

        // ── Drop registration ─────────────────────────────────────────────────
        on('Safecloud/drop/register', function (payload, ack) {
            _handleDropRegister(client, userId, payload, ack);
        });

        // ── Drop inventory announce ───────────────────────────────────────────
        on('Safecloud/drop/announce', function (payload, ack) {
            _handleDropAnnounce(client, payload, ack);
        });

        // ── Drop intentional disconnect ───────────────────────────────────────
        on('Safecloud/drop/disconnect', function (payload, ack) {
            _handleDropDisconnect(client, payload, ack);
        });

        // ── Drop payment claim relay ──────────────────────────────────────────
        on('Safecloud/drop/claimPayments', function (payload, ack) {
            _handleDropClaimPayments(client, payload, ack);
        });

        // ── Server fragment registration (split-entropy bootstrap) ──────────
        // Author registers a random entropy fragment alongside createShareLink.
        // The Jet holds it and releases via HTTP /safecloud/fragment endpoint.
        on('Safecloud/content/registerFragment', function (payload, ack) {
            if (!payload || !payload.rootCid || !payload.fragment) {
                return ack && ack({ error: { code: 'BadRequest',
                    message: 'rootCid and fragment required' } });
            }
            _serverFragments.set(payload.rootCid, payload.fragment);
            ack && ack(null, { registered: true });
        });

        // ── Root key registration (pay-per-minute, Safecloud 3.5) ───────────
        // Content authors register the stream root key when publishing a
        // pay-per-minute stream.  The Jet stores it server-side and derives
        // per-chunk keys on demand — the root key NEVER leaves the Jet.
        // Payload: { rootCid, rootKey (base64), accessModel? }
        on('Safecloud/content/registerRootKey', function (payload, ack) {
            if (!payload || !payload.rootCid || !payload.rootKey) {
                return ack && ack({ error: { code: 'BadRequest',
                    message: 'rootCid and rootKey required' } });
            }
            var keyBuf;
            try { keyBuf = Buffer.from(payload.rootKey, 'base64'); } catch (e) {
                return ack && ack({ error: { code: 'BadRequest', message: 'rootKey must be base64' } });
            }
            if (keyBuf.length !== 32) {
                return ack && ack({ error: { code: 'BadRequest', message: 'rootKey must be 32 bytes' } });
            }
            var accessModel = payload.accessModel
                ? SafecloudAccess.parseAccessModel(payload.accessModel)
                : SafecloudAccess.DEFAULT_MODEL;
            // ── 4.0: persist via RightsManagement when enabled ──────────────
            if (_rightsManager) {
                try {
                    _rightsManager.registerRootKey({
                        rootCid:         payload.rootCid,
                        rootKey:         keyBuf,
                        accessModel:     accessModel,
                        creatorId:       userId,
                        creatorAuth:     payload.creatorAuth || null,
                        creatorPubKeyHex: payload.creatorPubKeyHex || null,
                    });
                } catch (err) {
                    return ack && ack({ error: { code: err.statusCode === 403 ? 'Forbidden' : 'BadRequest',
                        message: err.message } });
                }
            } else {
                _rootKeyStore.set(payload.rootCid, { key: keyBuf, accessModel: accessModel });
            }
            ack && ack(null, { registered: true });
        });

        // ── Cloud: subtree upload ─────────────────────────────────────────────
        on('Safecloud/subtree/put', function (payload, ack) {
            _handleSubtreePut(client, userId, payload, ack);
        });

        // ── Cloud: subtree download ───────────────────────────────────────────
        on('Safecloud/subtree/get', function (payload, ack) {
            _handleSubtreeGet(client, userId, payload, ack);
        });

        // ── safedb root-update gossip  (Safecloud 3.2) ───────────────────────
        // Peer Jets broadcast { appCid, track, rootCid, checkpointCid, seq,
        // jetId } after each successful track checkpoint write.  We merge it
        // into local _trackStore via WasmRunner.applyRootUpdate(), which skips
        // the message if our local seq is already >= the announced seq (monotone
        // anti-entropy guard in place of a full Bloom diff for 3.2).
        on('safedb:root-update', function (payload) {
            if (!payload || typeof payload !== 'object') { return; }
            if (payload.jetId === WasmRunner._jetId) { return; } // own echo
            WasmRunner.applyRootUpdate(payload).catch(function (err) {
                Q.log('Q.Safecloud.Jets: applyRootUpdate failed: '
                    + (err && err.message), 'Safecloud');
            });
        });

        // ── Cloud: check content availability without fetching ────────────────
        // Lightweight pre-flight check — "is at least one Drop online that can
        // serve this rootCid right now", with none of the grant/access/payment
        // checks Safecloud/subtree/get does before an actual fetch. Meant for
        // callers that need to know BEFORE committing to something (e.g. a
        // paywall charging credits) whether playback could even succeed, so
        // they don't charge a user only to hit "No Drops available" afterward.
        on('Safecloud/subtree/checkAvailable', function (payload, ack) {
            if (!ack) { return; }
            payload = payload || {};
            var rootCid = (typeof payload.rootCid === 'string') ? payload.rootCid : null;
            if (!rootCid) {
                return ack({ error: { code: 'BadRequest', message: 'rootCid required' } });
            }
            var flatCids = (_cidIndex[rootCid] && _cidIndex[rootCid]['track/data']) || [];
            if (!flatCids.length) {
                return ack(null, { available: false });
            }
            Safecloud_Jets.selectDrops([flatCids[0]], { forGet: true }).then(function (drops) {
                ack(null, { available: !!(drops && drops.length) });
            }).catch(function () {
                ack(null, { available: false });
            });
        });

        // ── Jet info — payment + network configuration for browser clients ────
        // Lets Clouds and Drops learn addresses/prices straight from the Jet,
        // with no dependency on PHP exposing plugin config to the page.
        on('Safecloud/jet/info', function (payload, ack) {
            if (!ack) { return; }
            var chainId = SAFEBUX_CHAIN;
            var hexId   = _chainIdToHex(chainId);
            ack(null, {
                evmAddress:     Q.Config.get(['Safecloud', 'jet', 'address'], null),
                requirePayment: Q.Config.get(['Safecloud', 'requirePayment'], false),
                sponsorUrl:     Q.Config.get(['Safecloud', 'sponsor', 'enabled'], false)
                                    ? '/Safecloud/sponsor/token' : null,
                safebux: {
                    address:     Q.Config.get(['Safecloud', 'safebux', 'address'], null),
                    chainId:     chainId,
                    perChunkWei: Q.Config.get(['Safecloud', 'safebux', 'perChunkWei'], '0')
                },
                openclaiming: {
                    address: Q.Config.get(['Users', 'web3', 'contracts',
                        'Safecloud/openclaiming', hexId], OC_ADDRESS)
                },
                drop: {
                    sbuxPerMB: Q.Config.get(['Safecloud', 'drop', 'sbuxPerMB'], 0.02),
                    claimThresholdSafebux:
                        Q.Config.get(['Safecloud', 'drop', 'claimThresholdSafebux'], '100000'),
                    minStakeSafebux:
                        Q.Config.get(['Safecloud', 'drop', 'minStakeSafebux'], '0')
                }
            });
        });

        // ── Explicit proof-of-storage challenge ───────────────────────────────
        on('Safecloud/chunk/challenge', function (payload, ack) {
            var cid = payload && payload.cid;
            if (!cid) { return ack && ack({ error: { code: 'BadRequest', message: 'cid required' } }); }

            var _selectedDrops = [];
            Safecloud_Jets.selectDrops([cid], { forGet: true }).then(function (drops) {
                _selectedDrops = drops;
                if (!drops.length) { return ack && ack(null, null); }
                return Safecloud_Jets.callDrop(drops[0], 'Safecloud/drop/challenge', { cid: cid });
            }).then(function (chunk) {
                if (!chunk) { return ack && ack(null, null); }
                var valid = Safecloud_Drops.verifyChallengeResponse(cid, chunk);
                if (!valid) {
                    var drop0 = _selectedDrops[0];
                    Q.log('Q.Safecloud.Jets: challenge CID mismatch from Drop ' + (drop0 && drop0.dropId), 'Safecloud');
                    Safecloud_Jets.emit('dropChallengeFail', drop0, cid);
                }
                ack && ack(null, valid ? chunk : null);
            }).catch(function (err) {
                ack && ack({ error: { code: 'InternalError', message: String(err) } });
            });
        });

        // ── SafecloudApp: execute handler by name ──────────────────────────
        // e.g. on_key_request for pay-per-view, subscription, DMCA-aware
        on('Safecloud/app/execute', function (payload, ack) {
            _handleAppExecute(client, userId, payload, ack);
        });

        // ── SafecloudApp: execute handler by route (dynamic sites) ───────
        on('Safecloud/app/route', function (payload, ack) {
            _handleAppRoute(client, userId, payload, ack);
        });

        // ── SafecloudApp: register an app manifest ───────────────────────
        on('Safecloud/app/register', function (payload, ack) {
            _handleAppRegister(client, userId, payload, ack);
        });

        // ── SafecloudApp: query receipt chain ────────────────────────────
        on('Safecloud/app/chain', function (payload, ack) {
            _handleAppChain(client, payload, ack);
        });

        // ── Transport disconnect ──────────────────────────────────────────────
        client.on('disconnect', function (reason) {
            Q.log('Safecloud client disconnected: ' + client.id
                + (userId ? ' user:' + userId : ' (anon)')
                + ' — reason: ' + reason, 'Safecloud');
            _handleClientDisconnect(client);
        });

        client.on('disconnecting', function (reason) {
            Q.log('Safecloud client disconnecting: ' + client.id
                + ' — reason: ' + reason + ', rooms: '
                + JSON.stringify(Array.from(client.rooms || [])), 'Safecloud');
        });
    });

    // ── 4. HTTP routes ────────────────────────────────────────────────────────
    // Must use the PUBLIC server's express app (same host:port resolved above
    // for Users.Socket.listen), not the internal `server` from step 1 — that's
    // the exact same public-vs-internal mistake already fixed for the socket.io
    // namespace (see the comment above step 2): Q.listen() with no options
    // resolves to Q/nodeInternal, so server.attached.express here was an
    // Express app nothing outside 127.0.0.1 could ever reach. These routes
    // (health, dashboard, and the /Safecloud/cloud/chunk + /subtree GETs the
    // embed player's HTTP-based chunk fetch depends on) were registering
    // successfully and then 404ing for every real browser request.
    // ── 3.5. IPFS/IPNS (Safecloud 3.3) — init BEFORE HTTP route registration ───
    // Must run before _registerHttpRoutes so _registerIpfsRoutes can check
    // Safecloud_Ipfs.isEnabled() and Safecloud_Ipfs.getMode() synchronously.
    if (Safecloud_Ipfs) {
        try {
            Safecloud_Ipfs.init({ Q: Q });
        } catch (e) {
            Q.log('Q.Safecloud.Jets: Safecloud_Ipfs.init failed: ' + e.message, 'Safecloud');
        }
    }
    if (Safecloud_Ipns) {
        try {
            Safecloud_Ipns.init({ Q: Q });
        } catch (e) {
            Q.log('Q.Safecloud.Jets: Safecloud_Ipns.init failed: ' + e.message, 'Safecloud');
        }
    }

    // ── 3.6. Storage backend (Safecloud 3.4) ────────────────────────────────────
    // When Safecloud.storage.backend is "s3" (or any future non-indexeddb value),
    // initialise the configured backend and register a synthetic local Drop record.
    // The local drop is selected alongside (or instead of) browser Drop nodes by
    // Router.selectForPut / selectForGet — callDrop handles it without socket.io.
    var _storageBackend = Q.Config.get(['Safecloud', 'storage', 'backend'], 'indexeddb');
    if (_storageBackend && _storageBackend !== 'indexeddb') {
        try {
            var _StorageClass = require('./Storage/' + _capitalise(_storageBackend));
            var _s3Config     = Q.Config.get(['Safecloud', 'storage', _storageBackend], {});
            _StorageClass.init(_s3Config);
            Safecloud_Drops.initStorage(_StorageClass);

            // Register the local synthetic drop so Router can route to it
            var _localStorageGB = Q.Config.get(['Safecloud', 'storage', 'localGB'], 1000);
            Safecloud_Jets.drops[LOCAL_DROP_ID] = {
                dropId:           LOCAL_DROP_ID,
                socketId:         null,
                socket:           null,
                _local:           true,           // sentinel for callDrop bypass
                clientId:         null,
                userId:           null,
                evmAddress:       null,
                delegation:       null,
                publicKey:        null,
                storage:          { GB: _localStorageGB },
                used:             0,
                prollyRoot:       null,
                bloomFilter:      null,
                reliabilityScore: 1.0,
                offlineSince:     null,
                registeredAt:     Date.now(),
                reconnectedAt:    Date.now(),
                minPerChunkWei:   '0'
            };
            if (Q.Safecloud && Q.Safecloud.Router
                    && typeof Q.Safecloud.Router.onDropRegistered === 'function') {
                Q.Safecloud.Router.onDropRegistered(Safecloud_Jets.drops[LOCAL_DROP_ID], null);
            }
            Q.log('Q.Safecloud.Jets: storage backend "' + _storageBackend
                + '" initialised (local drop ' + LOCAL_DROP_ID + ')', 'Safecloud');
        } catch (e) {
            Q.log('Q.Safecloud.Jets: storage backend "' + _storageBackend
                + '" init failed: ' + e.message + ' — falling back to browser Drops', 'Safecloud');
        }
    }

    var pubServer = Q.listen({
        host:  pubHost,
        port:  pubPort,
        https: Q.Config.get(['Q', 'node', 'https'], false) || {}
    });
    var app = pubServer.attached.express;
    _registerHttpRoutes(app);

    // ── 5. Grace-period sweep ─────────────────────────────────────────────────
    var graceMs = Q.Config.get(['Safecloud', 'drop', 'offlineGraceMs'], GRACE_MS_DEFAULT);
    _graceSweepInterval = setInterval(function () {
        var now = Date.now();
        Object.keys(Safecloud_Jets.drops).forEach(function (dropId) {
            var drop = Safecloud_Jets.drops[dropId];
            if (drop.offlineSince && (now - drop.offlineSince) > graceMs) {
                Safecloud_Jets.emit('dropDisconnect', drop);
                if (Q.Safecloud.Router && typeof Q.Safecloud.Router.onDropDisconnected === 'function') {
                    Q.Safecloud.Router.onDropDisconnected(drop);
                }
                delete Safecloud_Jets.drops[dropId];
                delete _dropProllyStores[dropId];
                Q.log('Q.Safecloud.Jets: grace expired, evicted Drop ' + dropId, 'Safecloud');
            }
        });
    }, graceMs);

    // ── 5.5 Episode availability tracking ─────────────────────────────────────
    // Media/episode streams with a Safecloud-stored video should disappear
    // from /clips listings once every Drop holding their content has gone
    // offline, and reappear once one reconnects. Streams_Stream.closedTime is
    // the mechanism: Media::mostViewedEpisodes() already filters it, and
    // Streams::related() already excludes any related stream whose
    // testReadLevel('see') fails (which closedTime causes, for anyone but the
    // stream's own publisher) -- so just keeping closedTime in sync here is
    // the whole fix; no listing-side code needed.
    //
    // Two complementary paths keep it in sync, registered once per listen():
    //   - event-driven (fast): Router emits 'available'/'unavailable' on each
    //     real 0<->1 coverage transition (see Router.js onDropAnnounce/
    //     onDropDisconnected) -- flip immediately.
    //   - periodic (safety net): Router's in-memory coverage is wiped on every
    //     Jet restart with no event to replay it, so also re-derive true state
    //     for every known Safecloud episode on an interval, skipping an
    //     initial startup grace window so a restart doesn't transiently close
    //     everything before Drops have reconnected and re-announced.
    // NOTE on every _episodeAvailabilityLog(...) call in this section (and
    // in the _isRootCidAvailable/_applyEpisodeClosedTime/
    // _notifyPublisherVideoOffline/_setEpisodesByRootCid helpers below):
    // that wrapper (defined just above this section) passes Q.log's own
    // second ("name") argument as `false` -- which is what actually routes
    // a message to the console (see Q.log's source, classes/Q.js: passing
    // NO second argument defaults `name` to Q.Config.get(['Q','app'], false),
    // normally truthy for a real running app, so it would *still* silently
    // write to a log file instead of the terminal; only an explicitly falsy
    // `name` hits Q.log's `if (!name) return console.log...` branch) --
    // UNLESS Safecloud.jet.debugging is explicitly set to false, in which
    // case the wrapper passes 'Safecloud' instead, sending the exact same
    // message to the Safecloud_node log file instead of the console. Every
    // Q.log(...) call stays in the source either way; only where the
    // message goes is config-gated. Defaults to true (today's
    // always-console behavior, unchanged for anyone who hasn't set this).
    if (Q.Safecloud.Router) {
        Q.Safecloud.Router.on('unavailable', function (rootCid) {
            _episodeAvailabilityLog('Q.Safecloud.Jets: Router says UNAVAILABLE for rootCid ' + rootCid + ' -- closing matching episode(s)');
            _setEpisodesByRootCid(rootCid, true);
        });
        Q.Safecloud.Router.on('available', function (rootCid) {
            _episodeAvailabilityLog('Q.Safecloud.Jets: Router says AVAILABLE for rootCid ' + rootCid + ' -- reopening matching episode(s)');
            _setEpisodesByRootCid(rootCid, false);
        });
    } else {
        _episodeAvailabilityLog('Q.Safecloud.Jets: Q.Safecloud.Router is not available -- '
            + 'episode availability event listeners were NOT registered');
    }

    var episodeSweepIntervalMs = Q.Config.get(['Safecloud', 'video', 'offlineCheckIntervalMs'], 300000);
    var episodeSweepStartupGraceMs = Q.Config.get(['Safecloud', 'video', 'startupGraceMs'], 180000);
    var episodeSweepBatchSize = Q.Config.get(['Safecloud', 'video', 'offlineCheckBatchSize'], 50);
    var episodeSweepStartedAt = Date.now();
    var episodeSweepOffset = 0;

    // offlineCheckIntervalMs: false (or any falsy/non-positive value) turns
    // the periodic sweep off entirely -- e.g. for local testing, so episodes
    // never get auto-closed just because this process's in-memory Drop
    // coverage hasn't caught up yet. Checked explicitly rather than just
    // passing a falsy value to setInterval: setInterval(fn, false) coerces
    // its delay to 0 and fires in a tight loop instead of never, same
    // footgun as the 32-bit-overflow bug this config block had before (see
    // the bugfix log). The event-driven Router 'unavailable'/'available'
    // listeners above are a separate, real-time mechanism and are NOT
    // affected by this flag -- they still close/reopen episodes immediately
    // on an actual Drop coverage change.
    if (!episodeSweepIntervalMs || episodeSweepIntervalMs <= 0) {
        _episodeAvailabilityLog('Q.Safecloud.Jets: episode availability sweep DISABLED -- '
            + 'Safecloud.video.offlineCheckIntervalMs is falsy');
    } else {
        _episodeAvailabilityLog('Q.Safecloud.Jets: episode availability sweep scheduled -- interval='
            + episodeSweepIntervalMs + 'ms, startupGrace=' + episodeSweepStartupGraceMs
            + 'ms, batchSize=' + episodeSweepBatchSize);
        setInterval(function () {
            var sinceStart = Date.now() - episodeSweepStartedAt;
            if (sinceStart < episodeSweepStartupGraceMs) {
                _episodeAvailabilityLog('Q.Safecloud.Jets: episode availability sweep tick skipped -- '
                    + 'still in startup grace window ('
                    + Math.round((episodeSweepStartupGraceMs - sinceStart) / 1000) + 's left)');
                return;
            }
            var Streams, Db;
            try {
                Streams = Q.require('Streams');
                Db = Q.require('Db');
            } catch (e) {
                _episodeAvailabilityLog('Q.Safecloud.Jets: episode availability sweep tick aborted -- '
                    + 'Q.require("Streams"/"Db") threw: ' + (e && e.message || e));
                return;
            }
            Streams.Stream.SELECT('*').where({ type: 'Media/episode' })
                .where(new Db.Expression("JSON_EXTRACT(attributes, '$.video.rootCid') IS NOT NULL"))
                .limit(episodeSweepBatchSize, episodeSweepOffset)
                .execute(function (err, rows) {
                    if (err) {
                        _episodeAvailabilityLog('Q.Safecloud.Jets: episode availability sweep query failed: ' + err);
                        return;
                    }
                    rows = rows || [];
                    _episodeAvailabilityLog('Q.Safecloud.Jets: episode availability sweep tick -- '
                        + 'offset=' + episodeSweepOffset + ', found ' + rows.length
                        + ' episode(s) with a rootCid to check');
                    episodeSweepOffset = (rows.length < episodeSweepBatchSize)
                        ? 0
                        : episodeSweepOffset + episodeSweepBatchSize;
                    rows.forEach(function (stream) {
                        var video = stream.getAttribute('video') || {};
                        var rootCid = video.rootCid;
                        var label = stream.fields.publisherId + '/' + stream.fields.name;
                        if (!rootCid) {
                            _episodeAvailabilityLog('Q.Safecloud.Jets: sweep: ' + label + ' has no video.rootCid -- skipping');
                            return;
                        }
                        _isRootCidAvailable(rootCid, function (available) {
                            _episodeAvailabilityLog('Q.Safecloud.Jets: sweep: ' + label + ' (rootCid ' + rootCid + ') -- '
                                + 'available=' + available + ', currently '
                                + (stream.fields.closedTime ? 'closed' : 'open'));
                            _applyEpisodeClosedTime(stream, !available);
                        });
                    });
                });
        }, episodeSweepIntervalMs);
    }

    // ── 6. Router + JetSwarm ─────────────────────────────────────────────────
    _initSwarm(options);

    // ── 7. WASM execution engine ─────────────────────────────────────────────
    var _jetKeypair = Q.Config.get(['Safecloud', 'jet', 'keypair'], null);
    WasmRunner.init({
        Q:          Q,
        Jets:       Safecloud_Jets,
        Client:     Safecloud_Client,
        jetId:      Q.Config.get(['Safecloud', 'jet', 'address'], 'jet-' + crypto.randomBytes(8).toString('hex')),
        fuelLimit:  Q.Config.get(['Safecloud', 'wasm', 'fuelLimit'],   10000000),
        memoryLimit: Q.Config.get(['Safecloud', 'wasm', 'memoryLimit'], 16 * 1024 * 1024),
        signFn: _jetKeypair ? function (buf) {
            var sign = crypto.createSign('SHA256');
            sign.update(buf);
            return sign.sign(_jetKeypair, 'hex');
        } : null,
        // Durable track checkpoint index (Safecloud 3.2)
        checkpointIndexPath: Q.Config.get(
            ['Safecloud', 'wasm', 'checkpointIndexPath'],
            require('path').join(require('os').homedir(), '.safecloud-checkpoints.json')
        )
    });

    // ── Wire gossip emit callback (Safecloud 3.2) ─────────────────────────
    // After each checkpoint write, WasmRunner calls this to broadcast the
    // new root CID to all peer Jets over the /Safecloud/cloud namespace.
    WasmRunner._emitRootUpdate = function (msg) {
        try {
            socket.io.of('/Safecloud/cloud').emit('safedb:root-update', msg);
        } catch (e) {
            Q.log('Q.Safecloud.Jets: safedb:root-update emit failed: '
                + (e && e.message), 'Safecloud');
        }
    };

    // ── Restore track state from Drops checkpoints (Safecloud 3.2) ───────
    // Best-effort — Jets start serving immediately; restoration completes
    // asynchronously. Handlers that execute before restoration finishes
    // start from empty state and will checkpoint after their first write.
    WasmRunner.restoreCheckpoints(
        Q.Config.get(
            ['Safecloud', 'wasm', 'checkpointIndexPath'],
            require('path').join(require('os').homedir(), '.safecloud-checkpoints.json')
        )
    ).then(function () {
        Q.log('Q.Safecloud.Jets: WasmRunner track restore complete', 'Safecloud');
    }).catch(function (err) {
        Q.log('Q.Safecloud.Jets: WasmRunner track restore error: '
            + (err && err.message), 'Safecloud');
    });

    Q.log('Q.Safecloud.Jets: WasmRunner initialized', 'Safecloud');

    // ── 8. Rights management (Safecloud 4.0) ─────────────────────────────────
    var rightsEnabled = Q.Config.get(['Safecloud', 'rights', 'enabled'], false);
    if (rightsEnabled && RightsManagement) {
        var rightsDbPath = Q.Config.get(
            ['Safecloud', 'rights', 'dbPath'],
            require('path').join(Q.app.DIR, 'local', 'rights.db')
        );
        _rightsManager = new RightsManagement({
            rateLimitCapacity:   Q.Config.get(['Safecloud', 'rights', 'rateLimitCapacity'],   20),
            rateLimitRefillRate: Q.Config.get(['Safecloud', 'rights', 'rateLimitRefillRate'], 20 / 60000),
            publisherAuthMaxAgeMs: Q.Config.get(['Safecloud', 'rights', 'publisherAuthMaxAgeMs'], 86400000),
        });
        _rightsManager.open(rightsDbPath);
        RightsManagement.registerRoutes(app, _rightsManager);
        Q.log('Q.Safecloud.Jets: rights management (4.0) enabled — db: ' + rightsDbPath, 'Safecloud');

        // ── 3.8: admin control panel ──────────────────────────────────────
        if (ControlPanel) {
            var adminToken = Q.Config.get(['Safecloud', 'admin', 'token'], null);
            ControlPanel.registerRoutes(app, _rightsManager, { adminToken: adminToken });
            Q.log('Q.Safecloud.Jets: admin control panel enabled at /Safecloud/admin/' +
                (adminToken ? ' (token-protected)' : ' (open — set Safecloud.admin.token to restrict)'),
                'Safecloud');
        }

        // ── 4.1: author control panel ─────────────────────────────────────
        if (AuthorPanel) {
            AuthorPanel.registerRoutes(app, _rightsManager);
            Q.log('Q.Safecloud.Jets: author control panel enabled at /Safecloud/author/panel', 'Safecloud');
        }

        // ── 4.1: OCP Delegation ──────────────────────────────────────────
        if (Delegation) {
            _delegation = new Delegation(_rightsManager._db);
            Delegation.registerRoutes(app, _delegation);
            Q.log('Q.Safecloud.Jets: OCP delegation enforcement enabled', 'Safecloud');
        }
    }

    // ── 4.6: welcome panel / onboarding hub ──────────────────────────────
    if (WelcomePanel) {
        var editorPort = Q.Config.get(['Editors', 'sandbox', 'port'], null);
        WelcomePanel.registerRoutes(app, {
            port:            Q.Config.get(['Q', 'node', 'port'], 8080),
            editorPort:      editorPort,
            rightsManager:   _rightsManager
        });
        Q.log('Q.Safecloud.Jets: welcome hub at / and /Safecloud/', 'Safecloud');
    }

    // ── 9. MySQL protocol server for the DB engine (Safecloud 3.7) ───────────
    // Any app that speaks MySQL — PHP, Python, Ruby — can query Safecloud/DB
    // over TCP without code changes.  Disabled by default; enable via config:
    //   Q.Config.set(['Safecloud', 'db', 'mysql', 'port'], 3306);
    var mysqlCfg = Q.Config.get(['Safecloud', 'db', 'mysql'], null);
    if (mysqlCfg && mysqlCfg.port) {
        try {
            var MySQLServer = require('./DB/MySQLServer');
            var Database    = require('./DB');
            var mysqlDbPath = mysqlCfg.dbPath
                || (rightsEnabled && _rightsManager
                    ? _rightsManager._db._dbPath    // reuse rights DB if open
                    : require('path').join(Q.app.DIR, 'local', 'safecloud.sc'));
            var mysqlDb = (rightsEnabled && _rightsManager)
                ? _rightsManager._db                // share the open DB instance
                : new Database(mysqlDbPath);
            var _mysqlSrv = new MySQLServer(mysqlDb, {
                host:     mysqlCfg.host     || '127.0.0.1',
                port:     mysqlCfg.port,
                password: mysqlCfg.password,  // required — MySQLServer throws if missing or weak
                dbName:   mysqlCfg.dbName   || 'safecloud'
            });
            _mysqlSrv.listen(function (err) {
                if (err) {
                    Q.log('Q.Safecloud.Jets: MySQL server error — ' + err.message, 'Safecloud');
                } else {
                    Q.log('Q.Safecloud.Jets: MySQL server listening on '
                        + (mysqlCfg.host || '127.0.0.1') + ':' + mysqlCfg.port, 'Safecloud');
                }
            });
        } catch (e) {
            Q.log('Q.Safecloud.Jets: could not start MySQL server — ' + e.message, 'Safecloud');
        }
    }

    _listenResult = { internal: server, socket: socket };
    return _listenResult;
};

Safecloud_Jets.listen.options = {};

// ─────────────────────────────────────────────────────────────────────────────
// Episode availability tracking  (private — wired up from listen(), step 5.5)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Routes one episode-availability-tracking log message to the console
 * (today's default, unchanged) or to the Safecloud_node log file only,
 * per Safecloud.jet.debugging. Every Q.log(...) call in this subsystem
 * (the periodic sweep, the Router 'available'/'unavailable' listeners,
 * and the _isRootCidAvailable/_applyEpisodeClosedTime/
 * _notifyPublisherVideoOffline/_setEpisodesByRootCid helpers below) goes
 * through this wrapper instead of calling Q.log directly, so the calls
 * themselves never need to be removed to quiet a noisy terminal -- e.g.
 * during local testing, set Safecloud.jet.debugging: false in an app's
 * local/app.json (Node-side config, needs a process restart to take
 * effect, same as other Safecloud.jet.* keys) and these same messages
 * keep getting written, just to the log file instead of stdout. Separate
 * from _sessionDiagnosticLog (which skips entirely instead of just moving
 * off stdout) because this subsystem's volume is low -- one sweep tick
 * per offlineCheckIntervalMs plus occasional Router events, not one call
 * per chunk request -- so there's no reason to ever drop it silently.
 * @method _episodeAvailabilityLog
 * @private
 * @param {String} message
 */
function _episodeAvailabilityLog(message) {
    var debugging = Q.Config.get(['Safecloud', 'jet', 'debugging'], true);
    Q.log(message, debugging ? false : 'Safecloud');
}

/**
 * Is any Drop online right now for this rootCid? Same check the existing
 * Safecloud/subtree/checkAvailable handler makes (paywall pre-flight).
 * @method _isRootCidAvailable
 * @private
 * @param {String} rootCid
 * @param {Function} callback  fn(available: Boolean)
 */
function _isRootCidAvailable(rootCid, callback) {
    var flatCids = (_cidIndex[rootCid] && _cidIndex[rootCid]['track/data']) || [];
    if (!flatCids.length) {
        _episodeAvailabilityLog('Q.Safecloud.Jets: _isRootCidAvailable(' + rootCid + ') -- '
            + 'no _cidIndex entry (or empty track/data) -- treating as unavailable. '
            + 'Known _cidIndex keys so far: ' + Object.keys(_cidIndex).length);
        return callback(false);
    }
    Safecloud_Jets.selectDrops([flatCids[0]], { forGet: true }).then(function (drops) {
        var available = !!(drops && drops.length);
        _episodeAvailabilityLog('Q.Safecloud.Jets: _isRootCidAvailable(' + rootCid + ') -- '
            + 'selectDrops returned ' + (drops ? drops.length : 0) + ' drop(s) -- available=' + available);
        callback(available);
    }).catch(function (err) {
        _episodeAvailabilityLog('Q.Safecloud.Jets: _isRootCidAvailable(' + rootCid + ') -- '
            + 'selectDrops threw: ' + (err && err.message || err) + ' -- treating as unavailable');
        callback(false);
    });
}

/**
 * Sets or clears a Media/episode stream's closedTime to match availability,
 * skipping the write entirely when it's already correct.
 * @method _applyEpisodeClosedTime
 * @private
 * @param {Streams.Stream} stream
 * @param {Boolean} offline
 * @param {Function} [callback]
 */
function _applyEpisodeClosedTime(stream, offline, callback) {
    var label = stream.fields.publisherId + '/' + stream.fields.name;
    var isClosed = !!stream.fields.closedTime;
    if (isClosed === offline) {
        _episodeAvailabilityLog('Q.Safecloud.Jets: ' + label + ' already ' + (offline ? 'closed' : 'open')
            + ' -- no change needed');
        return callback && callback();
    }
    _episodeAvailabilityLog('Q.Safecloud.Jets: ' + (offline ? 'CLOSING' : 'RE-OPENING') + ' episode ' + label
        + ' (closedTime ' + (offline ? 'set' : 'cleared') + ')');
    // Db.Row's tracked getter/setter for each column lives on `stream.fields`,
    // not on the Row instance itself (see classes/Db/Row.js's constructor --
    // Object.defineProperty(this.fields, k, {get, set}), never on `this`).
    // `stream.closedTime = ...` silently creates an untracked, meaningless
    // own-property that .save() never looks at (it only persists keys in
    // row._fieldsModified, which only the fields.* setter populates) -- so
    // the save would "succeed" having written nothing. Must go through
    // stream.fields.closedTime for beforeSet_closedTime's Date conversion
    // (see Base/Streams/Stream.js) and the dirty-tracking to both fire.
    stream.fields.closedTime = offline ? new Date() : null;
    stream.save(function (err) {
        if (err) {
            _episodeAvailabilityLog('Q.Safecloud.Jets: FAILED to update closedTime for ' + label + ': ' + err);
        } else {
            _episodeAvailabilityLog('Q.Safecloud.Jets: closedTime saved for ' + label);
            if (offline) {
                _notifyPublisherVideoOffline(stream);
            }
        }
        callback && callback();
    });
}

/**
 * Emails the stream's publisher letting them know their video was just
 * hidden from listings for lack of available Drops, with a link to
 * reconnect one. Only ever called from _applyEpisodeClosedTime, right
 * after a real offline transition is saved -- that function's own
 * "already closed -- no change needed" guard (above) is what keeps this
 * from re-firing on every sweep tick for a video that's already hidden.
 * Best-effort: any failure here is only logged, never thrown -- losing
 * a notification email isn't worth destabilizing the availability sweep.
 * @method _notifyPublisherVideoOffline
 * @private
 * @param {Streams.Stream} stream
 */
function _notifyPublisherVideoOffline(stream) {
    var label = stream.fields.publisherId + '/' + stream.fields.name;
    var Users;
    try {
        Users = Q.require('Users');
    } catch (e) {
        _episodeAvailabilityLog('Q.Safecloud.Jets: _notifyPublisherVideoOffline(' + label + ') aborted -- '
            + 'Q.require("Users") threw: ' + (e && e.message || e));
        return;
    }
    Users.fetch(stream.fields.publisherId, function (err, result, fetched) {
        // `this` is the retrieved Users.User row (Db.Row's retrieve()
        // calls back as `callback.call(self, err, result, fetched)`).
        var emailAddress = fetched && this.fields.emailAddress;
        if (err || !emailAddress) {
            _episodeAvailabilityLog('Q.Safecloud.Jets: _notifyPublisherVideoOffline(' + label + ') -- '
                + 'no email address on file, skipping');
            return;
        }
        Users.Email.sendMessage(
            emailAddress,
            ['Media/content', ['email', 'videoOffline', 'subject']],
            'Media/email/videoOffline',
            {
                title: stream.fields.title,
                dropUrl: Q.url('safecloud/drop')
            },
            { html: true },
            function (err) {
                if (err) {
                    _episodeAvailabilityLog('Q.Safecloud.Jets: failed to email publisher for ' + label + ': ' + err);
                } else {
                    _episodeAvailabilityLog('Q.Safecloud.Jets: emailed publisher for ' + label);
                }
            }
        );
    });
}

/**
 * Looks up the Media/episode stream(s) with this exact rootCid and applies
 * the given availability. Event-driven fast path — see Router.js's
 * 'available'/'unavailable' emits at each real coverage transition.
 * @method _setEpisodesByRootCid
 * @private
 * @param {String} rootCid
 * @param {Boolean} offline
 */
function _setEpisodesByRootCid(rootCid, offline) {
    var Streams, Db;
    try {
        Streams = Q.require('Streams');
        Db = Q.require('Db');
    } catch (e) {
        _episodeAvailabilityLog('Q.Safecloud.Jets: _setEpisodesByRootCid(' + rootCid + ') aborted -- '
            + 'Q.require("Streams"/"Db") threw: ' + (e && e.message || e));
        return;
    }
    Streams.Stream.SELECT('*').where({ type: 'Media/episode' }).where(new Db.Expression({
        "JSON_EXTRACT(attributes, '$.video.rootCid') =": rootCid
    })).execute(function (err, rows) {
        if (err) {
            _episodeAvailabilityLog('Q.Safecloud.Jets: _setEpisodesByRootCid(' + rootCid + ') query failed: ' + err);
            return;
        }
        rows = rows || [];
        _episodeAvailabilityLog('Q.Safecloud.Jets: _setEpisodesByRootCid(' + rootCid + ') -- '
            + 'found ' + rows.length + ' matching episode(s)');
        rows.forEach(function (stream) {
            _applyEpisodeClosedTime(stream, offline);
        });
    });
}

// ─────────────────────────────────────────────────────────────────────────────
// Socket event handlers  (private — called from listen())
// ─────────────────────────────────────────────────────────────────────────────

function _handleDropRegister(client, userId, payload, ack) {
    if (!payload || !payload.dropId) {
        return ack && ack({ error: { code: 'BadRequest', message: 'dropId required' } });
    }

    var dropId      = payload.dropId;
    var evmAddress  = payload.evmAddress || null;
    var delegation  = payload.delegation || null;
    var publicKey   = payload.publicKey || null;
    // Untrusted: the Drop asserts its own storage. Coerce to a finite,
    // bounded, non-negative number so neither NaN (silent exclusion from
    // routing) nor an absurd claim (routing capture) can enter the registry.
    var _maxGB      = Q.Config.get(['Safecloud', 'router', 'maxClaimedGB'], 65536);
    var _rawGB      = payload.storage && payload.storage.GB;
    var _gb         = (typeof _rawGB === 'number') ? _rawGB : parseFloat(_rawGB);
    if (!Number.isFinite(_gb) || _gb < 0) { _gb = 0; }
    if (_gb > _maxGB) { _gb = _maxGB; }
    var storage     = { GB: _gb };
    var prollyRoot  = payload.prollyRoot || null;
    var bloomFilter = payload.bloomFilter || null;

    // Verify delegation claim if present using Q.Crypto.OpenClaim.verify.
    // Delegation is a self-issued OCP claim: iss=EVM addr, key=[ES256 SPKI URI], sig=[P-256].
    // Q.Crypto.OpenClaim.verify handles key URI resolution, canonicalization, and ES256 check.
    var _afterDelegationCheck = function () {
        // Open this drop's payment line up front (fire-and-forget) so its
        // watermark claims are settleable the moment it earns anything.
        if (evmAddress) {
            try { _openDropLine(evmAddress); } catch (e) { /* non-fatal */ }
        }
        _registerDrop(client, userId, payload, ack,
            dropId, evmAddress, delegation, publicKey, storage, prollyRoot, bloomFilter);
    };

    if (delegation && delegation.key && delegation.key.length && delegation.sig && delegation.sig[0]) {
        var stm      = delegation.stm || {};
        var nowSec   = Math.floor(Date.now() / 1000);
        var claimExp = stm.exp || 0;
        if (claimExp && claimExp < nowSec) {
            return ack && ack({ error: { code: 'Unauthorized', message: 'Delegation claim expired' } });
        }
        if (stm.sessionKeyES256 && publicKey && stm.sessionKeyES256 !== publicKey) {
            return ack && ack({ error: { code: 'Unauthorized', message: 'Session key mismatch' } });
        }
        if (stm.sessionKeyEIP712 && evmAddress &&
            stm.sessionKeyEIP712.toLowerCase() !== evmAddress.toLowerCase()) {
            return ack && ack({ error: { code: 'Unauthorized', message: 'EVM address mismatch' } });
        }
        Q.Crypto.OpenClaim.verify(delegation).then(function (ok) {
            if (!ok) {
                return ack && ack({ error: { code: 'Unauthorized', message: 'Invalid delegation signature' } });
            }
            _afterDelegationCheck();
        }).catch(function () {
            ack && ack({ error: { code: 'Unauthorized', message: 'Delegation verification failed' } });
        });
    } else {
        _afterDelegationCheck();
    }
    return; // rest of handler runs inside _registerDrop
}

function _registerDrop(client, userId, payload, ack,
    dropId, evmAddress, delegation, publicKey, storage, prollyRoot, bloomFilter) {

    var minStake = Q.Config.get(['Safecloud', 'drop', 'minStakeSafebux'], '0');
    var cold     = false;

    var existing = Safecloud_Jets.drops[dropId];
    var isReconnect = !!existing;

    var drop = existing || {};
    // client (a socket.io Socket instance) is a deeply circular object graph
    // (socket -> namespace -> every connected socket -> server -> every
    // namespace -> ...). Q.isPlainObject() treats any plain-ish class
    // instance as copyable, and Q.extend's internal Q.copy() recursion has
    // an off-by-one (levels defaults to 0, but still computes levels-1 = -1,
    // which stays truthy forever) that makes its depth limit never actually
    // stop it — so putting a live socket through Q.extend's value-copying
    // path recurses until the stack overflows. Assign it directly instead;
    // we want the same live reference here, never a copy.
    drop.socket   = client;
    drop.socketId = client.id;
    Q.extend(drop, {
        dropId:           dropId,
        clientId:         payload.clientId || null,
        userId:           userId,
        evmAddress:       evmAddress,
        delegation:       delegation,
        publicKey:        publicKey,
        storage:          storage,
        used:             (function (u) {
                              var n = (typeof u === 'number') ? u : parseFloat(u);
                              return (Number.isFinite(n) && n >= 0) ? n : 0;
                          })(payload.used),
        offlineSince:     null,
        registeredAt:     drop.registeredAt || Date.now(),
        reconnectedAt:    Date.now(),
        reliabilityScore: existing ? Math.max(0, existing.reliabilityScore - 0.25) : 0.5,
        // Drop's minimum acceptable price per chunk in Safebux wei.
        // Set by Drop at registration. Jet skips if offerPrice < minPerChunkWei.
        // Sanitized at the boundary: payload.minPerChunkWei is untrusted
        // client input. Store it as a canonical decimal string (or the
        // default) so no downstream BigInt() can throw on it.
        minPerChunkWei:   _safeBigInt(
                              payload.minPerChunkWei
                              || (existing && existing.minPerChunkWei),
                              Q.Config.get(['Safecloud', 'safebux', 'perChunkWei'],
                                  PER_CHUNK_WEI_DEFAULT)
                          ).toString()
    });

    _socketToDropId[client.id] = dropId;
    Safecloud_Jets.drops[dropId] = drop;

    // Prolly reconciliation
    var jetHasRoot = !!(existing && existing.prollyRoot);
    if (!jetHasRoot) {
        cold = true;
        drop.prollyRoot = prollyRoot;
    } else {
        Safecloud_Jets._reconcileDropInventory(drop, prollyRoot);
    }

    // Bloom filter — attach if cold or first contact
    if (bloomFilter) {
        Safecloud_Jets._attachBloomFilter(drop, bloomFilter);
    }

    if (isReconnect) {
        Safecloud_Jets.emit('dropReconnect', drop);
    } else {
        Safecloud_Jets.emit('dropRegister', drop);
    }

    // Notify Router
    if (Q.Safecloud.Router && typeof Q.Safecloud.Router.onDropRegistered === 'function') {
        Q.Safecloud.Router.onDropRegistered(drop, prollyRoot);
    }

    ack && ack(null, { dropId: dropId, cold: cold, minStake: minStake });
}

function _handleDropAnnounce(client, payload, ack) {
    if (!payload || !payload.dropId) {
        return ack && ack({ error: { code: 'BadRequest', message: 'dropId required' } });
    }
    var dropId = payload.dropId;
    var drop   = Safecloud_Jets.drops[dropId];
    if (!drop) {
        return ack && ack({ error: { code: 'NotFound', message: 'Drop not registered' } });
    }
    Q.log('Q.Safecloud.Jets: announce from ' + dropId
        + ' reason=' + payload.reason
        + ' hasSignature=' + !!payload.signature
        + ' hasPublicKey=' + !!drop.publicKey
        + ' diffLen=' + (payload.diff ? payload.diff.length : 0)
        + ' sampleCids=' + JSON.stringify((payload.diff || []).slice(0, 3).map(function (e) { return e && e.cid; })),
        'Safecloud');
    // Verify this socket owns the dropId — prevent any socket from forging announces
    if (drop.socketId && drop.socketId !== client.id) {
        return ack && ack({ error: { code: 'Unauthorized', message: 'Socket does not own this dropId' } });
    }

    // Verify announce signature — P-256 over canonical JSON of announce payload.
    // Reject if signature is present but invalid (prevents spoofed Prolly roots).
    // If no signature and no public key, accept with reduced trust (open mode).
    if (payload.signature && drop.publicKey) {
        var pubKeyBytes = Buffer.from(drop.publicKey, 'base64');
        var announceOk;
        try {
            announceOk = Safecloud_Drops.verifyAnnounce(payload, pubKeyBytes);
        } catch (e) {
            announceOk = false;
            Q.log('Q.Safecloud.Jets: verifyAnnounce threw for ' + dropId + ': '
                + (e && e.message), 'Safecloud');
        }
        if (!announceOk) {
            Q.log('Q.Safecloud.Jets: announce signature INVALID from ' + dropId
                + ' — rejecting announce', 'Safecloud');
            return ack && ack({
                error: { code: 'Unauthorized', message: 'Invalid announce signature' }
            });
        }
    } else if (!payload.signature && drop.publicKey) {
        // Drop has a registered public key but sent no signature — reject.
        // This prevents a compromised/replayed session from spoofing announces.
        Q.log('Q.Safecloud.Jets: announce missing signature from registered Drop '
            + dropId + ' — rejecting', 'Safecloud');
        return ack && ack({
            error: { code: 'Unauthorized', message: 'Announce signature required for registered Drops' }
        });
    }

    drop.storage  = payload.storage  || drop.storage;
    drop.used     = payload.used != null ? payload.used : drop.used;

    if (payload.reason === 'reset') {
        drop.prollyRoot = null;
        if (drop.bloomFilter) { drop.bloomFilter = null; }
        Safecloud_Jets.emit('dropAnnounce', drop);
        return ack && ack(null);
    }

    var newRoot  = payload.prollyRoot  || null;
    var diff     = payload.diff        || null;
    var bloom    = payload.bloomFilter || null;

    if (bloom) { Safecloud_Jets._attachBloomFilter(drop, bloom); }

    Safecloud_Jets._reconcileDropInventory(drop, newRoot);

    // Notify Router of diff
    if (diff && Q.Safecloud.Router && typeof Q.Safecloud.Router.onDropAnnounce === 'function') {
        Q.Safecloud.Router.onDropAnnounce(drop, diff);
    }

    Safecloud_Jets.emit('dropAnnounce', drop);
    ack && ack(null);
}

function _handleDropDisconnect(client, payload, ack) {
    var dropId = payload && payload.dropId;
    if (dropId && Safecloud_Jets.drops[dropId]) {
        var drop = Safecloud_Jets.drops[dropId];
        // Verify this socket owns the dropId
        if (drop.socketId && drop.socketId !== client.id) {
            return ack && ack({ error: { code: 'Unauthorized', message: 'Socket does not own this dropId' } });
        }
        Safecloud_Jets.emit('dropDisconnect', drop);
        delete Safecloud_Jets.drops[dropId];
        delete _dropProllyStores[dropId];
        delete _socketToDropId[client.id];

        if (Q.Safecloud.Router && typeof Q.Safecloud.Router.onDropDisconnected === 'function') {
            Q.Safecloud.Router.onDropDisconnected(drop);
        }
    }
    ack && ack(null);
}

function _handleDropClaimPayments(client, payload, ack) {
    var dropId = payload && payload.dropId;
    var drop   = dropId && Safecloud_Jets.drops[dropId];

    // Verify socket owns the dropId
    if (drop && drop.socketId && drop.socketId !== client.id) {
        return ack && ack({ error: { code: 'Unauthorized', message: 'Socket does not own this dropId' } });
    }
    if (!drop) {
        return ack && ack({ error: { code: 'NotFound', message: 'Drop not registered' } });
    }

    // paymentTokens is untrusted client input — coerce to a real array so a
    // non-array value (a string has .length but no .filter/.map) can't reach
    // the settlement loop and throw. Drop non-object entries too.
    var tokens = Array.isArray(payload.paymentTokens)
        ? payload.paymentTokens.filter(function (t) { return t && typeof t === 'object'; })
        : [];
    var signature = payload.signature || null;
    var dropEVM   = drop.evmAddress   || (payload.dropEVM);
    var nonce     = payload.nonce     || 0;

    if (!tokens.length) {
        return ack && ack(null, { txHash: null, reason: 'no tokens' });
    }

    // ── Verify Drop's relay request signature ─────────────────────────────────
    // Drop signed: { dropId, dropEVM, nonce, tokenCount } with its EVM private key.
    // Jet verifies the signer matches drop.evmAddress before relaying.
    var sigVerifyPromise = (signature && dropEVM && typeof ethers !== 'undefined')
        ? _verifyRelaySignature(payload, dropEVM, signature)
        : Promise.resolve(!Q.Config.get(['Safecloud', 'requirePayment'], false));

    sigVerifyPromise.then(function (sigOk) {
        if (!sigOk) {
            return ack && ack({ error: { code: 'Unauthorized', message: 'Invalid relay request signature' } });
        }

        Q.log('Q.Safecloud.Jets: relaying ' + tokens.length + ' payment tokens for Drop ' + dropId, 'Safecloud');

        // ── Submit on-chain via Jet wallet ────────────────────────────────────
        var wallet = _getJetWallet();
        if (!wallet || typeof ethers === 'undefined') {
            Q.log('Q.Safecloud.Jets: no Jet wallet configured — cannot relay', 'Safecloud');
            return ack && ack(null, { txHash: null, reason: 'no_jet_wallet' });
        }

        var chainId  = Q.Config.get(['Safecloud', 'safebux', 'chainId'], SAFEBUX_CHAIN);
        var hexId    = chainId.indexOf('eip155:') === 0
            ? '0x' + parseInt(chainId.slice(7), 10).toString(16) : chainId;
        var chainConf = Q.Config.get(['Users', 'web3', 'chains', hexId], null);
        var rpcUrl   = (chainConf && (chainConf.rpcUrl || chainConf.publicRPC))
            || Q.Config.get(['Safecloud', 'evm', 'provider', hexId],
                   'https://bsc-dataseed.binance.org/');

        var provider = new ethers.JsonRpcProvider(rpcUrl);
        var signer   = wallet.connect(provider);
        var OC_ABI   = [
            'function paymentsExecute(' +
            '(address payer,address token,bytes32 recipientsHash,uint256 max,' +
            'uint256 line,uint256 nbf,uint256 exp,address contractAddr) payment,' +
            'address[] recipients, bytes signature, address recipient,' +
            'uint256 amount, address hook) external'
        ];
        var OC_ADDR_R = Q.Config.get(['Users', 'web3', 'contracts',
            'Safecloud/openclaiming', hexId], OC_ADDRESS);
        var contract  = new ethers.Contract(OC_ADDR_R, OC_ABI, signer);
        var txHashes  = [];
        var batchSize = Q.Config.get(['Safecloud', 'drop', 'claimBatchSize'], 10);
        var perChunk  = Q.Config.get(['Safecloud', 'safebux', 'perChunkWei'], PER_CHUNK_WEI_DEFAULT);

        // Process tokens sequentially in batches
        var validTokens = tokens.filter(function (t) {
            return t && t.stm && t.sig && t.sig[0];
        });

        if (!validTokens.length) {
            return ack && ack(null, { txHash: null, reason: 'no_signed_tokens' });
        }

        var batches = [];
        for (var bi = 0; bi < validTokens.length; bi += batchSize) {
            batches.push(validTokens.slice(bi, bi + batchSize));
        }

        batches.reduce(function (prev, batch) {
            return prev.then(function () {
                return batch.reduce(function (p2, token) {
                    return p2.then(function () {
                        var stm      = token.stm;
                        var sigHex   = token.sig[0].signature || token.sig[0];
                        var sigBytes;
                        try {
                            sigBytes = ethers.getBytes(
                                sigHex.startsWith('0x') ? sigHex : '0x' + sigHex
                            );
                        } catch (e) { return; }

                        var amount = BigInt(stm.max || perChunk);
                        var incomeAddr = token.incomeContract || ethers.ZeroAddress;

                        return contract.paymentsExecute(
                            {
                                payer:          stm.payer,
                                token:          stm.token,
                                recipientsHash: stm.recipientsHash || ethers.ZeroHash,
                                max:            BigInt(stm.max     || '0'),
                                line:           BigInt(stm.line    || '0'),
                                nbf:            BigInt(stm.nbf     || '0'),
                                exp:            BigInt(stm.exp     || '0'),
                                contractAddr:   stm.contract || OC_ADDR_R
                            },
                            [dropEVM],
                            sigBytes,
                            dropEVM,
                            amount,
                            incomeAddr
                        ).then(function (tx) {
                            txHashes.push(tx.hash);
                            return tx.wait();
                        }).catch(function (err) {
                            Q.log('Q.Safecloud.Jets: paymentsExecute error for token: ' + err.message, 'Safecloud');
                        });
                    });
                }, Promise.resolve());
            });
        }, Promise.resolve()).then(function () {
            Q.log('Q.Safecloud.Jets: relay complete, ' + txHashes.length + ' txs for ' + dropId, 'Safecloud');
            ack && ack(null, {
                txHash:   txHashes[0]  || null,
                txHashes: txHashes,
                claimed:  txHashes.length
            });
        }).catch(function (err) {
            Q.log('Q.Safecloud.Jets: relay failed for ' + dropId + ': ' + err, 'Safecloud');
            ack && ack({ error: { code: 'InternalError', message: String(err) } });
        });

    }).catch(function (err) {
        ack && ack({ error: { code: 'InternalError', message: String(err) } });
    });
}

/**
 * Verify a Drop's relay request EIP-712 signature.
 * Recovers the signer and checks it matches drop.evmAddress.
 * @param {Object} payload    relay request payload
 * @param {String} dropEVM    expected Drop EVM address
 * @param {String} signature  hex signature from Drop
 * @return {Promise<Boolean>}
 * @private
 */
function _verifyRelaySignature(payload, dropEVM, signature) {
    try {
        var chainId  = Q.Config.get(['Safecloud', 'safebux', 'chainId'], SAFEBUX_CHAIN);
        var chainNum = chainId.indexOf('eip155:') === 0
            ? parseInt(chainId.slice(7), 10) : parseInt(chainId, 10);
        var ocAddr   = Q.Config.get(['Safecloud', 'openclaiming', 'address'], OC_ADDRESS);

        var domain = {
            name:              'Safecloud.dropRelay',   // off-chain only —
            version:           '1',                     // never verified on-chain
            chainId:           chainNum,
            verifyingContract: ocAddr
        };
        var types = {
            RelayRequest: [
                { name: 'dropId',     type: 'string'  },
                { name: 'dropEVM',    type: 'address' },
                { name: 'nonce',      type: 'uint256' },
                { name: 'tokenCount', type: 'uint256' }
            ]
        };
        var value = {
            dropId:     payload.dropId     || '',
            dropEVM:    dropEVM,
            nonce:      BigInt(payload.nonce      || 0),
            tokenCount: BigInt((payload.paymentTokens || []).length)
        };

        var recovered = ethers.verifyTypedData(domain, types, value, signature);
        return Promise.resolve(recovered.toLowerCase() === dropEVM.toLowerCase());
    } catch (e) {
        return Promise.resolve(false);
    }
}

function _handleSubtreePut(client, userId, payload, ack) {
    payload = payload || {};
    // Untrusted client input: coerce array-typed fields to real arrays.
    // A non-array value with a .length (a string) would otherwise reach
    // .map()/.filter() and throw synchronously, killing the Jet process.
    var grants      = Array.isArray(payload.grants)   ? payload.grants   : [];
    var payments    = Array.isArray(payload.payments) ? payload.payments : [];
    var chunks      = Array.isArray(payload.chunks)   ? payload.chunks   : [];
    chunks          = chunks.filter(function (c) { return c && c.cid; });
    var link        = Array.isArray(payload.link) && payload.link.length
                          ? payload.link : ['track', 'data'];
    var publisherId = payload.publisherId || null;
    var streamName  = payload.streamName  || null;

    // 1. OCP Role A grant verification (link-path model)
    // Uploads are authored writes, not paid consumption — never gated by
    // requirePayment. If grants are supplied (authorized re-upload) verify
    // them; otherwise allow unless requireGrants is set for write control.
    var uploadGrantPromise = grants.length
        ? Safecloud_Jets.verifySubtreeGrant(grants, null, link, null)
        : Promise.resolve({ ok: true });

    uploadGrantPromise.then(function (grantResult) {
        if (!grantResult.ok) {
            return ack && ack({
                error: {
                    code:         'NotAuthorized',
                    message:      grantResult.reason,
                    details:      { unauthorized: grantResult.unauthorized, grantIssues: grantResult.grantIssues }
                }
            });
        }

        // 2. Streams access check (if streamId provided)
        Safecloud_Jets.verifyStreamAccess(userId, publisherId, streamName, 'post', function (err, allowed) {
            if (!allowed) {
                return ack && ack({
                    error: { code: 'NotAuthorized', message: 'Streams write access denied',
                             details: { unauthorized: [link] } }
                });
            }

            // 3. Payment pre-screen
            _checkPayments(payments, chunks.length).then(function (payOk) {
                if (!payOk) {
                    return ack && ack({ error: { code: 'PaymentRequired', message: 'Insufficient balance' } });
                }

                // 4. Store CID index keyed by rootCid + link path
                if (chunks.length > 0) {
                    var cids = chunks.map(function (c) { return c.cid; });
                    // rootCid: from payload directly (new uploads pass it explicitly),
                    // or fall back to extracting from grant context (re-uploads with grants)
                    var rootCid = payload.rootCid || null;
                    if (!rootCid && grants[0] && grants[0].statement) {
                        try { rootCid = JSON.parse(grants[0].statement.context).rootCid; } catch(e) {}
                    }
                    if (rootCid) {
                        if (!_cidIndex[rootCid]) { _cidIndex[rootCid] = {}; }
                        var linkKey = link.join('/');
                        // Large uploads arrive as several batched put calls for
                        // the SAME link (Jets/put.js splits one track's chunks
                        // across multiple emits to stay under the socket.io
                        // maxHttpBufferSize) — chunkOffset/totalChunks say where
                        // this batch's cids belong in the full per-link array,
                        // so a later batch never clobbers an earlier one, and a
                        // retried batch (same offset resent) is a no-op rather
                        // than a duplicate/corruption. A put with no offset info
                        // (single-batch — the common case for small tracks like
                        // track/index or track/meta) behaves exactly as before.
                        var totalForLink = payload.totalChunks || cids.length;
                        var offsetInLink = payload.chunkOffset || 0;
                        var existingCids = _cidIndex[rootCid][linkKey];
                        if (!Array.isArray(existingCids) || existingCids.length < totalForLink) {
                            var mergedCids = new Array(totalForLink);
                            if (Array.isArray(existingCids)) {
                                for (var ei = 0; ei < existingCids.length; ei++) {
                                    mergedCids[ei] = existingCids[ei];
                                }
                            }
                            existingCids = mergedCids;
                        }
                        for (var ci = 0; ci < cids.length; ci++) {
                            existingCids[offsetInLink + ci] = cids[ci];
                        }
                        _cidIndex[rootCid][linkKey] = existingCids;
                        // Store treeN if provided so GET can resolve leaf link ranges
                        if (payload.treeN)     { _cidIndex[rootCid]['_treeN']     = payload.treeN; }
                        if (payload.treeDepth) { _cidIndex[rootCid]['_treeDepth'] = payload.treeDepth; }

                        // Cache metadata for price enforcement.
                        // When track/meta is uploaded, store the metaCid and any
                        // price hint from chunk tags.
                        if (link.join('/') === 'track/meta' && chunks[0]) {
                            _cidIndex[rootCid]['_metaCid'] = chunks[0].cid;
                            var metaTags2 = chunks[0].tags || [];
                            metaTags2.forEach(function (tag) {
                                if (typeof tag === 'string' && tag.startsWith('safecloud.price:')) {
                                    _cidIndex[rootCid]['_perChunkWei'] = tag.slice(16);
                                }
                            });
                        }
                        // Persist the index (debounced) so a restart keeps it.
                        _cidIndexPersist.markDirty();
                    }
                }

                // 5. Fan-out to Drops
                Safecloud_Jets.selectDrops(chunks.map(function(c){return c.cid;}), {
                    replicationFactor: Q.Config.get(['Safecloud', 'put', 'replicationFactor'], REPLICATION_DEFAULT)
                }).then(function (drops) {
                    Q.log('Q.Safecloud.Jets._handleSubtreePut: selected ' + drops.length
                        + ' drop(s) for ' + chunks.length + ' chunk(s): '
                        + drops.map(function (d) { return d.dropId; }).join(','), 'Safecloud');
                    if (!drops.length) {
                        return ack && ack({ error: { code: 'ServiceUnavailable', message: 'No Drops available' } });
                    }
                    var putTimeoutMs = Math.max(
                        PUT_TIMEOUT_BASE_MS,
                        chunks.length * PUT_TIMEOUT_PER_CHUNK_MS
                    );
                    var putPromises = drops.map(function (drop) {
                        return Safecloud_Jets.callDrop(drop, 'Safecloud/drop/put',
                            { chunks: chunks, options: {} }, putTimeoutMs)
                            .then(function (r) {
                                Q.log('Q.Safecloud.Jets._handleSubtreePut: callDrop ' + drop.dropId
                                    + ' succeeded, stored=' + ((r && r.results || []).filter(function (x) { return x && x.stored; }).length)
                                    + '/' + chunks.length, 'Safecloud');
                                return r;
                            })
                            .catch(function (err) {
                                Q.log('Q.Safecloud.Jets._handleSubtreePut: callDrop ' + drop.dropId
                                    + ' FAILED: ' + (err && err.message), 'Safecloud');
                                return { results: [] };
                            });
                    });
                    return Promise.all(putPromises).then(function (results) {
                        // Merge results — a chunk is "stored" if at least one Drop confirmed it
                        var merged = chunks.map(function (c, i) {
                            var stored = results.some(function (r) {
                                return r && r.results && r.results[i] && r.results[i].stored;
                            });
                            return { cid: c.cid, stored: stored };
                        });
                        ack && ack(null, { results: merged });
                    });
                });

            }).catch(function (err) {
                Q.log('Q.Safecloud.Jets._handleSubtreePut payment error: ' + err, 'Safecloud');
                ack && ack({ error: { code: 'PaymentRequired', message: String(err) } });
            });
        });

    }).catch(function (err) {
        Q.log('Q.Safecloud.Jets._handleSubtreePut: ' + err, 'Safecloud');
        ack && ack({ error: { code: 'InternalError', message: String(err) } });
    });
}

/**
 * Gate for the per-request sessionId/timing diagnostics added to the
 * Safecloud/subtree/get path (_handleSubtreeGet, _handleSubtreeGet_step4,
 * _fetchFromDrops, _swarmFallback) -- reuses the SAME Safecloud.jet.debugging
 * config key _episodeAvailabilityLog already reads (see that function's own
 * comment), set in an app's local/app.json, Node-side, needs a process
 * restart to take effect. Deliberately a different interpretation of the
 * same boolean than that helper's console-vs-file routing: this path logs
 * once per chunk request (i.e. scales with every second of every viewer's
 * playback, not a periodic sweep), so "quieter" here means skipping the
 * write entirely rather than just moving it off stdout -- the volume
 * difference is large enough that always writing it to the log file even
 * with debugging:false would still be undesirable. Defaults to true (same
 * default _episodeAvailabilityLog uses) so this stays on, matching how it
 * shipped, until an app opts out.
 * @method _sessionDiagnosticLog
 * @private
 * @param {String} message
 */
function _sessionDiagnosticLog(message) {
    if (Q.Config.get(['Safecloud', 'jet', 'debugging'], true)) {
        Q.log(message, 'Safecloud');
    }
}

function _handleSubtreeGet(client, userId, payload, ack) {
    payload = payload || {};
    // Untrusted client input — see _handleSubtreePut for why these must be
    // coerced rather than trusted.
    var grants      = Array.isArray(payload.grants)   ? payload.grants   : [];
    var payments    = Array.isArray(payload.payments) ? payload.payments : [];
    var rootCid     = (typeof payload.rootCid === 'string') ? payload.rootCid : null;
    var link        = Array.isArray(payload.link) && payload.link.length
                          ? payload.link : ['track', 'data'];
    var publisherId = payload.publisherId || null;
    var streamName  = payload.streamName  || null;
    // Client-generated, optional — correlates this request's own Q.log
    // lines (written to files/Q/logs/Safecloud_node-<date>.log) with the
    // SAME playback attempt's browser-console lines (stream.js/sw.js/
    // get.js). See stream.js's own sessionId comment for the full picture;
    // this is just where it lands on the server side. _t0 times the WHOLE
    // request, from the moment this Jet received it to the moment it acks
    // (success or error) — the single number that answers "was this
    // particular request itself slow, on the server side" without having
    // to add up several separately-logged sub-steps.
    var sessionId = payload.sessionId || null;
    var _t0       = Date.now();
    // Stashed back onto payload (same convention _publisherPrice/_revenue
    // below already use) so the downstream helpers it's threaded through
    // (_handleSubtreeGet_step4, _fetchFromDrops, _swarmFallback) can log
    // against the SAME sessionId/_t0 without a parameter added to each.
    payload._t0 = _t0;

    if (!rootCid) {
        return ack && ack({ error: { code: 'BadRequest', message: 'rootCid required' } });
    }

    _sessionDiagnosticLog('Q.Safecloud.Jets._handleSubtreeGet: sessionId=' + sessionId
        + ' rootCid=' + rootCid + ' link=' + link.join('/'));

    // 1. Grant verification — build manifest stub from _cidIndex for accurate repIndex
    var _mStub = null;
    if (_cidIndex[rootCid]) {
        var _tn = _cidIndex[rootCid]['_treeN'];
        var _td = _cidIndex[rootCid]['_treeDepth'];
        var _dc = (_cidIndex[rootCid]['track/data'] || []).length;
        if (_tn || _td || _dc) {
            _mStub = { treeN: _tn || 2, treeDepth: _td || 1, chunkCount: _dc };
        }
    }
    Safecloud_Jets.verifySubtreeGrant(grants, rootCid, link, _mStub).then(function (grantResult) {
        if (!grantResult.ok) {
            return ack && ack({
                error: {
                    code:    'NotAuthorized',
                    message: grantResult.reason,
                    details: { unauthorized: grantResult.unauthorized, grantIssues: grantResult.grantIssues }
                }
            });
        }

        // 2. Streams read access
        Safecloud_Jets.verifyStreamAccess(userId, publisherId, streamName, 'content', function (err, allowed) {
            if (!allowed) {
                return ack && ack({
                    error: { code: 'NotAuthorized', message: 'Streams read access denied',
                             details: { unauthorized: [link] } }
                });
            }

            // 3. Payment pre-screen
            // Determine chunk count from the _cidIndex for this link
            // Resolve CIDs: the link may be a leaf path not directly indexed.
            // Look up the flat data track CIDs and slice by the link's chunk range.
            var linkKey     = link.join('/');
            var directCids  = (_cidIndex[rootCid] && _cidIndex[rootCid][linkKey]);
            var linkCids;
            if (directCids && directCids.length) {
                // Exact match (e.g. link = ["track","data"] stored directly)
                linkCids = directCids;
            } else {
                // Resolve leaf/subtree link via flat data track array + range calculation
                var flatCids = (_cidIndex[rootCid] && _cidIndex[rootCid]['track/data']) || [];
                if (flatCids.length && link[0] === 'track' && link[1] === 'data') {
                    // Compute which absolute chunk indices this link covers
                    var treeN_    = (_cidIndex[rootCid] && _cidIndex[rootCid]['_treeN']) || 2;
                    var dataLen   = flatCids.length;
                    var treeDepth_ = (_cidIndex[rootCid]['_treeDepth'])
                        || Math.max(1, Math.ceil(Math.log(Math.max(dataLen, 2)) / Math.log(treeN_)));
                    var range_    = _leafRangeStart(link, { treeN: treeN_, treeDepth: treeDepth_, chunkCount: dataLen });
                    var nodeSegsLen_ = link.length - 2; // segments below "track/data"
                    var rangeEnd_ = Math.min(range_ + Math.pow(treeN_, Math.max(0, treeDepth_ - nodeSegsLen_)), dataLen);
                    linkCids = flatCids.slice(range_, Math.max(range_ + 1, Math.ceil(rangeEnd_)));
                } else if (link[0] === 'track' && link[1] === 'index') {
                    linkCids = (_cidIndex[rootCid] && _cidIndex[rootCid]['track/index']) || [];
                } else {
                    linkCids = [];
                }
            }
            // If no CIDs found for this link path, the content hasn't been
            // uploaded to this Jet yet (or Jet restarted and lost _cidIndex)
            if (!linkCids.length && rootCid) {
                return ack && ack({ error: { code: 'NotFound',
                    message: 'No CIDs found for rootCid/link — content not indexed on this Jet' } });
            }
            var chunkCount = linkCids.length || 1;
            _checkPayments(payments, chunkCount).then(function (payOk) {
                if (!payOk) {
                    return ack && ack({ error: { code: 'PaymentRequired', message: 'Insufficient balance' } });
                }

                    // Retain the latest watermark token per payer — this is what
                // the Jet will settle on-chain (only the newest claim per
                // line matters under OpenClaiming's cumulative accounting).
                try {
                    (payments || []).forEach(function (pe) {
                        _retainCloudToken(pe);
                    });
                } catch (e) { /* stats only */ }

                // Viewer-signed author-share tokens: relay on-chain
                // (fire-and-forget; never gates the request). Supersedes the
                // Jet-balance royalty transfer when present.
                if (payload && payload.revenue) {
                    try { _relayAuthorTokens(payments, payload.revenue); }
                    catch (e) { /* never block serving */ }
                }
                // Single-policy tokens: settle via paymentsExecutePolicy —
                // the rail pays author + this Jet atomically. Self-filters.
                try { _settlePolicyTokens(payments); }
                catch (e) { /* never block serving */ }

                // 3b. Per-chunk price enforcement from manifest metadata.
                // Publisher set perChunkWei in track/meta chunk at upload time.
                // Jet cached it in _cidIndex during subtree/put of track/meta.
                // If Cloud's payment token max < perChunkWei × chunkCount → 402.
                var perChunkWei = _getManifestPrice(rootCid);
                var requiredWei = BigInt(perChunkWei) * BigInt(chunkCount);
                if (payments.length && requiredWei > BigInt(0)) {
                    var payerMax = payments.reduce(function (sum, p) {
                        if (!p || !p.stm) { return sum; }
                        return sum + BigInt(p.stm.max || '0');
                    }, BigInt(0));
                    if (payerMax < requiredWei) {
                        return ack && ack({
                            error: {
                                code:    'PaymentRequired',
                                message: 'Payment below publisher price',
                                details: {
                                    required:    String(requiredWei),
                                    provided:    String(payerMax),
                                    perChunkWei: perChunkWei,
                                    chunkCount:  chunkCount
                                }
                            }
                        });
                    }
                }

                // Pass publisherPrice into _fetchFromDrops for Drop routing + offer price
                payload._publisherPrice = perChunkWei;

                // 4. Fetch from Drops — look up CIDs by rootCid + link path
                var cids = linkCids;

                // 4+5. Fetch from local Drops, fall back to JetSwarm on miss,
                //       then attach Merkle proofs and ack.
                // Attach revenue metadata for creator royalty routing
                var _revenue = payload.revenue || null;
                if (_revenue) { payload._revenue = _revenue; }
                _handleSubtreeGet_step4(cids, payload, grants[0] || null, ack,
                    function _attachProofsAndAck(chunks) {
                        return Safecloud_Jets.buildMerkleProofs(rootCid, cids, link)
                            .then(function (proofs) {
                                var result = chunks.map(function (chunk, i) {
                                    if (!chunk) { return null; }
                                    return Q.extend({}, chunk, { proof: proofs[i] || null });
                                });
                                _sessionDiagnosticLog('Q.Safecloud.Jets._handleSubtreeGet: sessionId=' + sessionId
                                    + ' served ' + result.filter(Boolean).length + '/' + result.length
                                    + ' chunk(s) in ' + (Date.now() - payload._t0) + 'ms');
                                ack && ack(null, { chunks: result });
                            });
                    }
                );

            }).catch(function (err) {
                ack && ack({ error: { code: 'PaymentRequired', message: String(err) } });
            });
        });

    }).catch(function (err) {
        Q.log('Q.Safecloud.Jets._handleSubtreeGet: ' + err, 'Safecloud');
        ack && ack({ error: { code: 'InternalError', message: String(err) } });
    });
}


// ─────────────────────────────────────────────────────────────────────────────
// JetSwarm integration helpers
// ─────────────────────────────────────────────────────────────────────────────

function _initSwarm(options) {
    // ── 6a. Existing Router ───────────────────────────────────────────────────
    if (Q.Safecloud.Router && typeof Q.Safecloud.Router.init === 'function') {
        Q.Safecloud.Router.init(options).catch(function (err) {
            Q.log('Q.Safecloud.Router.init error: ' + err, 'Safecloud');
        });
    }

    // ── 6b. JetSwarm ─────────────────────────────────────────────────────────
    // Default false: the inter-Jet mesh (JetSwarm + Router hyperswarm) is
    // experimental in 1.0.0-beta.1 — enable via Safecloud.swarm.enabled and
    // set Safecloud.wallet.privateKey for authenticated Router hellos.
    var swarmEnabled = Q.Config.get(['Safecloud', 'swarm', 'enabled'], false);
    if (!swarmEnabled) { return; }

    if (!JetSwarm) {
        Q.log('Q.Safecloud.Jets: Safecloud.swarm.enabled is true but JetSwarm '
            + 'failed to load (see earlier warning) — swarm stays disabled', 'Safecloud');
        return;
    }

    var seedHex   = Q.Config.get(['Safecloud', 'swarm', 'seed'], null);
    var seed      = seedHex ? Buffer.from(seedHex, 'hex') : null;
    if (!seed) {
        Q.log('Q.Safecloud.Jets: WARNING — no Safecloud.swarm.seed configured. '
            + 'Jet DHT identity will change on restart. Set Safecloud.swarm.seed '
            + 'to a persistent 32-byte hex string in local/app.json.', 'Safecloud');
    }

    var bootstrap = Q.Config.get(['Safecloud', 'swarm', 'bootstrap'], null);
    var networkId = Q.Config.get(['Safecloud', 'swarm', 'networkId'], 'safecloud:jet:v1');
    var secureIds = Q.Config.get(['Safecloud', 'swarm', 'secureIds'], false);

    JetSwarm.init({
        seed:        seed,
        networkId:   networkId,
        secureIds:   secureIds,
        bootstrap:   bootstrap || undefined,
        onChunkRequest: function (cids, grant) {
            return Safecloud_Jets.selectDrops(cids, { forGet: true }).then(function (drops) {
                if (!drops.length) { return cids.map(function () { return null; }); }
                return Promise.all(cids.map(function (cid) {
                    var drop = drops[0];
                    return Safecloud_Jets.callDrop(drop, 'Safecloud/drop/get', { cids: [cid] })
                        .then(function (res) {
                            return (res && res.chunks && res.chunks[0]) || null;
                        })
                        .catch(function () { return null; });
                }));
            });
        }
    }).then(function () {
        _refreshSwarmRanges();
        Q.log('Q.Safecloud.Jets: JetSwarm ready — ' + JSON.stringify(JetSwarm.stats()), 'Safecloud');
    }).catch(function (err) {
        Q.log('Q.Safecloud.Jets: JetSwarm init error: ' + err, 'Safecloud');
    });

    Safecloud_Jets.on('dropBloom',      function () { _refreshSwarmRanges(); });
    Safecloud_Jets.on('dropColdSync',   function () { _refreshSwarmRanges(); });
    Safecloud_Jets.on('dropDisconnect', function () { _refreshSwarmRanges(); });
}

function _refreshSwarmRanges() {
    if (!JetSwarm) { return; }
    var totalChunks = 0;
    Object.values(Safecloud_Jets.drops || {}).forEach(function (drop) {
        if (drop.used) { totalChunks += Math.ceil(drop.used / (256 * 1024)); }
    });
    JetSwarm.announceRanges(
        totalChunks > 0 ? [{ start: null, end: null, count: totalChunks }] : []
    );
}

function _handleSubtreeGet_step4(cids, payload, grant, ack, _attachProofsAndAck) {
    var swarmEnabled = JetSwarm && Q.Config.get(['Safecloud', 'swarm', 'enabled'], true);
    var sessionId = payload && payload.sessionId || null;
    var _tSelect  = Date.now();

    _sessionDiagnosticLog('Q.Safecloud.Jets._handleSubtreeGet_step4: sessionId=' + sessionId
        + ' requesting ' + cids.length + ' cid(s), first=' + cids[0]);
    Safecloud_Jets.selectDrops(cids, { forGet: true }).then(function (drops) {
        _sessionDiagnosticLog('Q.Safecloud.Jets._handleSubtreeGet_step4: sessionId=' + sessionId
            + ' selectDrops returned ' + drops.length + ' drop(s) in '
            + (Date.now() - _tSelect) + 'ms');
        if (drops.length) {
            // Pass revenue through payload for royalty routing
            if (payload && payload._revenue) { payload.revenue = payload._revenue; }
            var _tFetch = Date.now();
            return _fetchFromDrops(drops, cids, payload).then(function (chunks) {
                _sessionDiagnosticLog('Q.Safecloud.Jets._handleSubtreeGet_step4: sessionId=' + sessionId
                    + ' _fetchFromDrops took ' + (Date.now() - _tFetch) + 'ms, returned '
                    + (chunks ? chunks.filter(Boolean).length : 0) + '/' + cids.length + ' chunk(s)');
                if (!chunks) { return; }
                if (!chunks.every(function (ch) { return !ch; })) {
                    return _attachProofsAndAck(chunks);
                }
                if (!swarmEnabled) {
                    return ack && ack({ error: { code: 'ServiceUnavailable',
                        message: 'No Drops returned the requested chunks' } });
                }
                return _swarmFallback(cids, grant, ack, _attachProofsAndAck, sessionId);
            });
        }

        if (!swarmEnabled) {
            return ack && ack({ error: { code: 'ServiceUnavailable',
                message: 'No Drops available to serve this content' } });
        }
        var stats = JetSwarm.stats();
        if (!stats.peerCount) {
            return ack && ack({ error: { code: 'ServiceUnavailable',
                message: 'No Drops available and no peer Jets connected' } });
        }
        return _swarmFallback(cids, grant, ack, _attachProofsAndAck, sessionId);

    }).catch(function (err) {
        _sessionDiagnosticLog('Q.Safecloud.Jets._handleSubtreeGet fetch error: sessionId=' + sessionId
            + ' ' + err);
        ack && ack({ error: { code: 'InternalError', message: String(err) } });
    });
}

/**
 * Return the publisher-set perChunkWei for a rootCid.
 * @param {String} rootCid
 * @return {String}
 * @private
 */
function _getManifestPrice(rootCid) {
    if (!rootCid || !_cidIndex[rootCid]) {
        return Q.Config.get(['Safecloud', 'safebux', 'perChunkWei'], PER_CHUNK_WEI_DEFAULT);
    }
    return _cidIndex[rootCid]['_perChunkWei']
        || Q.Config.get(['Safecloud', 'safebux', 'perChunkWei'], PER_CHUNK_WEI_DEFAULT);
}

function _swarmFallback(cids, grant, ack, _attachProofsAndAck, sessionId) {
    if (!JetSwarm) {
        return ack && ack({ error: { code: 'ServiceUnavailable',
            message: 'No local Drops could serve the requested chunks' } });
    }
    var _tSwarm = Date.now();
    _sessionDiagnosticLog('Q.Safecloud.Jets: sessionId=' + sessionId + ' local miss on '
        + cids.length + ' CIDs — trying JetSwarm');
    JetSwarm.fetchChunks(cids, grant).then(function (result) {
        _sessionDiagnosticLog('Q.Safecloud.Jets: sessionId=' + sessionId + ' JetSwarm.fetchChunks took '
            + (Date.now() - _tSwarm) + 'ms');
        var chunks = result.chunks;
        if (!chunks || chunks.every(function (ch) { return !ch; })) {
            return ack && ack({ error: { code: 'ServiceUnavailable',
                message: 'No local Drops or peer Jets could serve the requested chunks' } });
        }
        return _attachProofsAndAck(chunks);
    }).catch(function (err) {
        Q.log('Q.Safecloud.Jets: JetSwarm fallback error: ' + err, 'Safecloud');
        ack && ack({ error: { code: 'InternalError', message: String(err) } });
    });
}

function _handleClientDisconnect(client) {
    var dropId = _socketToDropId[client.id];
    delete _socketToDropId[client.id];
    if (!dropId || !Safecloud_Jets.drops[dropId]) { return; }

    var drop = Safecloud_Jets.drops[dropId];
    drop.offlineSince = Date.now();
    // Update reliability score for reconnect penalty (applied on re-registration)
    Safecloud_Jets.emit('dropOffline', drop);
    Q.log('Q.Safecloud.Jets: Drop offline: ' + dropId, 'Safecloud');
}

// ─────────────────────────────────────────────────────────────────────────────
// HTTP routes
// ─────────────────────────────────────────────────────────────────────────────

function _registerHttpRoutes(app) {
    // CORS: the standalone embed player (web/player.js) runs on whatever
    // third-party origin embeds it — that's the whole point of it being a
    // dependency-free <iframe> — and fetches these routes directly via
    // fetch() from there. Without this, the browser blocks every request
    // with "No 'Access-Control-Allow-Origin' header is present" before it
    // even reaches these handlers. Matches the existing /safecloud/fragment
    // route's CORS handling below. GET-only query-param requests are
    // "simple" requests (no preflight), but the PUT below sends a JSON
    // body, which is not CORS-safelisted and does trigger an OPTIONS
    // preflight — handle that too.
    // ── Static player / embed files  (Safecloud 3.2) ──────────────────────
    // Serve embed.html, player.js and companion assets from the /web directory
    // at /Safecloud/player so any Jet acts as an HTTP origin for iframe embeds.
    // Example: https://<jet-host>/Safecloud/player/embed.html?rootCid=bafy…
    app.use('/Safecloud/player', require('express').static(
        require('path').join(__dirname, '../../web'),
        { maxAge: '1h', etag: true }
    ));

    app.use('/Safecloud/cloud', function (req, res, next) {
        res.setHeader('Access-Control-Allow-Origin', '*');
        res.setHeader('Access-Control-Allow-Methods', 'GET, PUT, OPTIONS');
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
        if (req.method === 'OPTIONS') { return res.status(204).end(); }
        next();
    });

    // x402 single-chunk fetch for external clients
    app.get('/Safecloud/cloud/chunk/:cid', function (req, res) {
        _handleHttpChunkGet(req, res);
    });

    // Batch subtree fetch — link path encoded as query param: ?link=track/data/0/1
    app.get('/Safecloud/cloud/subtree/:rootCid', function (req, res) {
        _handleHttpSubtreeGet(req, res);
    });

    // Batch subtree upload
    app.put('/Safecloud/cloud/subtree', function (req, res) {
        _handleHttpSubtreePut(req, res);
    });

    // ── Split-entropy fragment endpoint (trusted server T) ─────────────────
    // Returns the server-held entropy fragment for a rootCid.
    // The fragment alone decrypts nothing — it is one HKDF input; the other
    // travels in the URL. CORS enabled for iframe embeds on any origin.
    // TODO: add rate limiting (3 attempts per IP per rootCid), optional
    // payment-gating (require a valid OCP payment token), and device
    // attestation before releasing.
    // Rate-limited fragment endpoint: 3 attempts per IP per rootCid per hour.
    var _fragmentRateLimit = new _bounded.BoundedMap({ max: 100000, ttlMs: 3600000 });
    app.get('/safecloud/fragment', function (req, res) {
        res.setHeader('Access-Control-Allow-Origin', '*');
        res.setHeader('Access-Control-Allow-Methods', 'GET');
        var rootCid = req.query.rootCid;
        if (!rootCid) {
            return res.status(400).json({ error: 'rootCid required' });
        }
        var ip = req.ip || 'unknown';
        var rateKey = ip + ':' + rootCid;
        var hits = _fragmentRateLimit.get(rateKey) || 0;
        if (hits >= 3) {
            return res.status(429).json({ error: 'rate limited' });
        }
        _fragmentRateLimit.set(rateKey, hits + 1);
        var frag = _serverFragments.get(rootCid);
        if (!frag) {
            return res.status(404).json({ error: 'No fragment registered' });
        }
        res.json({ fragment: frag });
    });

    // ── Per-chunk key issuance (pay-per-minute, Safecloud 3.5) ───────────
    //
    // POST /Safecloud/key
    // Body: {
    //   rootCid:      string,            // CID of the root manifest
    //   chunkIndices: number[],          // which chunks to get keys for
    //   paymentSig:   string (base64),   // OCP/EIP-712 payment envelope
    //   attestation?: string (base64)    // Safebox attestation token (required
    //                                    // when stream.requireAttestation=true)
    // }
    // Response 200: { keys: { "<index>": "<base64Key>" } }
    // Response 402: payment required / insufficient balance
    // Response 403: attestation required or build hash not blessed
    // Response 404: rootCid not registered on this Jet
    app.use('/Safecloud/key', function (req, res, next) {
        res.setHeader('Access-Control-Allow-Origin', '*');
        res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Payment-Signature');
        if (req.method === 'OPTIONS') { return res.status(204).end(); }
        next();
    });

    app.post('/Safecloud/key', function (req, res) {
        var body = req.body || {};
        var rootCid      = body.rootCid;
        var chunkIndices = body.chunkIndices;
        var paymentSig   = body.paymentSig;
        var attestation  = body.attestation;

        if (!rootCid) {
            return res.status(400).json({ error: { code: 'BadRequest', message: 'rootCid required' } });
        }
        if (!Array.isArray(chunkIndices) || !chunkIndices.length) {
            return res.status(400).json({ error: { code: 'BadRequest', message: 'chunkIndices required' } });
        }

        // ── 4.0: publisherAuth token verification + Origin check ────────────
        var publisherAuth = body.publisherAuth || null;
        if (_rightsManager && publisherAuth) {
            var requestOrigin = req.headers['origin'] || null;
            try {
                _rightsManager.verifyPublisherAuth(publisherAuth, rootCid, requestOrigin);
            } catch (pae) {
                return res.status(pae.statusCode || 403).json(
                    { error: { code: 'PublisherAuthError', message: pae.message } });
            }
        }

        // ── 4.1: OCP Delegation check (Origin-based) ────────────────────────
        // If no publisherAuth token but an Origin header is present, check
        // for an active delegation matching that domain. This is the simple
        // "free tier" flow — no crypto from the publisher needed.
        var delegationMatch = null;
        if (_delegation && !publisherAuth) {
            var origin = req.headers['origin'] || req.headers['referer'] || null;
            if (origin) {
                var matches = _delegation.findByOrigin(origin, { rootCid: rootCid });
                if (matches.length > 0) {
                    delegationMatch = matches[0];
                    // Check geo + IP + rate limits
                    var viewerIp = req.ip || req.connection.remoteAddress;
                    var check = _delegation.checkAndConsume(delegationMatch.id, {
                        ip:       viewerIp,
                        quantity: 'requests',
                        amount:   1
                    });
                    if (!check.allowed) {
                        var statusCode = check.reason === 'limit_exceeded' ? 429
                            : check.reason === 'geo_blocked' ? 451
                            : check.reason === 'ip_not_allowed' ? 403
                            : 403;
                        return res.status(statusCode).json({
                            error: { code: 'DelegationDenied', message: check.reason,
                                     detail: check.limit || check.country || null }
                        });
                    }
                }
            }
        }

        // ── 4.0: rate limiting per (publisher, userId) ───────────────────────
        if (_rightsManager && body.publisherId && body.userId) {
            if (!_rightsManager.checkRateLimit(body.publisherId, body.userId)) {
                return res.status(429).json({ error: { code: 'RateLimited',
                    message: 'Key issuance rate limit exceeded — retry after 1 minute' } });
            }
        }

        // Look up the registered root key for this stream.
        var entry = _rightsManager ? _rightsManager.getRootKey(rootCid) : _rootKeyStore.get(rootCid);
        if (!entry) {
            return res.status(404).json({ error: { code: 'NotFound',
                message: 'No root key registered for this rootCid on this Jet' } });
        }
        var rootKey     = entry.key;
        var accessModel = entry.accessModel;

        // Blessed build list (configured per-Jet; empty list = any attested build accepted).
        var blessedBuilds = Q.Config.get(['Safecloud', 'attestation', 'blessedBuilds'], []);

        // Build a checkPayment function that delegates to the existing OCP infrastructure.
        function checkPayment(sig, model, rcid) {
            if (!sig) {
                // Build 402 requirements payload so the client can construct a payment.
                var perChunkWei = Q.Config.get(['Safecloud', 'safebux', 'perChunkWei'], PER_CHUNK_WEI_DEFAULT);
                var walletAddr  = Q.Config.get(['Safecloud', 'jet', 'address'], '0x0000000000000000000000000000000000000000');
                var safebuxAddr = Q.Config.get(['Safecloud', 'safebux', 'address'], '0x0000000000000000000000000000000000000000');
                return Promise.resolve({
                    ok: false,
                    error: 'Payment required',
                    paymentDetails: {
                        scheme:            'exact',
                        network:           SAFEBUX_CHAIN,
                        maxAmountRequired: perChunkWei,
                        resource:          'https://' + req.hostname + req.originalUrl,
                        description:       'Safecloud key issuance',
                        mimeType:          'application/json',
                        payTo:             walletAddr,
                        token:             safebuxAddr,
                        extra:             { name: 'Safecloud', version: '1' }
                    }
                });
            }

            var ocpEnvelope;
            try {
                ocpEnvelope = JSON.parse(Buffer.from(sig, 'base64').toString('utf8'));
            } catch (e) {
                return Promise.resolve({ ok: false, error: 'Invalid payment signature encoding' });
            }

            var payment  = ocpEnvelope.stm || {};
            var chainId  = payment.chainId || SAFEBUX_CHAIN;
            var perChunk = Q.Config.get(['Safecloud', 'safebux', 'perChunkWei'], PER_CHUNK_WEI_DEFAULT);

            // Reuse the EIP-712 verification path from _handleHttpChunkGet.
            var sigVerifyPromise =
                (ocpEnvelope.sig && ocpEnvelope.sig.length &&
                 Q.Crypto && Q.Crypto.OpenClaim && Q.Crypto.OpenClaim.EVM &&
                 typeof Q.Crypto.OpenClaim.EVM.verify === 'function')
                ? Q.Crypto.OpenClaim.EVM.verify(
                    Object.assign({}, payment, {
                        contract: payment.contract ||
                            Q.Config.get(['Users', 'web3', 'contracts', 'Safecloud/openclaiming',
                                _chainIdToHex(payment.chainId || SAFEBUX_CHAIN)], OC_ADDRESS)
                    }),
                    ocpEnvelope.sig[0],
                    payment.payer
                  ).catch(function () { return false; })
                : (ocpEnvelope.sig && ocpEnvelope.sig.length && typeof ethers !== 'undefined'
                    ? (function () {
                        try {
                            var stm      = ocpEnvelope.stm || {};
                            var chainN   = typeof stm.chainId === 'number'
                                ? stm.chainId
                                : parseInt((stm.chainId || SAFEBUX_CHAIN).replace('eip155:',''), 10);
                            var ocAddr   = stm.contract || OC_ADDRESS;
                            var domain   = { name:'OpenClaiming', version:'1',
                                             chainId: chainN, verifyingContract: ocAddr };
                            var types    = { Payment: [
                                { name:'payer', type:'address' }, { name:'token', type:'address' },
                                { name:'recipientsHash', type:'bytes32' },
                                { name:'max',   type:'uint256' }, { name:'line',  type:'uint256' },
                                { name:'nbf',   type:'uint256' }, { name:'exp',   type:'uint256' },
                                { name:'contract', type:'address' }
                            ]};
                            var value    = {
                                payer:          stm.payer,
                                token:          stm.token          || ethers.ZeroAddress,
                                recipientsHash: stm.recipientsHash || ethers.ZeroHash,
                                max:            BigInt(stm.max     || '0'),
                                line:           BigInt(stm.line    || '0'),
                                nbf:            BigInt(stm.nbf     || '0'),
                                exp:            BigInt(stm.exp     || '0'),
                                contract:       ocAddr
                            };
                            var sighex   = ocpEnvelope.sig[0].signature || ocpEnvelope.sig[0];
                            var recovered = ethers.verifyTypedData(domain, types, value, sighex);
                            return Promise.resolve(
                                recovered.toLowerCase() === (stm.payer || '').toLowerCase()
                            );
                        } catch (e) { return Promise.resolve(false); }
                      })()
                    : Promise.resolve(!Q.Config.get(['Safecloud', 'requirePayment'], false)));

            return sigVerifyPromise.then(function (sigOk) {
                if (!sigOk) return { ok: false, error: 'Invalid payment signature' };
                return Safecloud_Jets._checkPayerBalance(
                    payment.payer, payment.token, perChunk, chainId,
                    payment.line || 0, String(payment.max || 0)
                ).then(function (balOk) {
                    if (!balOk) return { ok: false, error: 'Insufficient balance',
                        paymentDetails: { payer: payment.payer, required: perChunk } };
                    return { ok: true };
                });
            });
        }

        // ── 4.1: delegation bypasses payment ─────────────────────────────────
        // When a valid delegation covers this request, the delegation IS
        // the authorization. No payment required.
        var effectiveCheckPayment = (delegationMatch)
            ? function () { return Promise.resolve({ ok: true }); }
            : checkPayment;

        SafecloudKeyIssuance.issueKeys({
            rootCid:          rootCid,
            chunkIndices:     chunkIndices,
            rootKey:          rootKey,
            accessModel:      accessModel,
            paymentSig:       delegationMatch ? 'delegation' : paymentSig,
            attestation:      attestation,
            blessedBuilds:    blessedBuilds,
            checkPayment:     effectiveCheckPayment
        }).then(function (result) {
            res.status(200).json(result);
        }).catch(function (err) {
            var status = err.statusCode || 500;
            var body   = { error: { code: err.code || 'InternalError', message: err.message } };
            if (err.paymentDetails) {
                res.set('PAYMENT-REQUIRED',
                    Buffer.from(JSON.stringify(err.paymentDetails)).toString('base64'));
            }
            res.status(status).json(body);
        });
    });

    // ── Root key registration via HTTP (browser-only publish flow) ───────
    // Counterpart to the socket.io Safecloud/content/registerRootKey event.
    // Body: { rootCid, rootKey (base64), accessModel? }
    // Only reachable from a trusted author session; no CORS wildcard.
    app.post('/Safecloud/registerRootKey', function (req, res) {
        var body = req.body || {};
        if (!body.rootCid || !body.rootKey) {
            return res.status(400).json({ error: { code: 'BadRequest',
                message: 'rootCid and rootKey required' } });
        }
        var keyBuf;
        try { keyBuf = Buffer.from(body.rootKey, 'base64'); } catch (e) {
            return res.status(400).json({ error: { code: 'BadRequest', message: 'rootKey must be base64' } });
        }
        if (keyBuf.length !== 32) {
            return res.status(400).json({ error: { code: 'BadRequest', message: 'rootKey must be 32 bytes' } });
        }
        var accessModel = body.accessModel
            ? SafecloudAccess.parseAccessModel(body.accessModel)
            : SafecloudAccess.DEFAULT_MODEL;
        // ── 4.0: persist via RightsManagement when enabled ──────────────────
        if (_rightsManager) {
            try {
                _rightsManager.registerRootKey({
                    rootCid:         body.rootCid,
                    rootKey:         keyBuf,
                    accessModel:     accessModel,
                    creatorId:       body.creatorId || null,
                    creatorAuth:     body.creatorAuth || null,
                    creatorPubKeyHex: body.creatorPubKeyHex || null,
                });
            } catch (err) {
                return res.status(err.statusCode || 400).json(
                    { error: { code: 'RegistrationError', message: err.message } });
            }
        } else {
            _rootKeyStore.set(body.rootCid, { key: keyBuf, accessModel: accessModel });
        }
        res.json({ registered: true });
    });

    // ── Author upload pipeline (Safecloud 3.3) ────────────────────────────
    // Browsers posting file chunks from author.html hit these routes.
    // CORS is open because authors may self-host their dashboard on any origin.
    app.use('/Safecloud/author', function (req, res, next) {
        res.setHeader('Access-Control-Allow-Origin', '*');
        res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
        if (req.method === 'OPTIONS') { return res.status(204).end(); }
        next();
    });

    // POST /Safecloud/author/upload — proxy a batch of chunks to connected Drops.
    // Body: { chunks:[{cid,data:base64}], fragment?:{rootCid,value} }
    // Each chunk's data must be the base64-encoded raw bytes (not the manifest).
    // On the final batch the caller may include `fragment` to register the
    // server-side entropy half for split-key encrypted uploads.
    app.post('/Safecloud/author/upload', function (req, res) {
        _handleAuthorUpload(req, res);
    });

    // ── 3.95: Git remote helper server-side routes ────────────────────
    // Stores and retrieves encrypted git refs (JSON with packfile CIDs).
    // The actual packfiles are stored/fetched via the existing chunk API.

    app.use('/Safecloud/git', function (req, res, next) {
        res.setHeader('Access-Control-Allow-Origin', '*');
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
        if (req.method === 'OPTIONS') { return res.status(204).end(); }
        next();
    });

    // GET /Safecloud/git/refs/:repo — fetch encrypted refs for a repo
    app.get('/Safecloud/git/refs/:repo', function (req, res) {
        var repo = req.params.repo;
        if (!_rightsManager || !_rightsManager._db) {
            return res.status(503).json({ error: 'rights management not enabled' });
        }
        var row = _rightsManager._db.prepare(
            'SELECT refs_json FROM git_repos WHERE repo_name = ?'
        ).get(repo);
        if (!row) {
            return res.status(404).json({ refs: {} });
        }
        res.json(JSON.parse(row.refs_json));
    });

    // POST /Safecloud/git/refs — update encrypted refs for a repo
    app.post('/Safecloud/git/refs', function (req, res) {
        var body = req.body || {};
        var repo = body.repo;
        if (!repo) {
            return res.status(400).json({ error: 'repo required' });
        }
        if (!_rightsManager || !_rightsManager._db) {
            return res.status(503).json({ error: 'rights management not enabled' });
        }
        var refsJson = JSON.stringify({
            encryptedRefs: body.encryptedRefs,
            refs:          body.refs,
            HEAD:          body.HEAD,
            packCids:      body.packCids
        });
        var existing = _rightsManager._db.prepare(
            'SELECT repo_name FROM git_repos WHERE repo_name = ?'
        ).get(repo);
        if (existing) {
            _rightsManager._db.prepare(
                'UPDATE git_repos SET refs_json = ?, updated_at = ? WHERE repo_name = ?'
            ).run(repo, refsJson, Date.now());
        } else {
            _rightsManager._db.prepare(
                'INSERT INTO git_repos (repo_name, refs_json, created_at, updated_at) VALUES (?, ?, ?, ?)'
            ).run(repo, refsJson, Date.now(), Date.now());
        }
        res.json({ ok: true });
    });

    // GET /Safecloud/drop/price?bytes=N — storage cost estimate.
    // Returns per-byte price from config (defaults to free / '0' wei).
    app.use('/Safecloud/drop', function (req, res, next) {
        res.setHeader('Access-Control-Allow-Origin', '*');
        next();
    });
    app.get('/Safecloud/drop/price', function (req, res) {
        _handleDropPrice(req, res);
    });

    // POST /safecloud/fragment — HTTP counterpart to the socket.io
    // Safecloud/content/registerFragment event, used by browser-only upload
    // clients that have no socket connection to the Jet.
    // Body: { rootCid, fragment } — fragment is the base64/hex server half.
    app.options('/safecloud/fragment', function (req, res) {
        res.setHeader('Access-Control-Allow-Origin', '*');
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
        res.status(204).end();
    });
    app.post('/safecloud/fragment', function (req, res) {
        res.setHeader('Access-Control-Allow-Origin', '*');
        var body = req.body;
        if (!body || !body.rootCid || !body.fragment) {
            return res.status(400).json({ error: 'rootCid and fragment required' });
        }
        _serverFragments.set(body.rootCid, body.fragment);
        res.json({ registered: true });
    });

    // Jet-to-Jet relay
    app.get('/Safecloud/cloud/relay/:rootCid', function (req, res) {
        _handleHttpRelayGet(req, res);
    });

    // ── SafecloudApp: dynamic site HTTP routes ───────────────────────────
    // An operator maps a domain to a SafecloudApp CID via config:
    //   Safecloud.apps.{hostname} = "bafy...appCid"
    // The Jet routes all requests for that hostname to the app's handler.
    app.all('/Safecloud/app/:appCid/*', function (req, res) {
        _handleHttpAppRoute(req, res);
    });
    app.all('/Safecloud/app/:appCid', function (req, res) {
        _handleHttpAppRoute(req, res);
    });

    // ── Safecloud 3.3: IPFS/IPNS routes ──────────────────────────────────
    // Registered only when Safecloud.ipfs.enabled is true.
    if (Safecloud_Ipfs && Safecloud_Ipfs.isEnabled()) {
        _registerIpfsRoutes(app);
    }
}

/* ── IPFS / IPNS HTTP routes (Safecloud 3.3) ────────────────────────────── */

/**
 * Register IPFS-related HTTP routes on the public Express app.
 *
 * Called from _registerHttpRoutes() only when Safecloud.ipfs.enabled is true.
 *
 * Exposes two complementary APIs:
 *
 *   1. IPFS Pinning Services API v1.0.0 at /ipfs/pins
 *      Standard REST endpoint so tools like ipfs-car, IPFS Desktop, and
 *      Pinata-compatible clients can pin content to this Jet's IPFS node.
 *      Auth: optional Bearer token (Safecloud.ipfs.pinningService.exposedKey).
 *
 *   2. Kubo HTTP RPC proxy at /api/v0/ (mode: "external" only)
 *      Makes this Jet appear as a Kubo node to existing IPFS tooling.
 *
 *   3. /Safecloud/ipfs/status — operational health of the IPFS integration.
 *
 * @param {Object} app   Express application instance
 * @private
 */
function _registerIpfsRoutes(app) {
    // ── CORS for IPFS routes (same pattern as /Safecloud/cloud) ──────────────
    app.use(['/ipfs', '/api/v0'], function (req, res, next) {
        res.setHeader('Access-Control-Allow-Origin', '*');
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
        if (req.method === 'OPTIONS') { return res.status(204).end(); }
        next();
    });

    // ── Bearer-token auth guard (Pinning Services API) ────────────────────────
    // If exposedKey is null the endpoint is open — suitable for trusted networks
    // or when the Jet is behind an authenticated reverse proxy.
    function _pinsAuth(req, res, next) {
        var exposedKey = Safecloud_Ipfs && Safecloud_Ipfs.getExposedKey();
        if (!exposedKey) { return next(); }
        var auth  = req.headers.authorization || '';
        var token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
        if (token !== exposedKey) {
            return res.status(401).json({ error: { reason: 'UNAUTHORIZED', details: 'Invalid bearer token' } });
        }
        next();
    }

    // ── PSA: GET /ipfs/pins — list pins ─────────────────────────────────────
    // PSA query params: cid[], status, name, before, after, limit, meta[key]
    app.get('/ipfs/pins', _pinsAuth, function (req, res) {
        var q = req.query || {};
        var filters = {};
        if (q.cid)    { filters.cid    = Array.isArray(q.cid) ? q.cid : [q.cid]; }
        if (q.status) { filters.status = Array.isArray(q.status) ? q.status : q.status.split(','); }
        if (q.name)   { filters.name   = q.name; }
        if (q.limit)  { filters.limit  = q.limit; }

        Safecloud_Ipfs.listPins(filters).then(function (result) {
            res.json({ count: result.count, results: result.results });
        }).catch(function (err) {
            Q.log('Safecloud.Ipfs: listPins error: ' + err.message, 'Safecloud');
            res.status(500).json({ error: { reason: 'INTERNAL_SERVER_ERROR', details: err.message } });
        });
    });

    // ── PSA: POST /ipfs/pins — create pin request ────────────────────────────
    // Body: { cid, name?, origins?, meta? }
    app.post('/ipfs/pins', _pinsAuth, function (req, res) {
        var body = req.body || {};
        var cid  = typeof body.cid === 'string' ? body.cid.trim() : null;
        if (!cid) {
            return res.status(400).json({ error: { reason: 'BAD_REQUEST', details: 'cid required' } });
        }
        // Basic CID sanity (must start with Qm, bafy, bafk, bafkz, etc.)
        if (!/^[A-Za-z0-9]{7,}/.test(cid)) {
            return res.status(400).json({ error: { reason: 'BAD_REQUEST', details: 'invalid CID' } });
        }

        var opts = {};
        if (body.name    && typeof body.name    === 'string') { opts.name    = body.name; }
        if (body.origins && Array.isArray(body.origins))      { opts.origins = body.origins; }
        if (body.meta    && typeof body.meta    === 'object') { opts.meta    = body.meta; }

        Safecloud_Ipfs.pin(cid, opts).then(function (pinRecord) {
            res.status(202).json(pinRecord);
        }).catch(function (err) {
            Q.log('Safecloud.Ipfs: pin error: ' + err.message, 'Safecloud');
            res.status(500).json({ error: { reason: 'INTERNAL_SERVER_ERROR', details: err.message } });
        });
    });

    // ── PSA: GET /ipfs/pins/:requestid — pin status ──────────────────────────
    app.get('/ipfs/pins/:requestid', _pinsAuth, function (req, res) {
        var requestid = req.params.requestid;
        if (!requestid || !/^[a-f0-9]{32}([a-f0-9-]{4,})?$/.test(requestid)) {
            return res.status(400).json({ error: { reason: 'BAD_REQUEST', details: 'invalid requestid' } });
        }
        var rec = Safecloud_Ipfs.getPinByRequestid(requestid);
        if (!rec) {
            return res.status(404).json({
                error: { reason: 'NOT_FOUND', details: 'pin not found: ' + requestid }
            });
        }
        res.json(rec);
    });

    // ── PSA: DELETE /ipfs/pins/:requestid — remove pin ───────────────────────
    app.delete('/ipfs/pins/:requestid', _pinsAuth, function (req, res) {
        var requestid = req.params.requestid;
        if (!requestid) {
            return res.status(400).json({ error: { reason: 'BAD_REQUEST', details: 'requestid required' } });
        }
        Safecloud_Ipfs.unpin(requestid).then(function () {
            res.status(202).end();
        }).catch(function (err) {
            var notFound = err.message && err.message.indexOf('Pin not found') !== -1;
            if (notFound) {
                return res.status(404).json({
                    error: { reason: 'NOT_FOUND', details: err.message }
                });
            }
            Q.log('Safecloud.Ipfs: unpin error: ' + err.message, 'Safecloud');
            res.status(500).json({ error: { reason: 'INTERNAL_SERVER_ERROR', details: err.message } });
        });
    });

    // ── Status: GET /Safecloud/ipfs/status ───────────────────────────────────
    app.get('/Safecloud/ipfs/status', function (req, res) {
        Safecloud_Ipfs.status().then(function (st) {
            res.json(st);
        }).catch(function (err) {
            res.status(500).json({ error: err.message });
        });
    });

    // ── Kubo API proxy: only in mode: "external" ──────────────────────────────
    // Makes the Jet look like a Kubo node to existing tooling.
    // All Kubo RPC calls are POST (even reads like pin/ls).
    if (Safecloud_Ipfs.getMode() === 'external') {
        _registerKuboProxy(app);
    }

    // ── IPNS routes (requires mode: "external") ───────────────────────────────
    if (Safecloud_Ipns && Safecloud_Ipns.isEnabled()) {
        _registerIpnsRoutes(app);
    }

    Q.log('Q.Safecloud.Jets: IPFS routes registered (mode=' + Safecloud_Ipfs.getMode() + ')', 'Safecloud');
}

/**
 * Register /api/v0/* Kubo HTTP RPC proxy routes.
 * These make the Jet appear as a local Kubo node to IPFS CLI tools,
 * IPFS Desktop, and other Kubo-compatible clients.
 *
 * @param {Object} app  Express application instance
 * @private
 */
function _registerKuboProxy(app) {
    // Helper: proxy POST to Kubo, return its response verbatim
    function _proxy(apiPath) {
        return function (req, res) {
            // Merge URL query params from the incoming request and forward as-is
            var qs   = req.query || {};
            var body = null;

            // For /api/v0/add the body is multipart — pass through raw bytes
            var contentType = req.headers['content-type'] || '';
            if (contentType.indexOf('multipart') !== -1) {
                var chunks = [];
                req.on('data', function (c) { chunks.push(c); });
                req.on('end', function () {
                    body = Buffer.concat(chunks);
                    Safecloud_Ipfs.kuboRaw('POST', apiPath, qs, body, contentType)
                        .then(function (r) {
                            res.status(r.status);
                            Object.keys(r.headers).forEach(function (h) {
                                // Skip hop-by-hop headers
                                if (['transfer-encoding', 'connection'].indexOf(h) === -1) {
                                    res.setHeader(h, r.headers[h]);
                                }
                            });
                            res.end(r.body);
                        })
                        .catch(function (err) {
                            res.status(500).json({ Message: err.message, Code: 0 });
                        });
                });
                return;
            }

            Safecloud_Ipfs.kuboRaw('POST', apiPath, qs).then(function (r) {
                res.status(r.status);
                Object.keys(r.headers).forEach(function (h) {
                    if (['transfer-encoding', 'connection'].indexOf(h) === -1) {
                        res.setHeader(h, r.headers[h]);
                    }
                });
                // Update local pin store for pin/add and pin/rm
                var raw  = r.body.toString('utf8');
                var json = null;
                try { json = JSON.parse(raw); } catch (_) {}

                if (apiPath === '/api/v0/pin/add' && r.status === 200 && json && json.Pins) {
                    json.Pins.forEach(function (cid) {
                        // Update existing or create new pin record with status "pinned"
                        var existing = Safecloud_Ipfs.getPinByCid(cid);
                        if (!existing) {
                            Safecloud_Ipfs.pin(cid).catch(function () {});
                        } else {
                            // promote status
                            existing.status = 'pinned';
                        }
                    });
                }
                if (apiPath === '/api/v0/pin/rm' && r.status === 200 && json && json.Pins) {
                    json.Pins.forEach(function (cid) {
                        var existing = Safecloud_Ipfs.getPinByCid(cid);
                        if (existing) {
                            Safecloud_Ipfs.unpin(existing.requestid).catch(function () {});
                        }
                    });
                }

                res.end(r.body);
            }).catch(function (err) {
                res.status(500).json({ Message: err.message, Code: 0, Type: 'error' });
            });
        };
    }

    // Standard Kubo RPC endpoints
    app.post('/api/v0/add',          _proxy('/api/v0/add'));
    app.post('/api/v0/pin/add',      _proxy('/api/v0/pin/add'));
    app.post('/api/v0/pin/rm',       _proxy('/api/v0/pin/rm'));
    app.post('/api/v0/pin/ls',       _proxy('/api/v0/pin/ls'));
    app.post('/api/v0/cat',          _proxy('/api/v0/cat'));
    app.post('/api/v0/id',           _proxy('/api/v0/id'));
    app.post('/api/v0/swarm/peers',  _proxy('/api/v0/swarm/peers'));
    app.post('/api/v0/version',      _proxy('/api/v0/version'));
}

/**
 * Register /api/v0/key/* and /api/v0/name/* Kubo RPC routes for IPNS.
 *
 * @param {Object} app  Express application instance
 * @private
 */
function _registerIpnsRoutes(app) {
    // POST /api/v0/key/gen?arg=<name>&type=ed25519
    app.post('/api/v0/key/gen', function (req, res) {
        var name = req.query.arg;
        var type = req.query.type || 'ed25519';
        if (!name) {
            return res.status(400).json({ Message: 'Argument "arg" is required', Code: 1 });
        }
        Safecloud_Ipns.createKey(name, type).then(function (r) {
            res.json(r);
        }).catch(function (err) {
            res.status(500).json({ Message: err.message, Code: 0 });
        });
    });

    // POST /api/v0/key/list
    app.post('/api/v0/key/list', function (req, res) {
        Safecloud_Ipns.listKeys().then(function (r) {
            res.json(r);
        }).catch(function (err) {
            res.status(500).json({ Message: err.message, Code: 0 });
        });
    });

    // POST /api/v0/key/rm?arg=<name>
    app.post('/api/v0/key/rm', function (req, res) {
        var name = req.query.arg;
        if (!name) {
            return res.status(400).json({ Message: 'Argument "arg" is required', Code: 1 });
        }
        Safecloud_Ipns.removeKey(name).then(function (r) {
            res.json(r);
        }).catch(function (err) {
            res.status(500).json({ Message: err.message, Code: 0 });
        });
    });

    // POST /api/v0/name/publish?arg=<cid>&key=<name>&lifetime=24h&ttl=1m
    app.post('/api/v0/name/publish', function (req, res) {
        var arg = req.query.arg;
        if (!arg) {
            return res.status(400).json({ Message: 'Argument "arg" is required', Code: 1 });
        }
        // Strip /ipfs/ prefix if the caller includes it
        var cid = arg.startsWith('/ipfs/') ? arg.slice(6) : arg;
        Safecloud_Ipns.publish(cid, {
            key:      req.query.key      || 'self',
            lifetime: req.query.lifetime || '24h',
            ttl:      req.query.ttl      || '1m'
        }).then(function (r) {
            res.json(r);
        }).catch(function (err) {
            res.status(500).json({ Message: err.message, Code: 0 });
        });
    });

    // POST /api/v0/name/resolve?arg=<name>&recursive=true&nocache=false
    app.post('/api/v0/name/resolve', function (req, res) {
        var arg = req.query.arg;
        if (!arg) {
            return res.status(400).json({ Message: 'Argument "arg" is required', Code: 1 });
        }
        Safecloud_Ipns.resolve(arg, {
            recursive: req.query.recursive !== 'false',
            nocache:   req.query.nocache   === 'true'
        }).then(function (r) {
            res.json(r);
        }).catch(function (err) {
            res.status(500).json({ Message: err.message, Code: 0 });
        });
    });
}

/* ── Author upload handlers (Safecloud 3.3) ─────────────────────────────── */

/**
 * POST /Safecloud/author/upload
 * Receives a batch of content-addressed chunks from the browser upload library
 * and proxies them to one of the Jet's connected Drops.
 *
 * Body: {
 *   chunks:   [{cid: string, data: string}]   // data = base64-encoded bytes
 *   fragment: {rootCid: string, value: string} // optional — split-key entropy half
 * }
 */
function _handleAuthorUpload(req, res) {
    var body = req.body;
    if (!body || !Array.isArray(body.chunks) || !body.chunks.length) {
        return res.status(400).json({ error: 'chunks array required' });
    }

    var chunks = body.chunks;

    // Validate each chunk entry
    for (var i = 0; i < chunks.length; i++) {
        var c = chunks[i];
        if (!c || typeof c.cid !== 'string' || typeof c.data !== 'string') {
            return res.status(400).json({ error: 'each chunk must have cid (string) and data (base64 string)' });
        }
    }

    // Register server fragment if present (split-entropy for encrypted uploads)
    if (body.fragment && body.fragment.rootCid && body.fragment.value) {
        _serverFragments.set(body.fragment.rootCid, body.fragment.value);
    }

    // Select a Drop to write to (use first CID as routing hint)
    var cids = chunks.map(function (c) { return c.cid; });
    Safecloud_Jets.selectDrops(cids, {}).then(function (drops) {
        if (!drops || !drops.length) {
            return res.status(503).json({ error: 'No Drops available — connect a Drop node to this Jet first.' });
        }
        // Proxy the batch to the selected Drop
        return Safecloud_Jets.callDrop(drops[0], 'Safecloud/drop/put', {
            chunks:  chunks.map(function (c) { return { cid: c.cid, data: c.data }; }),
            options: {}
        }).then(function () {
            res.json({ uploaded: chunks.length });
        });
    }).catch(function (err) {
        var msg = err && err.message ? err.message : String(err);
        Q.log('Safecloud author upload error: ' + msg, 'Safecloud');
        res.status(500).json({ error: msg });
    });
}

/**
 * GET /Safecloud/drop/price?bytes=N
 * Returns a storage cost estimate in wei.
 * The per-byte price is read from config key Safecloud.author.uploadPricePerByte
 * (defaults to '0', meaning free / subsidised by the Drop operator).
 */
function _handleDropPrice(req, res) {
    var bytes = parseInt(req.query.bytes, 10) || 0;
    var perByteWei = Q.Config.get(['Safecloud', 'author', 'uploadPricePerByte'], '0');
    var perByte    = parseFloat(perByteWei) || 0;
    var estimatedWei = Math.ceil(bytes * perByte).toString();
    res.json({
        pricePerByte:  perByteWei,
        bytes:         bytes,
        estimatedWei:  estimatedWei,
        estimatedEth:  (parseFloat(estimatedWei) / 1e18).toFixed(8),
        currency:      'wei',
        free:          perByte === 0
    });
}

function _handleHttpChunkGet(req, res) {
    var cid = req.params.cid;
    var paymentSig = req.headers['payment-signature'];

    if (!paymentSig) {
        // x402 — return payment requirements
        var perChunkWei = Q.Config.get(['Safecloud', 'safebux', 'perChunkWei'], PER_CHUNK_WEI_DEFAULT);
        var walletAddr  = Q.Config.get(['Safecloud', 'jet', 'address'], '0x0000000000000000000000000000000000000000');
        var safebuxAddr = Q.Config.get(['Safecloud', 'safebux', 'address'], '0x0000000000000000000000000000000000000000');
        var requirements = {
            scheme:            'exact',
            network:           SAFEBUX_CHAIN,
            maxAmountRequired: perChunkWei,
            resource:          'https://' + req.hostname + req.originalUrl,
            description:       'Safecloud chunk retrieval',
            mimeType:          'application/octet-stream',
            payTo:             walletAddr,
            token:             safebuxAddr,
            extra:             { name: 'Safecloud', version: '1' }
        };
        res.status(402)
           .set('PAYMENT-REQUIRED', Buffer.from(JSON.stringify(requirements)).toString('base64'))
           .set('Content-Type', 'application/json')
           .json({ error: { code: 'PaymentRequired', message: 'Payment required' } });
        return;
    }

    // Verify payment signature header
    var ocpEnvelope;
    try {
        ocpEnvelope = JSON.parse(Buffer.from(paymentSig, 'base64').toString('utf8'));
    } catch (e) {
        return res.status(402).json({ error: { code: 'PaymentRequired', message: 'Invalid PAYMENT-SIGNATURE' } });
    }

    var payment  = ocpEnvelope.stm || {};
    var chainId  = payment.chainId || SAFEBUX_CHAIN;
    var perChunk = Q.Config.get(['Safecloud', 'safebux', 'perChunkWei'], PER_CHUNK_WEI_DEFAULT);

    // Verify EIP-712 payment signature before checking balance
    var sigPromise = (ocpEnvelope.sig && ocpEnvelope.sig.length &&
                      Q.Crypto && Q.Crypto.OpenClaim && Q.Crypto.OpenClaim.EVM &&
                      typeof Q.Crypto.OpenClaim.EVM.verify === 'function')
        ? Q.Crypto.OpenClaim.EVM.verify(
            Object.assign({}, payment, {
                contract: payment.contract ||
                    Q.Config.get(['Users', 'web3', 'contracts', 'Safecloud/openclaiming',
                        _chainIdToHex(payment.chainId || SAFEBUX_CHAIN)], OC_ADDRESS)
            }),
            ocpEnvelope.sig[0],
            payment.payer
          ).catch(function () { return false; })
        : (ocpEnvelope.sig && ocpEnvelope.sig.length && typeof ethers !== 'undefined'
            ? (function () {
                // ethers-based EIP-712 fallback verification
                try {
                    var stm4     = ocpEnvelope.stm || {};
                    var chainN4  = typeof stm4.chainId === 'number'
                        ? stm4.chainId
                        : parseInt((stm4.chainId || SAFEBUX_CHAIN).replace('eip155:',''), 10);
                    var ocAddr4  = stm4.contract || OC_ADDRESS;
                    var domain4  = { name:'OpenClaiming', version:'1',
                                     chainId: chainN4, verifyingContract: ocAddr4 };
                    var types4   = { Payment: [
                        { name:'payer', type:'address' }, { name:'token', type:'address' },
                        { name:'recipientsHash', type:'bytes32' },
                        { name:'max',   type:'uint256' }, { name:'line',  type:'uint256' },
                        { name:'nbf',   type:'uint256' }, { name:'exp',   type:'uint256' },
                        { name:'contract', type:'address' }
                    ]};
                    var value4   = {
                        payer:          stm4.payer,
                        token:          stm4.token          || ethers.ZeroAddress,
                        recipientsHash: stm4.recipientsHash || ethers.ZeroHash,
                        max:            BigInt(stm4.max     || '0'),
                        line:           BigInt(stm4.line    || '0'),
                        nbf:            BigInt(stm4.nbf     || '0'),
                        exp:            BigInt(stm4.exp     || '0'),
                        contract:       ocAddr4
                    };
                    var sig4hex = ocpEnvelope.sig[0].signature || ocpEnvelope.sig[0];
                    var recovered4 = ethers.verifyTypedData(domain4, types4, value4, sig4hex);
                    return Promise.resolve(
                        recovered4.toLowerCase() === (stm4.payer || '').toLowerCase()
                    );
                } catch (e) { return Promise.resolve(false); }
              })()
            : Promise.resolve(!Q.Config.get(['Safecloud', 'requirePayment'], false)));

    sigPromise.then(function (sigOk) {
        if (!sigOk) {
            return res.status(402).json({ error: {
                code: 'PaymentRequired', message: 'Invalid payment signature'
            }});
        }
    return Safecloud_Jets._checkPayerBalance(
                payment.payer, payment.token, perChunk, chainId,
                payment.line || 0,
                String(payment.max || 0)
            )
        .then(function (ok) {
            if (!ok) {
                return res.status(402).json({ error: {
                    code: 'PaymentRequired', message: 'Insufficient balance',
                    details: { payer: payment.payer, required: perChunk }
                }});
            }
            // Fetch chunk from Drop
            var cid = req.params.cid;
            // Search _cidIndex for this CID across all rootCids and link paths
            var cidKnown = Object.values(_cidIndex).some(function(linkMap) {
                return typeof linkMap === 'object' && Object.values(linkMap).some(function(arr) {
                    return Array.isArray(arr) && arr.indexOf(cid) >= 0;
                });
            });
            if (!cidKnown) {
                return res.status(404).json({ error: { code: 'NotFound', message: 'CID not found' } });
            }
            return Safecloud_Jets.selectDrops([cid], { forGet: true }).then(function (drops) {
                if (!drops.length) {
                    return res.status(404).json({ error: { code: 'NotFound', message: 'No Drop has this CID' } });
                }
                return Safecloud_Jets.callDrop(drops[0], 'Safecloud/drop/get', {
                    cids: [cid], options: {}, paymentToken: ocpEnvelope
                }).then(function (result) {
                    var chunk = result && result.chunks && result.chunks[0];
                    if (!chunk || typeof chunk.ciphertext !== 'string') {
                        // Missing or malformed payload from the Drop — treat
                        // as unavailable rather than throwing on Buffer.from
                        // (which would 500 and leak the error to the caller).
                        return res.status(404).json({ error: { code: 'NotFound', message: 'Chunk unavailable' } });
                    }
                    var ctBytes  = Buffer.from(chunk.ciphertext, 'base64');
                    // `tag` is optional: some chunk formats append the AEAD
                    // tag to the ciphertext and carry no separate field.
                    var tagBytes = (typeof chunk.tag === 'string')
                        ? Buffer.from(chunk.tag, 'base64')
                        : Buffer.alloc(0);
                    var body     = Buffer.concat([ctBytes, tagBytes]);

                    // Range request support (for Safari <video> probe)
                    var rangeHeader = req.headers['range'];
                    if (rangeHeader) {
                        var match = rangeHeader.match(/bytes=(\d*)-(\d*)/);
                        if (match) {
                            var rStart = match[1] !== '' ? parseInt(match[1], 10) : 0;
                            var rEnd   = match[2] !== '' ? parseInt(match[2], 10) : body.length - 1;
                            if (!Number.isFinite(rStart) || rStart < 0) { rStart = 0; }
                            if (!Number.isFinite(rEnd))   { rEnd = body.length - 1; }
                            rEnd = Math.min(rEnd, body.length - 1);
                            if (rStart > rEnd || rStart >= body.length) {
                                // Unsatisfiable — RFC 7233 says 416, not an
                                // empty 206 with a nonsense Content-Range.
                                return res.status(416)
                                    .set('Content-Range', 'bytes */' + body.length)
                                    .json({ error: { code: 'RangeNotSatisfiable' } });
                            }
                            res.status(206)
                               .set('Content-Range', 'bytes ' + rStart + '-' + rEnd + '/' + body.length)
                               .set('Content-Type', 'application/octet-stream')
                               .set('Cache-Control', 'public, max-age=31536000, immutable')
                               .send(body.slice(rStart, rEnd + 1));
                            return;
                        }
                    }
                    res.status(200)
                       .set('Content-Type', 'application/octet-stream')
                       .set('Cache-Control', 'public, max-age=31536000, immutable')
                       .send(body);
                });
            });
        }).catch(function (err) {
            Q.log('Q.Safecloud.Jets: chunk route error: ' + (err && err.message), 'Safecloud');
            res.status(500).json({ error: { code: 'InternalError', message: 'internal error' } });
        });
    }).catch(function (err) { // sigPromise
        Q.log('Q.Safecloud.Jets: chunk sig error: ' + (err && err.message), 'Safecloud');
        res.status(500).json({ error: { code: 'InternalError', message: 'internal error' } });
    });
}

function _parseOcpParam(b64url) {
    if (!b64url) { return []; }
    try {
        var json = Buffer.from(b64url, 'base64').toString('utf8');
        var val  = JSON.parse(json);
        return Array.isArray(val) ? val : [val];
    } catch (e) { return []; }
}

function _handleHttpSubtreeGet(req, res) {
    var rootCid  = req.params.rootCid;
    // link is passed as ?link=track/data/0/1 (slash-separated path segments)
    var linkStr  = req.query.link || 'track/data';
    var link     = linkStr.split('/').filter(Boolean);
    var grants   = _parseOcpParam(req.query.g);
    var payments = _parseOcpParam(req.query.p);
    var streamRaw = req.query.s;
    var publisherId = null, streamName = null;
    if (streamRaw) {
        try {
            var sp = Buffer.from(streamRaw, 'base64').toString('utf8').split('\t');
            publisherId = sp[0]; streamName = sp[1];
        } catch(e) {}
    }
    var userId = null;

    _handleSubtreeGet(
        { capability: { userId: userId } },
        userId,
        { rootCid: rootCid, link: link, grants: grants, payments: payments,
          publisherId: publisherId, streamName: streamName },
        function (errOrResult, result) {
            if (errOrResult && errOrResult.error) {
                var code = errOrResult.error.code;
                var status = code === 'NotAuthorized' ? 403 : code === 'PaymentRequired' ? 402 : 500;
                return res.status(status).json(errOrResult);
            }
            var data = result || errOrResult;
            res.status(200)
               .set('Content-Type', 'application/json')
               .set('Cache-Control', 'public, max-age=31536000, immutable')
               .json(data);
        }
    );
}

function _handleHttpSubtreePut(req, res) {
    var body     = req.body || {};
    var userId   = null;
    _handleSubtreePut(
        { capability: { userId: userId } },
        userId,
        body,
        function (errOrResult, result) {
            if (errOrResult && errOrResult.error) {
                var code = errOrResult.error.code;
                var status = code === 'NotAuthorized' ? 403 : code === 'PaymentRequired' ? 402 : 500;
                return res.status(status).json(errOrResult);
            }
            res.status(200).json(result || errOrResult);
        }
    );
}

function _handleHttpRelayGet(req, res) {
    // Validated by Noise bearer token — handled in Phase 4 (Router integration)
    var authHeader = req.headers['authorization'];
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
        return res.status(401).json({ error: { code: 'Unauthorized', message: 'Bearer token required' } });
    }
    res.status(501).json({ error: { code: 'NotImplemented', message: 'Relay: Phase 4' } });
}

// ─────────────────────────────────────────────────────────────────────────────
// Private helpers
// ─────────────────────────────────────────────────────────────────────────────

/** Pre-screen all payment tokens in a request.  Returns true if all pass. */
/**
 * Verify a Payment envelope's EIP-712 signature with ethers, byte-exact
 * against the OpenClaiming contract (domain "OpenClaiming", 8-field struct
 * ending with the signed contract address). Returns boolean. @private
 */
function _ethersVerifyPaymentSig(stm, sig0) {
    if (!sig0 || !sig0.signature || typeof ethers === 'undefined') { return false; }
    var ocAddress2 = stm.contract ||
        Q.Config.get(['Users', 'web3', 'contracts', 'Safecloud/openclaiming',
            _chainIdToHex(stm.chainId || SAFEBUX_CHAIN)], OC_ADDRESS);
    var chainIdNum2 = typeof stm.chainId === 'number'
        ? stm.chainId
        : parseInt(String(stm.chainId || SAFEBUX_CHAIN).replace('eip155:', ''), 10);
    try {
        var recovered = ethers.verifyTypedData(
            { name: 'OpenClaiming', version: '1',
              chainId: chainIdNum2, verifyingContract: ocAddress2 },
            { Payment: [
                { name: 'payer',          type: 'address' },
                { name: 'token',          type: 'address' },
                { name: 'recipientsHash', type: 'bytes32' },
                { name: 'max',            type: 'uint256' },
                { name: 'line',           type: 'uint256' },
                { name: 'nbf',            type: 'uint256' },
                { name: 'exp',            type: 'uint256' },
                { name: 'contract',       type: 'address' }
            ] },
            { payer:          stm.payer,
              token:          stm.token          || ethers.ZeroAddress,
              recipientsHash: stm.recipientsHash || ethers.ZeroHash,
              max:            BigInt(stm.max     || '0'),
              line:           BigInt(stm.line    || '0'),
              nbf:            BigInt(stm.nbf     || '0'),
              exp:            BigInt(stm.exp     || '0'),
              contract:       ocAddress2 },
            sig0.signature);
        return recovered.toLowerCase() === String(stm.payer || '').toLowerCase();
    } catch (e) { return false; }
}

function _checkPayments(payments, chunkCount) {
    if (!Array.isArray(payments) || !payments.length) {
        var requirePayment = Q.Config.get(['Safecloud', 'requirePayment'], false);
        return Promise.resolve(!requirePayment);
    }
    var perChunkWei = Q.Config.get(['Safecloud', 'safebux', 'perChunkWei'], PER_CHUNK_WEI_DEFAULT);
    var totalWei    = BigInt(perChunkWei) * BigInt(chunkCount);
    var jetWallet   = Q.Config.get(['Safecloud', 'jet', 'address'], null);

    var checks = payments.map(function (p) {
        if (!p) { return Promise.resolve(false); }
        // Payment token is OCP envelope: { stm: {...}, sig: [...] }
        var stm = p.stm || p;
        var payer   = stm.payer;
        var token   = stm.token;
        // Browser-signed tokens carry a numeric chainId (EIP-712 domain);
        // normalize to CAIP-2 for the allow-list comparison below.
        var chainId = (typeof stm.chainId === 'number')
            ? 'eip155:' + stm.chainId
            : (stm.chainId || SAFEBUX_CHAIN);
        if (!payer || !token) { return Promise.resolve(false); }

        // Token acceptance is handled by the okSet gate below (Safebux +
        // Safecloud.jet.acceptedTokens). When NO token is configured at all
        // (contracts not yet deployed — demo mode), fall through to
        // SIGNATURE-ONLY verification: the EIP-712 check still gates
        // requests; only the on-chain balance pre-screen is skipped.
        var _chainConfigured =
            !!Q.Config.get(['Safecloud', 'safebux', 'address'], null);
        // Chain allow-list — enforced only when a chain is configured.
        // In demo / signature-only mode (no Safebux address) the chain of a
        // signed token is irrelevant: the EIP-712 signature is the gate.
        if (_chainConfigured) {
            var acceptedChains = Q.Config.get(['Safecloud', 'safebux', 'chains'],
                [SAFEBUX_CHAIN, 'eip155:1']); // BSC + Ethereum
            var chainMatch = Array.isArray(acceptedChains)
                ? acceptedChains.indexOf(chainId) >= 0
                : (chainId === acceptedChains);
            if (!chainMatch) {
                return Promise.resolve(false); // wrong chain
            }
        }

        // Validate time bounds
        var nowSec = Math.floor(Date.now() / 1000);
        if (stm.nbf && BigInt(stm.nbf) > BigInt(nowSec)) { return Promise.resolve(false); }
        if (stm.exp && stm.exp > 0 && BigInt(stm.exp) < BigInt(nowSec)) { return Promise.resolve(false); }

        // Validate recipientsHash includes this Jet's address
        // keccak256(abi.encode([jetAddress])) must match stm.recipientsHash
        // If recipientsHash is all-zeros it means "open" — accepted for Phase 3
        var jetAddr = jetWallet ? jetWallet.toLowerCase().replace(/^0x/i,'') : null;

        // ── Accepted tokens ({App}bux) ───────────────────────────────────────
        // The Jet accepts Safebux by default plus anything listed in
        // Safecloud.jet.acceptedTokens. A token outside the set is rejected
        // here; the socket layer surfaces PaymentRequired with the accepted
        // set so the player can re-sign in an acceptable denomination.
        if (stm.token) {
            var acceptedT = Q.Config.get(['Safecloud', 'jet', 'acceptedTokens'], []);
            var defaultT  = Q.Config.get(['Safecloud', 'safebux', 'address'], null);
            var okSet = {};
            if (defaultT) { okSet[String(defaultT).toLowerCase()] = true; }
            (acceptedT || []).forEach(function (t) {
                okSet[String(t).toLowerCase()] = true;
            });
            if (Object.keys(okSet).length &&
                    !okSet[String(stm.token).toLowerCase()]) {
                return Promise.resolve(false);
            }
        }

        // ── Policy tokens (single-token enforced split) ──────────────────────
        // stm.policy plaintext must hash to the signed recipientsHash, and the
        // policy must actually pay THIS Jet: either the dynamic slot admits us
        // with >= minInfraBp, or we are a static payee. A policy that fails
        // these checks is rejected; the socket layer replies with
        // code 'PaymentRequired' + the requirements we accept (x402 pattern —
        // same negotiation the HTTP /Safecloud/cloud/chunk endpoint speaks).
        if (stm.policy) {
            try {
                var pol = stm.policy;
                var polHash = ethers.keccak256(
                    ethers.AbiCoder.defaultAbiCoder().encode(
                        ['address[]','uint256[]','uint256','bytes32','address[]'],
                        [pol.payees,
                         (pol.fractions || []).map(function (f) { return BigInt(f); }),
                         BigInt(pol.dynamicBps || 0),
                         pol.dynamicConstraint || ('0x' + '00'.repeat(32)),
                         pol.targets || []]));
                if (polHash.toLowerCase() !==
                        String(stm.recipientsHash).toLowerCase()) {
                    return Promise.resolve(false); // tampered policy
                }
                // Sanity: fractions sum to 10000 exactly
                var sumBp = BigInt(pol.dynamicBps || 0);
                for (var fi = 0; fi < (pol.fractions || []).length; fi++) {
                    sumBp += BigInt(pol.fractions[fi]);
                }
                if (sumBp !== 10000n) { return Promise.resolve(false); }
                // Economic admission for this Jet
                var minInfraBp = BigInt(Q.Config.get(
                    ['Safecloud', 'jet', 'minInfraBp'], 500)); // default 5%
                var jetCk = '0x' + jetAddr;
                var admitted = false;
                var ZERO32 = '0x' + '00'.repeat(32);
                var IN_RECIPIENTS = '0x' + '00'.repeat(31) + '01';
                var dc = (pol.dynamicConstraint || ZERO32).toLowerCase();
                if (BigInt(pol.dynamicBps || 0) >= minInfraBp) {
                    if (dc === ZERO32) {
                        admitted = true;                 // any server may fill slot
                    } else if (dc === IN_RECIPIENTS) {
                        admitted = (pol.payees || []).some(function (a) {
                            return String(a).toLowerCase() === jetCk;
                        });
                    }
                    // else: Merkle root — Jet would need a proof from the
                    // manifest (revenue.policyProofs[jetAddr]); not admitted
                    // without one.
                    if (!admitted && dc !== ZERO32 && dc !== IN_RECIPIENTS) {
                        var proofs = stm.policyProofs || {};
                        admitted = !!proofs[jetCk];
                    }
                }
                if (!admitted) {
                    // Maybe we're a static payee with an acceptable cut
                    for (var pi = 0; pi < (pol.payees || []).length; pi++) {
                        if (String(pol.payees[pi]).toLowerCase() === jetCk &&
                                BigInt(pol.fractions[pi]) >= minInfraBp) {
                            admitted = true; break;
                        }
                    }
                }
                if (!admitted) { return Promise.resolve(false); }
                // Policy accepted — skip the single-recipient hash gate below
                jetAddr = null;
            } catch (ePol) {
                return Promise.resolve(false);
            }
        }

        // Author-share tokens commit recipientsHash = keccak([incomeContract]);
        // they are pass-through (relayed on-chain, see _relayAuthorTokens) and
        // must not gate THIS request — mark them false here so only the
        // infra token authorises routing. Promise.all(...).some() below.
        if (jetAddr && stm.recipientsHash &&
            stm.recipientsHash !== '0x' + '00'.repeat(32)) {
            // Compute keccak256(abi.encode([jetAddress])) matching Solidity paymentsHashRecipients()
            // abi.encode(address[]) = offset(32) + length(32) + padded_address(32)
            try {
                var addrBytes  = Buffer.from(jetAddr.padStart(40, '0'), 'hex');
                var addrPadded = Buffer.concat([Buffer.alloc(12, 0), addrBytes]); // 32 bytes
                var abiEncoded = Buffer.concat([
                    Buffer.from('0000000000000000000000000000000000000000000000000000000000000020', 'hex'), // offset
                    Buffer.from('0000000000000000000000000000000000000000000000000000000000000001', 'hex'), // length=1
                    addrPadded                                                                              // element
                ]);
                var keccakHex  = ethers.keccak256(abiEncoded).replace(/^0x/i,'').toLowerCase();
                var actualHash = stm.recipientsHash.replace(/^0x/i,'').toLowerCase();
                if (keccakHex !== actualHash) {
                    return Promise.resolve(false); // Jet not in recipients
                }
            } catch(e) { /* skip recipients check on error */ }
        }

        // 1. Verify the EIP-712 payment signature — proves payer authorized the payment
        var sigVerifyPromise;
        if (p.sig && p.sig.length && Q.Crypto && Q.Crypto.OpenClaim && Q.Crypto.OpenClaim.EVM &&
                typeof Q.Crypto.OpenClaim.EVM.verify === 'function') {
            var EVM = Q.Crypto.OpenClaim.EVM;
            var sig = p.sig[0];
            sigVerifyPromise = EVM.verify(
                Object.assign({}, stm, {
                    chainId:  stm.chainId,
                    contract: stm.contract ||
                        Q.Config.get(['Users', 'web3', 'contracts', 'Safecloud/openclaiming',
                            _chainIdToHex(stm.chainId || SAFEBUX_CHAIN)], OC_ADDRESS)
                }),
                sig,
                payer
            ).catch(function () { return false; })
            // The platform OCP module may predate the on-chain format
            // (8-field struct ending with the signed contract address). If it
            // says no, retry with the byte-exact ethers verifier.
            .then(function (ok) {
                return ok ? true : _ethersVerifyPaymentSig(stm, p.sig[0]);
            });
        } else if (p.sig && p.sig.length && ethers && p.sig[0] && p.sig[0].signature) {
            // OCP module not loaded but ethers is available — verify EIP-712 sig directly
            // using ethers.verifyTypedData (equivalent to on-chain ecrecover)
            var sig0     = p.sig[0];
            sigVerifyPromise = Promise.resolve(
                _ethersVerifyPaymentSig(stm, p.sig[0])
            );
        } else {
            // No sig at all — accept if requirePayment is false (open content)
            var requirePayment2 = Q.Config.get(['Safecloud', 'requirePayment'], false);
            sigVerifyPromise = Promise.resolve(!requirePayment2);
        }

        return sigVerifyPromise.then(function (sigOk) {
            if (!sigOk) { return false; }
            // 2. On-chain pre-flight (lineAvailable = line.max − spent).
            // Skipped in signature-only mode (no token/contract deployed):
            // a valid signature over a sufficient watermark is the gate.
            if (!_chainConfigured) {
                try {
                    return BigInt(stm.max || '0') >= totalWei;
                } catch (e) { return false; }
            }
            return Safecloud_Jets._checkPayerBalance(
                payer, token, String(totalWei), chainId,
                stm.line || 0,
                String(stm.max || 0)
            ).catch(function () {
                // RPC unreachable — degrade to watermark-sufficiency check
                try { return BigInt(stm.max || '0') >= totalWei; }
                catch (e) { return false; }
            });
        });
    });

    return Promise.all(checks).then(function (results) {
        return results.some(function (ok) { return ok; });
    });
}

/**
 * keccak256(abi.encode([addr])) — matches Solidity paymentsHashRecipients()
 * for a single-recipient array. Same layout the browser signer uses.
 * @private
 */
function _recipientsHashOf(addr) {
    var a = String(addr).toLowerCase().replace(/^0x/i, '').padStart(40, '0');
    var abiEncoded = Buffer.concat([
        Buffer.from('0000000000000000000000000000000000000000000000000000000000000020', 'hex'),
        Buffer.from('0000000000000000000000000000000000000000000000000000000000000001', 'hex'),
        Buffer.concat([Buffer.alloc(12, 0), Buffer.from(a, 'hex')])
    ]);
    return ethers.keccak256(abiEncoded).toLowerCase();
}

/** @private sigHash → true, so each author token relays on-chain only once */
// Dedup set for relayed author tokens. Bounded + TTL so orphaned entries
// (from failed relays) can't accumulate; a token past its exp needs no dedup.
var _relayedAuthorTokens = new _bounded.BoundedMap({ max: 100000, ttlMs: 86400000 });

/** @private dropEVM → cumulative wei watermark on that drop's line */
var _dropWatermarks = {};

/** @private dropEVM → true once lineOpen has been sent for it */
var _openedDropLines = {};

/**
 * Open this Jet's payment line for a Drop: lines[jet][uint160(dropEVM)].
 * The line lives on the PAYER, so transient Drops (fresh browser addresses)
 * never send a registration transaction — the Jet, which has gas and a
 * persistent identity, opens one cheap line per new drop address and the
 * Drop can then settle its watermark claims permissionlessly, whenever.
 * Fire-and-forget; requires jet wallet + Safebux configured.
 * @private
 */
function _openDropLine(dropEVM) {
    if (!dropEVM || _openedDropLines[dropEVM]) { return; }
    if (!_settlementReady() || typeof ethers === 'undefined') { return; }
    var wallet      = _getJetWallet();
    var safebuxAddr = Q.Config.get(['Safecloud', 'safebux', 'address'], null);
    _openedDropLines[dropEVM] = true;

    var chainId  = SAFEBUX_CHAIN;
    var provider = Safecloud_Jets._evmProvider(chainId);
    var signer   = wallet.connect(provider);
    var OC_ADDR  = Q.Config.get(['Users', 'web3', 'contracts',
        'Safecloud/openclaiming', _chainIdToHex(chainId)], OC_ADDRESS);
    var oc = new ethers.Contract(OC_ADDR, [
        'function lineOpen(address account, uint256 line, uint256 max) external',
        'function lineIsOpen(address account, uint256 line) view returns (bool)'
    ], signer);
    var lineId = BigInt(dropEVM);

    oc.lineIsOpen(wallet.address, lineId).then(function (open) {
        if (open) { return null; }
        return oc.lineOpen(wallet.address, lineId, 0); // 0 = unlimited line max
    }).then(function (tx) {
        if (tx) {
            Q.log('Q.Safecloud.Jets: opened payment line for drop ' + dropEVM
                + ' tx ' + tx.hash, 'Safecloud');
        }
    }).catch(function (err) {
        delete _openedDropLines[dropEVM]; // retry on next registration
        Q.log('Q.Safecloud.Jets: lineOpen for drop failed: '
            + (err && err.message), 'Safecloud');
    });
}

/**
 * Latest verified infra token per payer (highest watermark wins).
 * Under OpenClaiming's cumulative line accounting, only the most recent
 * claim per (payer, line) matters for settlement — keep exactly that.
 * _cloudTokens[payerLower] = envelope. In-memory for now; the Jet settles
 * against it when Safebux + OC are configured. @private
 */
var _cloudTokens = {};

/** @private Record a verified viewer token if it advances the watermark. */
function _retainCloudToken(envelope) {
    var stm = envelope && envelope.stm;
    if (!stm || !stm.payer || !envelope.sig || !envelope.sig[0]) { return; }
    var key  = String(stm.payer).toLowerCase();
    var prev = _cloudTokens[key];
    try {
        if (!prev || BigInt(stm.max || '0') > BigInt(prev.stm.max || '0')) {
            _cloudTokens[key] = envelope;
        }
    } catch (e) { /* keep previous on parse issues */ }
}

/**
 * Relay viewer-signed author-share tokens on-chain.
 *
 * These tokens commit recipientsHash = keccak([revenue.incomeContract]), so
 * NOBODY else can claim them — the Jet here is only the gas payer. A
 * dishonest Jet can withhold this call (author unpaid for that request) but
 * can never redirect the funds; the honest-path player also retains the
 * token in IndexedDB. See README "Incentives".
 *
 * Fire-and-forget; requires the Jet wallet for gas.
 * @private
 */
function _relayAuthorTokens(payments, revenue) {
    var income = revenue && revenue.incomeContract;
    if (!income || !_settlementReady() || !payments || !payments.length) { return; }
    var wallet = _getJetWallet();

    var wantHash;
    try { wantHash = _recipientsHashOf(income); } catch (e) { return; }

    var authorTokens = payments.filter(function (p) {
        var stm = p && p.stm;
        return stm && stm.recipientsHash &&
            String(stm.recipientsHash).toLowerCase() === wantHash &&
            p.sig && p.sig[0] && p.sig[0].signature;
    });
    if (!authorTokens.length) { return; }

    var chainId  = SAFEBUX_CHAIN;
    var hexId    = _chainIdToHex(chainId);
    var provider = Safecloud_Jets._evmProvider(chainId);
    var signer   = wallet.connect(provider);
    var OC_ADDR  = Q.Config.get(['Users', 'web3', 'contracts',
        'Safecloud/openclaiming', hexId], OC_ADDRESS);
    var OC_ABI   = [
        'function paymentsExecute(' +
        '(address payer,address token,bytes32 recipientsHash,uint256 max,' +
        'uint256 line,uint256 nbf,uint256 exp,address contractAddr) payment,' +
        'address[] recipients, bytes signature, address recipient,' +
        'uint256 amount, address hook) external'
    ];
    var contract = new ethers.Contract(OC_ADDR, OC_ABI, signer);

    authorTokens.reduce(function (prev, tokenEnv) {
        return prev.then(function () {
            var stm    = tokenEnv.stm;
            var sigHex = tokenEnv.sig[0].signature;
            var key;
            try { key = ethers.keccak256(ethers.toUtf8Bytes(sigHex)); }
            catch (e) { return; }
            if (_relayedAuthorTokens.get(key)) { return; }
            _relayedAuthorTokens.set(key, true);

            // Verify the viewer's signature before spending gas
            var chainIdNum = (typeof stm.chainId === 'number')
                ? stm.chainId
                : parseInt(String(stm.chainId || SAFEBUX_CHAIN)
                    .replace('eip155:', ''), 10);
            try {
                var stmForVerify = Object.assign({}, stm, { contract: OC_ADDR });
                if (!_ethersVerifyPaymentSig(stmForVerify,
                        { signature: sigHex })) {
                    return;
                }
            } catch (e) { return; }

            return contract.paymentsExecute(
                { payer: stm.payer, token: stm.token,
                  recipientsHash: stm.recipientsHash,
                  max: BigInt(stm.max || '0'),
                  line: BigInt(stm.line || '0'),
                  nbf: BigInt(stm.nbf || '0'),
                  exp: BigInt(stm.exp || '0'),
                  contractAddr: OC_ADDR },
                [income],
                ethers.getBytes(sigHex),
                income,
                // Watermark semantics: stm.max is the payer's cumulative
                // line-0 ceiling; the author's share for THIS request rides
                // on the envelope. Settle only the delta.
                BigInt(tokenEnv.amount || stm.max || '0'),
                ethers.ZeroAddress
            ).then(function (tx) {
                Q.log('Q.Safecloud.Jets: relayed author token → ' + income
                    + ' tx ' + tx.hash, 'Safecloud');
            }).catch(function (err) {
                _relayedAuthorTokens.delete(key); // allow retry on next serve
                Q.log('Q.Safecloud.Jets: author token relay failed: '
                    + (err && err.message), 'Safecloud');
            });
        });
    }, Promise.resolve()).catch(function () {});
}

/**
 * True only when on-chain settlement is possible: a signing wallet AND a
 * Safebux address AND a resolvable RPC provider. In demo / signature-only
 * mode this is false, and all settle paths skip cleanly instead of throwing.
 * @private
 */
function _settlementReady() {
    if (!_getJetWallet()) { return false; }
    if (!Q.Config.get(['Safecloud', 'safebux', 'address'], null)) { return false; }
    try { Safecloud_Jets._evmProvider(SAFEBUX_CHAIN); return true; }
    catch (e) { return false; }
}

/** Dedup registry for settled policy tokens (per process). @private */
var _settledPolicyTokens = {};

/**
 * Settle single-policy viewer tokens on-chain via paymentsExecutePolicy.
 * The rail splits atomically per the signed policy; this Jet fills the
 * dynamic-payee slot (it served, so it collects the dynamic share) and the
 * author's fraction is paid in the SAME transaction — enforced, not
 * cooperative. Fire-and-forget; never gates a request. Self-filters:
 * only envelopes carrying stm.policy are touched.
 * @private
 */
function _settlePolicyTokens(payments) {
    if (!_settlementReady() || !payments || !payments.length) { return; }
    var wallet = _getJetWallet();

    var policyTokens = payments.filter(function (p) {
        return p && p.stm && p.stm.policy &&
            p.sig && p.sig[0] && p.sig[0].signature;
    });
    if (!policyTokens.length) { return; }

    var chainId  = SAFEBUX_CHAIN;
    var hexId    = _chainIdToHex(chainId);
    var provider = Safecloud_Jets._evmProvider(chainId);
    var signer   = wallet.connect(provider);
    var OC_ADDR  = Q.Config.get(['Users', 'web3', 'contracts',
        'Safecloud/openclaiming', hexId], OC_ADDRESS);
    var OC_ABI   = [
        'function paymentsExecutePolicy(' +
        '(address payer,address token,bytes32 recipientsHash,uint256 max,' +
        'uint256 line,uint256 nbf,uint256 exp,address contractAddr) payment,' +
        'bytes sig,uint256 amount,' +
        '(address[] payees,uint256[] fractions,uint256 dynamicBps,' +
        'bytes32 dynamicConstraint,address[] targets) policy,' +
        'address dynamicPayee,bytes32[] dynamicProof) external'
    ];
    var contract = new ethers.Contract(OC_ADDR, OC_ABI, signer);
    var jetAddress = wallet.address;

    policyTokens.reduce(function (prev, tokenEnv) {
        return prev.then(function () {
            var stm    = tokenEnv.stm;
            var pol    = stm.policy;
            var sigHex = tokenEnv.sig[0].signature;
            var key;
            try { key = ethers.keccak256(ethers.toUtf8Bytes(sigHex)); }
            catch (e) { return; }
            if (_settledPolicyTokens[key]) { return; }
            _settledPolicyTokens[key] = true;

            // Verify the viewer's signature before spending gas
            try {
                var stmForVerify = Object.assign({}, stm, { contract: OC_ADDR });
                if (!_ethersVerifyPaymentSig(stmForVerify,
                        { signature: sigHex })) {
                    return;
                }
            } catch (e) { return; }

            // Merkle-constrained policies need this Jet's proof from the
            // envelope; DYNAMIC_ANY / IN_RECIPIENTS need none.
            var proofs = (stm.policyProofs || {})[jetAddress.toLowerCase()]
                      || (stm.policyProofs || {})[jetAddress] || [];

            return contract.paymentsExecutePolicy(
                { payer: stm.payer, token: stm.token,
                  recipientsHash: stm.recipientsHash,
                  max: BigInt(stm.max || '0'),
                  line: BigInt(stm.line || '0'),
                  nbf: BigInt(stm.nbf || '0'),
                  exp: BigInt(stm.exp || '0'),
                  contractAddr: OC_ADDR },
                ethers.getBytes(sigHex),
                // Watermark semantics: settle the per-request delta riding on
                // the envelope; the rail splits it by the signed fractions.
                BigInt(tokenEnv.amount || stm.max || '0'),
                { payees:            pol.payees || [],
                  fractions:         (pol.fractions || []).map(function (f) {
                                         return BigInt(f); }),
                  dynamicBps:        BigInt(pol.dynamicBps || 0),
                  dynamicConstraint: pol.dynamicConstraint
                                         || ethers.ZeroHash,
                  targets:           pol.targets || [] },
                jetAddress,   // dynamic payee — this Jet served
                proofs
            ).then(function (tx) {
                Q.log('Q.Safecloud.Jets: settled policy token, dynamic → '
                    + jetAddress + ' tx ' + tx.hash, 'Safecloud');
            }).catch(function (err) {
                delete _settledPolicyTokens[key]; // allow retry on next serve
                Q.log('Q.Safecloud.Jets: policy settle failed: '
                    + (err && err.message), 'Safecloud');
            });
        });
    }, Promise.resolve()).catch(function () {});
}

/** Fetch chunks from an ordered list of drops, with fallback. */
function _fetchFromDrops(drops, cids, payload) {
    if (!cids.length) { return Promise.resolve([]); }

    var jetEVM      = Q.Config.get(['Safecloud', 'jet', 'address'], null);
        var safebuxAddr = Q.Config.get(['Safecloud', 'safebux', 'address'], null);
    var perChunk    = Q.Config.get(['Safecloud', 'safebux', 'perChunkWei'], PER_CHUNK_WEI_DEFAULT);

    // Build and sign a payment token for the Drop.
    // The Jet is the payer — it authorises payment from its Safebux balance.
    // The Drop is the payee — its EVM address goes into recipientsHash.
    // We sign per-Drop so each token's recipientsHash names exactly one recipient.
    // If no Jet wallet is configured, tokens are unsigned (Drop accepts if requirePayment:false).

    function tryDrop(index) {
        if (index >= drops.length) {
            return Promise.resolve(new Array(cids.length).fill(null));
        }
        var drop     = drops[index];
        var dropEVM  = drop.evmAddress || ethers.ZeroAddress;

        // Build unsigned stm first, then sign with Jet wallet (per-Drop recipientsHash)
        // Reliability-adjusted offer price for this Drop
        var offerPrice = _dropOfferPrice(drop, (payload && payload._publisherPrice) || perChunk);

        // NAMED LINE PER DROP — line id = uint160(dropEVM). Lines live on the
        // PAYER (this Jet): the Jet opened it at drop registration
        // (_openDropLine), so the Drop never registers anything on-chain —
        // fresh transient browser addresses just receive claims and settle
        // whenever they like. max is a cumulative watermark per drop line
        // (OpenClaiming's spent counter is cumulative); only the latest
        // token per drop matters. Envelope `amount` carries this batch's due.
        var batchWei = offerPrice * BigInt(cids.length);
        var stm = null;
        if (jetEVM && safebuxAddr && dropEVM !== ethers.ZeroAddress) {
            var lineId = BigInt(dropEVM).toString();
            _dropWatermarks[dropEVM] =
                String(BigInt(_dropWatermarks[dropEVM] || '0') + batchWei);
            stm = {
                payer:    jetEVM,
                token:    safebuxAddr,
                max:      _dropWatermarks[dropEVM],
                line:     lineId,
                nbf:      0,
                exp:      Math.floor(Date.now() / 1000) + 30 * 86400,
                chainId:  SAFEBUX_CHAIN.indexOf('eip155:') === 0
                              ? parseInt(SAFEBUX_CHAIN.slice(7), 10)
                              : SAFEBUX_CHAIN,
                contract: Q.Config.get(['Users', 'web3', 'contracts',
                              'Safecloud/openclaiming', _chainIdToHex(SAFEBUX_CHAIN)], OC_ADDRESS)
            };
        }

        var tokenPromise = stm
            ? _signPaymentToken(stm, dropEVM).then(function (env) {
                if (env) { env.amount = String(batchWei); }
                return env;
              })
            : Promise.resolve(null);

        var sessionId = payload && payload.sessionId || null;
        var _tDrop    = Date.now();
        return tokenPromise.then(function (paymentToken) {
            return Safecloud_Jets.callDrop(drop, 'Safecloud/drop/get', {
                cids:         cids,
                options:      {},
                paymentToken: paymentToken
            });
        }).then(function (result) {
            // This socket round-trip to the Drop (a peer, possibly a
            // separate machine/process) is the step most likely to actually
            // explain a slow buffer -- confirmed-missing visibility before
            // now: a failing/slow Drop here silently fell through to the
            // next one (the .catch below), with no trace of which Drop, how
            // long it took, or why.
            _sessionDiagnosticLog('Q.Safecloud.Jets._fetchFromDrops: sessionId=' + sessionId
                + ' drop[' + index + ']=' + (drop.dropId || dropEVM) + ' took '
                + (Date.now() - _tDrop) + 'ms, got '
                + (result && result.chunks ? result.chunks.filter(Boolean).length : 0)
                + '/' + cids.length + ' chunk(s)');
            if (result && result.chunks) {
                // ── Creator royalty ───────────────────────────────────────────
                // On successful serve, route creator + protocol shares to
                // IncomeContract (fire-and-forget, non-blocking).
                var revenue = payload && payload.revenue;
                if (revenue && revenue.incomeContract && jetEVM && safebuxAddr) {
                    _payCreatorRoyalty(
                        revenue, cids.length, perChunk,
                        jetEVM, safebuxAddr
                    ).catch(function (err) {
                        Q.log('Q.Safecloud.Jets: royalty payment error: ' + err, 'Safecloud');
                    });
                }
                return result.chunks;
            }
            return tryDrop(index + 1);
        }).catch(function (err) {
            _sessionDiagnosticLog('Q.Safecloud.Jets._fetchFromDrops: sessionId=' + sessionId
                + ' drop[' + index + ']=' + (drop.dropId || dropEVM) + ' FAILED after '
                + (Date.now() - _tDrop) + 'ms: ' + (err && err.message || err));
            return tryDrop(index + 1);
        });
    }

    return tryDrop(0);
}

/**
 * Pay creator royalty and protocol treasury share.
 *
 * Called fire-and-forget after a successful Drop serve.
 *
 * Default split (consumption model — viewer pays for content):
 *   SPLIT_CREATOR_BP  (90%) → manifest.revenue.incomeContract (creator)
 *   SPLIT_PROTOCOL_BP  (2%) → PROTOCOL_TREASURY
 *   Remainder           (8%) → infra (Jet retains, minus what it paid its Drop)
 *
 * Storage model (owner pays for their own data): no creator royalty — this
 * function is not called when manifest lacks revenue metadata.
 *
 * manifest.revenue.split overrides per-channel:
 *   { creator: 9000, protocol: 200 } (basis points out of 10000)
 *
 * @param {Object} revenue        manifest.revenue { creatorAddress, incomeContract, split }
 * @param {Number} chunkCount     number of chunks served
 * @param {String} perChunkWei    Safebux wei per chunk (total, pre-split)
 * @param {String} jetEVM         Jet's EVM address (signer)
 * @param {String} safebuxAddr    Safebux ERC-20 contract address
 * @return {Promise<void>}
 * @private
 */
function _payCreatorRoyalty(revenue, chunkCount, perChunkWei, jetEVM, safebuxAddr) {
    var wallet = _getJetWallet();
    if (!wallet || typeof ethers === 'undefined') { return Promise.resolve(); }
    if (!revenue || !revenue.incomeContract) { return Promise.resolve(); }

    // Resolve split — manifest overrides defaults
    var split     = revenue.split || {};
    var creatorBP = typeof split.creator  === 'number' ? split.creator  : SPLIT_CREATOR_BP;
    var protoBP   = typeof split.protocol === 'number' ? split.protocol : SPLIT_PROTOCOL_BP;

    var totalWei    = BigInt(perChunkWei) * BigInt(chunkCount);
    var creatorWei  = totalWei * BigInt(creatorBP)  / BigInt(SPLIT_TOTAL_BP);
    var protocolWei = totalWei * BigInt(protoBP)    / BigInt(SPLIT_TOTAL_BP);

    if (creatorWei <= BigInt(0) && protocolWei <= BigInt(0)) { return Promise.resolve(); }

    // Determine chain + provider
    var chainId = Q.Config.get(['Safecloud', 'safebux', 'chainId'], SAFEBUX_CHAIN);
    var provider = Safecloud_Jets._evmProvider(chainId);
    if (!provider) { return Promise.resolve(); }

    var signer = wallet.connect(provider);

    // IncomeContract: distribute(address token, address[] recipients, uint256[] amounts)
    // or fallback to direct ERC-20 transfer if no incomeContract ABI
    var INCOME_ABI = [
        'function distribute(address token, address[] calldata recipients, uint256[] calldata amounts)'
    ];
    var ERC20_TRANSFER_ABI = [
        'function transfer(address to, uint256 amount) returns (bool)'
    ];

    var incomeAddr = revenue.incomeContract;
    var treasury   = PROTOCOL_TREASURY;

    // Build recipients list — skip zero addresses and zero amounts
    var recipients = [], amounts = [];
    if (creatorWei > BigInt(0) && revenue.creatorAddress
            && revenue.creatorAddress !== ethers.ZeroAddress) {
        recipients.push(incomeAddr); // route via IncomeContract for batching
        amounts.push(creatorWei);
    }
    if (protocolWei > BigInt(0) && treasury !== ethers.ZeroAddress) {
        recipients.push(treasury);
        amounts.push(protocolWei);
    }
    if (!recipients.length) { return Promise.resolve(); }

    // Try IncomeContract.distribute first (batches internally for creator)
    // Fall back to direct ERC-20 transfer per recipient
    var incomeContract = new ethers.Contract(incomeAddr, INCOME_ABI, signer);
    var sbux = new ethers.Contract(safebuxAddr, ERC20_TRANSFER_ABI, signer);

    return incomeContract.distribute(
        safebuxAddr,
        [revenue.creatorAddress],
        [creatorWei]
    ).then(function () {
        // Protocol treasury gets direct transfer
        if (protocolWei > BigInt(0) && treasury !== ethers.ZeroAddress) {
            return sbux.transfer(treasury, protocolWei);
        }
    }).catch(function () {
        // IncomeContract not available or reverted — fall back to direct transfers
        var transfers = [];
        if (creatorWei > BigInt(0) && revenue.creatorAddress) {
            transfers.push(sbux.transfer(revenue.creatorAddress, creatorWei));
        }
        if (protocolWei > BigInt(0) && treasury !== ethers.ZeroAddress) {
            transfers.push(sbux.transfer(treasury, protocolWei));
        }
        return Promise.all(transfers);
    });
}

// ─────────────────────────────────────────────────────────────────────────────
// SafecloudApp socket handlers (private — called from listen())
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Handle Safecloud/app/execute: execute a named handler from a SafecloudApp.
 *
 * Payload: { appCid, handler, claim?, params?, body? }
 * Response: SafecloudEnvelope
 *
 * @private
 */
function _handleAppExecute(client, userId, payload, ack) {
    if (!ack) { return; }
    if (!payload || !payload.appCid || !payload.handler) {
        return ack({ error: { code: 'BadRequest', message: 'appCid and handler required' } });
    }

    var appCid  = String(payload.appCid);
    var handler = String(payload.handler);
    var claim   = payload.claim || null;
    var params  = payload.params || {};
    var body    = payload.body ? Buffer.from(payload.body, 'base64') : Buffer.alloc(0);

    WasmRunner.executeByName(appCid, handler, {
        claim:  claim,
        params: params,
        body:   body
    }).then(function (result) {
        ack(null, result.envelope);
        Safecloud_Jets.emit('appExecute', {
            appCid: appCid, handler: handler,
            receiptCid: result.receiptCid,
            fuelConsumed: result.receipt.fuelConsumed
        });
    }).catch(function (err) {
        Q.log('Q.Safecloud.Jets._handleAppExecute: ' + err, 'Safecloud');
        ack({ error: { code: 'ExecutionError', message: String(err.message || err) } });
    });
}

/**
 * Handle Safecloud/app/route: execute a handler by HTTP method + path.
 *
 * Payload: { appCid, method, path, claim?, params?, body? }
 * Response: SafecloudEnvelope
 *
 * @private
 */
function _handleAppRoute(client, userId, payload, ack) {
    if (!ack) { return; }
    if (!payload || !payload.appCid || !payload.method || !payload.path) {
        return ack({ error: { code: 'BadRequest', message: 'appCid, method, and path required' } });
    }

    var appCid = String(payload.appCid);
    var method = String(payload.method).toUpperCase();
    var path   = String(payload.path);
    var claim  = payload.claim || null;
    var params = payload.params || {};
    var body   = payload.body ? Buffer.from(payload.body, 'base64') : Buffer.alloc(0);

    WasmRunner.executeByRoute(appCid, method, path, {
        claim:  claim,
        params: params,
        body:   body
    }).then(function (result) {
        ack(null, result.envelope);
        Safecloud_Jets.emit('appRoute', {
            appCid: appCid, method: method, path: path,
            receiptCid: result.receiptCid,
            fuelConsumed: result.receipt.fuelConsumed
        });
    }).catch(function (err) {
        Q.log('Q.Safecloud.Jets._handleAppRoute: ' + err, 'Safecloud');
        ack({ error: { code: 'ExecutionError', message: String(err.message || err) } });
    });
}

/**
 * Handle Safecloud/app/register: cache an app manifest on this Jet.
 *
 * Payload: { appCid }
 * This triggers pre-fetching the manifest and compiling its handlers,
 * so the first real request doesn't pay cold-start latency.
 *
 * @private
 */
function _handleAppRegister(client, userId, payload, ack) {
    if (!ack) { return; }
    if (!payload || !payload.appCid) {
        return ack({ error: { code: 'BadRequest', message: 'appCid required' } });
    }

    var appCid = String(payload.appCid);

    WasmRunner.loadManifest(appCid).then(function (manifest) {
        // Pre-compile all handler WASM modules
        var handlerCids = [];
        var seen = {};
        Object.keys(manifest.handlers).forEach(function (route) {
            var cid = manifest.handlers[route];
            if (!seen[cid]) {
                handlerCids.push(cid);
                seen[cid] = true;
            }
        });

        Q.log('Q.Safecloud.Jets: registered app ' + appCid
            + ' with ' + handlerCids.length + ' handler(s)', 'Safecloud');

        ack(null, {
            registered: true,
            appCid: appCid,
            handlers: handlerCids.length,
            name: manifest.name || null
        });

        Safecloud_Jets.emit('appRegister', { appCid: appCid, manifest: manifest });
    }).catch(function (err) {
        Q.log('Q.Safecloud.Jets._handleAppRegister: ' + err, 'Safecloud');
        ack({ error: { code: 'RegistrationError', message: String(err.message || err) } });
    });
}

/**
 * Handle Safecloud/app/chain: query the receipt chain for an app.
 *
 * Payload: { appCid, limit?, receiptCid? }
 * Response: { head, receipts }
 *
 * @private
 */
function _handleAppChain(client, payload, ack) {
    if (!ack) { return; }
    if (!payload || !payload.appCid) {
        return ack({ error: { code: 'BadRequest', message: 'appCid required' } });
    }

    var appCid = String(payload.appCid);
    var limit  = Math.min(Math.max(parseInt(payload.limit, 10) || 100, 1), 1000);

    if (payload.receiptCid) {
        // Fetch a specific receipt
        var receipt = WasmRunner.getReceipt(appCid, String(payload.receiptCid));
        if (!receipt) {
            return ack({ error: { code: 'NotFound', message: 'Receipt not found' } });
        }
        return ack(null, { receipts: [receipt] });
    }

    var receipts = WasmRunner.walkChain(appCid, limit);
    ack(null, {
        head: WasmRunner.getChainHead(appCid),
        count: receipts.length,
        receipts: receipts
    });
}

// ─────────────────────────────────────────────────────────────────────────────
// SafecloudApp HTTP handler (dynamic sites)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Handle HTTP requests for SafecloudApp dynamic sites.
 *
 * Route: /Safecloud/app/:appCid/*
 *
 * The Jet routes the request to the appropriate WASM handler based on
 * the app manifest's route table. The response is an HTML page, JSON,
 * or whatever the handler produces.
 *
 * @private
 */
function _handleHttpAppRoute(req, res) {
    var appCid  = req.params.appCid;
    var method  = req.method;
    // Extract the path after /Safecloud/app/:appCid
    var reqPath = '/' + (req.params[0] || '');

    // Extract OCP claim from Authorization header if present
    var claim = null;
    var authHeader = req.headers['authorization'];
    if (authHeader && authHeader.indexOf('Bearer ') === 0) {
        try {
            claim = JSON.parse(Buffer.from(authHeader.slice(7), 'base64').toString('utf8'));
        } catch (e) {
            // Invalid claim — proceed without auth
        }
    }

    // Build params from query string
    var params = {};
    Object.keys(req.query || {}).forEach(function (k) {
        params[k] = String(req.query[k]);
    });

    // Collect body for POST/PUT
    var bodyChunks = [];
    req.on('data', function (chunk) { bodyChunks.push(chunk); });
    req.on('end', function () {
        var body = bodyChunks.length ? Buffer.concat(bodyChunks) : Buffer.alloc(0);

        WasmRunner.executeByRoute(appCid, method, reqPath, {
            claim:  claim,
            params: params,
            body:   body
        }).then(function (result) {
            var envelope = result.envelope;

            // Set response headers from envelope
            if (envelope.headers) {
                Object.keys(envelope.headers).forEach(function (k) {
                    res.setHeader(k, envelope.headers[k]);
                });
            }

            // Set the proof header so clients can verify
            res.setHeader('X-Safecloud-Proof', Buffer.from(
                JSON.stringify(envelope.proof)).toString('base64'));

            // Content-type from the envelope type
            var contentType = envelope.type || 'application/octet-stream';
            if (contentType === 'text/html' || contentType === 'application/json') {
                res.setHeader('Content-Type', contentType + '; charset=utf-8');
            } else {
                res.setHeader('Content-Type', contentType);
            }

            // Send payload
            var payload = envelope.payload;
            if (typeof payload === 'string') {
                res.status(200).send(payload);
            } else if (Buffer.isBuffer(payload)) {
                res.status(200).send(payload);
            } else {
                res.status(200).json(payload);
            }

            Safecloud_Jets.emit('appRoute', {
                appCid: appCid, method: method, path: reqPath,
                receiptCid: result.receiptCid,
                fuelConsumed: result.receipt.fuelConsumed,
                http: true
            });
        }).catch(function (err) {
            Q.log('Q.Safecloud.Jets._handleHttpAppRoute: ' + err, 'Safecloud');
            var status = 500;
            if (err.message && err.message.indexOf('No handler') === 0) {
                status = 404;
            }
            res.status(status).json({
                error: { code: 'ExecutionError', message: String(err.message || err) }
            });
        });
    });
}

// ─────────────────────────────────────────────────────────────────────────────
// Public WasmRunner access
// ─────────────────────────────────────────────────────────────────────────────

/**
 * The WASM execution engine.
 * Exposed so external code can call Safecloud_Jets.WasmRunner directly.
 *
 * @property WasmRunner
 * @type {Object}
 */
Safecloud_Jets.WasmRunner = WasmRunner;

// ─────────────────────────────────────────────────────────────────────────────
// Q.Safecloud.Jets events (mirrors Users pattern)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Emitted when a new Drop connects and registers for the first time.
 * @event dropRegister
 * @param {Object} drop
 */

/**
 * Emitted when a known Drop reconnects (dropId seen before).
 * @event dropReconnect
 * @param {Object} drop
 */

/**
 * Emitted when a Drop sends a Safecloud/drop/announce message.
 * @event dropAnnounce
 * @param {Object} drop
 */

/**
 * Emitted when a Drop's socket disconnects (within grace period).
 * @event dropOffline
 * @param {Object} drop
 */

/**
 * Emitted when a Drop's grace period expires and it is evicted.
 * @event dropDisconnect
 * @param {Object} drop
 */

/**
 * Emitted after Prolly diff reconciliation when roots differ.
 * @event dropSync
 * @param {Object} drop
 * @param {Array}  changes  [{cid, added}]
 */

/**
 * Emitted when the Jet has no prior Prolly state for a Drop.
 * @event dropColdSync
 * @param {Object}      drop
 * @param {String|null} prollyRoot
 */

/**
 * Emitted when a Drop's Bloom filter is attached or updated.
 * @event dropBloom
 * @param {Object} drop
 * @param {Object} bloomFilter  deserialized filter
 */

/**
 * Emitted when the challenge failure threshold is reached for a Drop.
 * @event dropChallengeFail
 * @param {Object} drop
 * @param {String} cid
 */

/**
 * Emitted when PHP confirms a Drop has been slashed.
 * @event dropSlash
 * @param {Object} drop
 * @param {Object} payload  { reason }
 */

/**
 * Emitted after a SafecloudApp handler is executed by name.
 * @event appExecute
 * @param {Object} info  { appCid, handler, receiptCid, fuelConsumed }
 */

/**
 * Emitted after a SafecloudApp handler is executed by route.
 * @event appRoute
 * @param {Object} info  { appCid, method, path, receiptCid, fuelConsumed, http? }
 */

/**
 * Emitted after a SafecloudApp manifest is registered/cached.
 * @event appRegister
 * @param {Object} info  { appCid, manifest }
 */
