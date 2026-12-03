'use strict';
/**
 * Tests for Editors × Safecloud Task 3: Key-gated access levels (AccessGate).
 *
 * Covers:
 *   - AccessGate.check() for each level (none, see, content, edit, admin)
 *   - Delegation presence/absence changes capabilities
 *   - AccessGate.uiState() widget mapping
 *   - AccessGate.meetsLevel() comparisons
 *   - Unknown level handling
 */

let pass = 0, fail = 0;
function check(name, cond, detail) {
    cond ? pass++ : fail++;
    console.log(`  ${cond ? '✓' : '✗ FAIL:'} ${name}${!cond && detail ? ' — ' + detail : ''}`);
}
function section(t) { console.log('\n── ' + t + ' ──'); }

const AccessGate = require('../../classes/Safecloud/Editors/AccessGate');

// ── check() — none ──────────────────────────────────────────────────────────

section('check — none');

(function () {
    var caps = AccessGate.check({ readLevel: 'none' });
    check('canView is false',           caps.canView === false);
    check('canBrowse is false',         caps.canBrowse === false);
    check('canEdit is false',           caps.canEdit === false);
    check('canAdmin is false',          caps.canAdmin === false);
    check('canRequestAccess is false',  caps.canRequestAccess === false);
    check('numericLevel is 0',          caps.numericLevel === 0);
    check('reason mentions no access',  caps.reason.indexOf('no access') !== -1);
})();

// ── check() — see ───────────────────────────────────────────────────────────

section('check — see');

(function () {
    var caps = AccessGate.check({ readLevel: 'see' });
    check('canView is true',            caps.canView === true);
    check('canBrowse is false',         caps.canBrowse === false);
    check('canEdit is false',           caps.canEdit === false);
    check('canRequestAccess is true',   caps.canRequestAccess === true);
    check('numericLevel is 10',         caps.numericLevel === 10);
})();

// ── check() — content ───────────────────────────────────────────────────────

section('check — content');

(function () {
    var caps = AccessGate.check({ readLevel: 'content' });
    check('canView is true',            caps.canView === true);
    check('canBrowse is true',          caps.canBrowse === true);
    check('canEdit is false',           caps.canEdit === false);
    check('canRequestAccess is true',   caps.canRequestAccess === true);
    check('numericLevel is 20',         caps.numericLevel === 20);
})();

// ── check() — edit without delegation ───────────────────────────────────────

section('check — edit (no delegation)');

(function () {
    var caps = AccessGate.check({ readLevel: 'edit', hasDelegation: false });
    check('canView is true',            caps.canView === true);
    check('canBrowse is true',          caps.canBrowse === true);
    check('canEdit is false',           caps.canEdit === false);
    check('canRequestAccess is true',   caps.canRequestAccess === true);
    check('reason says delegation pending', caps.reason.indexOf('delegation pending') !== -1);
})();

// ── check() — edit with delegation ──────────────────────────────────────────

section('check — edit (with delegation)');

(function () {
    var caps = AccessGate.check({ readLevel: 'edit', hasDelegation: true });
    check('canEdit is true',            caps.canEdit === true);
    check('canRequestAccess is false',  caps.canRequestAccess === false);
    check('canAdmin is false',          caps.canAdmin === false);
    check('reason says full access',    caps.reason.indexOf('full access') !== -1);
})();

// ── check() — admin without delegation ──────────────────────────────────────

section('check — admin (no delegation)');

(function () {
    var caps = AccessGate.check({ readLevel: 'admin', hasDelegation: false });
    check('canAdmin is true',           caps.canAdmin === true);
    check('canEdit is false',           caps.canEdit === false);
    check('canRequestAccess is true',   caps.canRequestAccess === true);
    check('numericLevel is 40',         caps.numericLevel === 40);
})();

// ── check() — admin with delegation ─────────────────────────────────────────

section('check — admin (with delegation)');

(function () {
    var caps = AccessGate.check({ readLevel: 'admin', hasDelegation: true });
    check('canEdit is true',            caps.canEdit === true);
    check('canAdmin is true',           caps.canAdmin === true);
    check('canRequestAccess is false',  caps.canRequestAccess === false);
    check('reason says admin access',   caps.reason.indexOf('admin access') !== -1);
})();

// ── check() — unknown level ─────────────────────────────────────────────────

section('check — unknown level');

(function () {
    var caps = AccessGate.check({ readLevel: 'superuser' });
    check('all capabilities false',     !caps.canView && !caps.canBrowse && !caps.canEdit && !caps.canAdmin);
    check('numericLevel is -1',         caps.numericLevel === -1);
    check('reason mentions unknown',    caps.reason.indexOf('unknown') !== -1);
})();

