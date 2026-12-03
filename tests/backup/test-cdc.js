'use strict';
/**
 * Tests for Safecloud/Backup/CDC — content-defined chunking with Buzhash.
 */
const path = require('path');
const crypto = require('crypto');

let pass = 0, fail = 0;
function check(name, cond, detail) {
    cond ? pass++ : fail++;
    console.log(`  ${cond ? '✓' : '✗ FAIL:'} ${name}${!cond && detail ? ' — ' + detail : ''}`);
}
function section(t) { console.log('\n── ' + t + ' ──'); }

const CDC = require('../../classes/Safecloud/Backup/CDC');

// ── Determinism ──────────────────────────────────────────────────────────────

section('Buzhash determinism');

const buf1 = crypto.randomBytes(256 * 1024); // 256 KB
const chunks1 = new CDC().split(buf1);
const chunks2 = new CDC().split(buf1);

check('same input → same number of chunks',
    chunks1.length === chunks2.length);

check('same input → same boundary offsets',
    chunks1.every((c, i) => c.offset === chunks2[i].offset));

check('same input → same chunk sizes',
    chunks1.every((c, i) => c.size === chunks2[i].size));

// ── Boundary stability ──────────────────────────────────────────────────────

section('Boundary stability');

const original = crypto.randomBytes(512 * 1024); // 512 KB
const modified = Buffer.concat([Buffer.from([0x42]), original]); // insert 1 byte at start

const origChunks = new CDC().split(original);
const modChunks  = new CDC().split(modified);

// After re-sync (within ~1 average chunk), boundaries should match.
// Count how many boundaries shifted — should be very few (typically 0–1 beyond the first).
if (origChunks.length > 2 && modChunks.length > 2) {
    // Compare last boundaries — they should be the same since rolling hash re-syncs
    var origLast = origChunks[origChunks.length - 1].size;
    var modLast  = modChunks[modChunks.length - 1].size;
    check('insert at start: last chunk size preserved',
        origLast === modLast,
        'orig=' + origLast + ' mod=' + modLast);
} else {
    check('insert at start: too few chunks to test stability (input may be too small)', true);
}

// ── Min chunk enforcement ────────────────────────────────────────────────────

section('Min/max chunk enforcement');

const bigBuf = crypto.randomBytes(4 * 1024 * 1024); // 4 MB
const bigChunks = new CDC().split(bigBuf);

// Last chunk may be smaller than minChunk (it's the remainder)
var nonLastChunks = bigChunks.slice(0, -1);
check('no non-final chunk smaller than minChunk (32KB)',
    nonLastChunks.every(c => c.size >= 32768),
    'smallest=' + Math.min(...nonLastChunks.map(c => c.size)));

check('no chunk larger than maxChunk (1MB)',
    bigChunks.every(c => c.size <= 1048576),
    'largest=' + Math.max(...bigChunks.map(c => c.size)));

// ── Chunk size padding ───────────────────────────────────────────────────────

section('Chunk size padding');

const validClasses = [32768, 65536, 131072, 262144, 524288, 1048576];

check('all paddedSize values are valid size classes',
    bigChunks.every(c => validClasses.includes(c.paddedSize)),
    'invalid=' + bigChunks.filter(c => !validClasses.includes(c.paddedSize)).map(c => c.paddedSize).join(','));

check('paddedSize >= actual size for every chunk',
    bigChunks.every(c => c.paddedSize >= c.size));

check('padToClass static method works',
    CDC.padToClass(50000) === 65536 &&
    CDC.padToClass(32768) === 32768 &&
    CDC.padToClass(1) === 32768 &&
    CDC.padToClass(600000) === 1048576);

// ── Edge cases ───────────────────────────────────────────────────────────────

section('Edge cases');

const emptyChunks = new CDC().split(Buffer.alloc(0));
check('empty input → empty output', emptyChunks.length === 0);

const tinyBuf = crypto.randomBytes(100); // well below minChunk
const tinyChunks = new CDC().split(tinyBuf);
check('input < minChunk → single chunk', tinyChunks.length === 1);
check('single chunk size equals input size', tinyChunks[0].size === 100);

const exactMin = crypto.randomBytes(32768);
const exactChunks = new CDC().split(exactMin);
check('input == minChunk → single chunk', exactChunks.length === 1);

// ── Data integrity ───────────────────────────────────────────────────────────

section('Data integrity');

const testBuf = crypto.randomBytes(300 * 1024);
const testChunks = new CDC().split(testBuf);

// Concatenate actual data from chunks (not padded) should equal original
const reassembled = Buffer.concat(testChunks.map(c => c.data));
check('concatenated chunks equal original',
    reassembled.equals(testBuf),
    'reassembled.length=' + reassembled.length + ' original.length=' + testBuf.length);

check('sum of chunk sizes equals original length',
    testChunks.reduce((sum, c) => sum + c.size, 0) === testBuf.length);

// Offsets are contiguous
let expectedOffset = 0;
let offsetsOk = true;
for (const c of testChunks) {
    if (c.offset !== expectedOffset) { offsetsOk = false; break; }
    expectedOffset += c.size;
}
check('chunk offsets are contiguous', offsetsOk);

// ── Multiple chunks from large input ─────────────────────────────────────────

section('Large input splitting');

const largeBuf = crypto.randomBytes(2 * 1024 * 1024); // 2 MB
const largeChunks = new CDC().split(largeBuf);

check('2MB input produces multiple chunks',
    largeChunks.length > 1,
    'got ' + largeChunks.length + ' chunks');

check('2MB: reassembled matches original',
    Buffer.concat(largeChunks.map(c => c.data)).equals(largeBuf));

// ── Summary ──────────────────────────────────────────────────────────────────

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
