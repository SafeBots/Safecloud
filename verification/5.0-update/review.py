#!/usr/bin/env python3
"""Read the Safecloud 5 update evidence offline. Requires Python 3.11+.

This checks internal consistency. It does not authenticate an untrusted ZIP,
regenerate private logs, issue signatures or provide a hosted CI attestation.
"""
import argparse
import hashlib
import json
from pathlib import Path
import re
import struct
import sys
import zipfile

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent
CODES = {str(i) for i in range(1, 33)}
DB = {'8' + chr(65+i) for i in range(13)}


def check(ok, error):
    if not ok:
        raise ValueError(error)


def read(name, revision=None):
    data = json.loads((HERE / (name + '.json')).read_bytes())
    if revision:
        check(data['revision'] == revision, 'Unexpected revision in ' + name)
    return data


def digest(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def trusted(base, rel):
    file = base / rel
    check(rel and not Path(rel).is_absolute() and '..' not in Path(rel).parts and
          file.is_file() and not file.is_symlink() and file.resolve().is_relative_to(base.resolve()),
          'Missing or invalid file ' + rel)
    return file


def verify_run(entries, field, count):
    results = {row[field]: row for row in entries}
    check(len(entries) == len(results) == count, f'Expected {count} distinct results')
    for name, row in results.items():
        check(row['status'] == 0 and not row.get('signal'), 'Failed command ' + name)
        check(row.get('ms', row.get('durationMs', -1)) >= 0 and re.fullmatch(r'[a-f0-9]{64}', row['sha256']), 'Bad log record ' + name)
    return results


def full(data, expected=None):
    check(data.get('dirty') is False and data.get('finished'), 'Expected a clean, completed source run')
    check(all(data['options'].get(key) for key in ('native','interop','image','kernels','nsm','screenshots')),
          'Run flags are incomplete')
    by_id = verify_run(data['checks'], 'id', 210)
    check(data['summary'] == dict(planned=210, finished=210, passed=210, failures=[]),
          'Unexpected command totals')
    if expected is not None:
        check(list(by_id) == list(expected), 'Command list differs')
        for key, row in by_id.items():
            check(all(row[f] == expected[key][f] for f in ('argv','cwd','stage')), 'Changed command ' + key)
    return by_id


def images(revision):
    evidence = read('screenshots', revision)
    files = evidence['files']
    directory = HERE/'screenshots'
    check(set(files) == {p.name for p in directory.iterdir()}, 'Capture list changed')
    used = [item+'.png' for screen in evidence['screens'] for item in screen['files']]
    check(len(used) == len(files) and set(used) == set(files), 'Duplicate or missing gallery image')
    for name, record in files.items():
        p = trusted(directory, name)
        check(p.stat().st_size == record['bytes'] and digest(p) == record['sha256'], 'Changed image ' + name)
        with p.open('rb') as f:
            check(f.read(8) == b'\x89PNG\r\n\x1a\n', 'Invalid PNG ' + name)
            f.seek(16)
            check(struct.unpack('>II', f.read(8)) == (record['width'], record['height']), 'Image size ' + name)
    viewers = read('gallery', revision)
    check(len(files) == viewers['images'] == 126 and len(evidence['screens']) == viewers['views'] == 70,
          'Unexpected gallery size')
    check(digest(trusted(HERE, viewers['viewer'])) == viewers['viewerSha256'], 'Gallery file changed')
    pairs = {(x['view'], x['engine']) for x in viewers['tests'] if x['passed'] and x['widths'] == 12}
    check(pairs == {(v, e) for v in ['standalone', 'repository'] for e in ['chromium', 'webkit', 'firefox']},
          'Viewer checks incomplete')
    return len(files)


def verify_artifacts(rev):
    workflow = digest(ROOT/'.github/workflows/release.yml')
    for name, count in [('workflow-source', 3), ('workflow-linux', 13)]:
        job = read(name, rev)
        check(job['workflowSha256'] == workflow, 'Workflow differs from ' + name)
        verify_run(job['steps'], 'name', count)
    assets = {f['name']: f for f in read('artifacts', rev)['files']}
    check(len(assets) == 11 and len(read('addons', rev)['entries']) == 10, 'Asset inventory')
    for f in read('workflow-linux', rev)['artifacts']:
        check(assets[f['name']]['sha256'] == f['sha256'], 'Linux release bytes')
    for f in read('launch', rev)['records']:
        check(assets[f['package']]['sha256'] == f['packageSha256'], 'Recording package')
    platform = read('platforms', rev)
    check(platform['artifactManifestSha256'] == digest(HERE/'artifacts.json'), 'Package report changed')
    check(all(x['result']=='pass' for x in platform['checks']), 'Platform checks')
    check(read('arm-build', rev)['programs']['safecloud-jet']['sha256'] ==
          assets['safecloud-jet-linux-arm64']['sha256'], 'Emulated Jet differs')
    check(read('windows-build', rev)['applicationAndAssetHashesMatch'], 'Windows resource check')
    check(read('arm-build', rev)['trial']['stages'][-1] == 'PASS', 'ARM64 guest')
    check(read('windows-build', rev)['packageScriptSha256'] == digest(ROOT/'build/desktop/package-windows.ps1'),
          'Windows packaging script changed')
    check(read('workflow-linux', rev)['clean'] is True, 'Unclean Linux workflow')
    programs = read('programs', rev)
    check(programs['jet']['sharedAssets'] == 918 and programs['client']['sharedAssets'] == 13,
          'Unexpected embedded asset count')
    return assets


def live_build(data, revision, runtime, assets):
    check(data['revision'] == revision and data['runtimeRevision'] == runtime, 'Unexpected build revision')
    expected = {'scripts/build-native.cjs', 'scripts/native-output.cjs', 'tests/release-workflow.test.cjs',
                'verification/5.0-update/rebuild-live.cjs'}
    inputs = dict(data['inputs'])
    if revision == runtime:
        # The release commit adjusts one test's open-file expectation on Windows.
        # Keep the primary run's test digest alongside the revised assertions.
        port = data['portability']
        check(port['previousTestSha256'] == inputs['tests/release-workflow.test.cjs'] and
              port['tests'] == {'linux': 10, 'windowsWine': 5} and port['openFilePreserved'] and
              port['afterClose'] and all(re.fullmatch('[0-9a-f]{64}', port[k]) for k in
                  ('testSha256', 'previousWindowsLogSha256', 'windowsLogSha256', 'linuxLogSha256')),
              'Incorrect file replacement test history')
        inputs['tests/release-workflow.test.cjs'] = port['testSha256']
    check(set(inputs) == expected and
          all(digest(trusted(ROOT, path)) == value for path, value in inputs.items()),
          'Build script, tests or observer changed')
    check(data['passed'] and data['launches'] == 3 and data['originalRunning'] and
          data['changedInodes'] == 2 and data['probes'] > 0 and data['platform'] == 'linux' and
          data['arch'] == 'x64' and data['tests'] == 10 and
          all(re.fullmatch('[0-9a-f]{64}', data[f]) for f in ('logSha256', 'unitSha256')),
          'Unexpected behavior during a rebuild')
    programs = {p['name']: p['sha256'] for p in data['programs']}
    check(set(programs) == {'safecloud-jet', 'safecloud-client'} and
          programs == read('workflow-linux', runtime)['rebuiltLinuxProgramsSha256'] and
          programs['safecloud-jet'] == assets['safecloud-jet-linux-x64']['sha256'],
          'Checked programs do not match the Linux workflow')


def desktop_trials(rev, assets):
    menu = read('registered-firefox', rev)
    check(digest(trusted(HERE, menu['script'])) == menu['scriptSha256'], 'Changed Firefox observer')
    compat = menu['windowsUnderWine']
    check(len(menu['linux']) == 3 and len(compat['tests']) == 2 and compat['nativeWindows'] is False,
          'Unexpected operating system trials')
    for item in compat['downloads']:
        check(assets[item['name']] == item, 'Unexpected Windows package')
    for trial in menu['linux'] + compat['tests']:
        event = trial['result']
        check(event['automatic'] and event['systemHandler'] and event['launches'] == 2 and
              event['client'] == '5.0.0', 'Desktop browser launch')
        if trial in menu['linux']:
            check(event['archiveSha256'] == assets['Safecloud-linux-x64.tar.gz']['sha256'], 'Menu archive')
        else:
            check(event['platform'] == 'Windows' and event['statuses'] == [0, 0], 'Windows handler')
    backup = read('backup-portability', rev)
    check(len(backup['samples']) == 3 and
          [x['platform'] for x in backup['phases']] == ['linux-out', 'windows', 'linux-in'], 'Backup round trip')
    sql = read('sql-platforms', rev)
    for script, value in sql['scripts'].items():
        check(digest(trusted(ROOT, script)) == value, 'SQL test changed')
    for item in backup['packages'] + sql['packages']:
        check(assets[item['name']] == item, 'Desktop test application mismatch')
    browsers = read('browser-engines', rev)['tests']
    check(len(browsers) == len({(t['engine'], t['script']) for t in browsers}) == 8 and
          {t['engine'] for t in browsers} == {'firefox', 'webkit'}, 'Browser inventory')
    for trial in browsers:
        check(trial['passed'] and trial['status'] == 0 and not trial['signal'] and
              digest(trusted(ROOT, trial['script'])) == trial['scriptSha256'], 'Browser test changed')


def browser_proof(rev):
    proof = read('browser-proof', rev)
    for file, sha in proof['scripts'].items():
        check(digest(trusted(ROOT, file)) == sha, 'Browser test input changed')
    update = proof['editorsUpdate']
    scheduler = update['scheduler']
    check(re.fullmatch(r'[a-f0-9]{40}', update['revision']) and
          {t.get('revision') for t in proof['editors']} == {rev} and scheduler['testedRevision'] == rev and
          update['affectedRevision'] != update['revision'], 'Missing Editors revision')
    check(scheduler['scenarios'] == scheduler['passed'] == 8 and
          scheduler['script'] == 'verification/5.0-update/editor-flush.cjs' and
          scheduler['script'] in proof['scripts'], 'Incomplete save scheduling tests')
    changed = {'examples/editors/Safecloud5YjsProvider.js', 'examples/editors/provider-live.cjs'}
    check(set(update['priorFiles']) == changed and all(
        update['priorFiles'][path] != proof['scripts'][path] for path in changed),
        'Missing Editors provider or regression test')
    check(set(update['failedChecks']) == {'firstArchive', 'concurrent', 'priorSchedule'} and
          all(re.fullmatch(r'[a-f0-9]{64}', x) for x in
              [*update['failedChecks'].values(), scheduler['logSha256']]),
          'Missing prior observations or rerun')
    engines = {'chromium', 'webkit', 'firefox'}
    trials = proof['pairing']
    versions = {x['engine']: x['version'] for x in trials}
    check(len(trials) == 3 and set(versions) == engines, 'Missing pairing engine')
    for row in trials:
        check(row['passed'] and row['pairs'] == row['cycles'] == row['reopened'] == row['queued'] == 512 and
              0 <= row['transient'] and row['attempts'] == 512+row['transient'] and row['signatures'] == 1024,
              'Unexpected WebCrypto pairing result')
    old = proof['initial']['probe']
    check(len(old) == 2 and old[0]['browser'] == 'webkit' and old[0]['pass'] == 509 and
          old[0]['errors'] == {'generate signing key OperationError': 3}, 'Initial probe observation missing')
    readers = proof['readers']
    check(len(readers) == 3 and {x['engine']: x['version'] for x in readers} == versions and all(
        x['pages'] == [8, 3] and x['secondOriginIsolated'] and not x['privateFields'] for x in readers),
        'Drop inventory check incomplete')
    legacy = proof['legacy']
    check(len(legacy) == 6 and {(x['engine'], x['native']) for x in legacy} ==
          {(x, n) for x in engines for n in (True, False)} and all(
              x['passed'] and x['tabs'] == 5 and x['widths'] == [1280, 390] and
              x['generated'] and x['deleted'] and x['reopened'] for x in legacy),
          'Optional legacy panel check incomplete')
    check(proof['pinnedHost']['sha256'] in (ROOT/'examples/editors/provider-live.cjs').read_text() and
          len(proof['editors']) == 2 and {case['mode'] for case in proof['editors']} == {'source', 'native'} and
          all(len(case['observations']) == 15 for case in proof['editors']), 'Missing Editors host result')


def saved_reader(data, revision, runtime):
    check(data['revision'] == revision and data['runtimeRevision'] == runtime,
          'Unexpected saved reader revision')
    expected = {'web/js/drop-worker.js', 'web/js/drop-recovery.js', 'classes/Safecloud/DropShell.js',
                'tests/roadmap/drop-reader-https.cjs', 'tests/roadmap/drop-worker.test.cjs'}
    check(set(data['scripts']) == expected and
          all(digest(trusted(ROOT, p)) == h for p, h in data['scripts'].items()),
          'Saved reader inputs differ')
    check(data['unit']['cases'] == 9 and len(data['initial']['observations']) == 2 and all(
        x['persistent']['afterWrites'] == 0 and x['ephemeral']['afterWrites'] == 5
        for x in data['initial']['observations']), 'Missing proof for reader cache behavior')
    trials = data['trials']
    check(len(trials) == 4 and {(t['engine'], t['native']) for t in trials} ==
          {(engine, native) for engine in ('webkit', 'firefox') for native in (True, False)},
          'Missing persistent browser profile trial')
    for t in trials:
        cache, frame, peer = t['cache'], t['framed'], t['peer']
        check(t['ok'] and t['account'] is False and t['reopenedProfile'] and
              t['recoveredWhileOffline'] and all(t['capabilities'].values()) and
              all(re.fullmatch('[a-f0-9]{64}', t[f]) for f in ('logSha256', 'screenSha256')),
              'Reader did not survive a browser restart')
        check(cache['worker'] == 'activated' and cache['assets'] > 20 and
              cache['cacheFiles'] + cache['idbFiles'] == cache['assets'] and not cache['permitted'] and
              all(cache[k] for k in ('controls', 'scope', 'publicOnly', 'widget', 'recovery')),
              'Incomplete saved public files')
        check(not frame['disclosed'] and 'batch' not in frame['messages'] and
              'summary' not in frame['messages'] and peer['approval'] and peer['exact'] and
              peer['originalPreserved'] and peer['batches'] == [8, 3] and
              peer['summary'] == {'chunks': 11, 'bytes': 55473, 'protectedBytes': 0} and
              peer['events'].index('approval') < peer['events'].index('summary') < peer['events'].index('batch'),
              'Unconfirmed or incomplete offline transfer')
        check(t['restore'] == dict(detected=True, resaved=True, approvalPreserved=True) and
              t['reset'] == dict(workerRemoved=True, savedPagesRemoved=True, inventoryRetained=True),
              'Saving or removing a recovery page changed an unexpected setting')
    check(any(t['cache']['idbFiles'] for t in trials) and
          any(t['cache']['cacheFiles'] for t in trials), 'Missing storage path coverage')


def distribution(rev, runtime, assets):
    details = read('workflow-runners', runtime)
    workflow = ROOT/'.github/workflows/release.yml'
    check(details['workflowSha256'] == digest(workflow), 'Runner record differs from release job')
    check(len(details['targets']) == 5 and {t['target'] for t in details['targets']} ==
          {'linux-x64', 'linux-arm64', 'macos-arm64', 'macos-x64', 'windows-x64'}, 'Runner matrix')
    actions = details['actions']
    check(len(actions) == 5 and sum(len(k['invocations']) for k in actions.values()) == 12, 'Action inventory')
    for name, data in actions.items():
        check(workflow.read_text().count(name+'@'+data['commit']) == len(data['invocations']),
              'Pinned action differs for '+name)
    rehearsals = read('signing-tests', rev)
    check(rehearsals['runtimeRevision'] == runtime, 'Signing input revision')
    for field, count in [('macScript', 19), ('windowsScript', 13)]:
        part = rehearsals[field]
        check(part['revision'] == rev and part['sha256'] == digest(trusted(ROOT, part['script'])),
              'Changed script in '+field)
        check(len(part['cases']) == len({v['scenario'] for v in part['cases']}) == count,
              'Incomplete exercises in '+field)
    check(all(x['expectedExit'] == x['observedExit'] for x in rehearsals['macScript']['cases']),
          'Mac script results')
    ps = rehearsals['windowsScript']
    check(ps['packagingSha256'] == digest(ROOT/'build/desktop/package-windows.ps1') and
          all(x['refused'] == (x['scenario'] != 'pass') for x in ps['cases']), 'Windows script results')
    auth = rehearsals['localAuthenticode']
    check(assets[auth['input']['name']] == auth['input'] and
          auth['sourceSha256'] == digest(ROOT/'build/desktop/Safecloud.nsi') and
          auth['signedAndChecked'] == ['Safecloud.exe', 'safecloud-client.exe', 'safecloud-jet.exe',
                                       'Uninstall.exe', 'Setup.exe'] and
          auth['verifiedAfterInstallation'] == auth['signedAndChecked'][:4], 'Authenticode fixture')
    cms = read('mac-cms', runtime)
    check(cms['linux'] and cms['temporaryOnly'] and not cms['developerID'] and not cms['notarized'] and
          not cms['trustedTimestamp'], 'Expected only temporary test signatures')
    check(cms['addonManifestSha256'] == digest(HERE/'addons.json') and
          cms['programManifestSha256'] == digest(HERE/'programs.json'), 'Mac input catalog')
    check(len(cms['inputs']) == 4 and all(assets[v['name']] == v for v in cms['inputs']), 'Mac ZIPs')
    for name, value in cms['source'].items():
        check(value == digest(trusted(ROOT, name)), 'Changed Mac inputs')
    parts = cms['signedTestFiles']
    check(set(parts) == {'arm64', 'x64'}, 'Mac fixture architectures')
    for files in parts.values():
        check(set(files) == {'jet', 'client', 'sodium-native.node', 'udx-native.node'} and
              all(f['pages'] > 0 and f['cms'] and f['runtime'] and f['rejectedChange'] and
                  f['jit'] == (key in ('jet', 'client')) for key, f in files.items()), 'Mac file validation')


def site_bridge(data, rev, runtime):
    check(data['revision'] == rev and data['runtimeRevision'] == runtime and
          data['scriptSha256'] == digest(trusted(HERE, data['script'])), 'Website to Jet test code')
    check(set(data['siteFiles']) == {'index.html', 'drop.html', 'drop.js'}, 'Missing website input')
    check([t['native'] for t in data['tests']] == [False, True], 'Website Jet builds')
    expected = {'localhost': 1440, 'hosted': 390, 'alternate': 1440}
    for trial in data['tests']:
        check(len(trial['reports']) == 3 and {t['entry']: t['width'] for t in trial['reports']} == expected and
              len(trial['captures']) == 9, 'Website to Jet entries')
        check(all(t['capacityBytes'] == 2097152 and t['started'] == 1 and t['stopped'] == 0 and
                  t['privateVisitorCanJoin'] for t in trial['reports']), 'Website handoff results')


def measured(rev, records):
    info = read('measurements', rev)
    stages = {}
    for row in records.values():
        item = stages.setdefault(row['stage'], {'ms': 0, 'checks': 0})
        item['checks'] += 1
        item['ms'] += row['ms']
    check(info['stages'] == stages, 'Stage timings differ')
    for side in ('protocol', 'native'):
        ds = info['dataset'][side]
        check(ds == dict(native=side == 'native', bytes=67108864, partitions=2, pages=258, uploaded=67141632,
                         requested=106496, dataPages=3, receivedData=540672, negativeRead=262144,
                         kem='ml-kem-768', signature='ml-dsa-65', passed=True), 'Dataset range mismatch')
        media = info['video'][side]
        check(media['native'] == (side == 'native') and media['passed'] and media['ended'] and
              media['encryptedSegments'] == 3 and media['keysReleased'] == media['played'] == 2 and
              3.85 < media['time'] < 4.15 and media['frames'] > 1 and not media['settled'] and
              media['seconds'] == 4 and media['approved'] == '0.50' and len(media['decodedByPart']) == 2 and
              all(i*2 <= t < i*2+2 for i, t in enumerate(media['decodedByPart'])), 'Video grant mismatch')
    for key in ('source', 'native'):
        sql = info['mysql'][key]
        check(sql['native'] == (key == 'native') and sql['rows'] == 100000 and
              sql['concurrentMySQL']['readCount'] == 90 and sql['concurrentMySQL']['writeCount'] == 30,
              'Unexpected SQL measurements')
        tests = info['activities'][key]['results']
        check(len(tests) == 4 and all(r['count'] == 192 and r['conflictsRejected'] == 11 for r in tests),
              'Activity counts differ')
    recovery = info['recovery']
    check(recovery['matchedRoot'] and recovery['replayedTransitions'] == 2 and
          recovery['staleCheckpointRejected'], 'Recovery mismatch')
    trials = read('user-workflows', rev)['checks']
    expected = {f'{side}-{stem}' for side in ('protocol', 'native')
                for stem in ('jet-dashboard', 'jet-origins', 'author-client', 'private-swarm', 'reservations-live', 'drop-copy', 'drop-continuity', 'editors', 'datasets', 'video')}
    expected.update(('apps-test-sdk','native-test-sdk-native'))
    check(len(trials) == 22 and {r['id'] for r in trials} == expected, 'Missing user workflow')
    for trial in trials:
        check(trial['observations'] and trial['logSha256'] == records[trial['id']]['sha256'],
              'Observation differs from test')
    history = read('attempts', rev)
    review_attempts(history['runs'])
    review_recovery_lab(history)


def review_recovery_lab(history):
    lab = history['recoveryLab']
    names = {'tests/lab/' + name for name in
             ('guest.cjs', 'guest-json.cjs', 'guest-json.test.cjs', 'linux.py')}
    files = {name: digest(trusted(ROOT, name)) for name in names}
    check(lab['inputs'] == files, 'Different recovery lab files')
    logs = {failure['sha256']: run['revision'] for run in history['runs']
            for failure in run['failures']}
    for key in ('originalLogSha256', 'immediateReadLogSha256'):
        check(logs.get(lab[key]) == lab['earlierRevision'], 'Missing recovery failure record')
    for key in ('isolatedReadComparisonSha256', 'unitLogSha256'):
        check(re.fullmatch(r'[0-9a-f]{64}', lab[key]), 'Invalid recovery observation digest')
    trials = lab['trials']
    check([t['reference'] for t in trials] == ['before taking the link down', 'during the outage']
          and all(re.fullmatch(r'[0-9a-f]{64}', t['logSha256']) for t in trials)
          and len({t['logSha256'] for t in trials}) == 2 and trials[-1]['inputs'] == files,
          'Invalid recovery lab trial')
    earlier = trials[0]['inputs']
    check(set(earlier) == names and {k for k in names if earlier[k] != files[k]} ==
          {'tests/lab/guest.cjs'} and re.fullmatch(r'[0-9a-f]{64}', earlier['tests/lab/guest.cjs']),
          'Recovery trial inputs differ')


def review_attempts(attempts):
    # A browser or recording observation has no shell exit status. Preserve
    # its source digest and description separately from the command records.
    check(len(attempts) >= 3, 'Earlier attempts missing')
    for run in attempts:
        check(re.fullmatch(r'[0-9a-f]{40}', run['revision']) and
              run['suite'].strip() and run['failures'], 'Incomplete earlier attempt')
        for failure in run['failures']:
            check(re.fullmatch(r'[a-f0-9]{64}', failure['sha256']) and
                  (failure.get('id') or failure.get('name', '')).strip(), 'Missing failure record')
            if failure.get('kind') == 'observation':
                check(set(failure) <= {'kind', 'name', 'http', 'sha256'} and
                      run.get('changes', '').strip() and
                      ('http' not in failure or 400 <= failure['http'] < 600),
                      'Invalid observation from ' + run['suite'])
            else:
                check('kind' not in failure and type(failure.get('status')) is int and
                      failure['status'] != 0, 'Missing failed command from ' + run['suite'])


def public_site(result, revision):
    check(result['sourceOfGuides'] == revision, 'Website generated from a different revision')
    rows = result['browsers']
    check({t['engine'] for t in rows} == {'chromium', 'firefox', 'webkit'} and
          all(t['problems'] == 0 and t['pagesWithoutScripts'] == 35 for t in rows) and
          sum(t['layouts'] for t in rows) == 910 and sum(t['axeScans'] for t in rows) == 70,
          'Unexpected website browser matrix')
    check(result['static']['html'] == 60 and result['screenshots'] == 36 and
          {r['name'] for r in result['deliverables']} ==
          {'Safecloud-website-5.0.zip', 'Safecloud-website-5.0-source.zip'}, 'Incomplete website')


def check_launch_media(site, kit, recordings, trials):
    paths = {'Safecloud-5.0-Launch-Linux.mp4': 'launch-linux.mp4',
             'Safecloud-5.0-Launch-Windows-Wine.mp4': 'launch-windows-wine.mp4'}
    check(len(trials) == 2 and {r['recording'] for r in trials} == set(paths) and
          set(recordings) == set(paths.values()), 'Unexpected launch recordings')
    for row in trials:
        name = paths[row['recording']]
        seconds = round(row['frames'] / row['framesPerSecond'])
        check(recordings[name] == dict(seconds=seconds, sha256=row['sha256'], checks=6),
              'Launch recording playback evidence changed for ' + name)
        movie = site.read('media/' + name)
        check(hashlib.sha256(movie).hexdigest() == row['sha256'] and
              movie == kit.read('Safecloud-website-5.0-source/public/media/' + name),
              'Website and release recording differ for ' + name)


def verify_delivery(folder, data, records, assets):
    companion = trusted(folder, 'Safecloud-5.0-verified.json')
    log = json.loads(companion.read_bytes())
    check(log['verificationRevision'] == data['revision'], 'Wrong verification run')
    check(log['runtimeRevision'] == data['runtimeRevision'], 'Wrong program revision')
    check(log['finalRun']['revision'] == log['revision'], 'Wrong ZIP verification revision')
    full(log['finalRun'], records)
    live_build(log['liveBuild'], log['revision'], data['runtimeRevision'], assets)
    saved_reader(log['dropReader'], log['revision'], data['runtimeRevision'])
    payment = log['payments']
    expected = read('safebux-split', data['runtimeRevision'])
    check(all(payment['split'][key] == value for key, value in expected.items()
              if key not in ('revision', 'transaction', 'gasUsed')) and
          payment['split']['gasUsed'] > 0 and
          re.fullmatch(r'0x[a-f0-9]{64}', payment['split']['transaction']),
          'Contract test on extracted repository differs')
    verified_payments(log['revision'], payment['split'], payment['playback'])
    public_site(log['website'], log['revision'])
    site_bridge(log['siteToDrop'], log['revision'], log['runtimeRevision'])
    check(log['siteToDrop']['siteFiles'] == read('site-to-drop')['siteFiles'], 'Changed Drop flow inputs')
    with zipfile.ZipFile(trusted(folder, 'Safecloud-website-5.0.zip')) as site, \
            zipfile.ZipFile(trusted(folder, 'Safecloud-website-5.0-source.zip')) as kit:
        check_launch_media(site, kit, log['website']['recordings'], read('launch')['records'])
        for name, value in log['siteToDrop']['siteFiles'].items():
            check(hashlib.sha256(site.read(name)).hexdigest() == value, 'Site handoff input mismatch')
    listed = {}
    for line in trusted(folder, 'checksums.txt').read_text().splitlines():
        check(re.fullmatch('[a-f0-9]{64}  [^\\r\\n]+', line), 'Invalid checksum line')
        key = line[66:]
        check(key not in listed and key != 'checksums.txt', 'Duplicate checksum')
        listed[key] = line[:64]
    expected = {row['name']: row['sha256'] for row in log['artifacts']}
    check(len(expected) == len(log['artifacts']), 'Duplicate delivery item')
    for row in log['artifacts']:
        check(trusted(folder, row['name']).stat().st_size == row['bytes'], 'File size mismatch')
    expected[companion.name] = digest(companion)
    check(listed == expected, 'Companion file and checksum list differ')
    for name, file in assets.items():
        check(listed['Downloads/'+name] == file['sha256'], 'Unexpected download ' + name)
    views = read('gallery')
    check(listed[views['standalone']] == views['standaloneSha256'], 'Gallery delivery changed')
    for entry in read('launch')['records']:
        check(listed[entry['recording']] == entry['sha256'], 'Unexpected recording')
    for entry in log['website']['deliverables']:
        check(listed[entry['name']] == entry['sha256'], 'Unexpected website')
    for name, value in listed.items():
        check(digest(trusted(folder, name)) == value, 'Mismatch for ' + name)
    with zipfile.ZipFile(folder/'Safecloud-5.0.zip') as source:
        ref = source.read('Safecloud/.git/refs/heads/safecloud-5.0').decode().strip()
        check(ref == log['revision'], 'Wrong Git commit in ZIP')
        for p in HERE.rglob('*'):
            if not p.is_file() or p.suffix not in ('.json', '.md', '.py', '.cjs', '.html', '.png'):
                continue
            check(source.read('Safecloud/'+p.relative_to(ROOT).as_posix()) == p.read_bytes(),
                  'Evidence differs in source ZIP for ' + p.name)
    print(f'Checked {len(listed)} files and 210 commands on delivery {ref[:12]}.')


def verified_payments(runtime, pay, trial=None):
    data = trial if trial is not None else read('paid-video', runtime)
    check(data['revision'] == runtime, 'Unexpected payment revision')
    check(set(data['scripts']) == {'paid-video.cjs', 'safebux-split.cjs'} and
          set(data['captures']) == {'screenshots/settled-video-1280.png', 'screenshots/settled-video-390.png'},
          'Missing paid playback evidence')
    for name, sha in data['captures'].items():
        check(re.fullmatch(r'[a-f0-9]{64}', sha), 'Bad capture hash ' + name)
    included = data['captures'] if trial is None else {}
    for name, sha in (data['scripts'] | included).items():
        check(digest(trusted(HERE, name)) == sha, 'Payment evidence differs for ' + name)
    check([case['mode'] for case in data['runs']] == ['source', 'native'], 'Missing payment run')
    receipt = re.compile(r'0x[a-f0-9]{64}')
    for run in data['runs']:
        check(run['native'] == (run['mode'] == 'native') and run['passed'] and run['browser'] and
              re.fullmatch(r'[a-f0-9]{64}', run['logSha256']) and
              all(run[k] == pay[k] for k in ['compiler', 'chainId', 'inputs', 'symbol', 'contract']),
              'Unexpected test chain or browser')
        refused, played = run['tests']
        expired = run['expiry']
        check(expired['funded'] and expired['late'] and expired['duplicateRefused'] and
              expired['log'] == ['permitted 0', 'settled 0'] and
              expired['refusals'] == [dict(code=403, message='Invalid or expired playback permit.')] and
              expired['keys'] == expired['redeemed'] == expired['time'] == expired['frames'] == 0 and
              expired['approved'] == '0.25' and len(expired['payments']) == len(expired['timing']) == 1 and
              receipt.fullmatch(expired['payments'][0]) and
              (expired['buyer'], expired['author'], expired['jet']) == ('0.75', '0.225', '0.025'),
              'Late payment handling changed')
        timing = expired['timing'][0]
        check(timing['checked'] >= timing['validUntil'] and timing['checked'] >= timing['confirmed'] and
              len(played['timing']) == 2 and
              all(item['checked'] < item['validUntil'] for item in played['timing']),
              'Permit timing in the player differs')
        check(not refused['funded'] and refused['duplicateRefused'] and
              refused['log'] == ['permitted 0', 'payment refused 0'] and
              refused['keys'] == refused['redeemed'] == refused['time'] == refused['frames'] == 0 and
              refused['buyer'] == '0.1' and refused['author'] == refused['jet'] == '0.0' and
              refused['approved'] == '0.25' and not refused['payments'] and receipt.fullmatch(refused['failed']),
              'Inconsistent result for insufficient test funds')
        check(played['funded'] and played['duplicateRefused'] and played['ended'] and
              played['approved'] == '0.5' and played['buyer'] == '0.5' and
              played['author'] == '0.45' and played['jet'] == '0.05' and not played['failed'] and
              played['log'] == ['permitted 0', 'settled 0', 'unlocked 0', 'permitted 1', 'settled 1', 'unlocked 1'] and
              played['keys'] == played['redeemed'] == len(set(played['payments'])) == len(played['payments']) == 2 and
              all(receipt.fullmatch(tx) for tx in played['payments']) and
              played['time'] == 4 and played['frames'] > 1 and len(played['decodedByPart']) == 2 and
              all(2*i <= t < 2*(i+1) for i, t in enumerate(played['decodedByPart'])) and
              'Segment 3 stayed locked' in played['status'], 'Inconsistent paid playback result')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('milestone', nargs='?', help='Milestone 1 to 32, or 8A to 8M')
    parser.add_argument('--delivery', type=Path, help='Local release folder with ZIP, checksums and Downloads')
    args = parser.parse_args()
    index = read('milestones')
    rev, runtime = index['revision'], index['runtimeRevision']
    records = full(read('results', rev))
    db = verify_run(read('db-results', rev)['checks'], 'name', 26)
    assets = verify_artifacts(runtime)
    desktop_trials(runtime, assets)
    live_build(read('rebuild-live', runtime), runtime, runtime, assets)
    browser_proof(runtime)
    saved_reader(read("drop-reader-browsers", runtime), runtime, runtime)
    distribution(rev, runtime, assets)
    site_bridge(read("site-to-drop"), rev, runtime)
    measured(rev, records)
    pay = read('safebux-split', runtime)
    check(pay['contract'] == 'OpenClaiming' and pay['chainId'] == 31337 and
          pay['symbol'] == 'SBUX' and pay['passed'] and pay['paid'] == 100 and
          pay['author'] == 90 and pay['jet'] == 10 and pay['mintedDuringPayment'] == 0 and
          pay['supplyBefore'] == pay['supplyAfter'] == 1000 and pay['gasUsed'] > 0 and
          re.fullmatch(r'0x[a-f0-9]{64}', pay['transaction']), 'Inconsistent local Safebux test')
    check(set(pay['inputs']) == {'local-evm/artifacts/Safebux.json', 'references/OpenClaiming.sol'} and
          all(digest(trusted(ROOT, f)) == value for f, value in pay['inputs'].items()),
          'Different Safebux contract inputs')
    verified_payments(runtime, pay)
    n = images(runtime)
    primary, extra = read('upstream-results', runtime), read('dependency-extra', runtime)
    for result, count, passed in [(primary, 8, 4), (extra, 21, 20)]:
        check(result['dirty'] is False and len(result['checks']) == count and
              sum(row['status'] == 0 for row in result['checks']) == passed,
              'Pinned dependency results differ')
    logs = {row.get('id', row['argv'][-1]): row for trial in (primary, extra) for row in trial['checks']}
    counts = read('dependency-counts', runtime)['tests']
    check(len(counts) == 8 and all(row['logSha256'] == logs[key]['sha256'] and
          row['passed'] > 0 and row['failed'] >= 0 and bool(row['failed']) == bool(logs[key]['status'])
          for key, row in counts.items()), 'Direct dependency test counts')
    check({name for name, row in logs.items() if row['status']} == {name for name, row in counts.items()
          if row['failed']}, 'Missing dependency failures')
    groups = index['milestones'] | index['safeDB']
    check(set(groups) == CODES | DB, 'Missing roadmap item')
    check({i for i,v in groups.items() if v.get('external')} == {'21','32'}, 'Open milestones changed')
    for i, item in groups.items():
        table = db if i in DB else records
        check(item['checks'] and item['files'], 'Missing references for ' + i)
        for name in item['checks']:
            check(name in table, 'Unknown command ' + name)
        for file in item['files']:
            p = ROOT / file.rstrip('/')
            check(p.exists() and p.resolve().is_relative_to(ROOT.resolve()), 'Missing evidence ' + file)
    print(f'Checked 32 milestones, 13 database workstreams, 210 + 26 commands and {n} screenshots.')
    print('Checked the local Safebux split, payment refusal, two paid segments and the daily cap in both modes.')
    print('Hardware and distribution checks remain open at 21 and 32. Pinned dependency commands passed 4/8 and 20/21.')
    if args.delivery:
        verify_delivery(args.delivery, index, records, assets)
    if args.milestone:
        key = args.milestone.upper()
        if key not in groups:
            parser.error('Choose 1 to 32 or 8A to 8M.')
        group = groups[key]
        print(key, group['name'])
        if group.get('external'):
            print(group['external'])
        for name in group['checks']:
            row = (db if key in DB else records)[name]
            print(f"  PASS {name} ({row.get('ms', row.get('durationMs'))/1000:.2f} s)")
        for file in group['files']:
            print(' ', file)
    else:
        for i, item in groups.items():
            print(f"{i:>3}  {item['name']}"+('  [external check open]' if item.get('external') else ''))


if __name__ == '__main__':
    try:
        main()
    except (KeyError, TypeError, OSError, ValueError, zipfile.BadZipFile) as exc:
        sys.exit('Verification error: '+str(exc))