// ── check() — case insensitivity ────────────────────────────────────────────

section('check — case insensitivity');

(function () {
    var caps = AccessGate.check({ readLevel: 'EDIT', hasDelegation: true });
    check('EDIT (uppercase) works',     caps.canEdit === true);

    caps = AccessGate.check({ readLevel: 'Admin', hasDelegation: true });
    check('Admin (mixed case) works',   caps.canAdmin === true);
})();

// ── check() — defaults ─────────────────────────────────────────────────────

section('check — defaults');

(function () {
    var caps = AccessGate.check({});
    check('empty opts defaults to none', caps.numericLevel === 0);

    caps = AccessGate.check();
    check('undefined opts defaults to none', caps.numericLevel === 0);
})();

// ── uiState() ───────────────────────────────────────────────────────────────

section('uiState — content level');

(function () {
    var caps = AccessGate.check({ readLevel: 'content' });
    var ui   = AccessGate.uiState(caps);

    check('editButton visible',         ui.editButton.visible === true);
    check('editButton disabled',        ui.editButton.enabled === false);
    check('editButton label is Request Access', ui.editButton.label === 'Request Access');
    check('previewButton visible',      ui.previewButton.visible === true);
    check('previewButton disabled',     ui.previewButton.enabled === false);
    check('exportButton not visible',   ui.exportButton.visible === false);
    check('manageAccessButton hidden',  ui.manageAccessButton.visible === false);
    check('presenceIndicator visible',  ui.presenceIndicator.visible === true);
})();

section('uiState — edit level with delegation');

(function () {
    var caps = AccessGate.check({ readLevel: 'edit', hasDelegation: true });
    var ui   = AccessGate.uiState(caps);

    check('editButton enabled',         ui.editButton.enabled === true);
    check('editButton label is Edit',   ui.editButton.label === 'Edit');
    check('previewButton enabled',      ui.previewButton.enabled === true);
    check('exportButton visible+enabled', ui.exportButton.visible && ui.exportButton.enabled);
    check('manageAccessButton hidden',  ui.manageAccessButton.visible === false);
})();

section('uiState — admin level with delegation');

(function () {
    var caps = AccessGate.check({ readLevel: 'admin', hasDelegation: true });
    var ui   = AccessGate.uiState(caps);

    check('editButton enabled',         ui.editButton.enabled === true);
    check('manageAccessButton visible', ui.manageAccessButton.visible === true);
    check('manageAccessButton enabled', ui.manageAccessButton.enabled === true);
    check('manageAccessButton label',   ui.manageAccessButton.label === 'Manage Access');
})();

section('uiState — none level');

(function () {
    var caps = AccessGate.check({ readLevel: 'none' });
    var ui   = AccessGate.uiState(caps);

    check('editButton hidden',          ui.editButton.visible === false);
    check('previewButton hidden',       ui.previewButton.visible === false);
    check('exportButton hidden',        ui.exportButton.visible === false);
    check('manageAccessButton hidden',  ui.manageAccessButton.visible === false);
    check('presenceIndicator hidden',   ui.presenceIndicator.visible === false);
})();

// ── meetsLevel() ────────────────────────────────────────────────────────────

section('meetsLevel');

(function () {
    check('edit meets content',         AccessGate.meetsLevel('edit', 'content') === true);
    check('content does not meet edit', AccessGate.meetsLevel('content', 'edit') === false);
    check('admin meets edit',           AccessGate.meetsLevel('admin', 'edit') === true);
    check('see does not meet content',  AccessGate.meetsLevel('see', 'content') === false);
    check('none does not meet see',     AccessGate.meetsLevel('none', 'see') === false);
    check('edit meets edit (equal)',     AccessGate.meetsLevel('edit', 'edit') === true);
    check('numeric 30 meets numeric 20', AccessGate.meetsLevel(30, 20) === true);
    check('numeric 10 fails numeric 20', AccessGate.meetsLevel(10, 20) === false);
    check('string vs numeric',          AccessGate.meetsLevel('admin', 30) === true);
})();

// ── LEVELS constants ────────────────────────────────────────────────────────

section('LEVELS constants');

(function () {
    check('none = 0',    AccessGate.LEVELS.none === 0);
    check('see = 10',    AccessGate.LEVELS.see === 10);
    check('content = 20', AccessGate.LEVELS.content === 20);
    check('edit = 30',   AccessGate.LEVELS.edit === 30);
    check('admin = 40',  AccessGate.LEVELS.admin === 40);
})();

// ── Summary ─────────────────────────────────────────────────────────────────

console.log(`\n${'═'.repeat(50)}`);
console.log(`Access levels: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
