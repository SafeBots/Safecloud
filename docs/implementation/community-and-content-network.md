# Implementation plan: Community tier, content manifests and network discovery

This document covers the work needed to implement the Community sharing tier, pseudonymous authorship with signed manifests, network-wide content discovery, and the stats heartbeat that powers trending and leaderboards.

## Background

Safecloud has five sharing tiers. The first three (Backup, Sync, Collaborate) and the fifth (Publish via Author panel) are implemented. The fourth tier (Community) and the content-network features that connect Community and Publish to the broader Jet network are new.

| Tier | Encryption | Key distribution | Payment | Status |
|------|-----------|-----------------|---------|--------|
| Backup | AES-256-GCM, your key | Local keychain | You → Drops | Implemented |
| Sync | Same key, multiple devices | Pairing | You → Drops | Implemented |
| Collaborate | Epoch key (HashChain) | Bootstrap package per invite | Owner/fund/split | Implemented (GroupChat.js) |
| Community | Rotating community key | Membership token → key server | Safebux recurring | **This plan** |
| Publish | None or per-item license | Public manifest | Per-item or free | Implemented (Author panel) |

## Phase 1: Content manifests and author signing

**Goal:** Every piece of published or community content has a signed JSON manifest that is gossiped across Jets.

### 1.1 Manifest schema

Create `classes/Safecloud/ContentManifest.js`:

```js
{
  type: 'safecloud:manifest',
  title: String,
  category: String,          // model | dataset | video | audio | image | document | sticker-set | application | tile
  tags: [String],            // freeform, searchable
  author: String,            // 'ed25519:<hex>' — pseudonymous signing key
  version: Number,           // monotonic per-manifest
  files: [{
    path: String,
    cid: String,
    size: Number,
    mime: String              // optional
  }],
  license: String,           // SPDX identifier or 'proprietary'
  community: String | null,  // community ID if gated, null if public
  price: Number,             // Safebux per item (0 = free)
  memberDiscount: Number,    // 0.0 to 1.0 (community members only)
  published: Number          // Unix ms
}
```

The manifest is signed as an OCP `safecloud:content-manifest` claim using the author's Ed25519 key.

### 1.2 Author key management

The author's Ed25519 keypair is generated once and stored in the user's encrypted keychain (same as the backup key). It is pseudonymous — no binding to email, phone, or real name. The author can publish a display name and avatar CID in a separate `safecloud:author-profile` manifest, but these are optional.

The Author panel (`web/console/author-panel.html`) already handles publishing. Add manifest signing to the publish flow: when the author clicks "Publish to Safecloud," the client signs the manifest and sends it to the Jet.

### 1.3 Manifest gossip

Jets gossip signed manifests over Hyperswarm topic `safecloud:manifests:v1`. Each Jet stores received manifests in a local LRU cache (configurable, default 10,000 entries). Clients query their Jet's cache via `/api/manifests` with filters for category, tags, author, and recency.

Manifests are small (under 2 KB each), so gossip bandwidth is negligible compared to actual content transfer.

**Files to create or modify:**
- `classes/Safecloud/ContentManifest.js` — manifest schema, signing, verification
- `classes/Safecloud/Jets.js` — add manifest gossip handler on the Hyperswarm topic
- `classes/Safecloud/Router.js` — add manifest cache and query API

## Phase 2: Community membership

**Goal:** Authors can create gated content libraries with Safebux membership.

### 2.1 Community creation

The author creates a community by publishing a `safecloud:community` manifest:

```js
{
  type: 'safecloud:community',
  id: String,                // random UUID
  title: String,
  description: String,
  author: String,            // ed25519 pubkey
  price: Number,             // Safebux per billing period
  billingPeriod: String,     // 'monthly' | 'quarterly' | 'yearly'
  memberDiscount: Number,    // 0.0 to 1.0 — discount on individual items
  created: Number
}
```

### 2.2 Membership OCP claims

A member joins by signing an OCP `safecloud:community-membership` claim:

