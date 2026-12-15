#!/usr/bin/env python3
"""Verify these specific local beta downloads without executing them.

Run from the original source tree with Python 3.11 or later. Supply the
directory containing the six desktop packages and five Jet programs.
The detached evidence is useful only with a trusted copy of the repository.
"""
import hashlib
import json
from pathlib import Path
import plistlib
import runpy
import struct
import sys
import tarfile
import tempfile
import zipfile

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent
LAUNCH = ROOT/'build/desktop'
MANUAL = (LAUNCH/'START-HERE.txt').read_bytes()
MACH = runpy.run_path(str(LAUNCH/'verify-macho.py'))['check']


def sha(stream):
    return hashlib.file_digest(stream, 'sha256').hexdigest()


def digest(path):
    with path.open('rb') as stream:
        return sha(stream)


def elf(path, arch):
    with path.open('rb') as stream:
        header = stream.read(20)
    assert header[:6] == b'\x7fELF\x02\x01', path
    kind, cpu = struct.unpack_from('<HH', header, 16)
    assert kind in (2, 3) and cpu == {'x64': 62, 'arm64': 183}[arch], path


def pe(source, installer=False):
    assert source.read(2) == b'MZ'
    source.seek(60)
    offset, = struct.unpack('<I', source.read(4))
    source.seek(offset)
    assert source.read(4) == b'PE\x00\x00'
    machine, = struct.unpack('<H', source.read(2))
    # NSIS can use a 32-bit bootstrap to install 64-bit programs.
    assert machine in ((0x14c, 0x8664) if installer else (0x8664,))


def contents(image, role):
    """Read the embedded Node 22.21.1 program and length-prefixed SEA assets.

    SEA resource order varies across build hosts. Digest the complete sorted
    non-native collection, and return the per-architecture library inventory
    separately. The fixed flags select plain source plus assets.
    """
    expected = ('bin/' + role + '-bundle.cjs').encode()
    marker = b'\x20\xda\x43\x01\x09\x00\x00\x00\x01' + struct.pack('<Q', len(expected)) + expected
    cursor = image.find(marker)
    assert cursor >= 0 and image.find(marker, cursor + 1) < 0, role
    cursor += len(marker)

    def integer():
        nonlocal cursor
        value, = struct.unpack_from('<Q', image, cursor)
        cursor += 8
        return value

    def field():
        nonlocal cursor
        length = integer()
        assert cursor + length <= len(image)
        value = image[cursor:cursor + length]
        cursor += length
        return value

    code = field()
    count = integer()
    assert count == {'jet': 903, 'client': 10}[role]
    assets = {}
    for _ in range(count):
        key = field().decode()
        assert key and key not in assets
        assets[key] = hashlib.sha256(field()).hexdigest()
    native = {key: assets.pop(key) for key in list(assets) if key.startswith('native/')}
    encoded = json.dumps(assets, sort_keys=True, separators=(',', ':')).encode()
    return {'programSha256': hashlib.sha256(code).hexdigest(), 'sharedAssets': len(assets),
            'sharedAssetsSha256': hashlib.sha256(encoded).hexdigest()}, native


def verify_content(path, role, standalone=None):
    expected = json.loads((HERE/'programs.json').read_bytes())
    metrics, libraries = contents(path.read_bytes(), role)
    assert metrics == expected[role], path.name
    addons = json.loads((HERE/'addons.json').read_bytes())
    assert expected['revision'] == addons['revision']
    targets = {row['key']: row['sha256'] for row in addons['entries'] if row['program'] == standalone}
    assert len(targets) == (2 if role == 'jet' else 0) and libraries == targets, path.name


def check_linux(folder, arch):
    standalone = folder/('safecloud-jet-linux-'+arch)
    elf(standalone, arch)
    with tarfile.open(folder/f'Safecloud-linux-{arch}.tar.gz', mode='r:gz') as tar:
        files = [m for m in tar if not m.isdir()]
        members = {m.name: m for m in files}
        expected = {'Safecloud/'+name for name in ['safecloud-jet','safecloud-client','install.sh',
                                                  'Safecloud.png','START-HERE.txt']}
        assert len(files) == len(expected) and set(members) == expected
        assert all(m.isfile() for m in files)
        for name in ['install.sh','safecloud-jet','safecloud-client']:
            member = members['Safecloud/'+name]
            assert member.mode & 0o111 == 0o111
            if name == 'install.sh':
                assert tar.extractfile(member).read() == (LAUNCH/'install-linux.sh').read_bytes()
                continue
            with tempfile.TemporaryDirectory() as tmp:
                out = Path(tmp)/name
                with tar.extractfile(member) as src, out.open('wb') as dst:
                    while chunk := src.read(1024*1024):
                        dst.write(chunk)
                elf(out, arch)
                if arch == 'arm64':
                    rebuilt = json.loads((HERE/'arm-build.json').read_bytes())['guestPrograms'][name]
                    assert member.size == rebuilt['bytes'] and digest(out) == rebuilt['sha256'], name
                if name == 'safecloud-jet':
                    assert digest(out) == digest(standalone)
                else:
                    verify_content(out, 'client')
        assert tar.extractfile('Safecloud/START-HERE.txt').read() == MANUAL
        assert tar.extractfile('Safecloud/Safecloud.png').read() == (LAUNCH/'Safecloud.png').read_bytes()
    print('Verified Linux', arch, 'tar, identities, install script and executable modes')


