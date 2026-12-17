import { createHmac, timingSafeEqual } from 'node:crypto';
const owner = 'cc9de596-9011-4d70-b3f5-4c5e49f6cec3';
const origin = 'https://crm-estetica-premium.vercel.app';
const db = 'https://mvujbtygcmowkbvoqcgp.supabase.co';
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const tables = {
  crm: { table: 'sales_tasks', date: 'due_at', valid: { confirmation_for: 'is.null',
    appointment_status: 'in.(held,scheduled,rescheduled)', or: '(appointment_outcome.is.null,appointment_outcome.not.in.(no_show,no_answer))' } },
  google: { table: 'google_sales_appointments', date: 'starts_at', valid: { outcome: 'not.in.(excluded,no_show,rescheduled)' } },
};
const normalized = value => String(value || '').trim().toLowerCase();
const words = value => normalized(value).replace(/[^\p{L}\d]+/gu, ' ').trim();

function meetCode(value) {
  return normalized(value).match(/^https:\/\/meet\.google\.com\/([a-z0-9-]+)(?:[/?#]|$)/)?.[1];
}

function matches(meeting, event) {
  const scheduled = Date.parse(meeting.scheduled_start_time);
  const recorded = Date.parse(meeting.recording_start_time);
  const scheduledMatch = Math.abs(scheduled - event.at) <= 60000;

  const code = meetCode(event.meet);
  const recordingCode = meetCode(meeting.meeting_url);
  if (code && recordingCode && code !== recordingCode) return false;
  // Link-only bookings (including setter calls) can be labelled Impromptu.
  // Never relax the time check on the strength of a name or email alone.
  const impromptu = /^impromptu google meet meeting$/i.test(meeting.meeting_title || meeting.title || '');
  if (!scheduledMatch && (Math.abs(recorded - event.at) > 15 * 60000 || !Number.isFinite(recorded) ||
    (Number.isFinite(scheduled) && !(impromptu && code && code === recordingCode)))) return false;
  const email = normalized(event.email);
  const invitees = (meeting.calendar_invitees || []).map(i => normalized(i.email)).filter(e =>
    e && e !== normalized(meeting.recorded_by?.email) && !e.endsWith('@estetica-premium.it'));
  if (email && invitees.length && !invitees.includes(email)) return false;
  if (code && recordingCode) return true;
  if (email && invitees.includes(email)) return true;
  // Never rely on time alone. For calls without guests require a distinctive exact title.
  const name = words(event.name);
  return scheduledMatch && [event.title, event.googleTitle].some(raw => {
    const title = words(raw);
    if (!title || title !== words(meeting.meeting_title || meeting.title)) return false;
    const subject = title.replace(/\b(discovery|demo|video|closing|telefonica|telefonico|setting|follow up|call|appuntamento|conferma|riunione|estetica premium)\b/g, ' ').trim();
    if (subject.length < 6) return false;
    if (name) return name.length >= 5 && (' ' + title + ' ').includes(' ' + name + ' ');
    return subject.length >= 10 && subject.includes(' ');
  });
}

function recordingLink(value) {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || !['fathom.video', 'app.fathom.video', 'fathom.ai', 'app.fathom.ai'].includes(url.host)
      || url.username || url.password || !/^\/(?:calls\/|recordings\/)?[a-zA-Z0-9_-]+\/?$/.test(url.pathname)) return;
    return url.origin + url.pathname;
  } catch { return; }
}

const proof = (key, id, expiry) => createHmac('sha256', key)
  .update('crm-transcript:v1:' + owner + ':' + id + ':' + expiry).digest('hex');

function recording(meeting, key, at) {
  const id = String(meeting.recording_id);
  const expiry = Date.now() + 2 * 3600000;
  return {
    at: new Date(at).toISOString(),
    url: recordingLink(meeting.url),
    ticket: id + '.' + expiry + '.' + proof(key, id, expiry),
    summary: meeting.default_summary?.markdown_formatted?.trim() || '',
  };
}

async function transcript(ticket, key, signal) {
  const parts = typeof ticket === 'string' && ticket.match(/^(\d{1,20})\.(\d{13})\.([a-f0-9]{64})$/);
  if (!parts || Number(parts[2]) <= Date.now() ||
    !timingSafeEqual(Buffer.from(parts[3]), Buffer.from(proof(key, parts[1], parts[2])))) return { state: 'expired' };
  const url = new URL('https://api.fathom.ai/external/v1/recordings/' + parts[1] + '/transcript');
  const response = await fetch(url, { signal, redirect: 'error', headers: { 'X-Api-Key': key } });
  if (response.status === 404 || response.status === 202) return { state: 'pending' };
  if (!response.ok) throw new Error('Transcript');
  const data = await response.json();
  const lines = (data.transcript || []).filter(line => typeof line.text === 'string' && line.text.trim()).map(line => ({
    time: String(line.timestamp || ''), speaker: String(line.speaker?.display_name || ''), text: line.text,
  }));
  return lines.length ? { state: 'ready', lines } : { state: 'pending' };
}

async function listMeetings(start, end, key, signal, metrics = false) {
  const url = new URL('https://api.fathom.ai/external/v1/meetings');
  url.searchParams.set('created_after', new Date(start - 7200000).toISOString());
  url.searchParams.set('created_before', new Date(end + 86400000).toISOString());
  if (!metrics) url.searchParams.set('include_summary', 'true');
  const found = new Map();
  for (let page = 0; page < 10; page++) {
    const response = await fetch(url, { signal, redirect: 'error', headers: { 'X-Api-Key': key } });
    if ([401, 403].includes(response.status)) return { state: 'connection' };
    if (!response.ok) throw new Error('Fathom');
    const data = await response.json();
    for (const meeting of data.items) {
      if (/^\d{1,20}$/.test(String(meeting.recording_id))) found.set(String(meeting.recording_id), meeting);
    }
    if (!data.next_cursor) return { meetings: [...found.values()] };
    url.searchParams.set('cursor', data.next_cursor);
  }
  return { state: 'unavailable' };
}

// The ID in the private call URL can differ from Fathom's transcript recording_id.
function reviewOf(meeting, reviews) {
  const id = recordingLink(meeting.url)?.match(/\/calls\/(\d+)\/?$/)?.[1];
  return id && reviews.get(id);
}

function reviewedEvent(review, event) {
  return review.event_key && Date.parse(review.event_at) === event.at &&
    (review.event_key === event.id || (event.googleId && review.event_key === 'google-' + event.googleId));
}

// A recording of the host waiting alone is not evidence that a lead attended.
// Read the transcript only for unresolved, uniquely linked discoveries. Send
// only the attendance signal and duration to the KPI view.
async function presence(meeting, key, signal) {
  const started = Date.parse(meeting.recording_start_time);
  const ended = Date.parse(meeting.recording_end_time);
  if (!(ended > started && ended <= Date.now())) return null;
  const url = new URL('https://api.fathom.ai/external/v1/recordings/' + meeting.recording_id + '/transcript');
  const response = await fetch(url, { signal, redirect: 'error', headers: { 'X-Api-Key': key } });
  if (response.status === 202 || response.status === 404) return null;
  if (!response.ok) throw new Error('Transcript');
  const { transcript } = await response.json();
  const speakers = new Set();
  for (const line of transcript || []) {
    const speaker = words(line.speaker?.display_name);
    if (!speaker || /^(unknown|sconosciuto|fathom|notetaker)\b/.test(speaker) || !line.text?.trim()) continue;
    speakers.add(speaker);
    if (speakers.size >= 2) return Math.max(1, Math.round((ended - started) / 60000));
  }
  return null;
}

async function syncWeek(body, key, signal, readReviews) {
  const { from, to, events } = body;
  const metrics = body.mode === 'metrics';
  if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || to <= from || to - from > 8 * 86400000 ||
      from < 0 || from > Date.now() || !Array.isArray(events) || events.length > 500) return { state: 'unavailable' };
  const candidates = events.filter(e => e && typeof e.id === 'string' && Number.isFinite(e.at)
    && e.at >= from && e.at < to && e.at <= Date.now());
  const [data, reviews] = await Promise.all([
    listMeetings(from, Math.min(to, Date.now()), key, signal, metrics), readReviews(from - 900000, to + 900000),
  ]);
  if (!data.meetings) return data;
  const items = data.meetings.flatMap(meeting => {
    const scheduled = Date.parse(meeting.scheduled_start_time);
    const at = Number.isFinite(scheduled) ? scheduled : Date.parse(meeting.recording_start_time);
    if (!(at >= from - 900000 && at < to + 900000 && at <= Date.now())) return [];
    const review = reviewOf(meeting, reviews);
    const eligible = candidates.filter(event => review ? reviewedEvent(review, event) : matches(meeting, event));
    if (!eligible.length && (at < from || at >= to)) return [];
    return [{ meeting, at, eligible, review }];

  });
  // Require uniqueness in both directions. Two calls in the same slot must never overwrite one another.
  const counts = new Map();
  for (const item of items) for (const e of item.eligible) counts.set(e.id, (counts.get(e.id) || 0) + 1);
  if (metrics) {
    const linked = [], pending = [];
    for (const { meeting, eligible } of items) {
      if (eligible.length !== 1 || counts.get(eligible[0].id) !== 1) continue;
      const event = eligible[0];
      const entry = { event: event.id, url: recordingLink(meeting.url), minutes: null };
      linked.push(entry);
      if (event.checkPresence === true) pending.push({ meeting, entry });
    }
    let partial = false;
    // Keep requests bounded even when a period has many unfinished calls.
    async function worker() {
      while (pending.length && !signal.aborted) {
        const { meeting, entry } = pending.pop();
        try { entry.minutes = await presence(meeting, key, signal); }
        catch { partial = true; }
      }
    }
    await Promise.all([worker(), worker()]);
    return { state: 'ready', linked, partial: partial || pending.length > 0 };
  }
  const linked = [], separate = [], reviewed = [];
  for (const { meeting, at, eligible, review } of items.sort((a,b) => b.at - a.at)) {
    if (review?.label && !review.event_key) {
      reviewed.push({ title: review.label, at: new Date(at).toISOString(), url: recordingLink(meeting.url) });
    } else if (eligible.length === 1 && counts.get(eligible[0].id) === 1) {
      linked.push({ event: eligible[0].id, ...recording(meeting, key, at) });
    } else {
      separate.push({ title: meeting.meeting_title || meeting.title || 'Call Fathom',
        at: new Date(at).toISOString(), url: recordingLink(meeting.url) });
    }
  }
  return { state: 'ready', linked, separate, reviewed };
}

