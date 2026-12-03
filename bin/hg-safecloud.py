"""
hg-safecloud — Mercurial extension for Safecloud encrypted repos.

Usage:
  [extensions]
  safecloud = /path/to/safecloud/bin/hg-safecloud.py

  hg clone safecloud://jet.example.com/repo-name
  hg push safecloud://jet.example.com/repo-name
  hg pull safecloud://jet.example.com/repo-name

Config (hgrc):
  [safecloud]
  key = <64 hex chars or path to 32-byte key file>

The extension registers a safecloud:// URL scheme. Changesets are
exchanged as encrypted bundles stored on Safecloud via the chunk API.
Refs (bookmarks, branches) are stored encrypted on the jet.

Same server-side routes as git-remote-safecloud:
  GET  /Safecloud/git/refs/:repo  (shared — works for both git and hg)
  POST /Safecloud/git/refs        (shared)
  PUT  /Safecloud/cloud/subtree   (chunk storage)
  GET  /Safecloud/cloud/chunk/:cid
"""

import hashlib
import json
import os
import struct
import tempfile

from mercurial import (
    bundle2,
    commands,
    error,
    exchange,
    extensions,
    hg,
    registrar,
    url as urlmod,
    util,
    wireprototypes,
)
from mercurial.i18n import _

try:
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM
except ImportError:
    AESGCM = None

cmdtable = {}
command = registrar.command(cmdtable)

# ─── Config ───────────────────────────────────────────────────────────────────

def _get_key(ui):
    """Get the 32-byte encryption key from config or env."""
    key_cfg = ui.config(b'safecloud', b'key')
    if key_cfg:
        key_cfg = key_cfg.decode('utf-8', errors='replace')
    else:
        key_cfg = os.environ.get('SAFECLOUD_KEY', '')

    if not key_cfg:
        raise error.Abort(_('safecloud.key not configured'))

    if os.path.isfile(key_cfg):
        raw = open(key_cfg, 'rb').read()
        if len(raw) == 64:
            return bytes.fromhex(raw.decode().strip())
        if len(raw) == 32:
            return raw
        raise error.Abort(_('key file must be 32 bytes or 64 hex chars'))

    if len(key_cfg) == 64:
        return bytes.fromhex(key_cfg)

    raise error.Abort(_('safecloud.key must be 32 bytes or 64 hex chars'))


# ─── Encryption ───────────────────────────────────────────────────────────────

def _encrypt(data, key):
    if AESGCM is None:
        raise error.Abort(_('pip install cryptography required for safecloud'))
    nonce = os.urandom(12)
    aesgcm = AESGCM(key)
    ct = aesgcm.encrypt(nonce, data, None)
    # Format: nonce(12) + ciphertext+tag
    return nonce + ct

def _decrypt(blob, key):
    if AESGCM is None:
        raise error.Abort(_('pip install cryptography required for safecloud'))
    nonce = blob[:12]
    ct = blob[12:]
    aesgcm = AESGCM(key)
    return aesgcm.decrypt(nonce, ct, None)

def _cid(data):
    return hashlib.sha256(data).hexdigest()


# ─── HTTP helpers ─────────────────────────────────────────────────────────────

def _parse_url(rawurl):
    """Parse safecloud://host:port/repo → (base_url, repo)"""
    if isinstance(rawurl, bytes):
        rawurl = rawurl.decode('utf-8', errors='replace')
    rawurl = rawurl.rstrip('/')
    if rawurl.startswith('safecloud://'):
        rest = rawurl[len('safecloud://'):]
    else:
        raise error.Abort(_('not a safecloud URL: %s') % rawurl)

    parts = rest.split('/', 1)
    host = parts[0]
    repo = parts[1] if len(parts) > 1 else ''

    if ':' in host:
        h, p = host.rsplit(':', 1)
        port = int(p)
    else:
        h, port = host, 443

    scheme = 'http' if port == 80 else 'https'
    base = '%s://%s:%d' % (scheme, h, port)
    return base, repo

def _http_get(base_url, path):
    import urllib.request
    url = base_url + path
    req = urllib.request.Request(url)
    try:
        resp = urllib.request.urlopen(req, timeout=60)
        return json.loads(resp.read().decode('utf-8'))
    except urllib.error.HTTPError as e:
        if e.code == 404:
            return None
        raise

def _http_post(base_url, path, data):
    import urllib.request
    url = base_url + path
    body = json.dumps(data).encode('utf-8')
    req = urllib.request.Request(url, data=body,
                                 headers={'Content-Type': 'application/json'})
    resp = urllib.request.urlopen(req, timeout=60)
    return json.loads(resp.read().decode('utf-8'))

def _http_put(base_url, path, data):
    import urllib.request
    url = base_url + path
    body = json.dumps(data).encode('utf-8')
    req = urllib.request.Request(url, data=body, method='PUT',
                                 headers={'Content-Type': 'application/json'})
    resp = urllib.request.urlopen(req, timeout=60)
    return json.loads(resp.read().decode('utf-8'))

