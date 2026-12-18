// Google Sheets helpers for the event submission form.
// No npm packages: signs a service-account token with Node's crypto and calls
// the Sheets REST API with fetch. Files starting with "_" in /api are not
// routes on Vercel, so this is only reachable through submit-event.js.
//
// Environment variables (set in Vercel > Project > Settings > Environment Variables):
//   GOOGLE_SERVICE_ACCOUNT_JSON  the whole JSON key file of the service account
//   MANUAL_EVENTS_SHEET_ID       the ID of the "RVA Tonight Manual Events" sheet
// The sheet must be shared with the service account's email as Editor.

const crypto = require("crypto");

const SHEETS_API = "https://sheets.googleapis.com/v4/spreadsheets";
const SCOPE = "https://www.googleapis.com/auth/spreadsheets";

let cachedToken = null; // { token, expiresAt }

function readCredentials() {
  const raw = process.env.GOOGLE_SERVICE_ACCOUNT_JSON;
  const sheetId = (process.env.MANUAL_EVENTS_SHEET_ID || "").trim();
  if (!raw || !sheetId) return null;
  let creds;
  try {
    creds = JSON.parse(raw);
  } catch {
    throw new Error("GOOGLE_SERVICE_ACCOUNT_JSON is not valid JSON");
  }
  if (!creds.client_email || !creds.private_key) {
    throw new Error("GOOGLE_SERVICE_ACCOUNT_JSON is missing client_email or private_key");
  }
  return {
    email: creds.client_email,
    // Some dashboards keep "\n" as two characters; turn them back into newlines
    key: creds.private_key.replace(/\\n/g, "\n"),
    tokenUri: creds.token_uri || "https://oauth2.googleapis.com/token",
    sheetId,
  };
}

function isConfigured() {
  return Boolean(process.env.GOOGLE_SERVICE_ACCOUNT_JSON && process.env.MANUAL_EVENTS_SHEET_ID);
}

function base64url(input) {
  return Buffer.from(input).toString("base64").replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
}

async function getAccessToken(creds) {
  const now = Math.floor(Date.now() / 1000);
  if (cachedToken && cachedToken.expiresAt - 60 > now) return cachedToken.token;

  const header = base64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = base64url(
    JSON.stringify({ iss: creds.email, scope: SCOPE, aud: creds.tokenUri, iat: now, exp: now + 3600 })
  );
  const signer = crypto.createSign("RSA-SHA256");
  signer.update(`${header}.${claims}`);
  const signature = signer.sign(creds.key).toString("base64").replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");

  const res = await fetch(creds.tokenUri, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: `${header}.${claims}.${signature}`,
    }),
  });
  if (!res.ok) throw new Error(`Google token request failed: ${res.status} ${await res.text()}`);
  const data = await res.json();
  cachedToken = { token: data.access_token, expiresAt: now + (data.expires_in || 3600) };
  return cachedToken.token;
}

async function sheetsRequest(creds, path, options = {}) {
  const token = await getAccessToken(creds);
  const res = await fetch(`${SHEETS_API}/${creds.sheetId}${path}`, {
    ...options,
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", ...(options.headers || {}) },
  });
  if (!res.ok) throw new Error(`Sheets API ${res.status} on ${path.split("?")[0]}: ${await res.text()}`);
  return res.json();
}

async function getValues(creds, range) {
  const data = await sheetsRequest(creds, `/values/${encodeURIComponent(range)}`);
  return data.values || [];
}

module.exports = { readCredentials, isConfigured, sheetsRequest, getValues };