def check_windows(folder):
    standalone = folder/'safecloud-jet-windows-x64.exe'
    with standalone.open('rb') as stream:
        pe(stream)
    with (folder/'Safecloud-windows-x64-beta-Setup.exe').open('rb') as installer:
        pe(installer, installer=True)
    with zipfile.ZipFile(folder/'Safecloud-windows-x64-beta-portable.zip') as archive:
        exes = ['Safecloud.exe','safecloud-client.exe','safecloud-jet.exe']
        assert sorted(archive.namelist()) == sorted(exes + ['START-HERE.txt'])
        assert archive.testzip() is None and archive.read('START-HERE.txt') == MANUAL
        for name in exes:
            with archive.open(name) as source:
                pe(source)
        with archive.open('safecloud-jet.exe') as source:
            assert sha(source) == digest(standalone)
        with tempfile.TemporaryDirectory() as tmp:
            archive.extract('safecloud-client.exe', tmp)
            verify_content(Path(tmp)/'safecloud-client.exe', 'client')
    print('Verified Windows installer header, portable ZIP and x64 programs')


def check_mac(folder, arch):
    MACH(folder/f'safecloud-jet-macos-{arch}-cross', arch)
    with tempfile.TemporaryDirectory() as tmp, zipfile.ZipFile(folder/f'Safecloud-macos-{arch}-cross-beta.zip') as archive:
        contents = Path(tmp)/'Safecloud.app/Contents'
        prefix = 'Safecloud.app/Contents/'
        resources = {'Resources/START-HERE.txt': MANUAL,
                     'Resources/Safecloud.icns': (LAUNCH/'Safecloud.icns').read_bytes()}
        programs = ['MacOS/Safecloud','MacOS/safecloud-jet']
        files = ['Info.plist','_CodeSignature/CodeResources',*programs,*resources]
        assert sorted(m.filename for m in archive.infolist() if not m.is_dir()) == sorted(prefix+x for x in files)
        for name in files:
            if name in programs:
                assert (archive.getinfo(prefix+name).external_attr >> 16) & 0o111 == 0o111
            archive.extract(prefix+name, tmp)
        info = plistlib.loads((contents/'Info.plist').read_bytes())
        assert info['CFBundleExecutable'] == 'Safecloud' and info['CFBundlePackageType'] == 'APPL'
        assert info['CFBundleIdentifier'] == 'tech.safecloud.desktop'
        assert info['LSMinimumSystemVersion'] == '13.0'
        assert info['CFBundleShortVersionString'] == json.loads((ROOT/'package.json').read_text())['version']
        seal = plistlib.loads((contents/'_CodeSignature/CodeResources').read_bytes())['files2']
        assert set(seal) == {*resources,'MacOS/safecloud-jet'}
        for name, expected in resources.items():
            assert (contents/name).read_bytes() == expected
            assert seal[name]['hash2'] == hashlib.sha256(expected).digest()
        MACH(contents/'MacOS/Safecloud', arch)
        verify_content(contents/'MacOS/Safecloud', 'client')
        verify_content(contents/'MacOS/safecloud-jet', 'jet', f'safecloud-jet-macos-{arch}-cross')
        cd = MACH(contents/'MacOS/safecloud-jet', arch)
        assert seal['MacOS/safecloud-jet']['cdhash'] == cd[:20]
    print('Verified Mac', arch, 'cross-build archive and ad hoc bundle seal. Native launch is a separate test.')


def check_addons(directory, manifest):
    """Check both embedded library keys, serialized lengths and byte digests."""
    record = json.loads((HERE/'addons.json').read_text())
    assert record['revision'] == manifest['revision']
    names = {entry['name'] for entry in manifest['files'] if entry['name'].startswith('safecloud-jet-')}
    wanted = {(name, module) for name in names for module in ('sodium-native', 'udx-native')}
    assert len(wanted)==10
    for entry in record['entries']:
        name, module = entry['program'], entry['module']
        wanted.remove((name, module))
        platform = name.removeprefix('safecloud-jet-').removesuffix('-cross').removesuffix('.exe')
        platform = platform.replace('macos-', 'darwin-').replace('windows-', 'win32-')
        key = f'native/{platform}/{module}.node'.encode()
        assert entry['key'].encode()==key
        size, offset = entry['bytes'], entry['offset']
        assert 0 < size <= 16*1024*1024
        with (directory/name).open('rb') as f:
            f.seek(offset - len(key) - 16)
            assert int.from_bytes(f.read(8),'little')==len(key)
            assert f.read(len(key))==key
            assert int.from_bytes(f.read(8),'little')==size
            data=f.read(size)
        assert len(data)==size and hashlib.sha256(data).hexdigest()==entry['sha256']
    assert not wanted
    print('Verified 10 embedded library names, lengths and digests across all five standalone Jets')


def main(directory):
    record = json.loads((HERE/'artifacts.json').read_text())
    files = record['files']
    assert len(files) == 11 and len({f['name'] for f in files}) == 11
    for item in files:
        assert Path(item['name']).name == item['name']
        path = directory/item['name']
        assert path.is_file() and not path.is_symlink() and path.stat().st_size == item['bytes'], path
        assert digest(path) == item['sha256'], path
    print('Verified all 11 local download digests')
    check_addons(directory, record)
    for item in files:
        if item['name'].startswith('safecloud-jet-'):
            verify_content(directory/item['name'], 'jet', item['name'])
    check_windows(directory)
    for arch in ['arm64','x64']:
        check_linux(directory, arch)
        check_mac(directory, arch)
    print('Verified the program and all shared resources for each Client and Jet')


if __name__ == '__main__':
    if len(sys.argv)!=2 or not __debug__:
        sys.exit('Usage with Python checks enabled: python3 verify-downloads.py path/to/Downloads')
    main(Path(sys.argv[1]))
