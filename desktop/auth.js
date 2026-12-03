'use strict';
/**
 * Safecloud Desktop — Server-side auth state manager
 *
 * All auth state lives here in memory. The browser never touches keys.
 * The identity root key is a Buffer that gets zeroed on lock.
 *
 * Two layers:
 *   Layer 1 (authentication): identity root key from OS Keychain,
 *     Safecloud Keychain passphrase, or Shamir K-of-N QR shares.
 *   Layer 2 (authorization): HKDF(identityRootKey, password) derives
 *     a sensitive master chunk key for each password.
 *
 * @module desktop/auth
 */

var crypto = require('crypto');
var Identity = require('../classes/Safecloud/Keys/Identity');
var Keychain = require('../classes/Safecloud/Keys/Keychain');
var MasterChunk = require('../classes/Safecloud/Keys/MasterChunk');
var Recovery = require('../classes/Safecloud/Keys/Recovery');

// ─── State ───────────────────────────────────────────────────────────────────

var _identityRootKey = null;   // Buffer, zeroed on lock
var _source = null;            // 'os-keychain' | 'safecloud-keychain' | 'shamir'
var _sensitiveKeys = {};       // password hash → masterChunkKey
var _shamirShares = [];        // accumulated shares during Shamir flow
var _shamirThreshold = 0;
var _shamirTotal = 0;
var _autoLockMinutes = 15;
var _lastActivity = Date.now();
var _lockTimer = null;

// ─── Helpers ─────────────────────────────────────────────────────────────────

function _zeroKey() {
    if (_identityRootKey) {
        _identityRootKey.fill(0);
    }
    _identityRootKey = null;
    _source = null;
    _sensitiveKeys = {};
    _shamirShares = [];
    _shamirThreshold = 0;
    _shamirTotal = 0;
}

function _startLockTimer() {
    _stopLockTimer();
    if (_autoLockMinutes <= 0) return;
    _lockTimer = setTimeout(function () {
        if (_identityRootKey) {
            Auth.lockout();
        }
    }, _autoLockMinutes * 60 * 1000);
}

function _stopLockTimer() {
    if (_lockTimer) {
        clearTimeout(_lockTimer);
        _lockTimer = null;
    }
}

// ─── Auth module ─────────────────────────────────────────────────────────────

var Auth = {};

/**
 * Authenticate via one of the three sources.
 * For 'os-keychain', this triggers the native biometric prompt.
 * For 'safecloud-keychain', passphrase is required.
 * For 'shamir', use addShamirShare() progressively instead.
 *
 * @param {string} source - 'os-keychain' or 'safecloud-keychain'
 * @param {object} options - { passphrase } for safecloud-keychain
 * @returns {object} { authenticated, source, error? }
 */
Auth.unlock = function (source, options) {
    options = options || {};

    try {
        if (source === 'os-keychain') {
            var result = Identity.fromOSKeychain();
            _identityRootKey = result.identityRootKey;
            _source = 'os-keychain';
        } else if (source === 'safecloud-keychain') {
            if (!options.passphrase) {
                return { authenticated: false, error: 'Passphrase required' };
            }
            var result2 = Identity.fromSafecloudKeychain(options.passphrase);
            _identityRootKey = result2.identityRootKey;
            _source = 'safecloud-keychain';
        } else {
            return { authenticated: false, error: 'Unknown source: ' + source };
        }

        _lastActivity = Date.now();
        _startLockTimer();
        return { authenticated: true, source: _source };
    } catch (err) {
        return { authenticated: false, error: err.message };
    }
};

/**
 * Clear identity root key from memory. All tabs see 401 on next request.
 */
Auth.lockout = function () {
    _zeroKey();
    _stopLockTimer();
};

/**
 * @returns {boolean}
 */
Auth.isAuthenticated = function () {
    return _identityRootKey !== null;
};

/**
 * Layer 2: derive sensitive master chunk key from password.
 * Requires Layer 1 (identity root key) to be unlocked first.
 *
 * @param {string} password
 * @returns {object} { authorized, masterChunkKey?, cid?, error? }
 */
