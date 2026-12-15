#!/usr/bin/env python3
"""Run two independent Linux kernels on a private cable without root or KVM."""
import concurrent.futures
import glob
import lzma
import os
from pathlib import Path
import re
import shutil
import socket
import subprocess
import tempfile
import time

BASE = Path(__file__).resolve().parent
REPO = BASE.parent.parent
SYSTEM = Path(os.environ.get('SC_LAB_SYSROOT', '/')).resolve()
TOOLS = SYSTEM / 'usr/bin'
KERNEL = Path(os.environ.get('SC_LAB_KERNEL') or next(
    iter(sorted(glob.glob(str(SYSTEM/'boot/vmlinuz-*-cloud-amd64')), reverse=True)), ''))
QEMU = TOOLS / 'qemu-system-x86_64'
NODE = Path(shutil.which('node')).resolve()
BINS = {'node': NODE, **{f'safecloud-{app}': REPO / f'dist/native/safecloud-{app}'
                         for app in ['client', 'jet']}}
GUESTS = (1, 2)


def install(src, dst, mode=0o755):
    dst.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(src, dst)
    dst.chmod(mode)


def prepare(root):
    for d in ['bin', 'usr/bin', 'tmp', 'dev', 'proc', 'sys', 'etc', 'run', 'home/guest']:
        (root/d).mkdir(parents=True, exist_ok=True)
    install(TOOLS/'busybox', root/'bin/busybox')
    (root/'bin/sh').symlink_to('busybox')
    (root/'etc/hosts').write_text('127.0.0.1 localhost\n')
    (root/'etc/passwd').write_text('root:x:0:0:root:/root:/bin/sh\nguest:x:1000:1000:guest:/home/guest:/bin/sh\n')
    (root/'etc/group').write_text('root:x:0:\nguest:x:1000:\n')
    install(BASE/'init', root/'init')
    libdir = SYSTEM / 'usr/lib/modules' / KERNEL.name.removeprefix('vmlinuz-')
    for name in ['failover', 'net_failover', 'virtio_net']:
        file = next(libdir.glob('**/'+name+'.ko*'))
        data = file.read_bytes()
        (root/(name+'.ko')).write_bytes(lzma.decompress(data) if file.suffix == '.xz' else data)
    executables = [Path('/usr/bin')/i for i in ['flock', 'prlimit', 'setpriv']]
    libs = set()
    for name, src in [(x.name, x) for x in executables] + list(BINS.items()):
        install(src, root/'usr/bin'/name)
        tree = subprocess.check_output(['ldd', src], text=True)
        libs.update(re.findall(r'(/[^\s]+)\s+\(0x', tree))
    for lib in libs:
        install(lib, root/lib.lstrip('/'))
    with open(root.parent/'common.cpio', 'wb') as out:
        archive(root, out)


def archive(root, stream):
    # newc archives can be concatenated. Keys for each VM live in a separate overlay.
    entries = b''.join(os.fsencode(f.relative_to(root))+b'\0' for f in sorted(root.rglob('*')))
    subprocess.run([TOOLS/'cpio', '--quiet', '--owner=0:0', '--null', '-o', '-H', 'newc'],
                   cwd=root, input=entries, stdout=stream, check=True)
    stream.flush()


def image(directory, member):
    root = directory/f'node{member}'
    initrd = directory/f'initrd{member}'
    shutil.copyfile(directory/'common.cpio', initrd)
    with initrd.open('ab') as file:
        archive(root, file)
    return initrd


def boot(path, n, cable):
    env = {'PATH': '/usr/bin:/bin', 'LC_ALL': 'C', 'HOME': str(path)}
    lib = SYSTEM / 'usr/lib/x86_64-linux-gnu'
    if SYSTEM != Path('/'):
        env.update(LD_LIBRARY_PATH=str(lib), QEMU_MODULE_DIR=str(lib/'qemu'))
    args = [QEMU, '-L', SYSTEM/'usr/share/qemu', '-bios', SYSTEM/'usr/share/seabios/bios-256k.bin',
            '-nodefaults', '-no-reboot', '-display', 'none', '-m', '3G', '-serial', 'stdio',
            '-smp', '2', '-cpu', 'max', '-accel', 'tcg', '-kernel', KERNEL, '-initrd', image(path, n),
            '-append', 'console=ttyS0 panic=-1 rdinit=/init quiet loglevel=3 member='+str(n),
            '-netdev', 'socket,id=wire,fd='+str(cable.fileno()),
            '-device', f'virtio-net-pci,netdev=wire,mac=52:54:00:00:00:0{n},romfile=']
    return subprocess.Popen(args, cwd=path, env=env, pass_fds=(cable.fileno(),),
                            stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                            stdin=subprocess.DEVNULL, text=True, errors='replace')


def run(path):
    if not KERNEL.is_file():
        raise RuntimeError('Select the Debian amd64 cloud kernel with SC_LAB_KERNEL')
    start = time.monotonic()
    prepare(path/'shared')
    subprocess.run([NODE, BASE/'provision.cjs', path], cwd=REPO, check=True)
    processes = {}
    cable = socket.socketpair()
    try:
        for n in GUESTS:
            processes[n] = boot(path, n, cable[n-1])
        for end in cable:
            end.close()
        def read(n, process):
            ok = False
            for line in process.stdout:
                value = line.strip()
                if value:
                    print(f'{time.monotonic()-start:6.1f}s host {n} | {value[:400]}', flush=True)
                    if value == f'SC_LAB_PASS_{n}':
                        ok = True
            if process.wait() or not ok:
                raise RuntimeError(f'Host {n} failed')
        with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
            jobs = [pool.submit(read, n, p) for n, p in processes.items()]
            try:
                for done in concurrent.futures.as_completed(jobs, timeout=900):
                    done.result()
            finally:
                for p in processes.values():
                    if p.poll() is None:
                        p.kill()
    finally:
        for end in cable:
            end.close()
        for p in processes.values():
            if p.poll() is None:
                p.kill()
            p.wait()
    print('Two-guest verification passed')


if __name__ == '__main__':
    os.umask(0o022)
    subprocess.run([NODE, '--test', BASE/'guest-json.test.cjs'], cwd=REPO, check=True)
    with tempfile.TemporaryDirectory(prefix='sc-kernels-') as directory:
        run(Path(directory))
