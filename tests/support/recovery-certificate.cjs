'use strict';
const assert = require('node:assert/strict');

// A witness can receive the decision through gossip, sign it and commit the
// slot before the coordinator reaches it. A subsequent POST then returns 409.
// In either delivery order, require the full proof at every witness.
module.exports = async function recoveryCertificate(
    {nodes, base, verifier, get, post, wait}, kind, input, {delayLast = false} = {}
) {
    assert.ok(kind === 'seal' || kind === 'publish');
    const proposal = kind === 'seal' ? input : input.proposal;
    assert.equal(proposal.slot, verifier.status().slot + 1);
    assert.ok(nodes.length >= verifier.status().recoveryQuorum);
    const read = node => get(node, base + '/certificates/' + proposal.slot);
    const submit = node => post(node, base + '/' + kind, input, node.token);
    const waitForProof = node => wait(() => read(node), kind === 'publish' ? 60000 : 45000);

    for (const node of nodes) {
        const delayed = delayLast && node === nodes.at(-1);
        // Exercise the race deterministically without slowing down a clock
        // or changing a worker. The last witness learns the slot by gossip.
        if (delayed) await waitForProof(node);
        const delivery = await wait(async () => {
            try {
                await submit(node);
                return 'accepted';
            } catch (error) {
                if (error.status !== 409) throw error;
                // Busy witnesses also return 409. Retry if no proof exists.
                await read(node);
                return 'late';
            }
        });
        if (delayed) assert.equal(delivery, 'late');
    }

    const proofs = await Promise.all(nodes.map(waitForProof));
    let head;
    for (const [index, proof] of proofs.entries()) {
        // Outside the retry loop, so an invalid or different certificate
        // fails the test immediately. Check against the same predecessor.
        assert.deepEqual(proof.proposal, proposal);
        const verified = await verifier.checkCertificate(proof);
        assert.equal(verified.slot, proposal.slot);
        if (index) assert.equal(verified.previous, head);
        else head = verified.previous;
        const peer = await wait(() => get(nodes[index], base));
        assert.equal(peer.slot, verified.slot);
        assert.equal(peer.previous, verified.previous);
    }
    console.log('PASS verified', proofs.length, kind, 'certificates for slot', proposal.slot,
        delayLast ? 'including a late submission after gossip' : '');
    return proofs[0];
};
