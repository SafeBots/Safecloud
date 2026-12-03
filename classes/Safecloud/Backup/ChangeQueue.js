'use strict';
/**
 * Safecloud Backup — Debounced Change Queue
 *
 * Accepts filesystem change events and coalesces them into batches.
 * Multiple changes to the same path within the debounce window are
 * collapsed to a single entry (the latest event type wins).
 *
 * After the debounce period elapses with no new events, the queue
 * emits a `'batch'` event with an array of { eventType, filePath }.
 *
 * @module Safecloud/Backup/ChangeQueue
 */

var EventEmitter = require('events');

// ─── ChangeQueue class ───────────────────────────────────────────────────────

/**
 * @class ChangeQueue
 * @extends EventEmitter
 * @constructor
 * @param {Object} [options]
 *   @param {Number} [options.debounceMs=2000]  Debounce window in milliseconds
 *   @param {Number} [options.maxWaitMs=10000]  Max time before forced flush
 */
function ChangeQueue(options) {
    EventEmitter.call(this);
    var o = options || {};
    this._debounceMs = o.debounceMs || 2000;
    this._maxWaitMs  = o.maxWaitMs  || 10000;
    this._pending    = Object.create(null); // path → { eventType, filePath }
    this._count      = 0;
    this._timer      = null;
    this._maxTimer   = null;
    this._paused     = false;
    this._destroyed  = false;
}

// Inherit from EventEmitter
ChangeQueue.prototype = Object.create(EventEmitter.prototype);
ChangeQueue.prototype.constructor = ChangeQueue;

/**
 * Push a file change event into the queue.
 * Resets the debounce timer.  If the same path is already pending,
 * the event type is updated (latest wins).
 *
 * @method push
 * @param  {String} eventType  'add', 'change', 'unlink', 'addDir', 'unlinkDir'
 * @param  {String} filePath   Relative or absolute path
 */
ChangeQueue.prototype.push = function push(eventType, filePath) {
    if (this._destroyed) { return; }

    // Normalize: 'unlink' after anything = unlink; 'change' after 'add' = 'add'
    var existing = this._pending[filePath];
    if (existing) {
        if (eventType === 'unlink' || eventType === 'unlinkDir') {
            existing.eventType = eventType;
        } else if (existing.eventType !== 'add' && existing.eventType !== 'addDir') {
            existing.eventType = eventType;
        }
        // else keep 'add' — file was added then modified within the window
    } else {
        this._pending[filePath] = { eventType: eventType, filePath: filePath };
        this._count++;
    }

    // Reset debounce timer
    if (this._timer) {
        clearTimeout(this._timer);
    }

    if (!this._paused) {
        var self = this;
        this._timer = setTimeout(function () {
            self._emit();
        }, this._debounceMs);

        // Start max-wait timer on first event in this batch
        if (!this._maxTimer) {
            this._maxTimer = setTimeout(function () {
                self._emit();
            }, this._maxWaitMs);
        }
    }
};

/**
 * Emit the pending batch and reset.
 * @method _emit
 * @private
 */
ChangeQueue.prototype._emit = function _emit() {
    if (this._timer) {
        clearTimeout(this._timer);
        this._timer = null;
    }
    if (this._maxTimer) {
        clearTimeout(this._maxTimer);
        this._maxTimer = null;
    }

    if (this._count === 0) { return; }

    var batch = [];
    var paths = Object.keys(this._pending);
    for (var i = 0; i < paths.length; i++) {
        batch.push(this._pending[paths[i]]);
    }

    this._pending = Object.create(null);
    this._count   = 0;

    this.emit('batch', batch);
};

/**
 * Force an immediate flush of all pending events.
 * @method flush
 */
ChangeQueue.prototype.flush = function flush() {
    if (this._destroyed) { return; }
    this._emit();
};

/**
 * Pause the queue.  Events are still accepted and coalesced,
 * but no batches are emitted until resume().
 * @method pause
 */
ChangeQueue.prototype.pause = function pause() {
    this._paused = true;
    if (this._timer) {
        clearTimeout(this._timer);
        this._timer = null;
    }
    if (this._maxTimer) {
        clearTimeout(this._maxTimer);
        this._maxTimer = null;
    }
};

/**
 * Resume the queue.  If events accumulated while paused,
 * starts a new debounce cycle.
 * @method resume
 */
ChangeQueue.prototype.resume = function resume() {
    this._paused = false;
    if (this._count > 0 && !this._destroyed) {
        var self = this;
        this._timer = setTimeout(function () {
            self._emit();
        }, this._debounceMs);
        this._maxTimer = setTimeout(function () {
            self._emit();
        }, this._maxWaitMs);
    }
};

/**
 * How many distinct paths are pending.
 * @method size
 * @return {Number}
 */
ChangeQueue.prototype.size = function size() {
    return this._count;
};

/**
 * Destroy the queue.  Clears all timers and pending events.
 * No further events will be accepted or emitted.
 * @method destroy
 */
ChangeQueue.prototype.destroy = function destroy() {
    this._destroyed = true;
    if (this._timer) {
        clearTimeout(this._timer);
        this._timer = null;
    }
    if (this._maxTimer) {
        clearTimeout(this._maxTimer);
        this._maxTimer = null;
    }
    this._pending = Object.create(null);
    this._count   = 0;
    this.removeAllListeners();
};

module.exports = ChangeQueue;
