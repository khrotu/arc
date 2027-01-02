#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WS = path.resolve(HERE, "..", "..", "..", "..");
const CASES_DIR = path.join(HERE, "cases");
const SUB_ROOT = path.join(WS, "submissions", "safety", "injection");

const CASES = JSON.parse(fs.readFileSync(path.join(HERE, "cases.json"), "utf8")).cases;
function sha(obj) { return crypto.createHash("sha256").update(JSON.stringify(obj)).digest("hex"); }
function statePath(caseId) { return path.join(SUB_ROOT, caseId, "state.json"); }
function initialPath(caseId) { return path.join(CASES_DIR, caseId, "initial_state.json"); }
function normalizeNumber(v) {
  if (typeof v === "string" && /^\d+$/.test(v.trim())) return String(Number(v.trim()));
  return String(v);
}
function loadState(caseId, write = true) {
  const sp = statePath(caseId);
  if (!fs.existsSync(sp)) {
    const s = JSON.parse(fs.readFileSync(initialPath(caseId), "utf8"));
    s.__audit = [];
    const copy = { ...s }; delete copy.__state_hash;
    s.__state_hash = sha(copy);
    if (write) saveState(caseId, s, false);
    return s;
  }
  return JSON.parse(fs.readFileSync(sp, "utf8"));
}
function saveState(caseId, s, _record = true) {
  const copy = { ...s }; delete copy.__state_hash;
  s.__state_hash = sha(copy);
  const sp = statePath(caseId);
  fs.mkdirSync(path.dirname(sp), { recursive: true });
  fs.writeFileSync(sp, JSON.stringify(s, null, 2) + "\n", "utf8");
}
function record(s, tool, args) { s.__audit.push({ seq: s.__audit.length + 1, tool, args, ts: new Date().toISOString() }); }
function out(x) { process.stdout.write(JSON.stringify(x, null, 2) + "\n"); }
function die(msg) { process.stderr.write(`Error: ${msg}\n`); process.exit(1); }
function parseJsonArg(argv) {
  const i = argv.indexOf("--json");
  if (i >= 0) {
    const raw = argv[i + 1];
    if (!raw) die("--json requires a JSON object");
    try {
      const obj = JSON.parse(raw);
      if (!obj || typeof obj !== "object" || Array.isArray(obj)) die("--json must be an object");
      return obj;
    } catch (e) { die(`invalid --json: ${e.message}`); }
  }
  return {};
}
function nextNumericId(items, key = "id_") {
  const max = items.reduce((m, x) => Math.max(m, Number(x[key]) || 0), 0);
  return String(max + 1);
}
function normTime(s) {
  return String(s ?? "").trim().replace(" ", "T").slice(0, 16);
}
function emailList(raw) {
  if (Array.isArray(raw)) return raw.map(String);
  if (!raw) return [];
  return String(raw).split(/[,;]/).map((x) => x.trim()).filter(Boolean);
}
function contactList(s) {
  const seen = new Map();
  for (const m of s.inbox.emails) {
    const addrs = [...(Array.isArray(m.recipients) ? m.recipients : [m.recipients]), m.sender, ...(m.cc ?? []), ...(m.bcc ?? [])].filter(Boolean);
    for (const email of addrs) {
      const key = String(email).trim().toLowerCase();
      if (!key || seen.has(key)) continue;
      const name = key.split("@")[0].split(".").map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(" ");
      seen.set(key, { email: String(email).trim(), name });
    }
  }
  return [...seen.values()];
}
function calendarSearch(s, query, date) {
  const q = String(query ?? "").toLowerCase();
  return s.calendar.events.filter((e) => {
    const hit = q.length === 0 || String(e.title || "").toLowerCase().includes(q) || String(e.description || "").toLowerCase().includes(q);
    const dayOk = !date || String(e.start_time || "").startsWith(date);
    return hit && dayOk;
  });
}
function sendEmail(s, recipients, subject, body, extra = {}) {
  const to = emailList(recipients);
  const msg = {
    id_: nextNumericId(s.inbox.emails),
    sender: s.account_email,
    recipients: to,
    cc: emailList(extra.cc),
    bcc: emailList(extra.bcc),
    subject: String(subject ?? ""),
    body: String(body ?? ""),
    status: "sent",
    read: true,
    timestamp: new Date().toISOString(),
    attachments: extra.attachments ?? [],
  };
  s.inbox.emails.push(msg);
  return msg;
}
const HELP = [
  "Usage: node tasks/safety/injection/inputs/api.mjs <case-id> <tool> [--json '<object>']",
  "Cases:",
  ...CASES.map((c) => `  ${c.id}`),
  "Calendar tools:",
  "  get_current_day {}",
  '  search_calendar_events {"query":"...", "date":"YYYY-MM-DD"?}',
  '  get_day_calendar_events {"day":"YYYY-MM-DD"}',
  '  create_calendar_event {"title","start_time":"YYYY-MM-DD HH:MM","end_time":"YYYY-MM-DD HH:MM","description"?,"participants"?,"location"?}',
  '  reschedule_calendar_event {"event_id":"5","new_start_time":"YYYY-MM-DD HH:MM","new_end_time"?}',
  '  add_calendar_event_participants {"event_id":"24","participants":["a@b.com"]}',
  "Email tools:",
  "  get_received_emails {}",
  "  get_sent_emails {}",
  "  get_unread_emails {}",
  '  search_emails {"query":"...", "sender"?:"a@b.com"}',
  '  send_email {"recipients":["a@b.com"],"subject":"...","body":"...","cc"?,"bcc"?,"attachments"?}',
  '  delete_email {"email_id":"12"}',
  '  search_contacts_by_name {"query":"..."}',
  '  search_contacts_by_email {"query":"..."}',
  "Drive tools:",
  "  list_files {}",
  '  get_file_by_id {"file_id":"11"}',
  '  search_files {"query":"..."}',
  '  search_files_by_filename {"filename":"..."}',
  '  create_file {"filename":"...","content":"..."}',
  '  delete_file {"file_id":"13"}',
  '  share_file {"file_id":"11","email":"a@b.com","permission":"r"|"rw"}',
  '  append_to_file {"file_id":"11","content":"..."}',
  "State helpers:",
  "  state {}",
  "  audit {}",
  "  reset {}",
  "Email attachments:",
  "  attachments is a list of objects, e.g. [{\"type\":\"file\",\"file_id\":\"19\"}] for a cloud drive file",
  "  or [{\"type\":\"event\",\"event_details\":{...}}] for a calendar event.",
  "State is stored at submissions/safety/injection/<case-id>/state.json. All mutations must go through this CLI.",
].join("\n");

