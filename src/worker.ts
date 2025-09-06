interface Env {
  GOOGLE_CLIENT_EMAIL: string;
  GOOGLE_PRIVATE_KEY: string; // PKCS8 PEM from service account
  GOOGLE_SPREADSHEET_ID: string;
  GOOGLE_SHEET_NAME: string; // e.g., "Sheet1"
  WHATSAPP_VERIFY_TOKEN?: string; // token used for webhook verification
}

const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
const SHEETS_BASE = "https://sheets.googleapis.com/v4/spreadsheets";

function base64urlFromString(input: string): string {
  const encoder = new TextEncoder();
  return base64urlFromBytes(encoder.encode(input));
}

function base64urlFromArrayBuffer(buf: ArrayBuffer): string {
  return base64urlFromBytes(new Uint8Array(buf));
}

function base64urlFromBytes(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.byteLength; i++) binary += String.fromCharCode(bytes[i]);
  const b64 = btoa(binary);
  return b64.replaceAll("+", "-").replaceAll("/", "_").replaceAll(/=+$/g, "");
}

function pemToArrayBuffer(pem: string): ArrayBuffer {
  const normalized = pem
    .replaceAll("\r", "")
    .replace("-----BEGIN PRIVATE KEY-----", "")
    .replace("-----END PRIVATE KEY-----", "")
    .replaceAll("\n", "");
  const binary = atob(normalized);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}

async function signJWT_RS256(header: Record<string, unknown>, payload: Record<string, unknown>, privateKeyPem: string): Promise<string> {
  const headerB64 = base64urlFromString(JSON.stringify(header));
  const payloadB64 = base64urlFromString(JSON.stringify(payload));
  const unsigned = `${headerB64}.${payloadB64}`;

  // Normalize private key (handle \n in env var)
  const pem = privateKeyPem.includes("\\n") ? privateKeyPem.replaceAll("\\n", "\n") : privateKeyPem;
  const keyData = pemToArrayBuffer(pem);
  const cryptoKey = await crypto.subtle.importKey(
    "pkcs8",
    keyData,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const signature = await crypto.subtle.sign(
    { name: "RSASSA-PKCS1-v1_5" },
    cryptoKey,
    new TextEncoder().encode(unsigned)
  );
  const sigB64 = base64urlFromArrayBuffer(signature);
  return `${unsigned}.${sigB64}`;
}

async function getGoogleAccessToken(env: Env): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const iat = now;
  const exp = now + 3600; // 1 hour

  const header = { alg: "RS256", typ: "JWT" };
  const payload = {
    iss: env.GOOGLE_CLIENT_EMAIL,
    scope: "https://www.googleapis.com/auth/spreadsheets",
    aud: GOOGLE_TOKEN_URL,
    iat,
    exp,
  };

  const assertion = await signJWT_RS256(header, payload, env.GOOGLE_PRIVATE_KEY);
  const body = new URLSearchParams({
    grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
    assertion,
  });

  const res = await fetch(GOOGLE_TOKEN_URL, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body,
  });

  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Failed to obtain Google access token: ${res.status} ${text}`);
  }
  const json = (await res.json()) as { access_token: string };
  return json.access_token;
}

async function appendToSheet(env: Env, values: (string | number | boolean | null)[][]): Promise<void> {
  const token = await getGoogleAccessToken(env);
  const spreadsheetId = env.GOOGLE_SPREADSHEET_ID;
  const sheetName = env.GOOGLE_SHEET_NAME;
  const url = `${SHEETS_BASE}/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(sheetName)}:append?valueInputOption=RAW`;

  const res = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ values }),
  });

  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Sheets append failed: ${res.status} ${text}`);
  }
}

function jsonResponse(data: unknown, init?: ResponseInit): Response {
  return new Response(JSON.stringify(data), {
    headers: { "content-type": "application/json" },
    ...init,
  });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const { method } = request;
    const url = new URL(request.url);

    if (method === "GET") {
      // WhatsApp/Meta Webhook Verification
      const mode = url.searchParams.get("hub.mode");
      const challenge = url.searchParams.get("hub.challenge");
      const verifyToken = url.searchParams.get("hub.verify_token");

      if (mode === "subscribe" && challenge) {
        try {
          console.log("Verification request:", { path: url.pathname, mode });
        } catch {}

        const expected = env.WHATSAPP_VERIFY_TOKEN;
        if (!expected) {
          console.error("Missing WHATSAPP_VERIFY_TOKEN env var for verification");
          return new Response("Missing verify token", { status: 500 });
        }
        if (verifyToken === expected) {
          return new Response(challenge, {
            status: 200,
            headers: { "content-type": "text/plain; charset=UTF-8" },
          });
        }
        return new Response("Forbidden", { status: 403 });
      }

      // Basic health endpoint when not a verification request
      return new Response("ok", { status: 200 });
    }

    if (method !== "POST") {
      return new Response("Method Not Allowed", { status: 405 });
    }

    let payload: any;
    try {
      payload = await request.json();
    } catch (err) {
      console.error("Invalid JSON body", err);
      return jsonResponse({ error: "Invalid JSON" }, { status: 400 });
    }

    // Log whole payload for observability (shows up in Cloudflare logs)
    try {
      console.log("WhatsApp webhook received:", JSON.stringify(payload));
    } catch (_) {
      console.log("WhatsApp webhook received (payload not serializable)");
    }

    // Prepare a simple row: [timestamp, json]
    const timestamp = new Date().toISOString();
    const row = [timestamp, JSON.stringify(payload)];

    try {
      await appendToSheet(env, [row]);
    } catch (err) {
      console.error("Error writing to Google Sheets:", err);
      return jsonResponse({ status: "error", message: "Failed to write to Google Sheets" }, { status: 500 });
    }

    return jsonResponse({ status: "ok" }, { status: 200 });
  },
};
