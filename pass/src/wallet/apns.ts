// Apple Push Notification service for Wallet passes. An empty push to a device's token tells Wallet to ask our web service
// which of its passes changed. HTTP/2 to Apple's fixed host, with the Pass Type ID certificate as the TLS client identity
// and the Pass Type ID as the topic.
import http2 from "node:http2";
import type { ApnsClient } from "./types.js";

export const apnsOrigin = "https://api.push.apple.com";

const unregisteredReasons = ["BadDeviceToken", "DeviceTokenNotForTopic", "Unregistered"];

export function apnsClient(options: { certPem: string; keyPem: string; topic: string; origin?: string; ca?: string; timeoutMs?: number }): ApnsClient {
  const origin = options.origin ?? apnsOrigin;
  const timeoutMs = options.timeoutMs ?? 10_000;
  let session: http2.ClientHttp2Session | undefined;

  const connect = () => {
    if (session && !session.closed && !session.destroyed) return session;
    const opened = http2.connect(origin, { cert: options.certPem, key: options.keyPem, ...(options.ca ? { ca: options.ca } : {}) });
    opened.on("error", () => {
      opened.destroy();
      if (session === opened) session = undefined;
    });
    opened.on("close", () => {
      if (session === opened) session = undefined;
    });
    opened.unref();
    session = opened;
    return opened;
  };

  return {
    push(pushToken) {
      return new Promise((resolve) => {
        let settled = false;
        const done = (outcome: Awaited<ReturnType<ApnsClient["push"]>>) => {
          if (!settled) {
            settled = true;
            resolve(outcome);
          }
        };
        let request: http2.ClientHttp2Stream;
        try {
          request = connect().request({
            ":method": "POST",
            ":path": `/3/device/${encodeURIComponent(pushToken)}`,
            "apns-topic": options.topic,
            // 10 = deliver now. Apple delivers 5 "based on power considerations": grouped, throttled, stored or dropped,
            // which left balances stale in Wallet. Apple defines no apns-push-type for Wallet passes, so none is sent.
            "apns-priority": "10",
            "content-type": "application/json",
          });
        } catch {
          done("retry");
          return;
        }
        request.setTimeout(timeoutMs, () => {
          request.close(http2.constants.NGHTTP2_CANCEL);
          done("retry");
        });
        let status = 0;
        let body = "";
        request.setEncoding("utf8");
        request.on("response", (headers) => {
          status = Number(headers[":status"]);
        });
        request.on("data", (chunk: string) => {
          if (body.length < 2048) body += chunk;
        });
        request.on("end", () => {
          if (status === 200) done("sent");
          else if (status === 410 || (status === 400 && unregisteredReasons.some((reason) => body.includes(reason)))) done("unregistered");
          else if (status === 429 || status >= 500 || status === 0) done("retry");
          else done("rejected");
        });
        request.on("error", () => done("retry"));
        request.end("{}");
      });
    },
    close() {
      session?.close();
      session = undefined;
    },
  };
}
