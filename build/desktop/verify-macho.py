"""Check thin Mach-O SEA structure and every ad hoc signature page on Linux.

Ad hoc has no CMS identity. This is a build integrity check. Only Apple can
assess Gatekeeper policy, and native runners separately run codesign --strict.
"""
import hashlib
from pathlib import Path
import struct
import sys

def check(path, arch, blob=None):
    b = path.read_bytes()
    magic, cpu, _, kind, commands = struct.unpack_from('<5I', b)
    assert magic == 0xFEEDFACF and kind == 2
    assert cpu == {"arm64": 0x100000C, "x64": 0x1000007}[arch]
    assert b'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2:1' in b
    p, sig, sea = 32, None, None
    for _ in range(commands):
        cmd, size = struct.unpack_from('<II', b, p)
        assert size >= 8
        if cmd == 0x1D:
            sig, length = struct.unpack_from('<II', b, p + 8)
            assert sig + length == len(b)
        if cmd == 0x19 and b[p+8:p+24].rstrip(b'\0') == b'NODE_SEA':
            section = p+72
            assert b[section:section+16].rstrip(b'\0') in (b'__NODE_SEA_BLOB', b'NODE_SEA_BLOB')
            n, start = struct.unpack_from('<QI', b, section + 40)
            sea = b[start:start+n]
            assert sea[:4] == b'\x20\xda\x43\x01'
            if blob:
                assert sea == blob.read_bytes()
        p += size
    assert sea and sig and sig > p
    magic, length, count = struct.unpack_from('>3I', b, sig)
    assert magic == 0xFADE0CC0 and sig + length <= len(b)
    slots = {}
    for i in range(count):
        tag, offset = struct.unpack_from('>II', b, sig+12+i*8)
        size = struct.unpack_from('>I', b, sig+offset+4)[0]
        assert offset + size <= length
        slots[tag] = b[sig+offset:sig+offset+size]
    cd = slots[0]
    magic, size, _, flags, base, _, n_special, n_pages, limit, n, algorithm, _, power = struct.unpack_from('>9I4B',cd)
    assert magic == 0xFADE0C02 and size == len(cd) and flags & 2
    assert limit == sig and n == 32 and algorithm == 2 and power in (12,14)
    step = 1 << power
    def digest(s):
        return hashlib.sha256(s).digest()
    assert n_pages == (limit + step - 1) // step
    for i, off in enumerate(range(0,limit,step)):
        assert digest(b[off:min(off+step,limit)]) == cd[base+i*n:base+(i+1)*n]
    contents = path.parent.parent
    if (contents/'Info.plist').exists() and path.name == 'Safecloud':
        slots[1] = (contents/'Info.plist').read_bytes()
        slots[3] = (contents/'_CodeSignature/CodeResources').read_bytes()
        assert n_special >= 3
    for i in range(1,n_special+1):
        want = digest(slots[i]) if i in slots else bytes(n)
        assert cd[base-i*n:base-(i-1)*n] == want
    print(path.name, arch, 'SEA and', n_pages, 'ad hoc SHA-256 pages verified')
    return digest(cd)

if __name__ == '__main__':
    if not __debug__:
        raise RuntimeError('Python assertions must be enabled')
    check(Path(sys.argv[1]), sys.argv[2], Path(sys.argv[3]) if len(sys.argv)>3 else None)
