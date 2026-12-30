# Data distribution and streaming

How Safecloud allocates data to Jets and Drops, selects sources for retrieval, and streams from multiple sources in parallel.

## Write path: allocating chunks to Drops

When a client uploads data, the Jet receives encrypted chunks and distributes them to Drops.

### Replication factor

Each chunk is stored on `replicationFactor` Drops (default 2). The config key is `Safecloud.put.replicationFactor`. A replication factor of 2 means every chunk exists on two Drops — if one goes offline, the other can serve it.

### Drop selection for writes (selectForPut)

The Router selects Drops for writes using weighted random selection:

1. **Filter**: exclude offline Drops, paused Drops, and Drops flagged as corrupt.
2. **Bloom filter**: skip Drops that already have the CID (each Drop maintains a Bloom filter of its stored CIDs; the Jet checks it before routing).
3. **Weight**: each Drop's weight is `stake × reliability × sqrt(available_storage)`. The square root ensures bigger Drops are preferred but do not monopolize routing — a Drop claiming 10,000× more storage gets 100× the weight, not 10,000×.
4. **Priority boost**: Drops with an active priority contract get a multiplier of `2 + log2(1 + bidAmount)`.
5. **Select**: weighted random selection without replacement, up to `replicationFactor` Drops.

### Price filtering

The Jet computes an offer price for each Drop: `publisherPrice × (0.5 + 0.5 × reliabilityScore)`. Drops whose `minPerChunkWei` exceeds the offer price are excluded. High-reliability Drops earn the full publisher price; low-reliability Drops earn less.

### Reservation writes

When a client has a storage reservation (paid priority), the Jet routes chunks to the reserved Drops first, then fills remaining replicas from the general pool.

## Read path: selecting a source

When a client requests a chunk, the Jet selects a Drop to serve it.

### CID coverage index

The Router maintains `_cidCoverage`: a map from CID to the set of Drop IDs that hold it. This index is populated when Drops register their content (via Prolly tree sync) and updated when Drops announce new chunks or go offline.

### Drop selection for reads (selectForGet)

