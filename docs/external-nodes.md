# External node references in archive tree descriptors

An archive tree descriptor is a JSON object that lists every node and chunk inline. For small archives (thousands of files) this works well — the compressed descriptor is a few kilobytes. For large datasets (map tiles, package registries, media libraries) the descriptor grows to megabytes or more. Loading the entire descriptor before accessing any chunk defeats the purpose of content-addressed streaming.

This extension lets a tree node declare its children as an external CID reference instead of inlining them. The runtime fetches that CID on demand and splices the result into the descriptor, building only the subset of the tree that the client actually traverses.

## Format

A standard inline node:

```json
{
  "name": "world",
  "cid": "abc123",
  "size": 102400,
  "chunkCount": 4,
  "offset": 1024,
  "length": 102400,
  "children": [
    { "name": "0", "cid": "...", "children": [...] },
    { "name": "1", "cid": "...", "children": [...] },
    { "name": "2", "cid": "...", "children": [...] },
    { "name": "3", "cid": "...", "children": [...] }
  ]
}
```

An external node replaces the `children` array with an `externalChildren` field:

```json
{
  "name": "world",
  "cid": "abc123",
  "size": 102400,
  "chunkCount": 4,
  "offset": 1024,
  "length": 102400,
  "childCount": 4,
  "externalChildren": "def456"
}
```

`externalChildren` is the CID of a chunk in the CIDStore whose contents, once fetched and decompressed, is a JSON array of child nodes. Each child node may itself contain `externalChildren` references, allowing the tree to be arbitrarily deep without inlining the entire structure.

`childCount` is optional metadata indicating how many children the external reference resolves to. It lets the runtime pre-allocate or display progress without fetching.

## Rules

- A node has either `children` (inline) or `externalChildren` (external), never both.
- A node with neither has no children (it is a leaf).
- The external CID resolves to a zlib-compressed JSON array of node objects, in the same format as an inline `children` array.
- The external chunk is stored in the same CIDStore as the data chunks. It is encrypted with the same key if the archive is encrypted.
- The runtime caches resolved external nodes in memory. A second traversal to the same subtree does not re-fetch the CID.
- The root node of an archive may use `externalChildren`. In that case the top-level descriptor contains only the root's metadata and the external CID. The descriptor itself remains small regardless of the total dataset size.

## Resolution

When the runtime encounters a node with `externalChildren`:

1. Fetch the CID from the CIDStore (local archive, Jet, or Drop).
2. Decompress (zlib inflate) the result.
3. Parse the JSON array.
4. Replace the `externalChildren` field with a `children` field containing the parsed array.
5. Cache the resolved node.

This is lazy — it happens only when the runtime actually traverses into that node. A map viewer that shows zoom levels 0-5 never fetches the external references for zoom levels 6-18.

## Example: map tiles as a quadtree

A planet-scale tile set at zoom 0-18 has approximately 87 billion tiles. Storing the full descriptor inline is impractical. With external node references:

**Root descriptor** (stored in the archive footer, ~200 bytes):

```json
{
  "name": "/",
  "cid": null,
  "size": 0,
  "chunkCount": 0,
  "offset": 0,
  "length": 0,
  "meta": {
    "format": "tiles",
    "treeN": 4,
    "maxZoom": 18,
    "tileFormat": "mvt",
    "encoding": "morton"
  },
  "childCount": 1,
  "externalChildren": "root_children_cid"
}
```

**Zoom 0 node** (fetched from `root_children_cid`, ~300 bytes):

```json
[
  {
    "name": "0",
    "cid": "tile_z0_cid",
    "size": 24576,
    "chunkCount": 1,
    "chunks": [{ "cid": "tile_z0_cid", "offset": 0, "size": 24576 }],
    "childCount": 4,
    "externalChildren": "z1_children_cid"
  }
]
```

**Zoom 1 children** (fetched from `z1_children_cid`, ~1.2 KB):

```json
[
  {
    "name": "0",
    "cid": "tile_z1_0_cid",
    "size": 18432,
    "chunkCount": 1,
    "chunks": [{ "cid": "tile_z1_0_cid", "offset": 0, "size": 18432 }],
    "childCount": 4,
    "externalChildren": "z2_nw_children_cid"
  },
  {
    "name": "1",
    "cid": "tile_z1_1_cid",
    "size": 20480,
    "chunkCount": 1,
    "chunks": [{ "cid": "tile_z1_1_cid", "offset": 0, "size": 20480 }],
    "childCount": 4,
    "externalChildren": "z2_ne_children_cid"
  },
  ...
]
```

Each zoom level adds one CID fetch. To reach a tile at zoom 18, the runtime fetches 19 small JSON chunks (one per level) and then the tile chunk itself. The first 8-10 levels stay cached after the first viewport load.

## Morton encoding for tile coordinates

The `name` field of each child uses Morton (Z-order) encoding to map `x, y` coordinates to a single child index:

```
child_index = interleave_bits(x, y)
```

At each zoom level, the tile at `(x, y)` subdivides into 4 children:
- `(2x, 2y)` → child 0 (NW)
- `(2x+1, 2y)` → child 1 (NE)
- `(2x, 2y+1)` → child 2 (SW)
- `(2x+1, 2y+1)` → child 3 (SE)

A link path `["0", "3", "1", "2"]` navigates from the root through zoom levels 1-4, following the Morton-encoded path to the target tile.

## Batching

For use cases where the client needs several siblings at once (all 4 tiles visible in a viewport at a given zoom level share a parent), the external reference already returns all siblings in one fetch. This is the natural batch unit — fetching any tile in a quad also gives you the other three.

For larger viewport fills, the client can pre-fetch external references for visible parents one level up, parallelizing the sibling fetches.

## Compatibility

Archives without `externalChildren` fields continue to work unchanged. The extension is backward-compatible — an older runtime that does not recognize `externalChildren` treats the node as a leaf (no children). This is safe for read-only access but means the older runtime cannot navigate into externally-referenced subtrees.

The archive footer version field should be incremented to signal that external references may be present, so older runtimes can warn rather than silently skip subtrees.

## Implementation checklist

- [ ] `Archive/Manager.js`: when serializing a tree, support writing external children as separate CIDStore entries
- [ ] `Archive/Manager.js`: when reading a tree, resolve `externalChildren` lazily on first access
- [ ] `web/archive/codec.js`: browser-side lazy resolution using CIDStore.get()
- [ ] `classes/Safecloud/Jets.js`: subtree/get handler resolves external references before computing chunk ranges
- [ ] Cache layer: LRU cache of resolved external nodes, keyed by CID
- [ ] Builder tool: takes a tile directory or MBTiles/PMTiles file and produces an archive with external references at configurable depth thresholds
- [ ] `classes/Safecloud/Jets.js`: add `/tiles/{rootCid}/{z}/{x}/{y}` endpoint that translates coordinates to Morton link paths
