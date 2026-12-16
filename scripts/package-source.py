#!/usr/bin/env python3
"""Create a self-contained source checkout, including relocatable Git metadata.

Only commits reachable from HEAD and the specific dependency commits go into
the release. Do not archive a developer's working directory or .git directory.
"""

import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import zipfile

ROOT = Path(__file__).resolve().parent.parent
DEPS = json.loads((ROOT / 'upstreams.lock.json').read_text())['dependencies']
PLATFORM = Path(DEPS['qbix-platform']['path'])
NESTED = ['platform/plugins/Users', 'platform/plugins/Streams']
ENV = {k: v for k, v in os.environ.items() if not k.startswith('GIT_')}
ENV.update(GIT_CONFIG_NOSYSTEM='1', GIT_CONFIG_GLOBAL=os.devnull,
           GIT_TERMINAL_PROMPT='0', GIT_LFS_SKIP_SMUDGE='1', LC_ALL='C')


def git(cwd, *args):
    return subprocess.check_output(['git', '-c', 'core.autocrlf=false', '-C', str(cwd), *args],
                                   env=ENV, text=True).strip()


def check(repo, commit):
    if git(repo, 'rev-parse', 'HEAD') != commit:
        raise ValueError(f'Wrong revision in {repo}')
    if git(repo, 'status', '--porcelain', '--untracked-files=no'):
        raise ValueError(f'Modified files in {repo}')


def checkout(src, dst, commit, main=False):
    check(src, commit)
    dst.mkdir(exist_ok=True, parents=True)
    git(dst, 'init', '--quiet', '--template=', '--initial-branch=safecloud-5.0')
    # No hooks, copied remotes, local credential configuration or reflogs.
    git(dst, 'config', 'core.logAllRefUpdates', 'false')
    if not main:
        # Upstream Users includes three legacy, absolute icon symlinks. Retain
        # their exact Git blobs as text even on machines supporting symlinks.
        git(dst, 'config', 'core.symlinks', 'false')
    opts = [] if main else ['--depth=1', '--update-shallow']
    git(dst, 'fetch', '--no-tags', '--no-write-fetch-head', '--no-recurse-submodules',
        '--no-auto-maintenance', '--quiet', *opts, str(src), commit)
    if main:
        git(dst, 'update-ref', 'refs/heads/safecloud-5.0', commit)
        git(dst, 'read-tree', '--reset', '-u', 'HEAD')
    else:
        git(dst, 'checkout', '--quiet', '--detach', commit)
    git(dst, 'config', '--unset', 'core.logAllRefUpdates')
    # Windows cannot report the POSIX executable bit. Keep the mode in the
    # index and the ZIP, but avoid false modifications after extraction.
    git(dst, 'config', 'core.filemode', 'false')
    git(dst, 'config', 'core.autocrlf', 'false')
    check(dst, commit)
    git(dst, 'fsck', '--full', '--no-dangling', '--no-progress')


def dependency(src, dst, name, locked=None):
    entry = git(src, 'ls-tree', 'HEAD', '--', name).split()
    if len(entry) != 4 or entry[:2] != ['160000', 'commit'] or entry[3] != name:
        raise ValueError(f'Missing Git submodule {name}')
    commit = entry[2]
    remote = git(src, 'config', '-f', '.gitmodules', '--get', f'submodule.{name}.url')
    if locked and (commit != locked['revision'] or remote != locked['repository']
                   or git(src/name, 'rev-parse', 'HEAD^{tree}') != locked['tree']):
        raise ValueError(f'Dependency pin mismatch for {name}')
    if not remote.startswith('https://github.com/') or '@' in remote:
        raise ValueError(f'Expected a public repository URL for {name}')
    checkout(src/name, dst/name, commit)
    git(dst/name, 'remote', 'add', 'origin', remote)
    git(dst, 'submodule', 'init', '--quiet', '--', name)
    git(dst, 'submodule', 'absorbgitdirs', '--', name)
    pointer = (dst/name/'.git').read_text()
    if not pointer.startswith('gitdir: ../'):
        raise ValueError(f'Non-relocatable Git submodule {name}')
    check(dst/name, commit)
    print(f'{name} {commit}')


def verify_modes(archive, project):
    repos = [project] + [project / dep['path'] for dep in DEPS.values()]
    repos.extend(project / PLATFORM / name for name in NESTED)
    checked = executable = 0
    for repo in repos:
        for item in git(repo, 'ls-files', '--stage', '-z').split('\0'):
            if not item:
                continue
            header, name = item.split('\t', 1)
            mode = header.split(' ', 1)[0]
            if mode == '160000':
                continue  # gitlink
            member = (repo / name).relative_to(project.parent).as_posix()
            actual = archive.getinfo(member).external_attr >> 16
            if bool(actual & 0o100) != (mode == '100755'):
                raise ValueError(f'ZIP executable bit differs from Git for {member}')
            executable += mode == '100755'
            checked += 1
    print(f'Checked {checked} tracked file modes, including {executable} executable files')


def package(output):
    if git(ROOT, 'rev-parse', '--is-shallow-repository') != 'false':
        raise ValueError('The release requires a full main repository checkout')
    rev = git(ROOT, 'rev-parse', 'HEAD')
    check(ROOT, rev)
    print(f'Safecloud {rev}')
    with tempfile.TemporaryDirectory(prefix='sc-archive-') as work:
        project = Path(work)/'Safecloud'
        checkout(ROOT, project, rev, main=True)
        for item in DEPS.values():
            dependency(ROOT, project, item['path'], item)
        for name in NESTED:
            dependency(ROOT/PLATFORM, project/PLATFORM, name)
        gitdir = project/'.git/modules'/DEPS['intercloud']['path']/'info'
        gitdir.mkdir(exist_ok=True)
        (gitdir/'exclude').write_text('/node_modules/\n')
        check(project, rev)
        if git(project, 'status', '--porcelain'):
            raise ValueError('Unexpected untracked files in release')
        output.parent.mkdir(exist_ok=True, parents=True)
        with tempfile.NamedTemporaryFile(dir=output.parent, delete=False) as handle:
            temporary = Path(handle.name)
        try:
            with zipfile.ZipFile(temporary, 'w', compression=zipfile.ZIP_DEFLATED, compresslevel=6) as archive:
                for f in sorted(project.rglob('*')):
                    if f.is_symlink() or not (f.is_file() or f.is_dir()):
                        raise ValueError(f'Unexpected file type in archive: {f}')
                    if f.name == 'config' and '.git' in f.parts and f.is_file():
                        text = f.read_text()
                        if str(ROOT) in text or work in text or 'extraheader' in text.lower():
                            raise ValueError('Non-relocatable Git configuration')
                    archive.write(f, f.relative_to(work))
            with zipfile.ZipFile(temporary) as archive:
                verify_modes(archive, project)
                if archive.testzip() is not None:
                    raise ValueError('Corrupt ZIP')
                print(f'{len(archive.namelist())} entries, {temporary.stat().st_size} bytes')
            temporary.replace(output)
        finally:
            temporary.unlink(missing_ok=True)
    print(output)


if __name__ == '__main__':
    if len(sys.argv) > 2:
        raise SystemExit('Usage: python3 scripts/package-source.py [path/to/Safecloud-VERSION.zip]')
    if len(sys.argv) == 2:
        package(Path(sys.argv[1]).resolve())
    else:
        version = json.loads((ROOT / 'package.json').read_text())['version']
        package((ROOT / 'dist' / f'Safecloud-{version}.zip').resolve())
