'use strict';
/**
 * LockManager — synchronous row-level locking for the Safecloud/DB engine.
 *
 * Implements shared (S) and exclusive (X) locks at row granularity.
 * Uses a lock-or-fail strategy: if the requested lock conflicts with an
 * existing lock held by a different connection, the request throws immediately
 * (MySQL error 1205: Lock wait timeout exceeded). No queuing, no async.
 *
 * Lock keys are `tableName:encodedPK` strings.
 *
 * Usage:
 *   var lm = new LockManager();
 *   lm.acquire(connId, 'users:pk1', 'X');   // exclusive lock
 *   lm.acquire(connId, 'users:pk2', 'S');   // shared lock
 *   lm.releaseAll(connId);                  // release on COMMIT/ROLLBACK
 *
 * Lock modes:
 *   'S' (shared)    — multiple connections can hold S on the same row.
 *                     Blocks X requests from other connections.
 *   'X' (exclusive) — only one connection can hold X on a row.
 *                     Blocks S and X requests from other connections.
 *
 * Lock upgrade:
 *   A connection holding S on a row can upgrade to X if it is the only
 *   S holder. If other connections also hold S, the upgrade fails (1205).
 */

function LockManager() {
    // lockKey → { mode: 'S'|'X', holders: Set<connId> }
    this._locks = Object.create(null);

    // connId → Set<lockKey> — reverse index for fast releaseAll
    this._connLocks = Object.create(null);
}

/**
 * Acquire a lock. Throws on conflict (synchronous lock-or-fail).
 *
 * @param {string|number} connId   Connection identifier.
 * @param {string}        lockKey  Lock key: 'tableName:encodedPK'.
 * @param {string}        mode     'S' or 'X'.
 * @throws {Error} with code 'LOCK_CONFLICT' on conflict.
 */
LockManager.prototype.acquire = function (connId, lockKey, mode) {
    var lock = this._locks[lockKey];

    if (!lock) {
        // No existing lock — grant immediately
        this._locks[lockKey] = { mode: mode, holders: new Set([connId]) };
        this._trackConn(connId, lockKey);
        return;
    }

    // Already held by this connection?
    if (lock.holders.has(connId)) {
        if (mode === 'S' || lock.mode === 'X') {
            // Already have S and want S, or already have X — no-op
            return;
        }
        // Have S, want X — upgrade attempt
        if (lock.holders.size === 1) {
            // Sole S holder → upgrade to X
            lock.mode = 'X';
            return;
        }
        // Other S holders exist — can't upgrade
        _throwConflict(connId, lockKey, mode, lock);
    }

    // Held by another connection
    if (mode === 'S' && lock.mode === 'S') {
        // S + S is compatible — add this connection as a holder
        lock.holders.add(connId);
        this._trackConn(connId, lockKey);
        return;
    }

    // All other combinations conflict: S+X, X+S, X+X
    _throwConflict(connId, lockKey, mode, lock);
};

// Check a pending optimistic write without retaining a new lock.
LockManager.prototype.assertWritable = function (connId, lockKey) {
    const lock = this._locks[lockKey];
    if (lock && (lock.holders.size !== 1 || !lock.holders.has(connId))) {
        _throwConflict(connId, lockKey, 'X', lock);
    }
};

/**
 * Release all locks held by a connection.
 * Called on COMMIT, ROLLBACK, or disconnect.
 *
 * @param {string|number} connId
 */
LockManager.prototype.releaseAll = function (connId) {
    var keys = this._connLocks[connId];
    if (!keys) return;

    var self = this;
    keys.forEach(function (lockKey) {
        var lock = self._locks[lockKey];
        if (!lock) return;
        lock.holders.delete(connId);
        if (lock.holders.size === 0) {
            delete self._locks[lockKey];
        }
    });
    delete this._connLocks[connId];
};

/**
 * Release locks on specific rows for a connection.
 * Used for savepoint rollback: release locks acquired after the savepoint.
 *
 * @param {string|number} connId
 * @param {Set<string>}   lockKeys  Set of lock keys to release.
 */
LockManager.prototype.releaseKeys = function (connId, lockKeys) {
    if (!lockKeys || !lockKeys.size) return;
    var connSet = this._connLocks[connId];
    if (!connSet) return;

    var self = this;
    lockKeys.forEach(function (lockKey) {
        var lock = self._locks[lockKey];
        if (lock) {
            lock.holders.delete(connId);
            if (lock.holders.size === 0) {
                delete self._locks[lockKey];
            }
        }
        connSet.delete(lockKey);
    });
    if (connSet.size === 0) delete this._connLocks[connId];
};

/**
 * Check if a connection holds a lock (any mode) on a key.
 */
LockManager.prototype.isHeldBy = function (connId, lockKey) {
    var lock = this._locks[lockKey];
    return lock ? lock.holders.has(connId) : false;
};

/**
 * Check if a connection holds an exclusive lock on a key.
 */
LockManager.prototype.isExclusiveBy = function (connId, lockKey) {
    var lock = this._locks[lockKey];
    return lock ? (lock.mode === 'X' && lock.holders.has(connId)) : false;
};

/**
 * Get the set of lock keys held by a connection.
 * Returns a new Set (safe to mutate).
 */
LockManager.prototype.getConnLocks = function (connId) {
    var keys = this._connLocks[connId];
    return keys ? new Set(keys) : new Set();
};

/**
 * Get lock info for a key (for diagnostics).
 */
LockManager.prototype.getLockInfo = function (lockKey) {
    var lock = this._locks[lockKey];
    if (!lock) return null;
    return { mode: lock.mode, holders: Array.from(lock.holders) };
};

/** Total number of active locks (for diagnostics). */
LockManager.prototype.lockCount = function () {
    return Object.keys(this._locks).length;
};

// ── Internal ─────────────────────────────────────────────────────────────────

LockManager.prototype._trackConn = function (connId, lockKey) {
    if (!this._connLocks[connId]) this._connLocks[connId] = new Set();
    this._connLocks[connId].add(lockKey);
};

function _throwConflict(connId, lockKey, requestedMode, existingLock) {
    var holders = Array.from(existingLock.holders).join(', ');
    var err = new Error(
        'Lock wait timeout exceeded; try restarting transaction. ' +
        'Row ' + lockKey + ' is ' + existingLock.mode + '-locked by connection(s) ' + holders +
        ', requested ' + requestedMode + ' by connection ' + connId
    );
    err.code = 'LOCK_CONFLICT';
    err.mysqlCode = 1205;
    err.sqlState = 'HY000';
    throw err;
}

module.exports = LockManager;
