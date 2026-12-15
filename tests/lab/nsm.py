#!/usr/bin/env python3
"""Exercise the Linux /dev/nsm transport, never accept an emulated identity."""
import lzma
import os
from pathlib import Path
import re
import subprocess
import tempfile

from linux import KERNEL, SYSTEM, TOOLS, NODE, REPO, BASE, QEMU, install, archive

QEMU_NSM = Path(os.environ.get('SC_NSM_QEMU', QEMU)).resolve()
init = """#!/bin/sh
set -eu
/bin/busybox --install -s /bin
export PATH=/usr/bin:/bin HOME=/guest NODE_NO_WARNINGS=1
mount -t devtmpfs devtmpfs /dev
mount -t proc proc /proc
mount -t sysfs sysfs /sys
ip link set lo up
insmod /nsm.ko
cd /guest
if test -c /dev/nsm && node examples/providers/check.cjs; then
    echo SC_NSM_TRANSPORT_PASS
else
    echo SC_NSM_TRANSPORT_FAIL
fi
poweroff -f
"""


def build(root):
    for name in ['dev', 'proc', 'sys', 'tmp', 'etc', 'guest/examples/providers']:
        (root/name).mkdir(parents=True)
    (root/'init').write_text(init)
    (root/'init').chmod(0o755)
    install(TOOLS/'busybox', root/'bin/busybox')
    (root/'bin/sh').symlink_to('busybox')
    helper = REPO/'dist/nitro/safecloud-nsm'
    install(helper, root/'guest/dist/nitro/safecloud-nsm')
    install(NODE, root/'usr/bin/node')
    for exe in [helper, NODE]:
        tree = subprocess.check_output(['ldd', exe], text=True)
        for lib in re.findall(r'(/[^\s]+)\s+\(0x', tree):
            install(lib, root/lib.lstrip('/'))
    libdir = SYSTEM/'usr/lib/modules'/KERNEL.name.removeprefix('vmlinuz-')
    module = next(libdir.glob('**/nsm.ko*'))
    data = module.read_bytes()
    (root/'nsm.ko').write_bytes(lzma.decompress(data) if module.suffix == '.xz' else data)
    for name in ['owner', 'host']:
        subprocess.run(['openssl', 'req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256',
                        '-days', '1', '-nodes', '-subj', '/CN='+name,
                        '-addext', 'subjectAltName=IP:127.0.0.1', '-keyout', name+'.key', '-out', name+'.crt'],
                       cwd=root/'guest', check=True, stderr=subprocess.PIPE)
    subprocess.run([REPO/'node_modules/.bin/esbuild', BASE/'nsm-guest.cjs', '--bundle', '--platform=node',
                    '--outfile='+str(root/'guest/examples/providers/check.cjs')], check=True)


def main():
    with tempfile.TemporaryDirectory(prefix='sc5-nsm-') as tmp:
        parent = Path(tmp)
        env = {'PATH': '/usr/bin:/bin', 'LC_ALL': 'C', 'HOME': tmp}
        if SYSTEM != Path('/'):
            lib = SYSTEM/'usr/lib/x86_64-linux-gnu'
            env.update(LD_LIBRARY_PATH=str(lib), QEMU_MODULE_DIR=str(lib/'qemu'))
        devices = subprocess.check_output([QEMU_NSM, '-device', 'help'], env=env, text=True)
        if 'virtio-nsm-pci' not in devices:
            raise SystemExit('Requires QEMU with virtio-nsm-pci and libcbor support')
        root = parent/'root'
        build(root)
        initrd = parent/'guest.cpio'
        with initrd.open('wb') as stream:
            archive(root, stream)
        args = [QEMU_NSM, '-L', SYSTEM/'usr/share/qemu', '-bios', SYSTEM/'usr/share/seabios/bios-256k.bin',
                '-machine', 'pc', '-nodefaults', '-no-reboot', '-display', 'none', '-m', '1G', '-serial', 'stdio',
                '-smp', '2', '-cpu', 'max', '-accel', 'tcg', '-kernel', KERNEL, '-initrd', initrd,
                '-append', 'console=ttyS0 panic=-1 rdinit=/init quiet loglevel=3', '-nic', 'none',
                '-device', 'virtio-nsm-pci,module-id=safecloud-emulator']
        result = subprocess.run(args, env=env, cwd=tmp, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                                stderr=subprocess.STDOUT, timeout=180, text=True, errors='replace')
        print(result.stdout[-3500:])
        if result.returncode or 'SC_NSM_TRANSPORT_PASS' not in result.stdout.splitlines():
            raise SystemExit('Transport test failed')
        print('Only device I/O and refusal tested. Hardware attestation is still blocked.')


if __name__ == '__main__':
    main()
