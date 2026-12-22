// Salon Desk -> company Google Drive backup. Deploy with verify_jwt=false (callback + cron are not JWT calls).
const URLB = Deno.env.get('SUPABASE_URL')!, SRK = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, ANON = Deno.env.get('SUPABASE_ANON_KEY')!;
const CID = Deno.env.get('GOOGLE_CLIENT_ID') || '', CSEC = Deno.env.get('GOOGLE_CLIENT_SECRET') || '';
const REDIR = URLB + '/functions/v1/gdrive';
const APP = 'https://twilight-term-94ef.unitedbuz.workers.dev/';
const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-sync-token', 'Access-Control-Allow-Methods': 'POST, GET, OPTIONS' };
const J = (o: unknown, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { ...CORS, 'Content-Type': 'application/json' } });
const sb = (p: string, init: RequestInit = {}) => fetch(URLB + '/rest/v1/' + p, { ...init, headers: { apikey: SRK, Authorization: 'Bearer ' + SRK, 'Content-Type': 'application/json', ...(init.headers || {}) } });

// ---- signed state
const enc = new TextEncoder();
async function hmac(s: string) { const k = await crypto.subtle.importKey('raw', enc.encode(CSEC), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']); return btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.sign('HMAC', k, enc.encode(s))))).replace(/[+/=]/g, ''); }
async function mkState(company: string, uid: string) { const p = btoa(JSON.stringify({ c: company, u: uid, t: Date.now() })); return p + '.' + await hmac(p); }
async function readState(st: string) { const [p, sig] = (st || '').split('.'); if (!p || sig !== await hmac(p)) return null; const o = JSON.parse(atob(p)); return Date.now() - o.t < 15 * 60e3 ? o : null; }

// ---- org structure
async function org() { const r = await (await sb('org_config?id=eq.1&select=data')).json(); const d = r[0]?.data || {}; return { comps: (d.comps || []) as any[], salons: (d.salonList || []) as any[] }; }
const parentsOf = (n: any): string[] => Array.isArray(n.parents) ? n.parents : (n.parent ? [n.parent] : []);
function ancestors(id: string, nodes: any[]) { const seen = new Set<string>([id]), q = [id]; while (q.length) { const x = q.pop()!, n = nodes.find(k => k.id === x); if (n) parentsOf(n).forEach(p => { if (!seen.has(p)) { seen.add(p); q.push(p) } }) } return [...seen]; }

// ---- caller must be an owner whose scope covers the company
async function ownerFor(req: Request, company: string) {
  const tok = (req.headers.get('authorization') || '').replace(/^Bearer /i, ''); if (!tok) return null;
  const u = await fetch(URLB + '/auth/v1/user', { headers: { apikey: ANON, Authorization: 'Bearer ' + tok } }); if (!u.ok) return null;
  const uid = (await u.json()).id; if (!uid) return null;
  const p = (await (await sb(`profiles?user_id=eq.${uid}&select=role,active,salons`)).json())[0];
  if (!p || !p.active || p.role !== 'owner') return null;
  const { comps, salons } = await org(), anc = ancestors(company, [...comps, ...salons]);
  return (p.salons || []).includes('*') || anc.some(a => (p.salons || []).includes(a)) ? uid : null;
}

// ---- Google
async function access(refresh: string) {
  const r = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ client_id: CID, client_secret: CSEC, refresh_token: refresh, grant_type: 'refresh_token' }) });
  const j = await r.json(); if (!j.access_token) throw new Error('google token: ' + (j.error || r.status)); return j.access_token as string;
}
const G = (t: string, url: string, init: RequestInit = {}) => fetch(url, { ...init, headers: { Authorization: 'Bearer ' + t, ...(init.headers || {}) } });
const q = (s: string) => s.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
async function folder(t: string, name: string, parent: string) {
  const l = await (await G(t, 'https://www.googleapis.com/drive/v3/files?fields=files(id)&q=' + encodeURIComponent(`name='${q(name)}' and '${parent}' in parents and mimeType='application/vnd.google-apps.folder' and trashed=false`))).json();
  if (l.files?.[0]) return l.files[0].id as string;
  const c = await (await G(t, 'https://www.googleapis.com/drive/v3/files?fields=id', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name, mimeType: 'application/vnd.google-apps.folder', parents: [parent] }) })).json();
  if (!c.id) throw new Error('folder ' + name); return c.id as string;
}
async function sheetFromCsv(t: string, name: string, parent: string, csv: string, hasRows: boolean) {
  const old = (await (await G(t, 'https://www.googleapis.com/drive/v3/files?fields=files(id)&q=' + encodeURIComponent(`name='${q(name)}' and '${parent}' in parents and trashed=false`))).json()).files || [];
  if (!hasRows && old.length) return 'kept';           // never overwrite a good file with an empty day
  const b = 'b' + crypto.randomUUID();
  const body = `--${b}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify({ name, parents: [parent], mimeType: 'application/vnd.google-apps.spreadsheet' })}\r\n--${b}\r\nContent-Type: text/csv; charset=UTF-8\r\n\r\n${csv}\r\n--${b}--`;
  const r = await G(t, 'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id', { method: 'POST', headers: { 'Content-Type': 'multipart/related; boundary=' + b }, body });
  if (!r.ok) throw new Error('sheet create ' + r.status);
  for (const f of old) await G(t, 'https://www.googleapis.com/drive/v3/files/' + f.id, { method: 'DELETE' });   // replace only after the new one exists
  return 'ok';
}

