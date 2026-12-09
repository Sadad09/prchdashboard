// Cold pitch tracker: prospects we email, their status, follow-ups and the hand-off to the pipeline.
(() => {
const pt = window.pt;
pt.col.pitches = pt.col.pitches || 'data/prch/pitches';
pt.TONES.pitch = [
  ['Not sent', 'muted'], ['Sent', 'blue'], ['Followed up', 'pend'], ['Replied', 'warn'],
  ['Meeting arranged', 'ok'], ['Converted', 'ok'], ['Not interested', 'bad'], ['No response', 'bad'], ['Bounced', 'bad']
];
const ORDER = pt.opts('pitch');
const ACTIVE = ['Not sent', 'Sent', 'Followed up', 'Replied', 'Meeting arranged'];
const WAITING = ['Sent', 'Followed up'];
const FOLLOW_DAYS = {Sent: 4, 'Followed up': 5};
const addDays = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return pt.iso(d); };
const isEmail = (s) => /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(String(s || '').trim());
pt.pitchFilter = 'active';

dash.calc('pitchStats', {
  title: 'Cold pitch summary',
  description: 'Contacts, emails sent, reply rate (any reply ÷ emails sent, bounced excluded), meetings arranged and follow-ups due today or earlier.',
  inputs: ['pitches'],
  fn: (pitches) => {
    const n = new Date();
    const today = `${n.getFullYear()}-${String(n.getMonth() + 1).padStart(2, '0')}-${String(n.getDate()).padStart(2, '0')}`;
    const st = (p) => p.status || 'Not sent';
    const sent = pitches.filter((p) => !['Not sent', 'Bounced'].includes(st(p))).length;
    const replied = pitches.filter((p) => ['Replied', 'Meeting arranged', 'Converted', 'Not interested'].includes(st(p))).length;
    return [{
      contacts: pitches.length,
      active: pitches.filter((p) => ['Not sent', 'Sent', 'Followed up', 'Replied', 'Meeting arranged'].includes(st(p))).length,
      sent,
      replied,
      replyRate: sent ? Math.round(replied / sent * 100) : 0,
      meetings: pitches.filter((p) => ['Meeting arranged', 'Converted'].includes(st(p))).length,
      due: pitches.filter((p) => ['Sent', 'Followed up'].includes(st(p)) && p.followUp && p.followUp <= today).length
    }];
  }
});

dash.calc('pitchFunnelRows', {
  title: 'Cold pitch funnel',
  description: 'How many contacts reached each step: emailed, replied, meeting arranged, moved to the pipeline.',
  inputs: ['pitches'],
  fn: (pitches) => {
    const st = (p) => p.status || 'Not sent';
    const count = (list) => pitches.filter((p) => list.includes(st(p))).length;
    return [
      {step: 'Contacts', n: pitches.length},
      {step: 'Emailed', n: pitches.filter((p) => st(p) !== 'Not sent').length},
      {step: 'Replied', n: count(['Replied', 'Meeting arranged', 'Converted', 'Not interested'])},
      {step: 'Meeting arranged', n: count(['Meeting arranged', 'Converted'])},
      {step: 'Moved to pipeline', n: count(['Converted'])}
    ];
  }
});

dash.draw('pitchNum', (el) => {
  const k = dash.data('pitchStats');
  const row = k.status === 'ok' && Array.isArray(k.data) ? k.data[0] : null;
  el.classList.toggle('dash-skeleton', k.status === 'loading');
  if (!row) { el.textContent = '—'; return; }
  const v = row[el.getAttribute('data-field')];
  el.textContent = el.getAttribute('data-fmt') === 'pct' ? `${v}%` : String(v ?? '—');
  if (el.hasAttribute('data-badwhen')) el.classList.toggle('is-bad', Number(v) > 0);
});

dash.draw('pitchFunnel', (el) => {
  const f = dash.data('pitchFunnelRows');
  el.classList.toggle('dash-skeleton', f.status === 'loading');
  if (f.status === 'loading') { el.replaceChildren(); return; }
  if (f.status !== 'ok' || !Array.isArray(f.data)) { pt.note(el, f.status === 'error' ? 'Could not load the funnel.' : '—'); return; }
  if (!f.data[0].n) { pt.note(el, 'No contacts yet. Add one or paste a list below.'); return; }
  const emailed = f.data[1].n;
  pt.hbar(el, f.data, {
    label: 'step', value: 'n', aria: 'Bar chart of contacts at each cold pitch step',
    valueText: (d) => (d.step === 'Contacts' || d.step === 'Emailed' || !emailed) ? String(d.n) : `${d.n} · ${Math.round(d.n / emailed * 100)}%`,
    tip: (d) => `${d.step}\n${d.n} contacts${emailed && !['Contacts', 'Emailed'].includes(d.step) ? `\n${Math.round(d.n / emailed * 100)}% of emails sent` : ''}`
  });
});

// Status change with automatic follow-up dates
const setStatus = (r, s) => {
  const patch = {status: s};
  if (FOLLOW_DAYS[s]) {
    patch.followUp = addDays(FOLLOW_DAYS[s]);
    if (!r.sentAt) patch.sentAt = pt.today();
    if (s === 'Followed up') patch.followUps = (Number(r.followUps) || 0) + 1;
  } else if (s === 'Not sent') {
    // back to unsent: wipe the send history so the row is clean again
    Object.assign(patch, {sentAt: '', followUp: '', followUps: 0, repliedAt: ''});
  } else {
    patch.followUp = '';
    if (s === 'Replied' && !r.repliedAt) patch.repliedAt = pt.today();
  }
  return pt.update('pitches', r.id, patch);
};

const toPipeline = (r, btn) => {
  btn.disabled = true;
  pt.save(async (db) => {
    const ref = await db.collection(pt.col.pipeline).add({
      client: r.company || '(unnamed)', stage: 'Prospect', contract: 'Main con', value: 0, pic: r.owner || '',
      nextStep: r.status === 'Meeting arranged' ? 'Prepare for the meeting' : 'Reply and arrange a meeting',
      notes: ['From cold pitch', r.contact, r.email].filter(Boolean).join(' · '),
      createdAt: new Date().toISOString()
    });
    await db.doc(`${pt.col.pitches}/${r.id}`).update({status: 'Converted', followUp: '', pipelineId: (ref && ref.id) || 'added'});
  }).then((ok) => { if (!ok) btn.disabled = false; });
};

const picSelect = (r) => {
  const t = dash.data('team');
  const names = t.status === 'ok' ? [...new Set(t.data.map((m) => m.name).filter(Boolean))].sort((a, b) => a.localeCompare(b)) : [];
  if (r.owner && !names.includes(r.owner)) names.push(r.owner);
  const sel = document.createElement('select'); sel.className = 'pt-pic-select' + (r.owner ? '' : ' is-empty');
  sel.setAttribute('aria-label', `PIC for ${r.company || 'contact'}`);
  sel.append(new Option('No PIC yet', ''), ...names.map((n) => new Option(n)));
  sel.value = r.owner || '';
  sel.addEventListener('change', () => pt.update('pitches', r.id, {owner: sel.value}));
  return sel;
};

dash.draw('pitchBody', (el) => {
  const st = dash.data('pitches'); const n = 7; const f = pt.pitchFilter; const today = pt.today();
  if (st.status === 'loading') return pt.msgRow(el, n, 'Loading…');
  if (st.status !== 'ok') return pt.msgRow(el, n, st.status === 'error' ? 'Could not load data. Try reloading the page.' : '—');
  const status = (r) => (ORDER.includes(r.status) ? r.status : 'Not sent');
  const due = (r) => WAITING.includes(status(r)) && r.followUp && r.followUp <= today;
  let rows = st.data.filter((r) => f === 'all' ? true : f === 'due' ? due(r) : f === 'closed' ? !ACTIVE.includes(status(r)) : ACTIVE.includes(status(r)));
  rows.sort((a, b) => (due(b) - due(a)) || String(a.followUp || '9999').localeCompare(String(b.followUp || '9999'))
    || ORDER.indexOf(status(a)) - ORDER.indexOf(status(b)) || String(a.company || '').localeCompare(String(b.company || '')));
  if (!rows.length) {
    return pt.msgRow(el, n, f === 'due' ? 'No follow-ups due. Nice.' : f === 'closed' ? 'No closed contacts yet.' : st.data.length ? 'Nothing here. Try another filter.' : 'No contacts yet. Click “＋ Add contact” or “＋ Bulk add” above.');
  }
  el.replaceChildren(...rows.map((r) => {
    const tr = document.createElement('tr'); tr.setAttribute('data-key', encodeURIComponent(r.id));
    const c1 = document.createElement('td');
    c1.append(pt.el('span', 'pt-li-title', r.company || '(unnamed)'));
    const who = [r.contact, r.position].filter(Boolean).join(' · ');
    if (who) c1.append(pt.el('span', 'pt-meta', who));
    if (isEmail(r.email)) { const a = pt.el('a', 'pt-meta', r.email.trim()); a.href = `mailto:${r.email.trim()}`; c1.append(a); }
    else if (r.email) c1.append(pt.el('span', 'pt-meta', r.email));
    const by = pt.byline ? pt.byline(r) : null; if (by) c1.append(by);
    const c2 = document.createElement('td'); c2.append(picSelect(r));
    const c3 = document.createElement('td'); c3.append(pt.pill('pitch', status(r), 'Pitch status', (nv) => setStatus(r, nv)));
    const c4 = document.createElement('td'); c4.className = 'pt-num';
    c4.textContent = r.sentAt ? pt.shortDate(r.sentAt) : '—';
    if (Number(r.followUps) > 0) c4.append(pt.el('span', 'pt-meta', `${r.followUps}× followed up`));
    const c5 = document.createElement('td');
    if (WAITING.includes(status(r)) || r.followUp) {
      const inp = document.createElement('input'); inp.type = 'date'; inp.className = 'pt-date' + (due(r) ? ' is-bad' : '');
      inp.value = r.followUp || ''; inp.setAttribute('aria-label', `Next follow-up for ${r.company || 'contact'}`);
      inp.addEventListener('change', () => { if (!inp.value || inp.validity.valid) pt.update('pitches', r.id, {followUp: inp.value}); });
      c5.append(inp);
      if (due(r)) c5.append(pt.el('span', 'pt-meta pt-bad', r.followUp === today ? 'Due today' : 'Overdue'));
    } else c5.append(pt.el('span', 'pt-meta', '—'));
    const c6 = document.createElement('td'); c6.className = 'pt-notes'; c6.textContent = r.notes || '—';
    const c7 = document.createElement('td'); const acts = pt.el('div', 'pt-row-acts');
    if (r.pipelineId) acts.append(pt.el('span', 'pt-tag', 'In pipeline'));
    else if (['Replied', 'Meeting arranged'].includes(status(r))) {
      const b = pt.el('button', 'pt-linkbtn', '→ Pipeline'); b.type = 'button'; b.title = 'Add this company to the client pipeline';
      b.addEventListener('click', () => toPipeline(r, b)); acts.append(b);
    }
    acts.append(pt.delBtn('pitches', r.id)); c7.append(acts);
    tr.append(c1, c2, c3, c4, c5, c6, c7);
    return tr;
  }));
});

// Filter
document.querySelectorAll('#pitchFilter').forEach((s) => s.addEventListener('change', () => { pt.pitchFilter = s.value; dash.draw('pitchBody'); }));

// Add one contact
const closeForm = (form) => {
  form.querySelectorAll('input, textarea').forEach((i) => { i.value = ''; });
  const d = form.closest('details'); if (d) d.open = false;
};
const withFollowUp = (row) => (FOLLOW_DAYS[row.status] ? {...row, sentAt: pt.today(), followUp: addDays(FOLLOW_DAYS[row.status])} : row);
document.querySelectorAll('#pitchForm').forEach((form) => form.addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const row = {}; new FormData(form).forEach((v, k) => { row[k] = String(v).trim(); });
  if (!row.company) return;
  row.status = row.status || 'Not sent';
  const btns = form.querySelectorAll('button'); btns.forEach((b) => { b.disabled = true; });
  const ok = await pt.add('pitches', withFollowUp(row));
  btns.forEach((b) => { b.disabled = false; });
  if (ok) closeForm(form);
}));

