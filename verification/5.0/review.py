#!/usr/bin/env python3
"""Offline index for the evidence shipped with Safecloud 5.0.

This checks consistency within a trusted checkout. It cannot authenticate that
checkout, rerun the tests, or validate the private logs from their digests.
"""

import argparse
import hashlib
import json
from pathlib import Path
import re
import sys
import zipfile

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent


def require(condition, message):
    if not condition:
        raise ValueError(message)


def digest(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def read(name, revision=None):
    record = json.loads((HERE / (name + '.json')).read_bytes())
    if revision:
        require(record['revision'] == revision, f'Unexpected revision in {name}.json')
    return record


def passing(rows, field, count):
    checks = {row[field]: row for row in rows}
    require(len(rows) == len(checks) == count, f'Expected {count} different checks')
    for name, row in checks.items():
        require(row['status'] == 0 and not row['signal'], f'Failed check {name}')
        require(re.fullmatch('[0-9a-f]{64}', row['sha256']), f'Invalid log digest for {name}')
    return checks


def validate_index(groups, checks, expected):
    require(set(groups) == expected, 'Unexpected milestone or workstream list')
    for number, block in groups.items():
        refs = block['checks']
        require(refs and len(set(refs)) == len(refs), f'Empty or repeated check in {number}')
        require(set(refs) <= checks.keys(), f'Unknown check in {number}')
        for name in block.get('files', []):
            require((ROOT / name).is_file(), f'Missing test file {name}')


def rehearsal(run, name, size, workflow):
    require(run['workflowSha256'] == workflow, f'The workflow differs from {name}')
    steps = run['steps']
    require(len(steps) == size and len({s['name'] for s in steps}) == size,
            f'Incomplete rehearsal in {name}')
    for step in steps:
        require(step['status'] == 0 and re.fullmatch('[0-9a-f]{64}', step['sha256']),
                f'Failed step or invalid log digest in {name}')


def check_arm_build(revision, downloads):
    build = read('arm-build', revision)
    require(build['desktop'] in downloads and build['desktop']['name'] == 'Safecloud-linux-arm64.tar.gz'
            and build['standalone'] in downloads and build['standalone']['name'] == 'safecloud-jet-linux-arm64',
            'Different ARM build downloads')
    tools = build['tools']
    require(tools['platform'] == 'linux-arm64' and tools['user'] == 1000 and
            tools['node'] == (ROOT / '.node-version').read_text().strip(),
            'Unexpected ARM build platform')
    paths = {'.node-version', 'package-lock.json', 'upstream/intercloud/package-lock.json',
             'scripts/release-assets.cjs', 'scripts/build-native.cjs', 'build/desktop/package-linux.sh',
             'tests/desktop_packaged_5.js', 'tests/desktop_release_5.test.js', 'tests/lab/arm64-guest.cjs'}
    require(build['sourceSha256'] == {name: digest(ROOT / name) for name in paths},
            'Different ARM build inputs')
    programs = build['guestPrograms']
    require(set(programs) == {'safecloud-client', 'safecloud-jet'} and
            all(row['bytes'] > 0 and re.fullmatch('[a-f0-9]{64}', row['sha256'])
                for row in programs.values()) and
            programs['safecloud-jet'] == {k: build['standalone'][k] for k in ('bytes', 'sha256')},
            'Unexpected ARM build results')
    stages = ['BOOT', 'OWNER', 'SOURCE', 'ENV', 'PINS', 'PROGRAMS', 'DIGESTS', 'DESKTOP',
              'INSTALLED', 'STAGED', 'WORKER', 'PASS']
    require(build['trial']['stages'] == stages and
            re.fullmatch('[a-f0-9]{64}', build['trial']['logSha256']),
            'Incomplete ARM build checks')


def check_mac_cms(revision, downloads):
    record = read('mac-cms', revision)
    require(record['linux'] and record['temporaryOnly'] and not record['developerID']
            and not record['notarized'] and not record['trustedTimestamp'],
            'Unexpected Mac signing scope')
    paths = {'scripts/sign-release.sh', 'build/desktop/node-entitlements.plist',
             'build/desktop/package-macos.sh'}
    require(record['inputs'] == [item for item in downloads if '-macos-' in item['name']] and
            record['source'] == {name: digest(ROOT / name) for name in paths} and
            record['addonManifestSha256'] == digest(HERE / 'addons.json') and
            record['programManifestSha256'] == digest(HERE / 'programs.json'),
            'Different Mac signing inputs')
    trials = record['signedTestFiles']
    require(set(trials) == {'arm64', 'x64'}, 'Different Mac architectures')
    pages = 0
    for arch, files in trials.items():
        require(set(files) == {'client', 'jet', 'sodium-native.node', 'udx-native.node'},
                f'Missing Mac files for {arch}')
        for name, entry in files.items():
            require(entry['pages'] > 0 and entry['cms'] and entry['runtime'] and entry['rejectedChange']
                    and entry['jit'] == (name in {'client', 'jet'})
                    and all(re.fullmatch('[0-9a-f]{64}', entry[k]) for k in ['sha256', 'directory']),
                    f'Mac signing trial changed for {arch} {name}')
            pages += entry['pages']
    require(pages == 134143, 'Unexpected code page count')


def check_runners(revision, config):
    snapshot = read('workflow-runners', revision)
    version = (ROOT / '.node-version').read_text().strip()
    labels = [{'target': row['target'], 'runner': row['runner']} for row in snapshot['targets']]
    require(len(labels) == 5 and labels == config['labels'] and
            snapshot['workflowSha256'] == config['workflowSha256'] and
            version == snapshot['nodeVersions']['selected'], 'Workflow runner inventory differs')
    for row in snapshot['targets']:
        system, arch = row['target'].split('-')
        node = {'macos': 'darwin', 'linux': 'linux', 'windows': 'win32'}[system]
        suffix = '.7z' if node == 'win32' else '.tar.gz'
        require(row['node'] == f'node-{version}-{node}-{arch}{suffix}' and
                row['architecture'] == arch and re.fullmatch('[0-9a-f]{40}', row['readmeGitBlob']),
                'Unexpected runner architecture or Node package')


def check_assets(revision, test_revision):
    workflow = digest(ROOT / '.github/workflows/release.yml')
    rehearsal(read('workflow-linux', revision), 'Linux workflow', 11, workflow)
    source = read('workflow-source', revision)
    rehearsal(source, 'source workflow', 3, workflow)
    archive = source['portableArchive']
    rehearsal(archive, 'updated source workflow', 3, workflow)
    windows = read('windows-build', revision)
    require(windows['archiveFix'] == archive['revision'], 'Different archive revisions')
    for name, field in [('scripts/package-source.py', 'packagerSha256'), ('BUILDING.md', 'buildGuideSha256')]:
        require(digest(ROOT / name) == windows['source'][field], f'Changed {name}')
    pack = windows['packaging']
    for name, field in [('build/desktop/package-windows.ps1', 'packagerSha256'),
                        ('scripts/release-assets.cjs', 'stagerSha256')]:
        require(digest(ROOT / name) == pack[field], f'Changed {name}')
    require(windows['verification']['programManifestSha256'] == digest(HERE / 'programs.json'),
            'Changed program manifest')
    platforms = read('platforms', revision)
    check_runners(test_revision, platforms['workflow'])
    require(platforms['workflow']['workflowSha256'] == workflow, 'Platform workflow mismatch')
    require(platforms['artifactManifestSha256'] == digest(HERE / 'artifacts.json'),
            'Changed artifact manifest')
    downloads = read('artifacts', revision)['files']
    require(len({item['name'] for item in downloads}) == len(downloads) == 11, 'Unexpected downloads')
    check_arm_build(revision, downloads)
    programs = read('programs', revision)
    for role, count in [('jet', 901), ('client', 10)]:
        program = programs[role]
        require(program['sharedAssets'] == count, f'Unexpected asset count for {role}')
        for key in ['programSha256', 'sharedAssetsSha256']:
            require(re.fullmatch('[0-9a-f]{64}', program[key]), f'Invalid {role} digest')
    libraries = read('addons', revision)['entries']
    jets = {item['name'] for item in downloads if item['name'].startswith('safecloud-jet-')}
    expected = {(jet, lib) for jet in jets for lib in ['sodium-native', 'udx-native']}
    require(len(libraries) == len(expected) == 10 and
            {(row['program'], row['module']) for row in libraries} == expected,
            'Unexpected native library list')
    check_mac_cms(revision, downloads)
    gallery = read('screenshots', test_revision)
    require(gallery['additionalWindowsFirefox']['revision'] == read('registered-firefox')['revision'],
            'Different Windows launch revision')
    captures = gallery['files']
    jet = gallery['additionalJetRun']
    expected = {f'{name}-{width}.png' for name in ['jet', 'drop-setup'] for width in [390, 1440]}
    require(set(jet['files']) == set(jet['initial']) == expected and
            jet['program'] == 'safecloud-jet-linux-x64' and jet['test'] == 'tests/sea_smoke_5.js' and
            all(re.fullmatch('[0-9a-f]{64}', h) for h in [*jet['initial'].values(), jet['logSha256']]),
            'Incomplete Jet browser trial')
    directory = HERE / 'screenshots'
    require(len(captures) == 77 and set(captures) == {p.name for p in directory.iterdir()},
            'Screenshot list changed')
    for filename, entry in captures.items():
        require(digest(directory / filename) == entry['sha256'], f'Changed screenshot {filename}')
    backups = read('backup-portability', revision)
    require(len(backups['packages']) == 2 and all(row in downloads for row in backups['packages']),
            'Backup package mismatch')
    phases = backups['phases']
    require([p['platform'] for p in phases] == ['linux-out', 'windows', 'linux-in'],
            'Missing backup portability test')
    for phase in phases:
        image = 'backup-' + phase['platform'] + '.png'
        require(phase['restoredCaptureSha256'] == captures[image]['sha256'],
                f'Missing backup evidence for {image}')
    sql = read('sql-platforms', revision)
    require(len(sql['packages']) == 2 and all(row in downloads for row in sql['packages']),
            'SQL package mismatch')
    for script in ['tests/safedb/client-mysql.cjs', 'examples/safedb/orders.php',
                   'verification/5.0/DbConsole.cs']:
        require(digest(ROOT / script) == sql['scripts'][script], f'Changed SQL test {script}')
    win = sql['windowsX64']
    repeat = win['repeatedRun']
    host = (ROOT / 'tests/safedb/client-mysql.cjs').read_text(encoding='utf-8')
    copy = host.replace(repeat['original'], repeat['replacement'])
    require(host != copy and hashlib.sha256(copy.encode()).hexdigest() == repeat['testSha256'],
            'Unexpected Wine SQL adaptation')
    console = win['dedicatedConsole']['results']
    arm = sql['linuxArm64']['results']
    checks = repeat['results']
    require(len(arm) == 2 and len(checks) == len(console) == 6 and arm == [checks[0], checks[-1]] and
            all(x.startswith('PASS ') for x in checks + console) and
            sum('Ctrl-C clean exit' in x for x in console) == 2 and
            all(re.fullmatch('[0-9a-f]{64}', run['logSha256']) for run in
                [sql['linuxArm64'], win['firstRun'], repeat, win['dedicatedConsole']]),
            'Missing supplementary SQL results')
    engines = read('browser-engines', revision)
    for script, expected in engines['scripts'].items():
        require(digest(ROOT / script) == expected, f'Changed browser test {script}')
    tests = engines['attempts']
    require([row['engine'] for row in tests] == ['firefox'] * 3 + ['webkit'] * 3 and
            all(row['passed'] and not row['signal'] and row['status'] == 0 for row in tests),
            'Incomplete or failed supplementary browser checks')
    exchange = engines['exchange']['phases']
    require([row['engine'] for row in exchange] == ['firefox', 'webkit', 'chromium', 'firefox'] and
            [row['verifiedFiles'] for row in exchange] == [0, 3, 3, 3] and
            [row['invalidImportsRejected'] for row in exchange] == [0, 2, 2, 2] and
            all(row['cleanExit'] for row in exchange), 'Incomplete browser exchange')
    return len(captures)


def show(number, group, records, details):
    suffix = ' [external check pending]' if 'external' in group else ''
    print(f"{number:>3}  {group['name']}{suffix}")
    if details:
        for key in group['checks']:
            row = records[key]
            ms = row['ms'] if 'ms' in row else row['durationMs']
            print(f'     {key}  {ms / 1000:.2f} s')
        for path in group.get('files', []):
            print('    ', path)
    if 'external' in group:
        print('    ', group['external'])


def check_launch_and_release(directory, details):
    """Compare the launch and workflow records with the expected download set."""
    assets = {row['name']: row['sha256'] for row in read('artifacts')['files']}
    extra = details['supplementary']
    portable = 'Safecloud-windows-x64-beta-portable.zip'
    setup = 'Safecloud-windows-x64-beta-Setup.exe'
    wizard = extra['windowsInteractiveSetup']
    require(wizard['setup'] == setup and wizard['setupSha256'] == assets[setup] and
            wizard['portableSha256'] == assets[portable], 'Different installer trial inputs')
    trials = wizard['trials']
    require(len(trials) == 2, 'Incomplete installer trials')
    for trial, selected in zip(trials, (True, False)):
        require(trial['launchSelected'] is selected and trial['browserDispatched'] is selected and
                ('eventsAfterFinish' in trial) == selected and len(trial['passedChecks']) == 6,
                'Unexpected installer launch result')
        dialog = 'finish' if selected else 'unchecked'
        screenshot = HERE / 'screenshots' / f'windows-{dialog}.png'
        require(trial['dialogSha256'][dialog] == digest(screenshot),
                f'Different installer screenshot for {dialog}')
    recordings = {
        'Safecloud-5.0-Launch-Linux.mp4': 'Safecloud-linux-x64.tar.gz',
        'Safecloud-5.0-Launch-Windows-Wine.mp4': portable,
    }
    films = extra['launchRecordings']
    require(len(films) == len(recordings) and {f['file'] for f in films} == recordings.keys(),
            'Unexpected launch recordings')
    for film in films:
        name = film['file']
        events = film['eventsFromRecorderStart']
        moments = [event['ms'] for event in events]
        require(film['archive'] == recordings[name] and film['archive'] in assets and
                re.fullmatch('[0-9a-f]{64}', film['sha256']) and film['frames'] > 0 and
                len(events) == 6 and sorted(set(moments)) == moments and
                0 < moments[0] < moments[-1] < film['durationSeconds'] * 1000 and
                events[-1]['step'] == 'Quit cleared the instance file and closed the listener',
                f'Incomplete launch record for {name}')
        path = directory / name
        if path.exists():
            require(path.stat().st_size == film['bytes'] and digest(path) == film['sha256'],
                    f'Launch recording mismatch for {name}')
    # CI builds native Mac apps. The local Mac archives use distinct names.
    published = extra['publicationDryRun']
    expected = {name.replace('-cross', '') for name in assets} | {'Safecloud-5.0.zip', 'checksums.txt'}
    require(published['revision'] == details['revision'] and
            published['workflowSha256'] == details['releaseWorkflowSha256'] and
            published['taggedPushOnly'] and published['checksBeforePublishing'] and
            set(published['assetNames']) == expected and
            len(published['assetNames']) == published['assetCount'] == len(expected),
            'Unexpected release workflow inputs')
    outcomes = [(case['recorderReached'], case['shellExit']) for case in published['cases']]
    require(outcomes == [(True, 0), (False, 1), (False, 1), (False, 1), (True, 61)],
            'Unexpected release dry run results')


def verify_tagged_linux(details, revision):
    trial = details['source']['taggedLinux']
    require(trial['revision'] == revision and trial['tag'] == 'v5.0.0-rc.1' and
            trial['shallow'] and trial['clean'], 'Different Linux release checkout')
    rehearsal(trial, 'Linux release workflow', 12, details['releaseWorkflowSha256'])
    require([step['step'] for step in trial['steps']] == [3, 4, 5, 6, 7, 9, 10, 11, 12, 13, 14, 17],
            'Unexpected Linux release steps')
    tools = trial['browser']
    package = json.loads((ROOT / 'package.json').read_bytes())
    require(tools['playwright'] == package['devDependencies']['playwright'] and
            tools['version'] == '145.0.7632.6' and tools['systemOverride'] is False,
            'Unexpected Linux release browser')
    require(trial['rebuiltLinuxProgramsSha256'] == details['source']['cleanBuildsMatch'] and
            {item['name'] for item in trial['artifacts']} ==
            {'Safecloud-linux-x64.tar.gz', 'safecloud-jet-linux-x64'}, 'Different Linux release build')


def check_delivery(directory, runs):
    # The exact output ZIP cannot contain its own digest. This optional
    # companion is for the separately supplied, locally tested delivery only.
    details = json.loads((directory / 'Safecloud-5.0-verified.json').read_bytes())
    archive = directory / 'Safecloud-5.0.zip'
    require(details['archive'] == archive.name and details['archiveBytes'] == archive.stat().st_size
            and details['archiveSha256'] == digest(archive), 'Delivery archive mismatch')
    require(details['runtimeRevision'] == read('artifacts')['revision'] and
            details['primaryTestRevision'] == runs['revision'], 'Different runtime or test revision')
    for key, path in [('releaseWorkflowSha256', ROOT / '.github/workflows/release.yml'),
                      ('releaseReportSha256', HERE / 'report.md'),
                      ('downloadManifestSha256', HERE / 'artifacts.json'),
                      ('packagerSha256', ROOT / 'scripts/package-source.py')]:
        require(details[key] == digest(path), f'Different delivery file {path.name}')
    revision = details['revision']
    require(re.fullmatch('[a-f0-9]{40}', revision), 'Invalid delivery revision')
    imports = details['git']
    require(imports['localPushAndClone'] and imports['historyChecked'] and imports['submodules'] == 6
            and imports['topLevelRemote'] is None, 'Missing Git import checks')
    for name in ['Safecloud-5.0-full.bundle', 'Safecloud-5.0-incremental.bundle']:
        bundle = directory / name
        if bundle.exists():
            require(digest(bundle) == imports['bundles'][name], f'Bundle mismatch for {name}')
    windows = details['source']['windowsUnderWine']
    require(windows['dotNetExtracted'] and windows['cleanGitCheckouts'] == 7 and windows['guides'] == 18,
            'Incomplete Windows extraction check')
    require(details['source']['cleanBuildsMatch'] == read('workflow-linux')['rebuiltLinuxProgramsSha256'],
            'Unexpected Linux rebuild results')
    tagged = details['source']['taggedPackaging']
    require(tagged['revision'] == revision, 'Unexpected tagged archive revision')
    rehearsal(tagged, 'tagged source workflow', 3, details['releaseWorkflowSha256'])
    verify_tagged_linux(details, revision)
    comparison = details['source']['browserRecovery']
    nav = read('browser-navigation')
    require(comparison['revision'] == nav['revision'] and comparison['affectedTests'] == nav['files'] and
            comparison['firefoxTrials'] == digest(HERE / 'registered-firefox.json') and
            comparison['firefoxScript'] == digest(HERE / 'test-default-firefox.cjs') and
            comparison['browserTrials'] == digest(HERE / 'browser-navigation.json') and
            comparison['browserRun'] == digest(HERE / 'chromium-results.json') and
            comparison['primaryRun'] == digest(HERE / 'results.json'), 'Different browser navigation evidence')
    with zipfile.ZipFile(archive) as source:
        entries = source.infolist()
        files = [e for e in entries if not e.is_dir() and '.git' not in e.filename.split('/')]
        require(len(entries) == details['source']['entries'] and
                len(files) == tagged['matchingFilesExcludingGitMetadata'] and
                sum(bool(e.external_attr >> 16 & 0o111) for e in files) == tagged['matchingExecutableCount'],
                'Delivery file count or mode mismatch')
        head = source.read('Safecloud/.git/refs/heads/safecloud-5.0').decode().strip()
        require(head == revision, 'Different Git revision in ZIP')
        for name in ['report.md', 'artifacts.json', 'results.json', 'arm-build.json',
                     'compatibility.json', 'recovery-order.json', 'phase-scheduling.json', 'mac-cms.json',
                     'workflow-runners.json', 'browser-navigation.json', 'chromium-results.json',
                     'registered-firefox.json', 'test-default-firefox.cjs', 'screenshots.json']:
            require(source.read('Safecloud/verification/5.0/' + name) == (HERE / name).read_bytes(),
                    f'Different record inside delivery archive {name}')
        for name in ['home', 'apps', 'tally']:
            screenshot = 'windows-firefox-' + name + '.png'
            require(source.read('Safecloud/verification/5.0/screenshots/' + screenshot) ==
                    (HERE / 'screenshots' / screenshot).read_bytes(), 'Different Windows launch capture')
        for path, expected in nav['files'].items():
            require(hashlib.sha256(source.read('Safecloud/' + path)).hexdigest() == expected,
                    'Different browser test in ZIP')
    rebuilt = details['supplementary']['exactRebuilds']
    before = read('compatibility')
    require(rebuilt['revision'] == revision and rebuilt['storageTests'] == before['lab']['results'] and
            set(rebuilt['targets']) == set(before['rebuilds']), 'Incomplete delivery comparisons')
    for name, row in rebuilt['targets'].items():
        original = before['rebuilds'][name]
        require(row['programs'] == original['programs'] and row['cross'] == original['cross'] and
                re.fullmatch('[0-9a-f]{64}', row['buildLogSha256']),
                f'Different executable rebuild for {name}')
    engines = read('browser-engines')
    for section, original in [('browserTests', engines['attempts']),
                              ('browserExchange', engines['exchange']['phases'])]:
        repeat = details['supplementary'][section]
        require(len(original) == len(repeat['results']), 'Different browser test count')
        for first, second in zip(original, repeat['results']):
            require(second['ms'] > 0 and first == {**second, 'ms': first['ms']},
                    f'Unexpected delivery result in {section}')
    require(details['runs'], 'Missing delivery test results')
    last = details['runs'][-1]
    require(last['options'] == runs['options'] and last['finished'] and not last['dirty'] and
            last['revision'] == revision, 'Incomplete or mismatched delivery test')
    require(last['summary'] == details['summary'] == runs['summary'], 'Different delivery summary')
    passing(last['checks'], 'id', len(runs['checks']))
    for before, after in zip(runs['checks'], last['checks']):
        require(all(before[k] == after[k] for k in ['id', 'stage', 'argv', 'cwd']),
                'Different delivery test plan')
    check_launch_and_release(directory, details)
    print('Verified ZIP digest and the matching test list for delivery commit', revision)


def check_delays(revision):
    trial = read('phase-scheduling', revision)
    for key, errors in [('previous', 3), ('corrected', 0)]:
        group = trial[key]
        require(group['native'] and group['phase'] == 'VALIDATE' and group['configured'] == 2000,
                'Unexpected worker or phase deadline')
        paused = [entry for entry in group['log'] if entry['delay'] >= 0]
        ordinary = [entry for entry in group['log'] if entry['delay'] < 0]
        require(len(paused) == group['count'] == 220 and group['interval'] == 160,
                'Incomplete phase scheduling trial')
        require(len(ordinary) == group['regular'] == 50 and
                all(entry.get('value') is True for entry in ordinary), 'Invalid ordinary calls')
        rejected = [entry for entry in paused if entry.get('value') is not True]
        require(len(rejected) == group['errors'] == errors and all(
                entry.get('error') == 'Activity VM deadline exceeded' and 160 <= entry['ms'] < 172
                for entry in rejected), 'Phase timing evidence differs from the report')
    require(trial['earlierRun']['failures'] == [trial['earlierCheck']['id']] and
            trial['earlierCheck']['status'] == 1, 'Unexpected earlier failure')
    require(trial['corrected']['revision'] == revision and
            trial['previous']['revision'] != revision, 'Wrong worker revision')
    repeat = trial['independentRepeat']
    require(repeat['scriptSha256'] == digest(HERE / 'phase-delay.cjs') and
            repeat['result'] == dict(phase='VALIDATE', phaseMs=2000, interval=160,
                                     ordinary=50, paused=220, failures=[]),
            'Unexpected result from the included phase delay test')


def check_recovery_order(revision, checks):
    record = read('recovery-order', revision)
    runtime = record['runtimeRevision']
    paths = {'tests/roadmap/' + name + '.cjs' for name in
             ('reconstructed-network', 'rolling-beacon-live', 'recovery-live')}
    paths.add('tests/support/recovery-certificate.cjs')
    require(record['runtimeRevision'] != revision and set(record['changes']) == paths and
            all(record['changes'][p] == digest(ROOT / p) for p in paths),
            'Different recovery tests')
    previous = record['earlierRun']
    require(previous['revision'] == runtime and not previous['dirty'] and
            'protocol-rolling-beacon-live' in previous['summary']['failures'] and
            record['earlierCheck']['status'] == 1, 'Unexpected earlier recovery result')
    for key in ('source', 'packaged'):
        prefix = 'native-' if key == 'packaged' else 'protocol-'
        complete = record[key]['fullTests']
        required = {'reconstructed-network', 'rolling-beacon-live', 'recovery-live'}
        require(len(complete) == len(required) and
                {test['id'] for test in complete} == {prefix + name for name in required},
                f'Incomplete {key} network coverage')
        for test in complete:
            name = test['id']
            publishing = name.endswith('recovery-live')
            kind = 'publish' if publishing else 'seal'
            first = 3 if publishing else 1
            messages = [f'PASS verified 3 {kind} certificates for slot {slot}'
                        for slot in (first, first + 1)]
            if not name.endswith('reconstructed-network'):
                messages[1] += ' including a late submission after gossip'
            require(checks[name]['sha256'] == test['logSha256'] and test['verified'] == messages,
                    f'Different proof results for {name}')
        before = record[key]['delayed']
        after = record[key]['verified']
        for group in (before, after):
            require([r['epoch'] for r in group] == [1, 2] and
                    all(r['native'] == (key == 'packaged') and r['peers'] == 3 for r in group),
                    f'Incomplete {key} recovery trials')
        require(all(r['verified'] == 3 and r['delayed'] == [{'status': 409, 'rejected': 4}] * 2
                    for r in before), f'Missing {key} late delivery result')
        require(all(r['certificates'] == 3 and r['rejectedDifferent'] and r['rejectedMissingSigner']
                    for r in after), f'Missing {key} certificate checks')
    return runtime


def check_compatibility(revision, runtime, primary):
    record = read('compatibility', revision)
    require(record['runtimeRevision'] == runtime and
            record['recoveryRevision'] == read('recovery-order')['recoveryRevision'],
            'Inconsistent compatibility revision')
    paths = {'RELEASE_NOTES.md', 'classes/Safecloud/CryptoAgility.js', 'docs/verification.md',
             'tests/crypto_agility.test.js', 'tests/lab/storage-adapters.cjs', 'tests/streams_safedb.test.js'}
    require(record['changes'] == {path: digest(ROOT / path) for path in paths},
            'Different compatibility inputs')
    for test, size in [('legacy-streams_safedb', 26), ('legacy-crypto_agility', 108)]:
        result = record['groups'][test]
        require(result['passed'] == size and result['failed'] == 0 and
                result['currentLogSha256'] == primary[test]['sha256'] and
                result['earlierLogSha256'] != result['currentLogSha256'],
                f'Unexpected compatibility result for {test}')
    lab = record['lab']
    require(lab['kuboLogSha256'] == primary['interop-kubo']['sha256'] and
            [r['native'] for r in lab['results']] == [False, True] and
            all(r['rcloneChecks'] == 8 and r['sdkChecks'] == 9 and r['loopback'] and r['accessRevoked']
                and not r['publicServices'] and r['rcloneFilesLeft'] == 0 for r in lab['results']),
            'Incomplete supplementary storage checks')
    assets = {row['name']: row for row in read('artifacts')['files']}
    targets = {'linux-x64', 'linux-arm64', 'macos-arm64', 'macos-x64', 'windows-x64'}
    require(set(record['rebuilds']) == targets, 'Different rebuild targets')
    for name, run in record['rebuilds'].items():
        suffix = '.exe' if name == 'windows-x64' else ''
        label = name + ('-cross' if name.startswith('macos-') else '')
        expected = assets['safecloud-jet-' + label + suffix]
        outputs = run['programs']
        actual = {item['name']: item for item in outputs}
        require(run['cross'] == (name != 'linux-x64') and len(outputs) == 2 and
                set(actual) == {'safecloud-jet' + suffix, 'safecloud-client' + suffix} and
                actual['safecloud-jet' + suffix] == {**expected, 'name': 'safecloud-jet' + suffix},
                f'Different rebuild results for {name}')
        if name == 'linux-arm64':
            guest = read('arm-build')['guestPrograms']
            require(all(item == {**guest[exe], 'name': exe} for exe, item in actual.items()),
                    'Different ARM program digests')
        if name == 'linux-x64':
            require({exe: info['sha256'] for exe, info in actual.items()} ==
                    read('workflow-linux')['rebuiltLinuxProgramsSha256'], 'Different Linux program digests')


def check_navigation(runs):
    """Compare the no-screenshot release browser pass with the primary command list."""
    trial = read('browser-navigation')
    tools = trial['browser']
    require(trial['screenshots'] is False and tools['systemOverride'] is False and
            tools['version'] == '145.0.7632.6' and tools['playwright'] == '1.58.2' and
            trial['earlierRevision'] != trial['revision'] and
            re.fullmatch('[0-9a-f]{64}', trial['browserProbeSha256']),
            'Unexpected navigation trial settings')
    require(set(trial['files']) == {'tests/browser-launcher.cjs', 'tests/jet_browser_5.js',
                                    'tests/roadmap/cloudflare-live.cjs', 'tests/roadmap/network-stats-site.cjs'} and
            all(digest(ROOT / path) == sha for path, sha in trial['files'].items()), 'Changed browser test')
    failure = trial['initialFailure']
    require(failure['step']['step'] == 12 and failure['step']['status'] == 1 and
            'scrollWidth' in failure['message'] and 'jet_browser_5.js' in failure['location'],
            'Unexpected first Jet navigation result')
    for label, expected in [('earlier', ['navigation error'] * 3 + ['pass'] * 3), ('corrected', ['pass'] * 12)]:
        rows = trial['jet'][label]
        require([row['result'] for row in rows] == expected and
                all(re.fullmatch('[0-9a-f]{64}', row['logSha256']) for row in rows),
                f'Inconsistent Jet trial for {label} navigation')
    for label in ['earlierPassLogSha256', 'correctedPassLogSha256']:
        entries = trial['site'][label]
        require(len(entries) == 4 and all(re.fullmatch('[0-9a-f]{64}', h) for h in entries),
                'Missing site navigation trial')
    rehearsal(trial['continuedWorkflow'], 'continued Linux launch', 4, digest(ROOT / '.github/workflows/release.yml'))
    require(trial['rebuiltLinuxProgramsSha256'] == read('workflow-linux')['rebuiltLinuxProgramsSha256'],
            'Unexpected binaries in Chromium pass')
    require(digest(HERE / 'chromium-results.json') == trial['fullRunSha256'], 'Different Chromium command record')
    browser = read('chromium-results', trial['revision'])
    options = {k: v for k, v in runs['options'].items() if k != 'screenshots'}
    require(not browser['dirty'] and browser['finished'] and browser['options'] == options and
            browser['summary'] == runs['summary'], 'Incomplete Chromium command record')
    passing(browser['checks'], 'id', len(runs['checks']))
    for prior, current in zip(runs['checks'], browser['checks']):
        require(all(prior[k] == current[k] for k in ('id', 'stage', 'argv', 'cwd')),
                'Different command in Chromium pass')
    check_edge_tests(trial, browser)
    check_firefox(trial['revision'])


def check_edge_tests(trial, browser):
    """Check that both peer addresses were tested in source and packaged mode."""
    tls = trial['tls']
    before = tls['attempt']
    errors = ['protocol-cloudflare-live', 'native-cloudflare-live']
    require(before['summary'] == dict(planned=190, finished=190, passed=188, failures=errors) and
            [r['id'] for r in before['failed']] == errors and
            all(r['status'] == 1 and not r['signal'] for r in before['failed']) and
            len({trial[k] for k in ['earlierRevision', 'transitionRevision', 'revision']}) == 3,
            'Unexpected HTTPS result before correction')
    require([r['mode'] for r in tls['diagnosis']] == ['source', 'native'] and
            all(r['statuses'] == [503, 503] and r['launchControl'] is False for r in tls['diagnosis']),
            'Unexpected earlier HTTPS diagnosis')
    control = tls['control']
    require([(r['name'], r['version']) for r in control] ==
            [('playwright shell', '145.0.7632.6'), ('chrome for testing', '145.0.7632.6'),
             ('system', '156.0.8078.79')], 'Different browser mapping comparison')
    for index, row in enumerate(control):
        require(row['view'] == [
            dict(alias=False, code=200, fixture=True, arrived=True),
            dict(alias=True, code=200 if index else 403, fixture=bool(index), arrived=bool(index))],
            'Incorrect loopback mapping control')
    paths = [(tool, mode) for tool, count in [('pinned', 2), ('system', 1)]
             for mode in ['source', 'native'] for _ in range(count)]
    expected = ['loopback TLS peer and port', 'WebSocket and cookie checks', 'retirement']
    require([(r['browser'], r['mode']) for r in tls['focused']] == paths and
            all(r['checks'] == expected for r in tls['focused']), 'Incorrect HTTPS trial')
    logs = [tls['controlLogSha256'], before['sha256']] + [r['sha256'] for r in before['failed']]
    logs.extend(r['logSha256'] for r in tls['diagnosis'] + tls['focused'])
    require(all(re.fullmatch('[0-9a-f]{64}', h) for h in logs), 'Invalid HTTPS log digest')
    require({r['id']: r['sha256'] for r in browser['checks'] if r['id'] in errors} ==
            tls['fullRunSuccesses'], 'Different HTTPS checks in full run')


def check_firefox(revision):
    """Verify the two menu-launch trials and their link to the supplied Linux download."""
    test = read('registered-firefox', revision)
    archive = next(f for f in read('artifacts')['files'] if f['name'] == 'Safecloud-linux-x64.tar.gz')
    require(test['script'] == 'test-default-firefox.cjs' and
            test['scriptSha256'] == digest(HERE / 'test-default-firefox.cjs') and
            test['archiveSha256'] == archive['sha256'], 'Different Firefox test files')
    require(test['browserOverride'] is False and test['wrongArchiveRejected'] is True and
            [t['temporaryRootHasSpace'] for t in test['trials']] == [True, False],
            'Expected two Firefox test paths and a rejected input')
    expected = ['Installed menu entry started a private Client',
                'The operating system launched registered Firefox',
                'Authenticated local page, clean URL, correct version, Jet off',
                'Second desktop launch opened another tab on the same Client',
                'Quit stopped the service and cleared the instance file']
    for trial in test['trials']:
        require(trial['version'] == '146.0.1' and trial['client'] == '5.0.0' and
                trial['systemHandler'] is True and trial['launches'] == 2 and trial['automatic'] is True and
                trial['archiveSha256'] == test['archiveSha256'], 'Unexpected Firefox startup result')
        times = [item['ms'] for item in trial['events']]
        require([item['event'] for item in trial['events']] == expected and
                times == sorted(times) and min(times) >= 0 and
                re.fullmatch('[0-9a-f]{64}', trial['logSha256']), 'Incomplete Firefox trial')


    windows = test['windowsUnderWine']
    downloads = [r for r in read('artifacts')['files'] if r['name'].startswith('Safecloud-windows')]
    require(windows['version'] == '11.0' and windows['nativeWindows'] is False and
            windows['downloads'] == downloads and len(downloads) == 2 and
            windows['firefox'] == '146.0.1' and windows['browser'] == 'Windows x64',
            'Different Windows Firefox test files')
    for kind in ['portable', 'installed', 'apiRepeat', 'recovery']:
        row = windows[kind]
        label = 'Windows portable GUI' if kind == 'portable' else 'Windows Start menu shortcut'
        require(row['kind'] == label and row['version'] == windows['firefox'] and
                row['client'] == '5.0.0' and row['launches'] == 2 and row['statuses'] == [0, 0] and
                row['uninstall'] is (kind in ['installed', 'recovery']) and
                row['systemHandler'] is True and row['automatic'] is True and
                all(re.fullmatch('[a-f0-9]{64}', row[k]) for k in
                    ['logSha256', 'recordSha256', 'handlerSha256']), 'Unexpected Windows browser trial')
        events = [e['event'] for e in row['events']]
        require('Verified Firefox for Windows' in events and
                'Second Windows launch opened another tab on the same Client' in events and
                'Quit stopped the service and cleared the instance file' in events,
                'Missing Windows browser result')
    diagnosis = windows['shortcutDiagnosis']
    require(diagnosis['waitToolStatuses'] == [3, 3] and diagnosis['repeatedNoProcessHandle'] == 2 and
            windows['earlierTally']['observedCount'] == 1 and windows['savedCounts'] == [1, 2],
            'Different Windows shortcut or recovery result')
    recovery = [e['event'] for e in windows['recovery']['events']]
    require(all(e in recovery for e in [
        'Recovered the previous count of one after forced shutdown',
        'Verified the local journal after a change',
        'Verified live revocation of the private browser grant']), 'Missing Windows Tally recovery')
    captures = read('screenshots')['files']
    require(windows['portable']['captureSha256'] == windows['installed']['captureSha256'] and
            captures['windows-firefox-home.png']['sha256'] == windows['portable']['captureSha256']['home'] and
            captures['windows-firefox-apps.png']['sha256'] == windows['installed']['captureSha256']['apps'] and
            captures['windows-firefox-tally.png']['sha256'] == windows['recovery']['captureSha256']['tally'],
            'Different Firefox screenshot')


def review(request, directory):
    data = read('milestones')
    revision = data['revision']
    runs = read('results', revision)
    require(not runs['dirty'] and runs['finished'], 'Incomplete run or modified checkout')
    require(runs['summary'] == dict(planned=190, finished=190, passed=190, failures=[]),
            'Primary run summary differs from the published result')
    primary = passing(runs['checks'], 'id', 190)
    runtime = check_recovery_order(revision, primary)
    require(data['runtimeRevision'] == runtime, 'Unexpected runtime revision in milestone index')
    db = passing(read('db-results', runtime)['checks'], 'name', 26)
    gates = data['milestones']
    parts = data['safeDB']
    validate_index(gates, primary, {str(i) for i in range(1, 33)})
    validate_index(parts, db, {'8' + letter for letter in 'ABCDEFGHIJKLM'})
    require({n for n, v in gates.items() if 'external' in v} == {'21', '32'},
            'External check list changed')
    count = check_assets(runtime, revision)
    check_delays(runtime)
    check_compatibility(revision, runtime, primary)
    check_navigation(runs)
    if directory:
        check_delivery(directory, runs)
    print('Runtime revision', runtime)
    print('Test revision', revision)
    print('190 Safecloud commands passed. A separate, overlapping SafeDB run passed 26.')
    print('The same 190 commands passed with Playwright Chromium and screenshots off.')
    print('Verified Firefox launch records for Linux and Windows under Wine 11.')
    print(f'Checked the Linux job, both source job runs and {count} screenshot hashes.')
    print('Checked five rebuilt program pairs, six network proof tests and both local storage trials.')
    print('Both corrected scheduling runs accepted all 220 paused and 50 ordinary calls.')
    print('Separate dependency failures are documented in report.md.')
    if request:
        require(request in gates or request in parts, 'Choose a milestone from 1 to 32 or 8A to 8M')
    for key, row in gates.items():
        if not request or request == key:
            show(key, row, primary, bool(request))
    if request == '8' or request in parts:
        for key, row in parts.items():
            if request in ('8', key):
                show(key, row, db, request == key)
    print('Read Safecloud-5.0-roadmap.md and verification/5.0/report.md for the tested scope.')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('milestone', nargs='?', type=str.upper, help='1 through 32, or 8A through 8M')
    try:
        parser.add_argument('--delivery', type=Path,
                            help='directory containing the original ZIP and Safecloud-5.0-verified.json')
        options = parser.parse_args()
        review(options.milestone, options.delivery)
    except (ValueError, OSError, KeyError, TypeError, zipfile.BadZipFile) as error:
        sys.exit(f'Cannot reconcile release evidence. {error}')
