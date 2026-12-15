// Recovered from the verified Turn 16 bundled module; see recovery/reconstruct-runtime.cjs.
"use strict";
    var http2 = require("node:http");
    var https2 = require("node:https");
    var P3 = require("./Protocol.js");
    function json(options, body, limit = P3.MAX_BODY) {
      return new Promise((resolve, reject) => {
        const data = body === void 0 ? null : Buffer.from(JSON.stringify(body));
        const transport = options.protocol === "http:" ? http2 : https2;
        const req = transport.request({ ...options, agent: false, headers: { Accept: "application/json", ...data ? { "Content-Type": "application/json", "Content-Length": data.length } : {}, ...options.headers } }, (res) => {
          let chunks = [], size = 0;
          res.on("error", reject);
          res.on("data", (c) => {
            size += c.length;
            if (size > limit) {
              req.destroy(Error("Response too large"));
              return;
            }
            chunks.push(c);
          });
          res.on("end", () => {
            try {
              const b = Buffer.concat(chunks);
              const value = b.length ? JSON.parse(b.toString("utf8")) : null;
              if (res.statusCode < 200 || res.statusCode >= 300) {
                const e = Error("HTTP " + res.statusCode);
                e.status = res.statusCode;
                throw e;
              }
              resolve(value);
            } catch (e) {
              reject(e);
            }
          });
        });
        const timer = setTimeout(() => req.destroy(Error("Request deadline")), options.deadlineMs || 5e3);
        req.on("close", () => clearTimeout(timer));
        req.on("error", reject);
        req.end(data || void 0);
      });
    }
    function registrarUrl(s) {
      const u = new URL(s);
      if (u.protocol !== "https:" || u.username || u.password || u.pathname !== "/" || u.search || u.hash) throw Error("Registrar must be a fixed HTTPS origin");
      return u;
    }
    function request(base, route, body) {
      const u = registrarUrl(base);
      return json({ protocol: "https:", hostname: u.hostname, port: u.port || 443, path: route, method: body === void 0 ? "GET" : "POST", deadlineMs: route === "/v1/commit" ? 6e4 : 5e3 }, body);
    }
    module.exports = { json, request, registrarUrl };