Auth.authorizePassword = function (password) {
    if (!_identityRootKey) {
        return { authorized: false, error: 'Not authenticated. Unlock first.' };
    }

    try {
        var masterChunkKey = MasterChunk.derive(_identityRootKey, password);
        var passwordHash = crypto.createHash('sha256')
            .update(password)
            .digest('hex')
            .slice(0, 16);
        _sensitiveKeys[passwordHash] = masterChunkKey;
        _lastActivity = Date.now();

        return {
            authorized: true,
            masterChunkKey: masterChunkKey,
            cid: MasterChunk.computeCid('default', masterChunkKey)
        };
    } catch (err) {
        return { authorized: false, error: err.message };
    }
};

/**
 * Accept one Shamir share for progressive reconstruction.
 * When enough shares are collected, the identity root key is reconstructed.
 *
 * @param {object} share - { index, data, threshold, total } or QR-decoded string
 * @returns {object} { accepted, sharesHave, sharesNeeded, complete, error? }
 */
Auth.addShamirShare = function (share) {
    try {
        // If share is a QR-encoded string, decode it
        if (typeof share === 'string') {
            share = Recovery.qrDataToShare(share);
        }

        // First share sets the parameters
        if (_shamirShares.length === 0) {
            _shamirThreshold = share.threshold;
            _shamirTotal = share.total;
        }

        // Check for duplicate index
        for (var i = 0; i < _shamirShares.length; i++) {
            if (_shamirShares[i].index === share.index) {
                return {
                    accepted: false,
                    sharesHave: _shamirShares.length,
                    sharesNeeded: _shamirThreshold,
                    complete: false,
                    error: 'Duplicate share (index ' + share.index + ')'
                };
            }
        }

        _shamirShares.push(share);

        var result = {
            accepted: true,
            sharesHave: _shamirShares.length,
            sharesNeeded: _shamirThreshold,
            complete: false
        };

        // Try to reconstruct if we have enough
        if (_shamirShares.length >= _shamirThreshold) {
            var reconstructed = Recovery.combine(_shamirShares, _shamirThreshold);
            if (Identity.verify(reconstructed)) {
                _identityRootKey = reconstructed;
                _source = 'shamir';
                _lastActivity = Date.now();
                _startLockTimer();
                result.complete = true;
                // Clear shares from memory
                for (var j = 0; j < _shamirShares.length; j++) {
                    if (_shamirShares[j].data && _shamirShares[j].data.fill) {
                        _shamirShares[j].data.fill(0);
                    }
                }
                _shamirShares = [];
            } else {
                result.error = 'Reconstruction failed — invalid key';
                result.complete = false;
            }
        }

        return result;
    } catch (err) {
        return {
            accepted: false,
            sharesHave: _shamirShares.length,
            sharesNeeded: _shamirThreshold,
            complete: false,
            error: err.message
        };
    }
};

/**
 * Session info for the Console UI.
 */
Auth.getSessionInfo = function () {
    return {
        authenticated: _identityRootKey !== null,
        source: _source,
        sensitiveUnlocked: Object.keys(_sensitiveKeys).length > 0,
        sensitiveKeyCount: Object.keys(_sensitiveKeys).length,
        autoLockMinutes: _autoLockMinutes,
        lastActivity: _lastActivity,
        shamirInProgress: _shamirShares.length > 0,
        shamirSharesHave: _shamirShares.length,
        shamirSharesNeeded: _shamirThreshold
    };
};

/**
 * Reset the inactivity timer. Called on every authenticated API request.
 */
Auth.resetInactivityTimer = function () {
    _lastActivity = Date.now();
    if (_identityRootKey) {
        _startLockTimer();
    }
};

/**
 * Configure auto-lock timeout. 0 = never auto-lock.
 * @param {number} minutes
 */
Auth.setAutoLock = function (minutes) {
    _autoLockMinutes = minutes;
    if (_identityRootKey) {
        _startLockTimer();
    }
};

/**
 * Get the identity root key (for internal use by other modules only).
 * @returns {Buffer|null}
 */
Auth.getIdentityRootKey = function () {
    return _identityRootKey;
};

/**
 * Get a cached sensitive master chunk key.
 * @param {string} password
 * @returns {Buffer|null}
 */
Auth.getSensitiveKey = function (password) {
    var passwordHash = crypto.createHash('sha256')
        .update(password)
        .digest('hex')
        .slice(0, 16);
    return _sensitiveKeys[passwordHash] || null;
};

module.exports = Auth;