1. **Coverage lookup**: find all Drops holding the requested CID.
2. **Filter**: exclude offline, paused, and corrupt Drops.
3. **Client preference**: if the client sent a `preferDrops` list (from the AdaptiveStreamer's rankings), return the first preferred Drop that passes the filter. This is how the client steers subsequent requests to whichever Drop proved fastest during probing.
4. **Fallback**: weighted random selection from the remaining candidates.

### Relay fallback

If no local Drop has the CID, the Jet tries peer Jets. The Router maintains `_peerRoutes`: a map from CID to peer Jets that reported coverage via Prolly tree sync over Hyperswarm. The Jet sends a relay GET to the peer, which serves from its own Drops.

### Request coalescing

The Router deduplicates in-flight requests. If two clients request the same CID simultaneously, only one request goes to the Drop; both clients receive the same response. The `_inflight` map tracks this.

## Streaming: multi-Drop parallel fetch

The AdaptiveStreamer fetches chunks from multiple Drops simultaneously, like BitTorrent. Each Drop contributes bandwidth proportional to its throughput. Slow Drops are demoted; fast Drops get more work.

### Probe phase

On first access, the streamer sends the first chunk request to up to 8 Drops in parallel (`maxParallelDrops`). Each probe measures:
- Latency (time to first byte)
- Throughput (bytes per second)

The first valid chunk to arrive wins the race and is returned immediately. The remaining probe results populate the Drop rankings.

### Tier classification

After probing, Drops are classified into three tiers based on throughput relative to the best Drop:

| Tier | Threshold | Behavior |
|---|---|---|
| Fast | ≥ 50% of best throughput | Preferred for chunk assignment |
| Marginal | ≥ 10% of best | Used when Fast Drops are busy |
| Slow | < 10% of best, or < 50 KB/s | Never assigned new chunks |

Thresholds are configurable via `Safecloud.adaptive.fastThreshold` and `Safecloud.adaptive.marginalThreshold`.

### Chunk assignment

The streamer assigns each chunk to the best available Drop:

1. Walk the ranked list (best throughput first).
2. Skip Drops at their concurrency limit (`maxConcurrentPerDrop`, default 3).
3. Skip Slow-tier Drops.
4. Skip Drops that are payment-throttled (too many unpaid chunks outstanding).
5. Assign the chunk to the first Drop that passes all checks.

### Continuous re-ranking

After every chunk delivery, the streamer updates the Drop's exponential moving average throughput:

```
emaBps = (1 - alpha) × emaBps + alpha × (bytes / elapsed)
```

Default `alpha` is 0.3 (responsive to recent performance). On failure, the EMA decays sharply (multiply by 0.5). The tier classification re-runs after every update.

### Payment ramping

Drops are not paid in advance. The streamer tracks unpaid chunks per Drop and throttles requests when the count exceeds a trust-based threshold:

| Chunks delivered | Max unpaid |
|---|---|
| < 2 (probe) | 1 |
| 2–9 (ramp-up) | 3 |
| 10–99 (steady) | 8 |
| 100+ (trusted) | 16 |

When the threshold is reached, the client signs an OCP payment settlement for the delivered chunks before requesting more. The watermark advances monotonically — a Drop can never be paid twice for the same chunk.

### Interleaved multi-Drop streaming (parallel pipeline)

The streamer maintains a sliding window of in-flight chunk requests across multiple Drops simultaneously. This is the BitTorrent-like behavior: different chunks are requested from different Drops at the same time, and results are reassembled in order.

The pipeline works as follows:

1. **Window size**: `pipelineDepth` chunks in flight at once (default 6, configurable via `Safecloud.adaptive.pipelineDepth`). The window advances as chunks complete.

2. **Assignment**: each slot in the window is assigned to a Drop by `assignDrop()`. Different slots may be assigned to different Drops. A fast Drop may have 3 slots; a marginal Drop may have 1.

3. **Ordering**: the pipeline tracks chunk indices. Chunks may arrive out of order (a fast Drop delivers chunk 5 before a slow Drop delivers chunk 3). The pipeline buffers out-of-order chunks and delivers them to the consumer in sequence.

4. **Reassembly buffer**: completed chunks are held in a buffer keyed by chunk index. The consumer reads from the buffer in order: index 0, 1, 2, ... When the next sequential chunk is available, it is delivered immediately. When it is not, the consumer waits.

5. **Stall detection**: if the next sequential chunk has been in flight for longer than `stallTimeoutMs` (default 10 seconds), the streamer cancels the request and re-assigns the chunk to a different Drop. The original Drop's EMA is penalized.

6. **Backpressure**: if the reassembly buffer grows beyond `maxBufferedChunks` (default 16), the pipeline pauses new assignments until the consumer catches up. This prevents unbounded memory use when the consumer is slower than the network.

### When parallel fetch helps

Parallel fetching provides the most benefit when:
- The content is large (video, datasets, model weights) — enough chunks to fill the pipeline.
- Multiple Drops hold the content (replication factor ≥ 2, or the content is popular).
- Drops have different bandwidth — striping across a 10 Mbps and a 50 Mbps Drop yields 60 Mbps aggregate, which neither could provide alone.

For small files (a few chunks), the probe overhead exceeds the benefit. The streamer falls back to single-Drop mode when the total chunk count is below `pipelineDepth`.

## Reliability tracking

The Router tracks per-Drop reliability using an exponential moving average:

```
score = (1 - w) × score + w × (success ? 1 : 0)
```

Success weight is lower than failure weight (asymmetric EMA), so a single failure penalizes more than a single success rewards. The reliability score feeds into both the write-path weighting and the read-path preference.

## Peer Jet discovery

Jets find each other via Hyperswarm (DHT-based peer discovery). On connection, Jets exchange:

1. **EIP-712 session delegation** — binds the Jet's EVM wallet to its Noise static key, preventing replay attacks across connections.
2. **Prolly tree root** — the second-level Prolly tree is a union of all the Jet's Drops' CID sets. Jets exchange roots and sync diffs, so each Jet knows which CIDs are available on peer Jets.

The Prolly tree sync means a GET request that cannot be served locally can be relayed to the peer Jet that has the data, without flooding the network.

## Configuration reference

| Key | Default | Description |
|---|---|---|
| `Safecloud.put.replicationFactor` | 2 | Copies per chunk on write |
| `Safecloud.router.maxClaimedGB` | 65536 | Cap on a Drop's self-reported storage |
| `Safecloud.adaptive.probeTimeoutMs` | 8000 | Timeout for initial probe |
| `Safecloud.adaptive.fastThreshold` | 0.5 | Fraction of best throughput for Fast tier |
| `Safecloud.adaptive.marginalThreshold` | 0.1 | Fraction for Marginal tier |
| `Safecloud.adaptive.emaAlpha` | 0.3 | EMA smoothing factor |
| `Safecloud.adaptive.maxConcurrentPerDrop` | 3 | Max in-flight requests per Drop |
| `Safecloud.adaptive.maxParallelDrops` | 8 | Max Drops probed simultaneously |
| `Safecloud.adaptive.minAcceptableBps` | 51200 | Min throughput before Slow classification (50 KB/s) |
| `Safecloud.adaptive.pipelineDepth` | 6 | Sliding window size for parallel fetch |
| `Safecloud.adaptive.stallTimeoutMs` | 10000 | Re-assign a chunk after this delay |
| `Safecloud.adaptive.maxBufferedChunks` | 16 | Backpressure threshold |
