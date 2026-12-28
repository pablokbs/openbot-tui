// Signal handshake for remote sessions: exchange the session ticket for a
// team-relay-v1 grant. Mirrors the desktop client timing and messages.

import { createTranslator, localeFromEnv } from "../i18n.mjs";

// Signal: exchange the session ticket for a team-relay-v1 grant.
export function requestRelayGrant({ signalUrl, ticket, debug = () => {}, t = createTranslator(localeFromEnv()) }) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let connectionId = null;
    let relayTimer = null;
    const socket = new WebSocket(signalUrl);
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(relayTimer);
      if (error) {
        try {
          socket.close();
        } catch {
          // ignore
        }
        reject(error);
      } else {
        resolve({ ...value, socket });
      }
    };
    const timer = setTimeout(() => finish(new Error(t("signal.timeout"))), 75_000);

    socket.addEventListener("open", () => {
      debug(`signal: connected ${signalUrl}`);
      socket.send(
        JSON.stringify({
          type: "hello",
          version: 1,
          peer: "client",
          teamRelay: true,
          token: ticket,
          goAway: true,
        }),
      );
    });
    socket.addEventListener("error", () => finish(new Error(t("signal.connectFailed"))));
    socket.addEventListener("close", (event) => {
      finish(new Error(t("signal.closed", { code: event.code || t("signal.noCode") })));
    });
    socket.addEventListener("message", (event) => {
      if (typeof event.data !== "string") return;
      let message;
      try {
        message = JSON.parse(event.data);
      } catch {
        return;
      }
      if (message.type === "error") {
        finish(new Error(t("signal.rejected", { code: message.code, detail: message.message ? ` (${message.message})` : "" })));
        return;
      }
      if (message.type === "host-waiting") {
        debug("signal: host is not connected yet; waiting for it to wake up");
        return;
      }
      if (message.type === "ready") {
        if (typeof message.connectionId === "string" && message.connectionId) {
          connectionId = message.connectionId;
          debug(`signal: ready, connection ${connectionId}`);
          const supportsRelay =
            !Array.isArray(message.capabilities) || message.capabilities.includes("team-relay-v1");
          if (!supportsRelay) {
            debug("signal: server did not advertise team-relay-v1");
            return;
          }
          clearTimeout(relayTimer);
          relayTimer = setTimeout(() => {
            if (settled) return;
            debug("signal: requesting team-relay-v1 grant");
            socket.send(JSON.stringify({ type: "team-relay-request", version: 1, connectionId }));
          }, 2_000);
        }
        return;
      }
      if (message.type === "team-relay-grant") {
        if (!connectionId || message.connectionId !== connectionId) return;
        debug("signal: relay grant received");
        finish(null, { connectionId, grant: message.grant });
        return;
      }
      if (message.type === "team-relay-unavailable") {
        finish(
          new Error(t("signal.noRelay")),
        );
      }
    });
  });
}