def _http_get_binary(base_url, path):
    import urllib.request
    url = base_url + path
    req = urllib.request.Request(url)
    resp = urllib.request.urlopen(req, timeout=60)
    data = resp.read()
    # May be JSON-wrapped or raw binary
    if data and data[0:1] == b'{':
        try:
            obj = json.loads(data.decode('utf-8'))
            import base64
            return base64.b64decode(obj.get('data', obj.get('chunk', '')))
        except Exception:
            pass
    return data


# ─── Refs ─────────────────────────────────────────────────────────────────────

def _fetch_refs(base_url, repo, key):
    """Fetch and decrypt refs from the jet."""
    data = _http_get(base_url, '/Safecloud/git/refs/' + repo)
    if not data:
        return {'refs': {}, 'bookmarks': {}, 'packCids': []}

    if 'encryptedRefs' in data:
        import base64
        blob = base64.b64decode(data['encryptedRefs'])
        decrypted = _decrypt(blob, key)
        return json.loads(decrypted.decode('utf-8'))

    return data

def _push_refs(base_url, repo, refs_data, key):
    """Encrypt and push refs to the jet."""
    import base64
    plaintext = json.dumps(refs_data).encode('utf-8')
    encrypted = _encrypt(plaintext, key)
    payload = {
        'repo': repo,
        'encryptedRefs': base64.b64encode(encrypted).decode('ascii')
    }
    return _http_post(base_url, '/Safecloud/git/refs', payload)


# ─── Bundle storage ───────────────────────────────────────────────────────────

def _store_bundle(base_url, bundle_data, key):
    """Encrypt a bundle and store as a Safecloud chunk. Dedup: skip if CID exists."""
    import base64
    encrypted = _encrypt(bundle_data, key)
    chunk_cid = _cid(encrypted)
    # Dedup: check if chunk already exists on the jet
    try:
        import urllib.request
        req = urllib.request.Request(
            base_url + '/Safecloud/cloud/chunk/' + chunk_cid,
            method='HEAD')
        urllib.request.urlopen(req, timeout=10)
        # 200 — already exists, skip upload
        return chunk_cid
    except Exception:
        pass  # 404 or error — proceed with upload
    payload = {
        'cid': chunk_cid,
        'data': base64.b64encode(encrypted).decode('ascii')
    }
    _http_put(base_url, '/Safecloud/cloud/subtree', payload)
    return chunk_cid

def _fetch_bundle(base_url, chunk_cid, key):
    """Fetch and decrypt a bundle from Safecloud."""
    encrypted = _http_get_binary(base_url, '/Safecloud/cloud/chunk/' + chunk_cid)
    return _decrypt(encrypted, key)


# ─── Peer class ───────────────────────────────────────────────────────────────

class safecloudpeer(object):
    """Minimal peer for exchanging bundles with a Safecloud jet."""

    def __init__(self, ui, rawurl):
        self.ui = ui
        self._rawurl = rawurl
        self._base_url, self._repo = _parse_url(rawurl)
        self._key = _get_key(ui)
        self._remote_refs = None

    def url(self):
        return self._rawurl

    def local(self):
        return None

    def canpush(self):
        return True

    def close(self):
        pass

    def _load_refs(self):
        if self._remote_refs is None:
            self._remote_refs = _fetch_refs(self._base_url, self._repo, self._key)
        return self._remote_refs

    def heads(self):
        refs = self._load_refs()
        heads = list(refs.get('refs', {}).values())
        return [bytes.fromhex(h) for h in heads if h]

    def known(self, nodes):
        return [False] * len(nodes)

    def branchmap(self):
        refs = self._load_refs()
        bm = {}
        for name, hexnode in refs.get('refs', {}).items():
            if name.startswith('branch/'):
                branch = name[7:].encode('utf-8')
                bm.setdefault(branch, []).append(bytes.fromhex(hexnode))
        if not bm:
            bm[b'default'] = self.heads() or []
        return bm

    def listkeys(self, namespace):
        refs = self._load_refs()
        if namespace == b'bookmarks':
            return {k.encode(): v.encode() for k, v in
                    refs.get('bookmarks', {}).items()}
        return {}

    def pushkey(self, namespace, key, old, new):
        return False

    def lookup(self, key):
        if isinstance(key, bytes):
            key = key.decode('utf-8', errors='replace')
        refs = self._load_refs()
        all_refs = refs.get('refs', {})
        all_refs.update(refs.get('bookmarks', {}))
        if key in all_refs:
            return bytes.fromhex(all_refs[key])
        return None

    def capabilities(self):
        return set()

    def debugwireargs(self, one, two, **opts):
        return b'hierarchical'


# ─── Scheme registration ─────────────────────────────────────────────────────

def _make_peer(ui, path, create=False, intents=None, createopts=None):
    rawurl = path
    if hasattr(path, 'rawloc'):
        rawurl = path.rawloc
    elif hasattr(path, '_rawurl'):
        rawurl = path._rawurl
    return safecloudpeer(ui, rawurl)

