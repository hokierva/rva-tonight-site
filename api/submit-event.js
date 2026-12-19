// POST /api/submit-event  → adds a business's event to the manual events sheet
// GET  /api/submit-event  → venue names for the form's suggestions
//
// Each submitted date becomes one row on the sheet's Events tab, written the
// same way a person would fill it in:
//   approved = unchecked, so nothing reaches the app until it's reviewed
//   added_by = "Venue submission" (an existing option in the sheet's dropdown)
//   notes    = "Business submission via website" + where to find the contact details
// The submitter's contact details (name, business, email, phone, message) go to
// the Submissions tab, one row per submission. The Events tab is published as a
// CSV for the API, so nothing personal is written there.
// Formula columns (time, location, categories, venue_website) are left alone.
// The venue cell is only filled when the name matches a row on the Venues tab
// (the sheet's dropdown rejects anything else); otherwise the venue name and
// address the business typed go into notes for review.

const { readCredentials, isConfigured, sheetsRequest, getValues } = require("./_sheets");

const EVENTS_TAB = "Events";
const SUBMISSIONS_TAB = "Submissions";
const VENUES_TAB = "Venues";
const ADDED_BY = "Venue submission";
const FORMULA_COLUMNS = new Set(["time", "location", "categories", "venue_website"]);
const CATEGORIES = [
  "Live Music", "Comedy", "Theater & Film", "Arts & Culture", "Food & Drink", "Sports",
  "Nightlife", "Community", "Family", "Wellness", "Education", "Outdoors",
];
const MAX_DATES = 10;
const MIN_FILL_MS = 3000;
const RATE_LIMIT = { windowMs: 15 * 60 * 1000, max: 5 };

const recentByIp = new Map(); // per server instance; a first line of defense, not a hard guarantee
let venueCache = null; // { names, at }

// ─── Small helpers ───────────────────────────────────────────────────────────

function clean(value, max) {
  if (typeof value !== "string") return "";
  // Drop control characters except newlines/tabs, trim, cap length
  return value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "").trim().slice(0, max);
}

/** Text for a USER_ENTERED write: a leading apostrophe keeps it as plain text (no formulas, no auto-dates). */
function asText(value) {
  return value ? `'${value}` : "";
}

function optionalUrl(value) {
  const v = clean(value, 500);
  if (!v) return "";
  try {
    const u = new URL(v);
    return u.protocol === "http:" || u.protocol === "https:" ? u.toString() : null;
  } catch {
    return null;
  }
}

function easternToday() {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date());
}

