# Read selected parts of an encrypted dataset

A researcher needs two small ranges from a collection. The publisher wants to share the research partition and keep the audit partition separate. Run this local experiment from a complete Safecloud checkout with the [pinned Node version](../../.node-version) and the [example prerequisites](../../docs/examples.md).

```sh
node examples/datasets/trial.cjs
# After npm run build:native
node examples/datasets/trial.cjs --native
```

The program starts two approved [private Jets](../../docs/jet-swarms.md) and a filesystem Drop on the local computer. It creates 64 MiB of synthetic data in small pages and never asks for a file, credential or public server. Allow at least 100 MiB of temporary space. The second command uses packaged Jet and Drop executables. The publisher and reader use Node in both runs.

1. The publisher pins a different ML-KEM-768 recipient public key for each of two 32 MiB partitions. Each encapsulation yields a separate secret. [SafeDB's block codec](../../classes/Safecloud/DB/RemoteBlocks.js) derives a key with HKDF and uses AES-256-GCM for the data. The dataset, partition and page number are authenticated. The publisher sends encrypted blocks through the first Jet.
2. A signed index lists one partition's encrypted block hashes in order. The publisher signs its exact bytes with ML-DSA-65. The example hands the index and pinned publisher identity directly to the reader. It never sends a decryption key to either Jet or the Drop.
3. The Drop process stops and reopens its files. The reader requests 96 KiB across a page boundary and the last 8 KiB from the research partition through the other Jet. It verifies the signature, recipient, index, addresses and authentication tags before using the bytes. Independent hashes check both results against the original ranges.
4. A different recipient, a different partition, a changed index and an invalid range are rejected before transfer. A separate negative test tries a different decryption key against one real encrypted page and must fail authentication.

The final JSON separates the requested plaintext from the encrypted page bytes. It excludes transport framing, the separate negative read and the index from `receivedData`. On the 64 MiB fixture the two reads require three of 258 pages, or 528 KiB of padded encrypted data. The remaining pages stay on the Drop. A read grant covers a whole partition, even when a reader asks for just one range.

## Limits

This is an opt-in developer example. The desktop backup format, the 32 MiB reserved upload limit, passkeys and other signatures stay unchanged. The example demonstrates post-quantum key exchange and signatures for the dataset index. It makes no claim about every protocol or device in the network. It uses the project's existing [cryptography helpers](../../classes/Safecloud/CryptoAgility.js).

The test controller creates the two client identities and supplies trusted public keys in memory. A real application needs independent authenticated key distribution, version tracking, backups and a rotation policy. The storage layer can observe addresses, timing, sizes and repeated reads. Anyone given the partition key can retain plaintext. This example uses one physical host, one copy of each block and a local discovery network. It does not measure internet-scale capacity, availability or throughput.
