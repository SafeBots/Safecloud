# A website that plays licensed video

The author approves a particular publisher and sets a daily spending limit of 0.50 Safebux. A publisher offers a six-second video with three independently encrypted two-second segments at 0.25 each. Chromium plays four seconds before the issuer denies the final segment. This local test moves no money.

## Run it

From a [prepared checkout](../../docs/examples.md) with OpenSSL and the Playwright Chromium browser installed, run one of the following commands.

```sh
node examples/video/trial.cjs
# After npm run build:native
node examples/video/trial.cjs --native
```

To keep desktop and narrow screenshots, set `SAFECLOUD_SCREENSHOT_DIR` to a writable folder. The test starts an isolated Jet, filesystem Drop and temporary HTTPS publisher. All network listeners bind to loopback. Chromium maps `watch.example.test` to the local machine for this run. The second command uses packaged Jet and Drop executables. The author ledger and publisher use the same Node modules in both cases.

## What happens during playback

1. The publisher encrypts the media in 64 KiB envelopes with separate AES-256-GCM keys, an authenticated clip identity and segment index. The Jet and Drop receive encrypted blocks. A digest commits to the sequence, segment duration and encrypted addresses.
2. The issuer uses the [same ledger as the Authors tab](../../docs/quickstart-author.md) to grant a time-limited license to one HTTPS origin and one content root. A request for a different origin must fail. The server supplies the approved duration, price and segment identity.
3. The viewer clicks **Play licensed preview**. For each requested segment the issuer reserves the allowance, signs a permit and redeems it exactly once before releasing a key. The browser checks the block hash, authenticates the contents, then appends the decrypted WebM cluster to a MediaSource buffer.
4. The player waits for a rendered frame before requesting the next key. The test checks the two frame timestamps, final duration, encrypted reads, grants and ledger totals. The third permit fails at the spending cap. An additional request that exceeds the daily time limit also fails. Revocation blocks subsequent requests.

## What the test assumes

A single test process stands in for an author-controlled service and an approved publisher with one viewer. It uses a temporary signing identity, private database and an in-memory list of keys. A production publisher needs independent authentication, an approved price and segment catalog, and a protected connection to the issuer. An HTTP Origin header alone cannot prove a website's identity. Do not expose the test service or a Client loopback endpoint on the public internet.

The accounting covers authorized media duration. Once a viewer receives an allowed key and the encrypted segment, the viewer can retain a copy. Revocation only affects future releases. Actual billing and settlement are separate.

The small synthetic VP8 test pattern under `fixture/clip` ships with the repository. To regenerate equivalent test media with FFmpeg and libvpx, run `bash examples/video/fixture/generate.sh /new/output/directory`. The test uses the included files, so FFmpeg is optional.