async function findSummary(discovery, lead, key, signal, readReviews) {
  const data = await listMeetings(discovery.at, discovery.at, key, signal);
  if (!data.meetings) return data;
  const reviews = await readReviews(discovery.at - 7200000, discovery.at + 86400000);
  const found = data.meetings.filter(meeting => {
    const review = reviewOf(meeting, reviews);
    return review ? reviewedEvent(review, discovery) : matches(meeting, { ...discovery, ...lead });
  });
  if (found.length > 1) return { state: 'ambiguous' };
  if (!found.length) return { state: 'unmatched' };
  return { state: 'ready', ...recording(found[0], key, discovery.at) };
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  // Only status codes and fixed step names in logs, never identities, credentials or notes.
  const fail = (code, step, status) => {
    if (step) console.warn('Discovery', step, status ?? code);
    return res.status(code).json({ state: 'unavailable' });
  };
  if (req.method !== 'POST') return fail(405);
  if (req.headers.origin !== origin || req.headers.host !== new URL(origin).host) return fail(403, 'origin');
  const authorization = req.headers.authorization || '';
  if (!/^Bearer [\w.-]+$/.test(authorization)) return fail(401);
  const { eventId, leadId, source, mode = 'previous' } = req.body || {};
  if (!['week','metrics','previous','transcript'].includes(mode)) return fail(400);
  if (mode === 'previous' && (![leadId, eventId].every(id => typeof id === 'string' && uuid.test(id)) || !['crm','google'].includes(source))) return fail(400);
  const signal = AbortSignal.timeout(14000);
  // Vite may use the CRM's fallback public anon key when no runtime env is present.
  const apikey = process.env.VITE_SUPABASE_ANON_KEY?.trim() || req.headers.apikey;
  if (!apikey) return fail(503, 'configuration');
  const options = { signal, redirect: 'error', headers: { authorization, apikey } };
  async function rows(table, filters) {
    const url = new URL('/rest/v1/' + table, db);
    url.search = new URLSearchParams(filters).toString();
    const response = await fetch(url, options);
    if (!response.ok) { console.warn('Discovery lookup', table, response.status); throw new Error('Calendar'); }
    return response.json();
  }
  try {
    const user = await fetch(new URL('/auth/v1/user', db), options);
    if (!user.ok) return fail(403, 'session', user.status);
    if ((await user.json()).id !== owner) return fail(403);
    const [profile] = await rows('profiles', { select: 'role', id: 'eq.' + owner });
    if (profile?.role !== 'admin') return fail(403, 'role');
    const key = process.env.FATHOM_API_KEY?.trim();
    if (!key) return res.status(200).json({ state: 'connection' });
    async function readReviews(from, to) {
      const records = await rows('fathom_calendar_reviews', {
        select: 'call_id,event_key,event_at,label', owner_id: 'eq.' + owner,
        and: '(call_at.gte.' + new Date(from).toISOString() + ',call_at.lt.' + new Date(to).toISOString() + ')',
      });
      return new Map(records.map(row => [row.call_id, row]));
    }
    if (mode === 'week' || mode === 'metrics') return res.status(200).json(await syncWeek(req.body, key, signal, readReviews));
    if (mode === 'transcript') return res.status(200).json(await transcript(req.body.ticket, key, signal));
    // Both dates and the identity are resolved with the signed-in user's database permissions.
    const { table, date } = tables[source];
    const [demo] = await rows(table, {
      select: 'client_id,' + date, id: 'eq.' + eventId, lead_id: 'eq.' + leadId, appointment_type: 'eq.demo',
      ...(source === 'crm' ? { confirmation_for: 'is.null', appointment_status: 'neq.cancelled' } : { outcome: 'neq.excluded' }),
    });
    if (!demo || !Number.isFinite(Date.parse(demo[date]))) return fail(404);
    const before = new Date(Math.min(Date.now(), Date.parse(demo[date]))).toISOString();
    const client_id = 'eq.' + demo.client_id;
    const [[lead], ...previous] = await Promise.all([
      rows('leads', { select: 'email,name', id: 'eq.' + leadId, client_id }),
      ...Object.values(tables).map(async sourceTable => {
        const { table, date, valid } = sourceTable;
        const [call] = await rows(table, {
          select: 'id,google_event_id,title,' + date, client_id, lead_id: 'eq.' + leadId, appointment_type: 'eq.discovery',
          [date]: 'lt.' + before, ...valid, order: date + '.desc', limit: '1',
        });
        return call && { at: Date.parse(call[date]), title: call.title, googleId: call.google_event_id,
          id: table === 'sales_tasks' ? 'crm-' + call.id : 'google-' + call.google_event_id };
      }),
    ]);
    if (!lead) return fail(404);
    const [discovery] = previous.filter(Boolean).sort((a,b) => b.at - a.at);
    if (!discovery) return res.status(200).json({ state: 'missing' });
    return res.status(200).json(await findSummary(discovery, lead, key, signal, readReviews));
  } catch {
    return fail(503);
  }
}
