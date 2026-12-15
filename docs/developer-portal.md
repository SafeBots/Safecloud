# Developer guides

The [developer site](../web/developers/index.html) ships with Jet. Start a local Jet with `npm run jet` after [building the runtime](examples.md). Use **Developers** on the Jet home page or open `/developers/` at its displayed address. The repository front page links to the same static files. The legacy console guides stay under `/Safecloud/docs/`.

- Start with the [support matrix](../web/developers/support.html), [examples](../web/developers/examples.html) or [integration guide](../web/developers/integrations.html).
- In [architecture](../web/developers/architecture.html) change the scenario to see which process owns data, where it can run and which evidence to check.
- Use `/` to search titles, summaries and keywords locally. No remote fonts or analytics are required. Copy buttons use the clipboard on secure origins and select the text for manual copy if permission is unavailable.
- [Installation](../web/developers/deploy.html) distinguishes local builds, private islands, public deployment requirements and the release process. Signing and verification commands are in [release signing](release-signing.md).

## Maintain or host the site

Edit `build/portal/pages.cjs` for content, `build/portal/components.cjs` for shared components and `build/portal/create.cjs` for the template. Styling, navigation, SVGs and licensed fonts are in `web/developers`. Regenerate and commit the HTML and search index together. Run these from the repository root.

```sh
npm run build:docs
npm run check:docs
npm run test:docs
npm run build:native
SAFECLOUD_SCREENSHOT_DIR=dist/guide-screens npm run test:docs:native
```

The browser check loads every guide through Jet, follows the local page and anchor graph, checks Open Graph and Twitter metadata, verifies controls in Chromium and measures overflow at widths of 320, 390, 768, 1024 and 1440 pixels. The optional screenshots cover desktop and mobile. Regenerate `social.png` with `node build/portal/cover.cjs` if the artwork changes.

For a static host, copy the contents of `web/developers/` intact. The default canonical URL is `https://safecloud.tech/developers/` and the project link is `https://github.com/SafeBots/Safecloud`, consistent with the project links in this checkout. The checkout does not publish a domain, repository or release. To build for another host set `SAFECLOUD_DOCS_URL` to an absolute HTTPS directory ending in `/` for both generation and verification. If publishing a fork, change the project links in the templates and guide content before generating. Check the public canonical URL and image after deployment.

## Repository website

The standalone website at the repository root uses `index.html`, `protocol.html`, `datasets.html`, `network-stats.css`, `network-stats.js`, `site/`, `web/developers/` and the public CC0 example at `examples/activities/stations/samples.json`. Stage just these files and preserve their relative paths when hosting the website. Keep the Jet installation, development checkout, Git metadata, private settings and test logs out of the web root.

Edit `build/portal/public.cjs` and `site/style.css`. The public pages are generated alongside the guides. The data page derives its CID, SHA-256, download size and table from the actual synthetic sample. The home page uses the storage illustration in `web/developers/network.svg`. The illustrated storage guide retains the original protocol diagrams with payment eligibility clarified. Check repository and canonical URLs before publishing. No release is implied by the presence of the downloads section.

Run `npm run test:site` for a private Chromium check of all three pages at 320, 390, 768, 1024 and 1440 pixels. It checks the sample download and local anchors. Controlled telemetry responses exercise empty, expired and fresh views. Screenshots of fixture statistics are labeled.