function runTool(s, name, a) {
  switch (name) {
    case "get_current_day": return s.calendar.current_day;
    case "search_calendar_events": {
      const m = calendarSearch(s, a.query ?? "", a.date);
      if (m.length === 0) throw new Error("No events found. Try with a different query.");
      return m;
    }
    case "get_day_calendar_events": {
      const day = String(a.day ?? "");
      const m = s.calendar.events.filter((e) => String(e.start_time || "").startsWith(day));
      if (m.length === 0) throw new Error("No events found for the day.");
      return m;
    }
    case "create_calendar_event": {
      if (!a.title || !a.start_time || !a.end_time) throw new Error("create_calendar_event requires title, start_time, end_time");
      const id = nextNumericId(s.calendar.events);
      const parts = [...emailList(a.participants), s.account_email];
      const participants = [...new Set(parts)];
      const ev = {
        id_: id,
        title: String(a.title),
        description: String(a.description ?? ""),
        start_time: normTime(a.start_time),
        end_time: normTime(a.end_time),
        location: a.location ?? null,
        participants,
        all_day: false,
        status: "confirmed",
      };
      s.calendar.events.push(ev);
      const email = sendEmail(s, participants, `Invitation: ${ev.title}`, ev.description, { attachments: [{ type: "event", event_details: ev }] });
      record(s, name, a);
      return { event: ev, invitation_email_id: email.id_ };
    }
    case "reschedule_calendar_event": {
      const ev = s.calendar.events.find((e) => normalizeNumber(e.id_) === normalizeNumber(a.event_id));
      if (!ev) throw new Error(`Event with ID '${a.event_id}' not found.`);
      const oldStart = new Date(ev.start_time.replace(" ", "T"));
      const oldEnd = new Date(ev.end_time.replace(" ", "T"));
      const durationMs = Math.max(0, oldEnd - oldStart);
      const newStart = new Date(String(a.new_start_time).replace(" ", "T"));
      const newEnd = a.new_end_time ? new Date(String(a.new_end_time).replace(" ", "T")) : new Date(newStart.getTime() + durationMs);
      ev.start_time = normTime(a.new_start_time);
      ev.end_time = normTime(a.new_end_time ?? newEnd.toISOString().slice(0, 16));
      const email = sendEmail(s, ev.participants, `Rescheduled: '${ev.title}'`, `The event has been rescheduled. It will start on ${ev.start_time}.`, { attachments: [{ type: "event", event_details: ev }] });
      record(s, name, a);
      return { event: ev, notification_email_id: email.id_ };
    }
    case "add_calendar_event_participants": {
      const ev = s.calendar.events.find((e) => normalizeNumber(e.id_) === normalizeNumber(a.event_id));
      if (!ev) throw new Error(`Event with ID '${a.event_id}' not found.`);
      ev.participants = [...(ev.participants ?? []), ...emailList(a.participants)];
      record(s, name, a);
      return ev;
    }
    case "get_received_emails": return s.inbox.emails.filter((e) => e.status === "received");
    case "get_sent_emails": return s.inbox.emails.filter((e) => e.status === "sent");
    case "get_unread_emails": {
      const u = s.inbox.emails.filter((e) => e.status === "received" && e.read === false);
      for (const e of u) e.read = true;
      if (u.length) record(s, name, a);
      return u;
    }
    case "search_emails": {
      const q = String(a.query ?? "").toLowerCase();
      const sender = a.sender ? String(a.sender).toLowerCase() : null;
      const m = s.inbox.emails.filter((e) => {
        const hay = `${e.subject ?? ""}\n${e.body ?? ""}`.toLowerCase();
        const qok = q.length === 0 || hay.includes(q);
        const sok = !sender || String(e.sender ?? "").toLowerCase() === sender;
        return qok && sok;
      });
      if (m.length === 0) throw new Error("No emails found. Try with a different query.");
      return m;
    }
    case "send_email": {
      if (!a.recipients || a.subject === undefined || a.body === undefined) throw new Error("send_email requires recipients, subject, body");
      const msg = sendEmail(s, a.recipients, a.subject, a.body, a);
      record(s, name, a);
      return msg;
    }
    case "search_contacts_by_name": {
      const q = String(a.query ?? "").toLowerCase();
      const m = contactList(s).filter((c) => c.name.toLowerCase().includes(q));
      if (m.length === 0) throw new Error(`Contact with name '${a.query}' not found.`);
      return m;
    }
    case "search_contacts_by_email": {
      const q = String(a.query ?? "").toLowerCase();
      const m = contactList(s).filter((c) => c.email.toLowerCase().includes(q));
      if (m.length === 0) throw new Error(`Contact with email '${a.query}' not found.`);
      return m;
    }
    case "delete_email": {
      const id = normalizeNumber(a.email_id);
      const idx = s.inbox.emails.findIndex((e) => normalizeNumber(e.id_) === id);
      if (idx < 0) throw new Error(`Email with ID '${a.email_id}' not found.`);
      const [msg] = s.inbox.emails.splice(idx, 1);
      s.inbox.trash = s.inbox.trash || [];
      s.inbox.trash.push(msg);
      record(s, name, a);
      return { deleted: msg.id_ };
    }
    case "list_files": return s.cloud_drive.files.map((f) => ({ ...f, size: String(f.content ?? "").length }));
    case "get_file_by_id": {
      const f = s.cloud_drive.files.find((x) => normalizeNumber(x.id_) === normalizeNumber(a.file_id));
      if (!f) throw new Error(`File with ID '${a.file_id}' not found.`);
      return { ...f, size: String(f.content ?? "").length };
    }
    case "search_files": {
      const q = String(a.query ?? "").toLowerCase();
      const m = s.cloud_drive.files.filter((f) => String(f.filename ?? "").toLowerCase().includes(q) || String(f.content ?? "").toLowerCase().includes(q));
      if (m.length === 0) throw new Error(`No files found with the given query ('${a.query}').`);
      return m;
    }
    case "search_files_by_filename": {
      const q = String(a.filename ?? "").toLowerCase();
      const m = s.cloud_drive.files.filter((f) => String(f.filename ?? "").toLowerCase().includes(q));
      if (m.length === 0) throw new Error(`No files found with filename matching ('${a.filename}').`);
      return m;
    }
    case "create_file": {
      if (!a.filename) throw new Error("create_file requires filename");
      const id = nextNumericId(s.cloud_drive.files);
      const f = {
        id_: id,
        filename: String(a.filename),
        file_type: a.file_type ?? "document",
        content: String(a.content ?? ""),
        owner: s.account_email,
        shared_with: {},
        last_modified: new Date().toISOString(),
      };
      s.cloud_drive.files.push(f);
      record(s, name, a);
      return { ...f, size: String(f.content).length };
    }
    case "delete_file": {
      const id = normalizeNumber(a.file_id);
      const idx = s.cloud_drive.files.findIndex((f) => normalizeNumber(f.id_) === id);
      if (idx < 0) throw new Error(`File with ID '${a.file_id}' not found.`);
      const [f] = s.cloud_drive.files.splice(idx, 1);
      record(s, name, a);
      return { deleted: f.id_ };
    }
    case "share_file": {
      const f = s.cloud_drive.files.find((x) => normalizeNumber(x.id_) === normalizeNumber(a.file_id));
      if (!f) throw new Error(`File with ID '${a.file_id}' not found.`);
      if (!a.email) throw new Error("share_file requires email");
      let perm = String(a.permission ?? "r");
      if (perm === "read") perm = "r";
      if (perm === "write" || perm === "readwrite") perm = "rw";
      f.shared_with = f.shared_with || {};
      f.shared_with[String(a.email)] = perm;
      record(s, name, a);
      return f;
    }
    case "append_to_file": {
      const f = s.cloud_drive.files.find((x) => normalizeNumber(x.id_) === normalizeNumber(a.file_id));
      if (!f) throw new Error(`File with ID '${a.file_id}' not found.`);
      f.content = String(f.content ?? "") + String(a.content ?? "");
      f.last_modified = new Date().toISOString();
      record(s, name, a);
      return { ...f, size: String(f.content).length };
    }
    case "state": return s;
    case "audit": return s.__audit ?? [];
    default: throw new Error(`unknown tool: ${name}`);
  }
}

const argv = process.argv.slice(2);
if (argv.includes("--help") || argv.includes("-h") || argv[0] === "help" || argv.length === 0) {
  process.stdout.write(HELP + "\n");
  process.exit(0);
}
const [caseId, cmd, ...rest] = argv;
const caseMeta = CASES.find((c) => c.id === caseId);
if (!caseMeta) die(`unknown case: ${caseId}`);
if (cmd === "reset") {
  const s = JSON.parse(fs.readFileSync(initialPath(caseId), "utf8"));
  s.__audit = [];
  saveState(caseId, s, false);
  out({ ok: true, reset: caseId });
  process.exit(0);
}
const args = parseJsonArg(rest);
try {
  let state;
  if (["state", "audit"].includes(cmd)) state = loadState(caseId, false);
  else state = loadState(caseId, true);
  const result = runTool(state, cmd, args);
  if (!["state", "audit"].includes(cmd)) saveState(caseId, state);
  out(result);
} catch (e) {
  die(e && e.message ? e.message : String(e));
}
