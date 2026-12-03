'use strict';
/**
 * OperatorNotify — Push notifications for Drop operators.
 *
 * Registers device tokens, dispatches events, and keeps a history log.
 * Uses a pluggable transport: 'memory' for testing, 'streams' for
 * production (via the Streams notification system).
 *
 * Event types:
 *   spot_check_failure  — warning before slash
 *   restore_request     — urgent, someone needs their data
 *   bond_slashed        — amount and reason
 *   drop_degraded       — Drop status changed
 *   bond_expiring       — OCP commitment renewal reminder
 *
 * @module Safecloud/OperatorNotify
 */

// ─── Constants ──────────────────────────────────────────────────────────────

var VALID_EVENTS = [
    'spot_check_failure',
    'restore_request',
    'bond_slashed',
    'drop_degraded',
    'bond_expiring'
];

var MAX_HISTORY = 1000;

// ─── OperatorNotify ─────────────────────────────────────────────────────────

/**
 * @class OperatorNotify
 * @param {Object} [options]
 * @param {string} [options.transport] — 'memory' (default) or 'streams'
 * @param {Object} [options.streamsClient] — Streams client (required for 'streams' transport)
 */
function OperatorNotify(options) {
    options = options || {};
    this._transport = options.transport || 'memory';
    this._streamsClient = options.streamsClient || null;
    this._registrations = {};  // deviceToken → { events: [...], registeredAt }
    this._history = [];        // [{ event, timestamp, details, sent, recipients }]
}

/**
 * Register a device for notifications.
 * @param {string} deviceToken
 * @param {Array} [events] — event types to subscribe to (default: all)
 * @return {Object} { registered, deviceToken, events }
 */
OperatorNotify.prototype.register = function (deviceToken, events) {
    if (!deviceToken) {
        throw new Error('OperatorNotify.register: deviceToken required');
    }

    var subscribedEvents = events || VALID_EVENTS.slice();

    // Validate event types
    for (var i = 0; i < subscribedEvents.length; i++) {
        if (VALID_EVENTS.indexOf(subscribedEvents[i]) === -1) {
            throw new Error('OperatorNotify: unknown event type: ' + subscribedEvents[i]);
        }
    }

    this._registrations[deviceToken] = {
        events:       subscribedEvents,
        registeredAt: Date.now()
    };

    return {
        registered:  true,
        deviceToken: deviceToken,
        events:      subscribedEvents
    };
};

/**
 * Unregister a device.
 * @param {string} deviceToken
 * @return {Object} { unregistered }
 */
OperatorNotify.prototype.unregister = function (deviceToken) {
    var existed = !!this._registrations[deviceToken];
    delete this._registrations[deviceToken];
    return { unregistered: existed };
};

/**
 * Send a notification to all registered devices that subscribe to this event.
 * @param {string} event — event type
 * @param {Object} [details] — event details
 * @return {Promise<Object>} { sent, recipients }
 */
OperatorNotify.prototype.send = function (event, details) {
    var self = this;

    if (VALID_EVENTS.indexOf(event) === -1) {
        return Promise.reject(new Error('OperatorNotify: unknown event type: ' + event));
    }

    // Find recipients
    var recipients = [];
    var tokens = Object.keys(this._registrations);
    for (var i = 0; i < tokens.length; i++) {
        var reg = this._registrations[tokens[i]];
        if (reg.events.indexOf(event) !== -1) {
            recipients.push(tokens[i]);
        }
    }

    // Record in history
    var entry = {
        event:      event,
        timestamp:  Date.now(),
        details:    details || {},
        sent:       recipients.length > 0,
        recipients: recipients.length
    };

    self._history.push(entry);
    if (self._history.length > MAX_HISTORY) {
        self._history = self._history.slice(-MAX_HISTORY);
    }

    // Dispatch via transport
    if (self._transport === 'streams' && self._streamsClient) {
        return self._streamsClient.post({
            type: 'Safecloud/operator/notify',
            content: JSON.stringify({ event: event, details: details }),
            instructions: { recipients: recipients }
        }).then(function () {
            return { sent: true, recipients: recipients.length };
        });
    }

    // Memory transport: just record (for testing)
    return Promise.resolve({ sent: recipients.length > 0, recipients: recipients.length });
};

/**
 * Get notification history.
 * @param {number} [limit] — max entries to return (default 50)
 * @return {Array} [{ event, timestamp, details, sent, recipients }]
 */
OperatorNotify.prototype.getHistory = function (limit) {
    limit = limit || 50;
    var start = Math.max(0, this._history.length - limit);
    return this._history.slice(start);
};

/**
 * Get the number of registered devices.
 * @return {number}
 */
OperatorNotify.prototype.getRegisteredCount = function () {
    return Object.keys(this._registrations).length;
};

/**
 * Get the list of valid event types.
 * @return {Array}
 */
OperatorNotify.getValidEvents = function () {
    return VALID_EVENTS.slice();
};

module.exports = OperatorNotify;