// ---- rows
const txt = (v: any): string => v == null ? '' : Array.isArray(v) ? v.map(txt).filter(Boolean).join('; ') : typeof v === 'object' ? (v.name || v.n || v.label || Object.entries(v).map(([k, x]) => k + ':' + txt(x)).join(' ')) : String(v);
const esc = (v: any) => { const s = txt(v); return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
const HEAD = ['Date', 'Bill no', 'Time', 'Client', 'Phone', 'Client type', 'Services', 'Stylists', 'Billed (Rs)', 'Discount', 'Payment', 'Status', 'Manager', 'Remarks'];
const row = (d: any) => [d.date, d.invoice || d.no, d.time, d.name, d.phone, d.clientType, d.rawServices || d.services, d.stylists, d.billed, d.discount, d.pay, d.status, d.manager, d.remarks].map(esc).join(',');
const MON = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const istDay = () => new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);

async function syncCompany(link: any, nodes: { comps: any[]; salons: any[] }, linked: Set<string>, date: string) {
  const mine = nodes.salons.filter(s => { const seen = new Set<string>(), q2 = [...parentsOf(s)]; while (q2.length) { const x = q2.shift()!; if (seen.has(x)) continue; seen.add(x); if (linked.has(x)) return x === link.company_id; const n = nodes.comps.find(c => c.id === x); if (n) q2.push(...parentsOf(n)) } return false });
  const t = await access(link.refresh_token), [y, m] = date.split('-').map(Number), mname = `${y}-${String(m).padStart(2, '0')} ${MON[m - 1]}`;
  let done = 0;
  for (const s of mine) {
    const recs = await (await sb(`docs?select=data&kind=eq.rec&salon=eq.${encodeURIComponent(s.id)}&deleted=eq.false&data->>date=eq.${date}`)).json();
    const csv = [HEAD.join(','), ...recs.map((r: any) => row(r.data))].join('\r\n');
    const f1 = await folder(t, (s.name || s.id).replace(/[\/\\]/g, '-'), link.root_folder_id), f2 = await folder(t, mname, f1), f3 = await folder(t, date, f2);
    await sheetFromCsv(t, 'Consultation Form ' + MON[m - 1], f3, csv, recs.length > 0); done++;
  }
  return done;
}
async function runSync(date: string, only?: string) {
  const nodes = await org(), links = await (await sb('gdrive_links?select=*' + (only ? `&company_id=eq.${encodeURIComponent(only)}` : ''))).json();
  const all = await (await sb('gdrive_links?select=company_id')).json(), linked = new Set<string>(all.map((x: any) => x.company_id)), out: any = {};
  for (const l of links) {
    let st = 'ok';
    try { st = 'ok ' + await syncCompany(l, nodes, linked, date) + ' outlets ' + date } catch (e) { st = 'error: ' + String((e as Error).message || e).slice(0, 160) }
    await sb('gdrive_links?company_id=eq.' + encodeURIComponent(l.company_id), { method: 'PATCH', body: JSON.stringify({ last_sync: new Date().toISOString(), last_status: st }) }); out[l.company_id] = st;
  }
  return out;
}

Deno.serve(async req => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: CORS });
  const u = new URL(req.url);
  try {
    if (!CID || !CSEC) return J({ error: 'Google keys not set' }, 503);
    if (req.method === 'GET' && u.searchParams.get('code')) {            // Google redirect
      const s = await readState(u.searchParams.get('state') || ''); if (!s) return new Response('Link expired. Close this and try again from Salon Desk.', { status: 400 });
      const tr = await (await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ code: u.searchParams.get('code')!, client_id: CID, client_secret: CSEC, redirect_uri: REDIR, grant_type: 'authorization_code' }) })).json();
      if (!tr.refresh_token) return new Response('Google did not return a long-term access. Remove "Salon Desk" from your Google account permissions and connect again.', { status: 400 });
      const about = await (await G(tr.access_token, 'https://www.googleapis.com/drive/v3/about?fields=user(emailAddress)')).json().catch(() => ({}));
      const prev = (await (await sb('gdrive_links?select=root_folder_id&company_id=eq.' + encodeURIComponent(s.c))).json())[0];
      let root = prev?.root_folder_id; if (!root) { const f = await (await G(tr.access_token, 'https://www.googleapis.com/drive/v3/files?fields=id', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Salon Desk Backup', mimeType: 'application/vnd.google-apps.folder' }) })).json(); root = f.id; }
      await sb('gdrive_links?on_conflict=company_id', { method: 'POST', headers: { Prefer: 'resolution=merge-duplicates' }, body: JSON.stringify({ company_id: s.c, google_email: about?.user?.emailAddress || '', refresh_token: tr.refresh_token, root_folder_id: root, connected_by: s.u, last_status: 'connected' }) });
      return Response.redirect(APP + '?drive=ok', 302);
    }
    const b = await req.json().catch(() => ({}));
    if (b.action === 'url') {
      const uid = b.company && await ownerFor(req, b.company); if (!uid) return J({ error: 'not allowed' }, 403);
      const url = 'https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams({ client_id: CID, redirect_uri: REDIR, response_type: 'code', scope: 'https://www.googleapis.com/auth/drive.file', access_type: 'offline', prompt: 'consent', state: await mkState(b.company, uid) });
      return J({ url });
    }
    if (b.action === 'sync') {
      const tk = req.headers.get('x-sync-token');
      if (tk) { const c = (await (await sb('gdrive_cfg?select=sync_token&id=eq.1')).json())[0]; if (!c || c.sync_token !== tk) return J({ error: 'bad token' }, 403); return J(await runSync(b.date || istDay())); }
      const uid = b.company && await ownerFor(req, b.company); if (!uid) return J({ error: 'not allowed' }, 403);
      return J(await runSync(/^\d{4}-\d\d-\d\d$/.test(b.date || '') ? b.date : istDay(), b.company));
    }
    return J({ error: 'unknown action' }, 400);
  } catch (e) { return J({ error: String((e as Error).message || e).slice(0, 200) }, 500); }
});