```js
{
  type: 'safecloud:community-membership',
  communityId: String,
  memberKey: String,         // member's ephemeral community pubkey
  periodStart: Number,       // Unix ms
  periodEnd: Number,         // Unix ms
  amount: Number,            // Safebux paid
  signature: String          // OCP signature
}
```

The author's client (or a lightweight membership server running on their Jet) validates the payment claim and returns the current community decryption key.

### 2.3 Community key rotation

Community content is encrypted with a symmetric key that rotates on the billing cycle. The author generates a new key each period and distributes it to active members (those with a valid, unexpired membership claim).

Key distribution: when a member's client connects and presents a valid membership token, the author's Jet returns the current community key encrypted to the member's ephemeral pubkey. This reuses the HashChain bootstrap pattern from GroupChat.

Rotation schedule: tied to `billingPeriod`. Monthly communities rotate keys on the 1st. Lapsed members don't receive the new key.

**Video exception:** Video content uses PayPerMinute streaming. Chunks are decrypted in page memory and discarded after playback. A lapsed member cannot stream because the per-minute OCP claims are rejected. No key rotation needed for video access control — the payment gate is sufficient.

### 2.4 Auto-renewal

The member's client auto-signs renewal claims before each period ends. The user can disable auto-renewal in their Safecloud console settings. A renewal failure (insufficient Safebux balance) triggers a system notification.

**Files to create or modify:**
- `classes/Safecloud/CommunityMembership.js` — membership lifecycle, key distribution
- `classes/Safecloud/AuthorPanel.js` — add community creation flow
- `local-evm/contracts/CommunityPool.sol` — optional on-chain membership registry (for communities that want public verifiability)
- `web/console/control-panel.html` — add community browsing in the Collaboration tab
- `web/console/author-panel.html` — add community management section

## Phase 3: Network stats heartbeat

**Goal:** Clients see aggregate network stats (Jets, Drops, storage, throughput) and trending public content.

### 3.1 Jet heartbeat

Each Jet on the public network gossips a periodic heartbeat (every 5 minutes) over Hyperswarm topic `safecloud:stats:v1`:

```js
{
  jetId: String,             // sha256(pubkey), not the actual key
  drops: Number,             // registered Drop count
  capacityBytes: Number,     // total offered capacity
  storedBytes: Number,       // actual bytes stored
  servedBytes24h: Number,    // bytes served in the last 24 hours
  publicCids: Number,        // count of public CIDs served
  timestamp: Number
}
```

### 3.2 Why trust Jets

Jets are authenticated participants with registered identities and observable behavior. A rogue Jet that inflates numbers gets caught when other Jets can't retrieve the CIDs it claims to hold. Drops behind a Jet can't self-report to the network independently — they report to their Jet, which aggregates.

The stats are best-effort. A Jet that's offline doesn't report, so totals underestimate. This is acceptable for a dashboard.

### 3.3 Trending content

Jets include a top-10 list of most-requested public CIDs in their heartbeat:

```js
{
  popular: [{
    cid: String,
    requests24h: Number,
    category: String,
    title: String,
    author: String           // ed25519 pubkey
  }]
}
```

The client merges these across Jets (same CID from multiple Jets → sum request counts) and shows a leaderboard. Categories: `model`, `dataset`, `video`, `audio`, `image`, `document`, `sticker-set`, `application`, `tile`.

### 3.4 Overview card

The Safecloud console Overview panel (reached by clicking the logo) shows a "Network" summary card below the personal stats:

```
🌐 142 Jets · 891 Drops · 48 TB stored · 2.1 TB served today
Trending: [category chips with top items]
```

**Files to create or modify:**
- `classes/Safecloud/NetworkStats.js` — heartbeat generation, aggregation, trending merge
- `classes/Safecloud/Jets.js` — wire heartbeat gossip
- `web/console/control-panel.html` — add network stats card to Overview panel
- `text/Safecloud/content/en.json` — i18n strings for stats

## Phase 4: Content discovery and following

**Goal:** Users can browse published content by category, search by tags, and follow pseudonymous authors.

### 4.1 Browse and search

