# Container Registry — Encrypted Docker/OCI Image Hosting

> **5.0 status** · The local HTTP adapter, encrypted filesystem-backed layers and exact OCI manifest bytes have interoperability tests with Skopeo. Run `SAFECLOUD_SKOPEO="$(command -v skopeo)" npm run test:formats` with Git, tar and Skopeo installed. The isolated test uses a synthetic, non-executable layer. Its repository index is process-local. The architecture below describes planned integration. The desktop and public Jet do not provide a hosted production registry or durable image tags by default. Use explicit authorization and independent image verification for any deployment.

## Architecture

The Safecloud binary (local or remote mode) acts as an OCI Distribution Spec v2 container registry. Docker, Podman, and any OCI-compliant client push and pull images through standard HTTP calls to `/v2/`. The binary handles authentication, encryption, and storage — the client sees a normal registry.

Layers are stored as encrypted chunks on the Drop mesh via CIDStore. Image manifests are stored as Streams messages, giving each tag a complete version history by ordinal. The registry reuses the same CDC, SharedFolder, and HKDF infrastructure as file sync — no new cryptographic primitives.

```
docker push localhost:PORT/team/myapp:v1.2
       │
       ▼
  ┌──────────────────────────────────────┐
  │  ContainerRegistry.js                │
  │  OCI v2 HTTP routes on /v2/          │
  │                                      │
  │  Layer upload:                       │
  │    tarball → CDC.split()             │
  │    → HKDF derive key per chunk       │
  │    → AES-256-GCM encrypt             │
  │    → CIDStore.put() on each chunk    │
  │    → store digest→CIDs mapping       │
  │                                      │
  │  Manifest push:                      │
  │    OCI manifest JSON                 │
  │    → Streams.post() as message       │
  │    → tag stored as attribute         │
  └──────────────────────────────────────┘
       │
       ▼
  Drops (encrypted chunks)
```

## Push flow

1. The client initiates a blob upload: `POST /v2/<name>/blobs/uploads/`. The registry returns an upload UUID.
2. The client streams the layer tarball in chunks: `PATCH /v2/<name>/blobs/uploads/<uuid>`. The registry buffers the incoming bytes.
3. The client finalizes with `PUT /v2/<name>/blobs/uploads/<uuid>?digest=sha256:<hex>`. The registry verifies the digest matches the received bytes.
4. The registry splits the layer with CDC, producing variable-size content-defined chunks (same parameters as file sync: 48-byte Buzhash window, ~64KB average, 32KB–1MB bounds).
5. Each chunk is encrypted with an HKDF-derived key: `HKDF(folderKey, "layer/" + digest + "/chunk/" + index)`. The IV is derived from the same HKDF call.
6. Encrypted chunks are stored via `CIDStore.put()`. The CID (SHA-256 of ciphertext) is recorded.
7. The registry stores the mapping from layer digest to its chunk CIDs.
8. When all layers are uploaded, the client pushes the image manifest: `PUT /v2/<name>/manifests/<tag>`. The registry stores it as a Streams message of type `Safecloud/registry/image` with the tag in the message attributes.

## Pull flow

1. The client requests the manifest: `GET /v2/<name>/manifests/<tag>`. The registry looks up the latest Streams message for that tag and returns the OCI manifest JSON.
2. For each layer in the manifest, the client requests the blob: `GET /v2/<name>/blobs/sha256:<hex>`.
3. The registry looks up the chunk CIDs for that layer digest.
4. Each chunk is fetched from CIDStore (which may serve from the local encrypted cache, from Drops, or from peers via PeerTransport).
5. Each chunk is decrypted with the HKDF-derived key for that layer and chunk index.
6. Decrypted chunks are concatenated and streamed to the client as the layer tarball.
7. The client reassembles the image from its layers as usual.

## Layer encryption

Layer encryption uses the same HKDF tree as file sync. A repository maps to a SharedFolder with its own folderKey. Within that folder, each layer derives its keys hierarchically:

```
folderKey (from SharedFolder)
  │
  └─ HKDF(folderKey, "layer/" + sha256digest)
      = layerKey
      │
      └─ HKDF(layerKey, "chunk/" + chunkIndex)
          = chunkKey + chunkIV
```

The encrypted chunk is `AES-256-GCM(chunkKey, chunkIV, plaintext_chunk)`. The CID is `SHA-256(ciphertext)`. Drop operators store ciphertext and CIDs — they cannot determine what software is in the image, what dependencies are present, or whether secrets are embedded in layers.

## Deduplication

Standard Docker registries deduplicate at the layer level: if two images share a base layer (same SHA-256 digest), the layer is stored once. Safecloud does this too, but goes further with CDC.