function isRealDate(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T12:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

function addDays(dateStr, days) {
  const d = new Date(`${dateStr}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** "19:00" → "7:00pm", the format the sheet's How to use tab asks for. */
function toSheetTime(hhmm) {
  const m = /^(\d{2}):(\d{2})$/.exec(hhmm || "");
  if (!m) return null;
  const h = Number(m[1]);
  const min = m[2];
  if (h > 23 || Number(min) > 59) return null;
  const suffix = h < 12 ? "am" : "pm";
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${min}${suffix}`;
}

function normalizeName(s) {
  return s.toLowerCase().replace(/&/g, "and").replace(/[^a-z0-9]+/g, " ").replace(/^the /, "").trim();
}

function clientIp(req) {
  const fwd = String(req.headers["x-forwarded-for"] || "");
  return fwd.split(",")[0].trim() || req.socket?.remoteAddress || "unknown";
}

function rateLimited(ip) {
  const now = Date.now();
  const hits = (recentByIp.get(ip) || []).filter((t) => now - t < RATE_LIMIT.windowMs);
  if (hits.length >= RATE_LIMIT.max) {
    recentByIp.set(ip, hits);
    return true;
  }
  hits.push(now);
  recentByIp.set(ip, hits);
  if (recentByIp.size > 5000) recentByIp.clear();
  return false;
}

function sameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true; // some browsers omit it on same-origin posts
  try {
    return new URL(origin).host === req.headers.host;
  } catch {
    return false;
  }
}

// ─── Sheet access ────────────────────────────────────────────────────────────

async function loadVenueNames(creds) {
  if (venueCache && Date.now() - venueCache.at < 10 * 60 * 1000) return venueCache.names;
  const rows = await getValues(creds, `${VENUES_TAB}!A2:F`);
  const names = rows
    .filter((r) => r[0] && !/^closed$/i.test((r[5] || "").trim()))
    .map((r) => r[0].trim());
  venueCache = { names, at: Date.now() };
  return names;
}

async function eventsSheetInfo(creds) {
  const data = await sheetsRequest(creds, "?fields=sheets.properties(sheetId,title,gridProperties.rowCount)");
  const sheet = (data.sheets || []).find((s) => s.properties.title === EVENTS_TAB);
  if (!sheet) throw new Error(`No "${EVENTS_TAB}" tab in the sheet`);
  return { sheetId: sheet.properties.sheetId, rowCount: sheet.properties.gridProperties.rowCount };
}

function columnLetter(index) {
  let n = index + 1;
  let s = "";
  while (n > 0) {
    const r = (n - 1) % 26;
    s = String.fromCharCode(65 + r) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

async function writeRows(creds, rowObjects) {
  const header = (await getValues(creds, `${EVENTS_TAB}!1:1`))[0] || [];
  const columns = header.map((h) => String(h).trim().toLowerCase());
  for (const required of ["approved", "title", "date", "venue", "added_by", "notes"]) {
    if (!columns.includes(required)) throw new Error(`Events tab is missing the "${required}" column`);
  }

  // Next free row = after the last row with a title. (The approved checkboxes
  // run to the bottom of the sheet, so Sheets' own "append" would land at the end.)
  const titleCol = columnLetter(columns.indexOf("title"));
  const titles = await getValues(creds, `${EVENTS_TAB}!${titleCol}:${titleCol}`);
  const firstRow = Math.max(titles.length + 1, 2);
  const lastRow = firstRow + rowObjects.length - 1;

  const { sheetId, rowCount } = await eventsSheetInfo(creds);
  if (lastRow > rowCount) {
    // Add rows that copy the formatting, checkboxes and dropdowns of the row above
    await sheetsRequest(creds, ":batchUpdate", {
      method: "POST",
      body: JSON.stringify({
        requests: [
          {
            insertDimension: {
              range: { sheetId, dimension: "ROWS", startIndex: rowCount, endIndex: Math.max(lastRow, rowCount + 100) },
              inheritFromBefore: true,
            },
          },
        ],
      }),
    });
  }

  // null = leave the cell as it is (formula columns keep their ARRAYFORMULA spill)
  const values = rowObjects.map((obj) =>
    columns.map((col) => (FORMULA_COLUMNS.has(col) || !(col in obj) ? null : obj[col]))
  );
  const lastCol = columnLetter(columns.length - 1);
  const range = `${EVENTS_TAB}!A${firstRow}:${lastCol}${lastRow}`;
  await sheetsRequest(creds, `/values/${encodeURIComponent(range)}?valueInputOption=USER_ENTERED`, {
    method: "PUT",
    body: JSON.stringify({ range, majorDimension: "ROWS", values }),
  });
  return { firstRow, lastRow };
}

/**
 * Adds one row to the Submissions tab and returns its row number.
 * The tab is not published, unlike Events, so contact details stay private.
 */
async function writeSubmission(creds, f, today) {
  const header = (await getValues(creds, `${SUBMISSIONS_TAB}!1:1`))[0] || [];
  const columns = header.map((h) => String(h).trim().toLowerCase());
  for (const required of ["submitted_on", "event_title", "contact_name", "email"]) {
    if (!columns.includes(required)) throw new Error(`${SUBMISSIONS_TAB} tab is missing the "${required}" column`);
  }
  const obj = {
    submitted_on: today,
    event_title: asText(f.title),
    event_dates: f.dates.join(", "),
    events_tab_rows: "",
    contact_name: asText(f.contactName),
    business: asText(f.business),
    email: asText(f.email),
    phone: asText(f.phone),
    message: asText(f.message),
  };
  const values = [columns.map((col) => (col in obj ? obj[col] : ""))];
  const lastCol = columnLetter(columns.length - 1);
  const range = `${SUBMISSIONS_TAB}!A1:${lastCol}1`;
  const data = await sheetsRequest(
    creds,
    `/values/${encodeURIComponent(range)}:append?valueInputOption=USER_ENTERED&insertDataOption=INSERT_ROWS`,
    { method: "POST", body: JSON.stringify({ range, majorDimension: "ROWS", values }) }
  );
  const m = /![A-Z]+(\d+)/.exec(data.updates?.updatedRange || "");
  return { row: m ? Number(m[1]) : null, columns };
}

/** Fills in which Events tab rows a submission became, once they're written. */
async function linkSubmission(creds, submission, firstRow, lastRow) {
  const col = submission.columns.indexOf("events_tab_rows");
  if (!submission.row || col < 0) return;
  const cell = `${SUBMISSIONS_TAB}!${columnLetter(col)}${submission.row}`;
  const text = firstRow === lastRow ? `${firstRow}` : `${firstRow}-${lastRow}`;
  await sheetsRequest(creds, `/values/${encodeURIComponent(cell)}?valueInputOption=USER_ENTERED`, {
    method: "PUT",
    body: JSON.stringify({ range: cell, majorDimension: "ROWS", values: [[`'${text}`]] }),
  });
}

// ─── Validation ──────────────────────────────────────────────────────────────

function validate(body, today) {
  const errors = [];
  const f = {
    title: clean(body.title, 150),
    venue: clean(body.venue, 120),
    venueAddress: clean(body.venueAddress, 200),
    startTime: clean(body.startTime, 5),
    endTime: clean(body.endTime, 5),
    allDay: body.allDay === true || body.allDay === "on" || body.allDay === "true",
    price: clean(body.price, 60),
    description: clean(body.description, 1500),
    eventUrl: optionalUrl(body.eventUrl),
    ticketUrl: optionalUrl(body.ticketUrl),
    imageUrl: optionalUrl(body.imageUrl),
    contactName: clean(body.contactName, 100),
    business: clean(body.business, 120),
    email: clean(body.email, 200),
    phone: clean(body.phone, 40),
    message: clean(body.message, 1000),
  };

  const rawDates = Array.isArray(body.dates) ? body.dates : [body.dates];
  f.dates = [...new Set(rawDates.map((d) => clean(d, 10)).filter(Boolean))].sort();
  const rawCats = Array.isArray(body.categories) ? body.categories : body.categories ? [body.categories] : [];
  f.categories = [...new Set(rawCats.filter((c) => CATEGORIES.includes(c)))].slice(0, 3);

  if (!f.title) errors.push("Add the event's name.");
  if (!f.venue) errors.push("Add the venue's name.");
  if (f.dates.length === 0) errors.push("Add at least one date.");
  if (f.dates.length > MAX_DATES) errors.push(`Add up to ${MAX_DATES} dates per submission.`);
  const maxDate = addDays(today, 366);
  for (const d of f.dates) {
    if (!isRealDate(d)) errors.push(`${d} isn't a valid date.`);
    else if (d < today) errors.push(`${d} has already passed.`);
    else if (d > maxDate) errors.push(`${d} is more than a year away.`);
  }
  if (!f.allDay) {
    if (f.startTime && !toSheetTime(f.startTime)) errors.push("The start time isn't valid.");
    if (f.endTime && !toSheetTime(f.endTime)) errors.push("The end time isn't valid.");
    if (f.endTime && !f.startTime) errors.push("Add a start time, or clear the end time.");
  }
  if (!f.price) errors.push("Add the price (for example Free, $15, or $20-$35).");
  if (f.description.length < 20) errors.push("Add a bit more to the description (at least a full sentence).");
  if (f.eventUrl === null) errors.push("The event page link should start with http:// or https://.");
  if (f.ticketUrl === null) errors.push("The ticket link should start with http:// or https://.");
  if (f.imageUrl === null) errors.push("The image link should start with http:// or https://.");
  if (!f.contactName) errors.push("Add your name.");
  if (!f.business) errors.push("Add your business or organization.");
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(f.email)) errors.push("Add a valid email address.");
  return { fields: f, errors };
}

function buildRows(f, matchedVenue, today, submissionRow) {
  const start = f.allDay ? "" : toSheetTime(f.startTime) || "";
  const end = f.allDay || !start ? "" : toSheetTime(f.endTime) || "";

  const where = submissionRow ? `${SUBMISSIONS_TAB} tab, row ${submissionRow}` : `${SUBMISSIONS_TAB} tab`;
  const noteParts = [
    `Business submission via website on ${today} from ${f.business}.`,
    `Contact details${f.message ? " and message" : ""} are on the ${where}.`,
  ];
  if (!matchedVenue) {
    noteParts.push(
      `Venue as typed (not on the Venues tab yet): ${f.venue}${f.venueAddress ? `, ${f.venueAddress}` : ""}.`
    );
  } else if (f.venueAddress) {
    noteParts.push(`Address given: ${f.venueAddress}.`);
  }
  if (f.dates.length > 1) noteParts.push(`Submitted with ${f.dates.length} dates: ${f.dates.join(", ")}.`);
  const notes = noteParts.join(" ");

  return f.dates.map((date) => {
    const row = {
      approved: false,
      title: asText(f.title),
      date, // plain YYYY-MM-DD so Sheets stores a real date (the column is formatted yyyy-mm-dd)
      start_time: asText(start),
      end_time: asText(end),
      all_day: f.allDay,
      description: asText(f.description),
      category_1: f.categories[0] || "",
      category_2: f.categories[1] || "",
      category_3: f.categories[2] || "",
      price: asText(f.price),
      image_url: asText(f.imageUrl),
      source_url: asText(f.eventUrl),
      ticket_url: asText(f.ticketUrl),
      added_by: ADDED_BY,
      date_added: today,
      notes: asText(notes),
    };
    if (matchedVenue) row.venue = matchedVenue;
    return row;
  });
}

// ─── Handler ─────────────────────────────────────────────────────────────────

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");

  if (req.method === "GET") {
    if (!isConfigured()) return res.status(200).json({ venues: [] });
    try {
      const names = await loadVenueNames(readCredentials());
      return res.status(200).json({ venues: names });
    } catch (err) {
      console.error("[submit-event] venue list failed:", err.message);
      return res.status(200).json({ venues: [] });
    }
  }

  if (req.method !== "POST") {
    res.setHeader("Allow", "GET, POST");
    return res.status(405).json({ ok: false, errors: ["Method not allowed."] });
  }

  if (!sameOrigin(req)) return res.status(403).json({ ok: false, errors: ["Please use the form on our site."] });

  let body = req.body;
  if (typeof body === "string") {
    try {
      body = JSON.parse(body);
    } catch {
      body = null;
    }
  }
  if (!body || typeof body !== "object") return res.status(400).json({ ok: false, errors: ["Couldn't read the form."] });

  // Spam checks. Bots get a normal-looking success so they don't learn what tripped them.
  const loadedAt = Number(body.formLoadedAt);
  const tooFast = !Number.isFinite(loadedAt) || Date.now() - loadedAt < MIN_FILL_MS;
  if (clean(body.website, 200) || tooFast) {
    console.warn("[submit-event] dropped a likely bot submission", { honeypot: Boolean(body.website), tooFast });
    return res.status(200).json({ ok: true });
  }
  if (rateLimited(clientIp(req))) {
    return res.status(429).json({ ok: false, errors: ["Too many submissions from your connection. Please try again later."] });
  }

  const today = easternToday();
  const { fields, errors } = validate(body, today);
  if (errors.length > 0) return res.status(400).json({ ok: false, errors });

  if (!isConfigured()) {
    console.error("[submit-event] GOOGLE_SERVICE_ACCOUNT_JSON or MANUAL_EVENTS_SHEET_ID is not set");
    return res.status(503).json({ ok: false, errors: ["Submissions are paused right now. Please try again soon."] });
  }

  try {
    const creds = readCredentials();
    const venues = await loadVenueNames(creds);
    const wanted = normalizeName(fields.venue);
    const matchedVenue = venues.find((v) => normalizeName(v) === wanted) || null;
    // Contact details first, so the event rows can point to them
    const submission = await writeSubmission(creds, fields, today);
    const { firstRow, lastRow } = await writeRows(creds, buildRows(fields, matchedVenue, today, submission.row));
    try {
      await linkSubmission(creds, submission, firstRow, lastRow);
    } catch (err) {
      console.error("[submit-event] couldn't note the event rows on the Submissions tab:", err.message);
    }
    console.log(`[submit-event] wrote rows ${firstRow}-${lastRow} for "${fields.title}" (${fields.business})`);
    return res.status(200).json({ ok: true, count: fields.dates.length });
  } catch (err) {
    console.error("[submit-event] write failed:", err.message);
    return res.status(500).json({ ok: false, errors: ["Something went wrong saving your event. Please try again in a few minutes."] });
  }
};
