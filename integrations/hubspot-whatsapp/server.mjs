import { createHmac, timingSafeEqual } from "node:crypto";
import { createServer as createHttpServer } from "node:http";

const MAX_BODY_BYTES = 1_048_576;
const PHONE_PATTERN = /^\+[1-9]\d{7,14}$/;
const API_VERSION_PATTERN = /^v\d+\.\d+$/;

function jsonResponse(response, status, body) {
  response.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(body));
}

function equalSecret(actual, expected) {
  const actualBytes = Buffer.from(actual);
  const expectedBytes = Buffer.from(expected);
  return actualBytes.length === expectedBytes.length && timingSafeEqual(actualBytes, expectedBytes);
}

async function readBody(request) {
  const chunks = [];
  let length = 0;
  for await (const chunk of request) {
    length += chunk.length;
    if (length > MAX_BODY_BYTES) {
      const error = new Error("Request body exceeds limit");
      error.statusCode = 413;
      throw error;
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function parseJson(buffer) {
  try {
    return JSON.parse(buffer.toString("utf8"));
  } catch {
    const error = new Error("Invalid JSON");
    error.statusCode = 400;
    throw error;
  }
}

function getConfig(env) {
  const required = [
    "HUBSPOT_ACCESS_TOKEN",
    "WHATSAPP_ACCESS_TOKEN",
    "WHATSAPP_PHONE_NUMBER_ID",
    "WHATSAPP_APP_SECRET",
    "WHATSAPP_VERIFY_TOKEN",
    "WHATSAPP_API_VERSION",
    "INTEGRATION_API_TOKEN",
  ];
  const missing = required.filter((key) => !env[key]);
  if (missing.length) {
    throw new Error(`Missing required environment variables: ${missing.join(", ")}`);
  }
  if (!API_VERSION_PATTERN.test(env.WHATSAPP_API_VERSION)) {
    throw new Error("WHATSAPP_API_VERSION must look like vXX.X");
  }
  return env;
}

async function hubspotRequest(path, token, fetchImpl, options = {}) {
  const response = await fetchImpl(`https://api.hubapi.com${path}`, {
    ...options,
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      ...options.headers,
    },
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(`HubSpot request failed with status ${response.status}`);
    error.statusCode = 502;
    throw error;
  }
  return body;
}

async function upsertHubSpotContact({ phone, name, token, fetchImpl }) {
  const search = await hubspotRequest("/crm/v3/objects/contacts/search", token, fetchImpl, {
    method: "POST",
    body: JSON.stringify({
      filterGroups: [{ filters: [{ propertyName: "phone", operator: "EQ", value: phone }] }],
      properties: ["phone"],
      limit: 1,
    }),
  });

  const names = (name ?? "").trim().split(/\s+/).filter(Boolean);
  const properties = {
    phone,
    ...(names.length ? { firstname: names[0], lastname: names.slice(1).join(" ") } : {}),
  };
  const existing = search.results?.[0];
  if (existing) {
    await hubspotRequest(`/crm/v3/objects/contacts/${encodeURIComponent(existing.id)}`, token, fetchImpl, {
      method: "PATCH",
      body: JSON.stringify({ properties }),
    });
    return "updated";
  }
  await hubspotRequest("/crm/v3/objects/contacts", token, fetchImpl, {
    method: "POST",
    body: JSON.stringify({ properties }),
  });
  return "created";
}

function extractIncomingMessages(payload) {
  const incoming = [];
  for (const entry of payload.entry ?? []) {
    for (const change of entry.changes ?? []) {
      const value = change.value;
      if (!value?.messages) continue;
      const names = new Map((value.contacts ?? []).map((contact) => [
        contact.wa_id,
        contact.profile?.name ?? "",
      ]));
      for (const message of value.messages) {
        incoming.push({ phone: message.from, name: names.get(message.from) ?? "" });
      }
    }
  }
  return incoming;
}

async function handleWebhook(request, response, config, fetchImpl, logger) {
  const rawBody = await readBody(request);
  const receivedSignature = request.headers["x-hub-signature-256"] ?? "";
  const expectedSignature = `sha256=${createHmac("sha256", config.WHATSAPP_APP_SECRET)
    .update(rawBody)
    .digest("hex")}`;
  if (!equalSecret(receivedSignature, expectedSignature)) {
    return jsonResponse(response, 401, { error: "Invalid webhook signature" });
  }

  const payload = parseJson(rawBody);
  const contacts = extractIncomingMessages(payload);
  let contactsSynced = 0;
  for (const contact of contacts) {
    if (typeof contact.phone !== "string") {
      logger.warn("Skipped WhatsApp webhook contact without a phone number");
      continue;
    }
    const digits = contact.phone.replace(/\D/g, "");
    const phone = `+${digits}`;
    if (!PHONE_PATTERN.test(phone)) {
      logger.warn("Skipped WhatsApp webhook contact with invalid phone format");
      continue;
    }
    await upsertHubSpotContact({
      phone,
      name: contact.name,
      token: config.HUBSPOT_ACCESS_TOKEN,
      fetchImpl,
    });
    contactsSynced += 1;
  }
  return jsonResponse(response, 200, { received: true, contactsSynced });
}

function validateOutboundMessage(input) {
  if (!input || !PHONE_PATTERN.test(input.to ?? "")) {
    return "to must be a phone number in E.164 format, such as +14155552671";
  }
  if (input.type === "text") {
    if (typeof input.text !== "string" || input.text.trim().length === 0 || input.text.length > 4096) {
      return "text must contain between 1 and 4096 characters";
    }
    return null;
  }
  if (input.type === "template") {
    if (!/^[a-z0-9_]+$/.test(input.templateName ?? "")) return "templateName is required";
    if (!/^[a-z]{2}(?:_[A-Z]{2})?$/.test(input.languageCode ?? "")) return "languageCode is invalid";
    if (input.components !== undefined && !Array.isArray(input.components)) {
      return "components must be an array";
    }
    return null;
  }
  return "type must be text or template";
}

async function sendWhatsAppMessage(input, config, fetchImpl) {
  const message = {
    messaging_product: "whatsapp",
    recipient_type: "individual",
    to: input.to,
    type: input.type,
  };
  if (input.type === "text") {
    message.text = { body: input.text, preview_url: false };
  } else {
    message.template = {
      name: input.templateName,
      language: { code: input.languageCode },
      ...(input.components ? { components: input.components } : {}),
    };
  }

  const url = `https://graph.facebook.com/${config.WHATSAPP_API_VERSION}/${config.WHATSAPP_PHONE_NUMBER_ID}/messages`;
  const result = await fetchImpl(url, {
    method: "POST",
    headers: {
      authorization: `Bearer ${config.WHATSAPP_ACCESS_TOKEN}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(message),
  });
  const body = await result.json().catch(() => ({}));
  if (!result.ok) {
    const error = new Error(`WhatsApp API request failed with status ${result.status}`);
    error.statusCode = 502;
    throw error;
  }
  return body;
}

export function createServer({
  env = process.env,
  fetchImpl = fetch,
  logger = console,
} = {}) {
  return createHttpServer(async (request, response) => {
    const url = new URL(request.url, "http://localhost");
    try {
      if (request.method === "GET" && url.pathname === "/health") {
        return jsonResponse(response, 200, { status: "ok" });
      }

      const config = getConfig(env);
      if (request.method === "GET" && url.pathname === "/webhooks/whatsapp") {
        const valid = url.searchParams.get("hub.mode") === "subscribe"
          && equalSecret(url.searchParams.get("hub.verify_token") ?? "", config.WHATSAPP_VERIFY_TOKEN);
        if (!valid) return jsonResponse(response, 403, { error: "Webhook verification failed" });
        response.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
        return response.end(url.searchParams.get("hub.challenge") ?? "");
      }

      if (request.method === "POST" && url.pathname === "/webhooks/whatsapp") {
        return await handleWebhook(request, response, config, fetchImpl, logger);
      }

      if (request.method === "POST" && url.pathname === "/api/whatsapp/send") {
        const authorization = request.headers.authorization ?? "";
        if (!authorization.startsWith("Bearer ")
          || !equalSecret(authorization.slice("Bearer ".length), config.INTEGRATION_API_TOKEN)) {
          return jsonResponse(response, 401, { error: "Unauthorized" });
        }
        const input = parseJson(await readBody(request));
        const validationError = validateOutboundMessage(input);
        if (validationError) return jsonResponse(response, 400, { error: validationError });
        const result = await sendWhatsAppMessage(input, config, fetchImpl);
        return jsonResponse(response, 200, {
          messageId: result.messages?.[0]?.id ?? null,
          status: "accepted",
        });
      }

      return jsonResponse(response, 404, { error: "Not found" });
    } catch (error) {
      logger.error(error.message);
      return jsonResponse(response, error.statusCode ?? 500, {
        error: error.statusCode === 400 ? error.message : "Request could not be completed",
      });
    }
  });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const server = createServer();
  const port = Number(process.env.PORT ?? 3000);
  server.listen(port, () => console.log(`HubSpot/WhatsApp integration listening on port ${port}`));
}
