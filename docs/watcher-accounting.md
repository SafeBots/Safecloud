# Watcher participation and accounting

Run `npm run test:watchers` or `npm run test:watchers:native` for four voting Jets and an independent reader. The workload pins an Activity roster, counts one round with all four available, stops one process, certifies a second round with three and checks recovery. Tampered votes, duplicate slots, untrusted tips and broken receipt chains are rejected. Only hiding commitments are disclosed to voters.

```sh
node bin/watcher-report.js trusted-pins.json evidence.json
```

The first JSON file is trusted input `{anchor, genesis, expected, pins}`. Use the verified initial roster and an independently obtained `expected` tip with exactly `{activity,slot,previous}`. Optional `pins` are public Pilot keys. The other input contains `{certificates, windows}`. Retrieve the ordered certificates at `GET /intercloud/finality/<activity>/certificates/<slot>` for slots starting at one. The optional retained windows have `{peer, observer, entries}`. The [integration test](../tests/roadmap/participation-live.cjs) constructs both files.

* The verifier checks each certificate under its active roster before counting assignment opportunities, prepare/confirm votes, recovery publication or seal signatures. An omitted vote may reflect coordinator selection or lost connectivity. It supplies no proof of wrongdoing. The supplied tip defines the end of the report.
* Observation counts cover unique verified entries in bounded receipt windows. They establish historical participation. They cannot prove present uptime, bandwidth, capacity or unique human users. Byte counts cover serialized JSON and exclude transport overhead, failed sends and retries.
* Missing economic values are `null`. They are neither zero balances nor claims of compensation. The `payments` helper in [Participation.js](../classes/Safecloud/Intercloud/Participation.js) separately verifies actual [OpenClaiming](compute-payments.md) transfers. Map independently approved policy digests to `watcherFees`, `computeFees` or `infrastructurePayments`. The report groups amounts in atomic units by category, chain, token and recipient, and rejects duplicate settlement legs. Categories are the accountant's local classification. The chain establishes the transfer.
* A service fee, a reimbursement for infrastructure and staked collateral are distinct. There is no automatic entitlement, slashing, forfeiture or stake valuation in this profile. A separate adjudication and settlement mechanism would be necessary for penalties.

The compute example verifies real local-chain fees separately and rejects duplicate legs. No watcher reward is created by a counter.
