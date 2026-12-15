// Recovered from the verified Turn 16 bundled module; see recovery/reconstruct-runtime.cjs.
"use strict";
    var READ_LEVEL = {
      none: 0,
      see: 10,
      // knows the stream exists
      teaser: 15,
      // title/thumbnail, no content
      relations: 20,
      // which streams it's related to
      content: 23,
      // full stream content
      fields: 25,
      // extra attribute fields
      participants: 30,
      // participant list
      messages: 35,
      // message history
      receipts: 40,
      // receipt visibility (not implemented by this pilot)
      max: 40
    };
    var WRITE_LEVEL = {
      none: 0,
      join: 10,
      // subscribe / become participant
      vote: 13,
      suggest: 15,
      ephemeral: 16,
      // transient messages (not persisted)
      contribute: 18,
      fork: 19,
      post: 20,
      // append a message
      relate: 23,
      // relate this stream to another
      relations: 25,
      edit: 30,
      // modify stream content/attributes
      closePending: 35,
      close: 40,
      max: 40
    };
    var ADMIN_LEVEL = {
      none: 0,
      tell: 10,
      share: 15,
      // create a share link
      invite: 20,
      // invite specific users / grant access rows
      manage: 30,
      // edit ACLs, rename, etc.
      own: 40
    };
    module.exports = Object.freeze({ READ_LEVEL: Object.freeze(READ_LEVEL), WRITE_LEVEL: Object.freeze(WRITE_LEVEL), ADMIN_LEVEL: Object.freeze(ADMIN_LEVEL) });
