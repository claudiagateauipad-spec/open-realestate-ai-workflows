import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { after, before, test } from "node:test";
import { createServer } from "./server.mjs";

const env = {
  HUBSPOT_ACCESS_TOKEN: "hubspot-test-token",
  WHATSAPP_ACCESS_TOKEN: "whatsapp-test-token",
  WHATSAPP_PHONE_NUMBER_ID: "phone-number-id",
  WHATSAPP_APP_SECRET: "app-secret",
  WHATSAPP_VERIFY_TOKEN: "verify-me",
  WHATSAPP_API_VERSION: "v99.0",
  INTEGRATION_API_TOKEN: "integration-secret",
};

let server;
let baseUrl;
let requests;

before(async () => {
  requests = [];
  const fetchImpl = async (url, options) => {
    requests.push({ url, options });
    if (url.endsWith("/contacts/search")) return Response.json({ results: [] });
    if (url.endsWith("/contacts")) return Response.json({ id: "created-contact" });
    if (url.endsWith("/messages")) return Response.json({ messages: [{ id: "wamid.example" }] });
    return Response.json({});
  };
  server = createServer({ env, fetchImpl, logger: { warn() {}, error() {} } });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
});

test("verifies the Meta webhook challenge", async () => {
  const response = await fetch(
    `${baseUrl}/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=verify-me&hub.challenge=12345`,
  );
  assert.equal(response.status, 200);
  assert.equal(await response.text(), "12345");
});

test("rejects webhook requests without a valid signature", async () => {
  const response = await fetch(`${baseUrl}/webhooks/whatsapp`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{}",
  });
  assert.equal(response.status, 401);
  assert.equal(requests.length, 0);
});

test("syncs incoming WhatsApp contacts to HubSpot", async () => {
  const body = JSON.stringify({
    entry: [{
      changes: [{
        value: {
          contacts: [{ wa_id: "14155552671", profile: { name: "Ada Lovelace" } }],
          messages: [{ from: "14155552671", id: "wamid.inbound" }],
        },
      }],
    }],
  });
  const signature = createHmac("sha256", env.WHATSAPP_APP_SECRET).update(body).digest("hex");
  const response = await fetch(`${baseUrl}/webhooks/whatsapp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-hub-signature-256": `sha256=${signature}`,
    },
    body,
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { received: true, contactsSynced: 1 });
  assert.equal(requests.length, 2);
  assert.deepEqual(JSON.parse(requests[1].options.body), {
    properties: { phone: "+14155552671", firstname: "Ada", lastname: "Lovelace" },
  });
});

test("requires auth and sends WhatsApp messages through the Cloud API", async () => {
  const unauthorized = await fetch(`${baseUrl}/api/whatsapp/send`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ to: "+14155552671", type: "text", text: "Hello" }),
  });
  assert.equal(unauthorized.status, 401);

  const response = await fetch(`${baseUrl}/api/whatsapp/send`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${env.INTEGRATION_API_TOKEN}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ to: "+14155552671", type: "template", templateName: "hello_world", languageCode: "en_US" }),
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { messageId: "wamid.example", status: "accepted" });
  const sentRequest = requests.at(-1);
  assert.match(sentRequest.url, /graph\.facebook\.com\/v99\.0\/phone-number-id\/messages$/);
  assert.deepEqual(JSON.parse(sentRequest.options.body).template, {
    name: "hello_world",
    language: { code: "en_US" },
  });
});