The Safecloud console gets a "Discover" section (accessible from the Collaboration tab or as a separate tab). It shows:
- Category filters (chips for each category)
- Tag search (local index of cached manifests)
- Trending leaderboard (from Phase 3)
- Recently published (chronological)

Search works against the local cache of gossiped manifests. No remote Drop indexing — Drops hold encrypted blobs and can't index them.

### 4.2 Follow an author

Following = subscribing to Hyperswarm topic `safecloud:author:<sha256(pubkey)>`. When the author publishes a new manifest, the Jet gossips it on this topic. Followers receive it and display a notification.

The follow list is stored in the user's encrypted Safecloud data, synced across devices. The Jet doesn't know who follows whom.

### 4.3 Author profile

An author can publish a `safecloud:author-profile` manifest:

```js
{
  type: 'safecloud:author-profile',
  author: String,            // ed25519 pubkey
  name: String,              // display name
  avatar: String,            // CID of avatar image
  bio: String,               // short description
  links: [String],           // website URLs
  updated: Number
}
```

This is optional. An author without a profile appears as `ed25519:a3f2c8...` with a generated avatar.

**Files to create or modify:**
- `web/console/control-panel.html` — add Discover section or tab
- `classes/Safecloud/AuthorFollow.js` — follow/unfollow, notification on new manifests
- `classes/Safecloud/ContentManifest.js` — add author profile manifest type

## Phase 5: Safecloud content types

**Goal:** Files in the encrypted tree carry type metadata for rendering and indexing.

### 5.1 Type metadata on DocTree nodes

`DocTree.put(path, content, metadata)` already accepts a `metadata` parameter. Standardize the metadata schema:

```js
{
  type: String,              // 'folder' | 'image' | 'video' | 'audio' | 'document' | 'model' | 'dataset' | 'sticker-set' | 'application' | 'tile'
  mime: String,              // MIME type
  tags: [String],            // freeform tags for search
  title: String,             // human-readable title (optional)
  thumbnail: String,         // CID of thumbnail image (optional)
  duration: Number,          // seconds, for audio/video (optional)
  dimensions: [Number],      // [width, height] for images/video (optional)
}
```

### 5.2 Local search index

Add a tag index to `Backup/Index.js` (the SQLite database):

```sql
CREATE TABLE IF NOT EXISTS tags (
  path TEXT NOT NULL,
  tag  TEXT NOT NULL,
  PRIMARY KEY (path, tag)
);
CREATE INDEX IF NOT EXISTS idx_tags_tag ON tags (tag);
```

Search queries run against this local index. Indexing happens when files are added or metadata changes. The index is part of the encrypted backup and syncs across devices.

### 5.3 Sticker sets

A sticker set is a folder of images with a `type: 'sticker-set'` metadata entry. Each image in the folder is a sticker. The folder's CID identifies the set. Sticker sets can be shared in groups (the CID is gossiped as a control message) or published to communities/public.

**Files to create or modify:**
- `classes/Safecloud/DocTree.js` — enforce metadata schema on put
- `classes/Safecloud/Backup/Index.js` — add tags table and search queries
- `web/console/control-panel.html` — render typed content with appropriate previews

## Dependency order

```
Phase 1 (manifests)  ──→  Phase 2 (community)
       │                         │
       └──→  Phase 3 (stats)  ──→  Phase 4 (discovery)
                                         │
Phase 5 (types) ─────────────────────────┘
```

Phase 1 is the foundation — everything else depends on signed manifests. Phase 5 (content types) can proceed in parallel since it only touches the local tree and index.

## Estimated scope

| Phase | New files | Modified files | Complexity |
|-------|-----------|----------------|------------|
| 1. Manifests | 1 | 2 | Medium — OCP signing exists, gossip topic is a new Hyperswarm channel |
| 2. Community | 2 | 3 | High — membership lifecycle, key rotation, payment integration |
| 3. Stats | 1 | 2 | Low — heartbeat is small, aggregation is local |
| 4. Discovery | 1 | 1 | Medium — UI work, Hyperswarm subscription management |
| 5. Types | 0 | 3 | Low — metadata schema + SQLite index |