// Bulk add: smart paste (sheet rows, CSV, Gmail "To:" field or a plain pile of emails)
const EMAIL_G = /[^\s@,;<>"'()\[\]]+@[^\s@,;<>"'()\[\]]+\.[A-Za-z]{2,}/g;
const FREEMAIL = new Set(['gmail.com','yahoo.com','yahoo.co.id','hotmail.com','outlook.com','live.com','icloud.com','ymail.com','rocketmail.com']);
const companyFrom = (email) => {
  const dom = String(email.split('@')[1] || '').toLowerCase();
  if (!dom || FREEMAIL.has(dom)) return email.split('@')[0];
  const label = dom.split('.').find((x) => !['mail','email','www','id','ir','corp'].includes(x)) || dom.split('.')[0];
  return label.split(/[-_]/).filter(Boolean).map((w) => (w.length <= 3 ? w.toUpperCase() : w[0].toUpperCase() + w.slice(1))).join(' ');
};
const clean = (t) => String(t || '').replace(/["'<>]/g, '').trim();
// Reads anything pasted: rows from Excel/Sheets (tabs), CSV lines, a Gmail "To:" field
// ("Name <a@b.com>, c@d.com"), or a plain blob of emails separated by spaces/commas/new lines.
const parseBulk = (text) => {
  const out = [];
  String(text || '').split(/\r?\n/).forEach((line) => {
    if (!line.trim()) return;
    const found = line.match(EMAIL_G) || [];
    if (!found.length) {
      if (/e-?mail/i.test(line)) return; // header row
      const parts = line.split(/\t|[,;]/).map(clean);
      if (parts[0]) out.push({company: parts[0], contact: parts[1] || '', email: '', position: parts[2] || '', notes: parts.slice(3).filter(Boolean).join(', ')});
      return;
    }
    if (found.length > 1) {
      // many emails on one line: take an optional display name right before each address
      let rest = line;
      found.forEach((em) => {
        const i = rest.indexOf(em); const before = rest.slice(0, i); rest = rest.slice(i + em.length);
        const m = before.match(/([^,;\t<>]*)<?\s*$/); const name = clean(m ? m[1] : '').replace(/^(to|ke|cc|bcc)\s*:\s*/i, '');
        out.push({company: companyFrom(em), contact: isEmail(name) ? '' : name, email: em, position: '', notes: ''});
      });
      return;
    }
    const em = found[0];
    const parts = line.split(/\t|[,;]/).map((x) => x.trim());
    let ei = parts.findIndex((x) => x.includes(em));
    const leftover = clean(parts[ei].replace(em, '')).replace(/^(to|ke|cc|bcc)\s*:\s*/i, '');
    parts.splice(ei, 1);
    const f = parts.map(clean);
    out.push({company: f[0] || companyFrom(em), contact: f[1] || leftover, email: em, position: f[2] || '', notes: f.slice(3).filter(Boolean).join(', ')});
  });
  return out;
};
const sortBulk = (text) => {
  const have = new Set((dash.data('pitches').data || []).map((p) => String(p.email || '').trim().toLowerCase()).filter(Boolean));
  const seen = new Set(); const fresh = []; let dupList = 0; let dupPaste = 0;
  parseBulk(text).forEach((r) => {
    const k = r.email.toLowerCase();
    if (k && have.has(k)) { dupList++; return; }
    if (k && seen.has(k)) { dupPaste++; return; }
    if (k) seen.add(k);
    fresh.push(r);
  });
  return {fresh, dupList, dupPaste};
};
document.querySelectorAll('#pitchBulk').forEach((form) => {
  const ta = form.querySelector('textarea'); const pv = form.querySelector('#pitchBulkPreview'); const btn = form.querySelector('button[type=submit]');
  const preview = () => {
    if (!pv) return;
    const {fresh, dupList, dupPaste} = sortBulk(ta.value);
    if (!ta.value.trim()) { pv.textContent = 'Paste anything with email addresses in it.'; btn.textContent = 'Add contacts'; return; }
    const bits = [`${fresh.length} new contact${fresh.length === 1 ? '' : 's'} found`];
    if (dupList) bits.push(`${dupList} already on the list`);
    if (dupPaste) bits.push(`${dupPaste} repeated in the paste`);
    pv.textContent = bits.join(' · ') + (dupList || dupPaste ? ' (skipped)' : '');
    btn.textContent = fresh.length ? `Add ${fresh.length} contact${fresh.length === 1 ? '' : 's'}` : 'Add contacts';
  };
  ta.addEventListener('input', preview); preview();
  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const fd = new FormData(form);
    const owner = String(fd.get('owner') || ''); const status = String(fd.get('status') || 'Not sent');
    const rows = sortBulk(ta.value).fresh.map((r) => withFollowUp({...r, owner, status}));
    if (!rows.length) return;
    btn.disabled = true; btn.textContent = `Saving ${rows.length}…`;
    const now = new Date().toISOString();
    const ok = await pt.save(async (db) => { for (const r of rows) await db.collection(pt.col.pitches).add({...r, createdAt: now}); });
    btn.disabled = false;
    if (ok) { closeForm(form); preview(); }
  });
});
})();
