'use strict';
/**
 * Tests for Safecloud/Editors/AccessGate
 */

var AccessGate = require('../../classes/Safecloud/Editors/AccessGate');

var passed  = 0;
var failed  = 0;
var section = '';

function check(label, condition) {
    if (condition) {
        passed++;
    } else {
        failed++;
        console.error('  FAIL: [' + section + '] ' + label);
    }
}

// ─── LEVELS constant ────────────────────────────────────────────────────────

section = 'LEVELS';

check('none is 0', AccessGate.LEVELS.none === 0);
check('see is 10', AccessGate.LEVELS.see === 10);
check('content is 20', AccessGate.LEVELS.content === 20);
check('edit is 30', AccessGate.LEVELS.edit === 30);
check('admin is 40', AccessGate.LEVELS.admin === 40);

// ─── check() — none ─────────────────────────────────────────────────────────

section = 'check none';

(function () {
    var r = AccessGate.check({ readLevel: 'none' });
    check('canView is false',  r.canView === false);
    check('canBrowse is false', r.canBrowse === false);
    check('canEdit is false',  r.canEdit === false);
    check('canAdmin is false', r.canAdmin === false);
    check('canRequestAccess is false', r.canRequestAccess === false);
    check('reason is no access', r.reason === 'no access');
    check('numericLevel is 0', r.numericLevel === 0);
})();

// ─── check() — see ──────────────────────────────────────────────────────────

section = 'check see';

(function () {
    var r = AccessGate.check({ readLevel: 'see' });
    check('canView is true',  r.canView === true);
    check('canBrowse is false', r.canBrowse === false);
    check('canEdit is false',  r.canEdit === false);
    check('canAdmin is false', r.canAdmin === false);
    check('canRequestAccess is true', r.canRequestAccess === true);
    check('reason', r.reason === 'can see folder only');
    check('numericLevel is 10', r.numericLevel === 10);
})();

// ─── check() — content ──────────────────────────────────────────────────────

section = 'check content';

(function () {
    var r = AccessGate.check({ readLevel: 'content' });
    check('canView is true',  r.canView === true);
    check('canBrowse is true', r.canBrowse === true);
    check('canEdit is false',  r.canEdit === false);
    check('canAdmin is false', r.canAdmin === false);
    check('canRequestAccess is true', r.canRequestAccess === true);
    check('reason', r.reason === 'can browse files but not decrypt');
    check('numericLevel is 20', r.numericLevel === 20);
})();

// ─── check() — edit without delegation ───────────────────────────────────────

section = 'check edit no delegation';

(function () {
    var r = AccessGate.check({ readLevel: 'edit', hasDelegation: false });
    check('canView is true',  r.canView === true);
    check('canBrowse is true', r.canBrowse === true);
    check('canEdit is false',  r.canEdit === false);
    check('canRequestAccess is true', r.canRequestAccess === true);
    check('reason is delegation pending', r.reason === 'delegation pending');
})();

// ─── check() — edit with delegation ─────────────────────────────────────────

section = 'check edit with delegation';

(function () {
    var r = AccessGate.check({ readLevel: 'edit', hasDelegation: true });
    check('canView is true',  r.canView === true);
    check('canBrowse is true', r.canBrowse === true);
    check('canEdit is true',  r.canEdit === true);
    check('canAdmin is false', r.canAdmin === false);
    check('canRequestAccess is false', r.canRequestAccess === false);
    check('reason is full access', r.reason === 'full access');
    check('numericLevel is 30', r.numericLevel === 30);
})();

// ─── check() — admin without delegation ─────────────────────────────────────

section = 'check admin no delegation';

(function () {
    var r = AccessGate.check({ readLevel: 'admin', hasDelegation: false });
    check('canView is true',  r.canView === true);
    check('canBrowse is true', r.canBrowse === true);
    check('canEdit is false',  r.canEdit === false);
    check('canAdmin is true', r.canAdmin === true);
    check('canRequestAccess is true', r.canRequestAccess === true);
    check('reason', r.reason === 'admin, delegation pending');
})();

// ─── check() — admin with delegation ────────────────────────────────────────