CDC gives sub-layer deduplication. If two layers differ by a few files, their CDC chunks overlap wherever the byte sequences match. The overlapping chunks produce the same CID (the encryption key depends on the layer digest, so chunks from different layers don't deduplicate — this is intentional for privacy). Within the same repository (same folderKey), layers that share content deduplicate at the chunk level.

Cross-repository deduplication does not happen because different repositories have different folderKeys, producing different ciphertext for the same plaintext. This prevents confirmation-of-image attacks: an adversary cannot check whether a target has a specific image by computing chunk CIDs and looking for them on Drops.

## Access control

Repository access uses the SharedFolder model:

- **Push** requires `edit` level access on the repository stream plus a valid key delegation. The pusher encrypts layers with the shared folderKey.
- **Pull** requires `content` level access plus a valid delegation. The puller decrypts layers with the shared folderKey.
- **Admin** (create/delete repositories, manage participants) requires `admin` level.
- **Public images** are an opt-in mode where layers are stored unencrypted. Any client can pull without authentication. The manifest is still a Streams message, but chunks are plaintext and no delegation is needed.

Revoking access works the same as for shared folders: rotate the folderKey, re-delegate to remaining participants. The revoked user holds the old key but cannot decrypt layers pushed after the rotation.

## Version history

Each `PUT /v2/<name>/manifests/<tag>` creates a new Streams message with the manifest as content and the tag as an attribute. Tags are not overwritten — they accumulate as an ordered history.

```
safecloud image history myapp
  #1  2026-11-28T10:30:00Z  myapp:latest  sha256:abc123...
  #2  2026-11-28T14:15:00Z  myapp:latest  sha256:def456...
  #3  2026-11-29T09:00:00Z  myapp:latest  sha256:789abc...
```

Rolling back to a previous image is a matter of referencing an older Streams ordinal. The chunks for every version remain on Drops (subject to the repository's versioning strategy — simple, staggered, or continuous).

## Offline pull

The encrypted chunk cache (the same LRU cache used by file sync) stores layer chunks locally. If the requested chunks are in the cache, the pull completes without network access. This is useful for air-gapped deployments, CI runners in restricted environments, and fast rebuilds from a recently-pushed image.

The cache stores ciphertext only. Decryption happens in memory at pull time. The cache follows the same eviction policy as file sync: LRU with a configurable size cap, large media evicted first, selectively-pinned items never evicted.

## P2P distribution

PeerTransport can serve layer chunks from peers in the same mesh. When one node in a cluster pulls an image, the chunks land in its encrypted cache. When a second node pulls the same image, PeerTransport's `fetch(cid)` does a have/want handshake with the first node over a WebRTC data channel. The chunk arrives peer-to-peer, is verified by CID (SHA-256 of ciphertext must match), and decrypted locally.

This reduces Drop bandwidth for popular base images in a cluster. The first pull comes from Drops; subsequent pulls in the same mesh come from peers.

## CLI usage

### Standard Docker commands

```bash
# Local mode (binary on your machine)
docker login localhost:PORT
# Username: (any)  Password: (page token from Console)

docker push localhost:PORT/myapp:latest
docker pull localhost:PORT/myapp:latest
docker tag myapp:latest localhost:PORT/myapp:v1.2
docker push localhost:PORT/myapp:v1.2

# Remote mode (binary on EC2 with TLS)
docker login drops.example.com
# Username: (any)  Password: (bearer token from WebAuthn auth)

docker push drops.example.com/team/myapp:v1.2
docker pull drops.example.com/team/myapp:v1.2
```

### Safecloud CLI shorthand

```bash
safecloud image push myapp:latest           # pushes to configured registry
safecloud image pull myapp:latest           # pulls from configured registry
safecloud image list                        # lists all repositories
safecloud image tags myapp                  # lists tags for a repository
safecloud image history myapp               # shows tag version history
safecloud image delete myapp:v1.0           # deletes a tag (chunks remain until GC)
safecloud image inspect myapp:latest        # shows manifest details, layer sizes
```

## Comparison

| Feature | DockerHub | GitHub GHCR | Safecloud Registry |
|---------|-----------|-------------|-------------------|
| Encryption at rest | No | No | AES-256-GCM, client-side |
| Provider sees image contents | Yes | Yes | No |
| Storage | Centralized | Centralized | Drop mesh (distributed) |
| Deduplication | Layer-level | Layer-level | Sub-layer CDC chunks |
| Access revocation | ACL only | ACL only | ACL + key rotation (cryptographic) |
| Offline pull | No | No | Yes (from encrypted cache) |
| P2P distribution | No | No | Yes (PeerMesh) |
| Version history | Tag overwrite | Tag overwrite | Full ordinal history per tag |
| Self-hosted | Docker Registry (unencrypted) | No | Yes (local or remote binary) |
| License | Proprietary | Proprietary | AGPL v3 |
