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

function matches(meeting, discovery, lead) {
  const scheduled = Date.parse(meeting.scheduled_start_time);
  const recorded = Date.parse(meeting.recording_start_time);
  const scheduledMatch = Math.abs(scheduled - discovery.at) <= 60000;
  if (!scheduledMatch && (Number.isFinite(scheduled) || !(Math.abs(recorded - discovery.at) <= 15 * 60000))) return false;
  const email = normalized(lead.email);
  const invitees = (meeting.calendar_invitees || []).map(i => normalized(i.email)).filter(e =>
    e && e !== normalized(meeting.recorded_by?.email) && !e.endsWith('@estetica-premium.it'));
  if (email && invitees.length) return invitees.includes(email);
  // Some calls use only a Meet link. Require the exact calendar title, time and a distinctive lead name.
  const title = words(discovery.title);
  const name = words(lead.name);
  return scheduledMatch && name.length >= 8 && name.includes(' ') && /\bdiscovery\b/.test(title)
    && (' ' + title + ' ').includes(' ' + name + ' ') && title === words(meeting.meeting_title || meeting.title);
}

async function findSummary(discovery, lead, key, signal) {
  const url = new URL('https://api.fathom.ai/external/v1/meetings');
  url.searchParams.set('created_after', new Date(discovery.at - 7200000).toISOString());
  url.searchParams.set('created_before', new Date(discovery.at + 86400000).toISOString());
  url.searchParams.set('include_summary', 'true');
  const found = new Map();
  for (let page = 0; page < 5; page++) {
    const response = await fetch(url, { signal, redirect: 'error', headers: { 'X-Api-Key': key } });
    if ([401, 403].includes(response.status)) return { state: 'connection' };
    if (!response.ok) { console.warn('Discovery provider', response.status); throw new Error('Fathom'); }
    const data = await response.json();
    for (const meeting of data.items) {
      if (!meeting.recording_id || !matches(meeting, discovery, lead)) continue;
      found.set(meeting.recording_id, meeting.default_summary?.markdown_formatted?.trim());
    }
    if (found.size > 1) return { state: 'ambiguous' };
    if (!data.next_cursor) {
      if (!found.size) return { state: 'unmatched' };
      const [summary] = found.values();
      return summary ? { state: 'ready', at: new Date(discovery.at).toISOString(), summary } : { state: 'pending' };
    }
    url.searchParams.set('cursor', data.next_cursor);
  }
  return { state: 'ambiguous' };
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
  const { eventId, leadId, source } = req.body || {};
  if (![leadId, eventId].every(id => typeof id === 'string' && uuid.test(id)) || !['crm','google'].includes(source)) return fail(400);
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
          select: 'title,' + date, client_id, lead_id: 'eq.' + leadId, appointment_type: 'eq.discovery',
          [date]: 'lt.' + before, ...valid, order: date + '.desc', limit: '1',
        });
        return call && { at: Date.parse(call[date]), title: call.title };
      }),
    ]);
    if (!lead) return fail(404);
    const [discovery] = previous.filter(Boolean).sort((a,b) => b.at - a.at);
    if (!discovery) return res.status(200).json({ state: 'missing' });
    return res.status(200).json(await findSummary(discovery, lead, key, signal));
  } catch {
    return fail(503);
  }
}