section = 'check admin with delegation';

(function () {
    var r = AccessGate.check({ readLevel: 'admin', hasDelegation: true });
    check('canEdit is true',  r.canEdit === true);
    check('canAdmin is true', r.canAdmin === true);
    check('canRequestAccess is false', r.canRequestAccess === false);
    check('reason is admin access', r.reason === 'admin access');
    check('numericLevel is 40', r.numericLevel === 40);
})();

// ─── check() — unknown level ────────────────────────────────────────────────

section = 'check unknown';

(function () {
    var r = AccessGate.check({ readLevel: 'superadmin' });
    check('canView is false',  r.canView === false);
    check('canEdit is false',  r.canEdit === false);
    check('numericLevel is -1', r.numericLevel === -1);
    check('reason mentions unknown', r.reason.indexOf('unknown') >= 0);
})();

// ─── check() — no opts ──────────────────────────────────────────────────────

section = 'check defaults';

(function () {
    var r = AccessGate.check();
    check('defaults to none', r.numericLevel === 0);
    check('canView is false', r.canView === false);
})();

// ─── check() — case insensitive ─────────────────────────────────────────────

section = 'check case insensitive';

(function () {
    var r = AccessGate.check({ readLevel: 'EDIT', hasDelegation: true });
    check('EDIT works', r.canEdit === true);
    check('level 30', r.numericLevel === 30);
})();

// ─── uiState() ──────────────────────────────────────────────────────────────

section = 'uiState';

(function () {
    var caps = AccessGate.check({ readLevel: 'content' });
    var ui   = AccessGate.uiState(caps);
    check('editButton visible', ui.editButton.visible === true);
    check('editButton disabled', ui.editButton.enabled === false);
    check('editButton label is Request Access', ui.editButton.label === 'Request Access');
    check('previewButton visible', ui.previewButton.visible === true);
    check('previewButton disabled', ui.previewButton.enabled === false);
    check('exportButton not visible', ui.exportButton.visible === false);
    check('manageAccessButton not visible', ui.manageAccessButton.visible === false);
    check('presenceIndicator visible', ui.presenceIndicator.visible === true);
})();

(function () {
    var caps = AccessGate.check({ readLevel: 'edit', hasDelegation: true });
    var ui   = AccessGate.uiState(caps);
    check('editButton enabled', ui.editButton.enabled === true);
    check('editButton label is Edit', ui.editButton.label === 'Edit');
    check('previewButton enabled', ui.previewButton.enabled === true);
    check('exportButton visible', ui.exportButton.visible === true);
    check('manageAccessButton not visible', ui.manageAccessButton.visible === false);
})();

(function () {
    var caps = AccessGate.check({ readLevel: 'admin', hasDelegation: true });
    var ui   = AccessGate.uiState(caps);
    check('admin manageAccessButton visible', ui.manageAccessButton.visible === true);
    check('admin manageAccessButton enabled', ui.manageAccessButton.enabled === true);
})();

(function () {
    var ui = AccessGate.uiState();
    check('uiState with no caps — editButton not visible', ui.editButton.visible === false);
})();

// ─── meetsLevel() ───────────────────────────────────────────────────────────

section = 'meetsLevel';

check('edit >= content', AccessGate.meetsLevel('edit', 'content') === true);
check('content >= edit is false', AccessGate.meetsLevel('content', 'edit') === false);
check('admin >= admin', AccessGate.meetsLevel('admin', 'admin') === true);
check('none >= see is false', AccessGate.meetsLevel('none', 'see') === false);
check('numeric 30 >= 20', AccessGate.meetsLevel(30, 20) === true);
check('numeric 10 >= 30 false', AccessGate.meetsLevel(10, 30) === false);
check('mixed string/number', AccessGate.meetsLevel('edit', 20) === true);
check('mixed number/string', AccessGate.meetsLevel(10, 'content') === false);
check('unknown string defaults to 0', AccessGate.meetsLevel('xyz', 'none') === true);

// ─── Summary ────────────────────────────────────────────────────────────────

console.log('\nAccessGate: ' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