def extsetup(ui):
    """Register safecloud:// as a repository scheme."""
    hg.peer_schemes[b'safecloud'] = _make_peer


# ─── Commands ─────────────────────────────────────────────────────────────────

@command(b'sc-push', [], _(b'hg sc-push [URL]'))
def sc_push(ui, repo, dest=None, **opts):
    """Push changesets to a Safecloud remote."""
    if dest is None:
        dest = ui.config(b'paths', b'default-push') or ui.config(b'paths', b'default')
    if not dest:
        raise error.Abort(_('no destination specified'))
    if isinstance(dest, bytes):
        dest = dest.decode('utf-8', errors='replace')

    base_url, remote_repo = _parse_url(dest)
    key = _get_key(ui)

    # Get remote state
    remote_refs = _fetch_refs(base_url, remote_repo, key)
    pack_cids = remote_refs.get('packCids', [])

    # Create a bundle of everything
    ui.status(_(b'creating bundle...\n'))
    fd, tmppath = tempfile.mkstemp(suffix=b'.hg')
    try:
        os.close(fd)
        commands.bundle(ui, repo, tmppath, base=[], type=b'none')
        bundle_data = open(tmppath, 'rb').read()
    finally:
        os.unlink(tmppath)

    if not bundle_data:
        ui.status(_(b'no changes to push\n'))
        return

    # Encrypt and store
    ui.status(_(b'encrypting and storing bundle (%d KB)...\n')
              % (len(bundle_data) // 1024))
    chunk_cid = _store_bundle(base_url, bundle_data, key)
    pack_cids.append(chunk_cid)

    # Update refs
    new_refs = {}
    for branch, nodes in repo.branchmap().items():
        for node in nodes:
            new_refs['branch/' + branch.decode('utf-8', errors='replace')] = node.hex()

    bookmarks = {}
    for name, node in repo._bookmarks.items():
        bookmarks[name.decode('utf-8', errors='replace')] = node.hex()

    tip = repo[b'.'].hex()

    refs_data = {
        'refs': new_refs,
        'bookmarks': bookmarks,
        'HEAD': tip,
        'packCids': pack_cids
    }
    _push_refs(base_url, remote_repo, refs_data, key)
    ui.status(_(b'pushed to safecloud://%s/%s (cid: %s...)\n')
              % (base_url.split('://')[1].encode(), remote_repo.encode(),
                 chunk_cid[:12].encode()))


@command(b'sc-pull', [], _(b'hg sc-pull [URL]'))
def sc_pull(ui, repo, source=None, **opts):
    """Pull changesets from a Safecloud remote."""
    if source is None:
        source = ui.config(b'paths', b'default')
    if not source:
        raise error.Abort(_('no source specified'))
    if isinstance(source, bytes):
        source = source.decode('utf-8', errors='replace')

    base_url, remote_repo = _parse_url(source)
    key = _get_key(ui)

    remote_refs = _fetch_refs(base_url, remote_repo, key)
    pack_cids = remote_refs.get('packCids', [])

    if not pack_cids:
        ui.status(_(b'no changesets to pull\n'))
        return

    for i, cid in enumerate(pack_cids):
        ui.status(_(b'fetching bundle %d/%d (cid: %s...)...\n')
                  % (i + 1, len(pack_cids), cid[:12].encode()))
        try:
            bundle_data = _fetch_bundle(base_url, cid, key)
            fd, tmppath = tempfile.mkstemp(suffix=b'.hg')
            try:
                os.close(fd)
                with open(tmppath, 'wb') as f:
                    f.write(bundle_data)
                commands.unbundle(ui, repo, tmppath)
            finally:
                os.unlink(tmppath)
        except Exception as e:
            ui.warn(_(b'warning: failed to fetch bundle %s: %s\n')
                    % (cid[:12].encode(), str(e).encode()))

    ui.status(_(b'pulled %d bundle(s) from safecloud\n') % len(pack_cids))


@command(b'sc-clone', [], _(b'hg sc-clone URL [DEST]'))
def sc_clone(ui, source, dest=None, **opts):
    """Clone a repo from Safecloud."""
    if isinstance(source, bytes):
        source = source.decode('utf-8', errors='replace')
    if dest is None:
        # Derive dest from repo name
        _, repo_name = _parse_url(source)
        dest = repo_name.split('/')[-1] or 'safecloud-repo'
    if isinstance(dest, bytes):
        dest = dest.decode('utf-8', errors='replace')

    ui.status(_(b'cloning from %s to %s\n') % (source.encode(), dest.encode()))

    # Init local repo
    commands.init(ui, dest)

    # Open it and pull
    from mercurial import hg as hgmod
    local_repo = hgmod.repository(ui, dest.encode())
    sc_pull(ui, local_repo, source)
    ui.status(_(b'clone complete\n'))
