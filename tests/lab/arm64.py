#!/usr/bin/env python3
"""Boot the extracted Linux ARM64 desktop binaries without KVM or a network."""
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tarfile
import tempfile
import time
import threading

BASE = Path(__file__).resolve().parent
REPO = BASE.parent.parent
SYSTEM = Path(os.environ.get('SC_LAB_SYSROOT', '/')).resolve()
ARM = Path(os.environ['SC_ARM64_SYSROOT']).resolve()
NODE = Path(os.environ['SC_ARM64_NODE']).resolve()
CPIO = os.environ.get('SC_ARM64_CPIO', 'cpio')
QEMU = os.environ.get('SC_ARM64_QEMU', 'qemu-system-aarch64')


def install(src, dst):
    dst.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(src, dst)
    dst.chmod(0o755)


def build(path, archive):
    root = path / 'root'
    for directory in ['dev', 'tmp', 'sys', 'proc', 'run', 'bin', 'etc', 'usr/bin', 'opt/Safecloud', 'home/guest']:
        (root / directory).mkdir(parents=True)
    install(ARM/'usr/bin/busybox', root/'bin/busybox')
    (root/'bin/sh').symlink_to('busybox')
    install(BASE/'arm64-init', root/'init')
    (root/'etc/hosts').write_text('127.0.0.1 localhost\n')
    (root/'etc/passwd').write_text('root:x:0:0:root:/root:/bin/sh\nguest:x:1000:1000:guest:/home/guest:/bin/sh\n')
    (root/'etc/group').write_text('root:x:0:\nguest:x:1000:\n')
    install(NODE, root/'usr/bin/node')
    for name in ('flock', 'prlimit', 'setpriv'):
        install(ARM/'usr/bin'/name, root/'usr/bin'/name)
    for name in ('ld-linux-aarch64.so.1', 'libc.so.6', 'libm.so.6', 'libdl.so.2', 'libstdc++.so.6',
                 'libpthread.so.0', 'libgcc_s.so.1', 'libsmartcols.so.1', 'libcap-ng.so.0'):
        install(ARM/'usr/lib/aarch64-linux-gnu'/name, root/'lib'/name)
    with tarfile.open(archive) as stream:
        for exe in ('safecloud-jet', 'safecloud-client'):
            item = stream.getmember('Safecloud/'+exe)
            if not item.isfile() or item.mode & 0o111 != 0o111:
                raise RuntimeError(f'Expected executable {exe}')
            dst = root/'opt/Safecloud'/exe
            with stream.extractfile(item) as src, dst.open('wb') as f:
                shutil.copyfileobj(src, f)
            dst.chmod(0o755)
    dest = root/'home/guest'
    shutil.copytree(REPO/'examples/activities/counter', dest/'counter')
    args = [str(REPO/'node_modules/esbuild/bin/esbuild'), str(BASE/'arm64-guest.cjs'),
            '--bundle', '--platform=node', '--format=cjs', '--target=node22', '--outfile='+str(dest/'test.cjs')]
    # esbuild's bin may be the native executable or a JS launcher.
    subprocess.run(args, cwd=REPO, check=True)
    entries = b''.join(os.fsencode(f.relative_to(root))+b'\0' for f in sorted(root.rglob('*')))
    with open(path/'initrd', 'wb') as image:
        subprocess.run([CPIO, '--quiet', '--owner=0:0', '--null', '-o', '-H', 'newc'],
                       cwd=root, input=entries, stdout=image, check=True)


def run(path, archive):
    kernel = next(iter(sorted((ARM/'boot').glob('vmlinuz-*-cloud-arm64'), reverse=True)), None)
    if not kernel:
        raise RuntimeError('Provide a Debian ARM64 cloud kernel in SC_ARM64_SYSROOT/boot')
    start = time.monotonic()
    build(path, archive)
    env = {'PATH': os.environ['PATH'], 'LC_ALL': 'C', 'HOME': str(path)}
    if SYSTEM != Path('/'):
        lib = SYSTEM/'usr/lib/x86_64-linux-gnu'
        env.update(LD_LIBRARY_PATH=str(lib), QEMU_MODULE_DIR=str(lib/'qemu'))
    args = [QEMU, '-L', SYSTEM/'usr/share/qemu', '-nodefaults', '-no-reboot', '-display', 'none',
            '-m', '3G', '-serial', 'stdio', '-smp', '2', '-machine', 'virt', '-cpu', 'max',
            '-accel', 'tcg', '-nic', 'none', '-kernel', kernel, '-initrd', path/'initrd',
            '-append', 'console=ttyAMA0 panic=-1 rdinit=/init quiet loglevel=3']
    with subprocess.Popen(args, cwd=path, env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                          stdin=subprocess.DEVNULL, text=True, errors='replace') as process:
        timer = threading.Timer(600, process.kill)
        timer.start()
        ok = False
        try:
            for line in process.stdout:
                value = line.strip()
                if value:
                    print(f'{time.monotonic()-start:6.1f}s | {value[:360]}', flush=True)
                    if value == 'SC_ARM64_PASS':
                        ok = True
            if process.wait() or not ok:
                raise RuntimeError('ARM64 release test failed')
        finally:
            timer.cancel()
            if process.poll() is None:
                process.kill()


if __name__ == '__main__':
    os.umask(0o022)
    with tempfile.TemporaryDirectory(prefix='sc-arm64-') as folder:
        run(Path(folder), Path(sys.argv[1] if len(sys.argv) == 2 else 'dist-desktop/Safecloud-linux-arm64.tar.gz'))
