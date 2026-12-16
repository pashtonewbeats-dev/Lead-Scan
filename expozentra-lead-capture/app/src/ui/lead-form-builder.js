/* =====================================================================
   LEAD FORM BUILDER — js/shared/lead-form-builder.js          (database/140-lead-scanning-pro.sql)
   One file for the ExpoZentra dashboard (Event Setup › Lead Scanning › Lead form) AND the scanner app
   (expozentra-lead-capture/app/src/ui/lead-form-builder.js is an exact copy: change both together).

     EzLeadFormBuilder.mount(el, opts)      the editor. opts:
        fields, settings                    the form to edit
        mode: 'organizer' | 'company'       organizer: can lock fields + write the consent text
        orgFields                           (company) the organizer's fields, to know what may change
        controls, features                  (company) the organizer's rules + the plan's features
        products                            product names for the preview
        onSave(fields, settings) -> Promise
     EzLeadFormBuilder.visible(field, answers)        is a field shown for these answers (show/hide rules)?
     EzLeadFormBuilder.score(fields, answers, st)     -> { score 0-100, priority 'hot'|'warm'|'cold' }
     EzLeadFormBuilder.answerText(field, value)       an answer as readable text (reports, CSV, the lead page)
     EzLeadFormBuilder.TYPES / TEMPLATES / STANDARD
   ===================================================================== */
(function (g) {
  'use strict';
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const TYPES = [
    ['single', 'One choice (buttons)'], ['dropdown', 'One choice (list)'], ['multi', 'Several choices'], ['yes_no', 'Yes / No'],
    ['rating', 'Rating 1–5'], ['text', 'Short text'], ['long_text', 'Long text'], ['number', 'Number'], ['date', 'Date'], ['product', 'Product interest'],
    ['photo', 'Photo'], ['voice', 'Voice note'], ['signature', 'Signature'],
  ];
  const MEDIA = new Set(['photo', 'voice', 'signature']);
  // the languages a form can be translated into (the scanner app's languages)
  const LANGS = [['ar', 'Arabic · العربية'], ['ur', 'Urdu · اردو'], ['hi', 'Hindi · हिन्दी'], ['bn', 'Bengali · বাংলা'], ['fr', 'French'], ['es', 'Spanish'],
    ['pt', 'Portuguese'], ['de', 'German'], ['it', 'Italian'], ['ru', 'Russian · Русский'], ['tr', 'Turkish'], ['fa', 'Persian · فارسی'],
    ['zh', 'Chinese · 中文'], ['ja', 'Japanese · 日本語'], ['ko', 'Korean · 한국어']];
  const RTL = new Set(['ar', 'ur', 'fa']);
  const TYPE_LABEL = Object.fromEntries(TYPES);
  const CHOICE = new Set(['single', 'multi', 'dropdown']);
  const STANDARD = [['full_name', 'Full name'], ['company_name', 'Company'], ['job_title', 'Job title'], ['email', 'Email'],
                    ['phone', 'Phone'], ['country', 'Country'], ['website', 'Website'], ['address', 'Address']];
  const opt = (label, points) => ({ value: label, label, points: points || 0 });
  const q = (id, label, type, options, more) => Object.assign({ id, kind: 'question', label, type }, options ? { options } : {}, more || {});
  const TEMPLATES = [
    { id: 'distributor', name: 'Distributor search', fields: [
      q('t_role', 'They are a…', 'single', [opt('Distributor', 30), opt('Retailer', 20), opt('End user', 10), opt('Competitor', -20)]),
      q('t_territory', 'Which territories?', 'text', null, { show_if: { field: 't_role', in: ['Distributor'] } }),
      q('t_volume', 'Expected yearly volume', 'dropdown', [opt('Under 1,000 units', 5), opt('1,000–10,000 units', 15), opt('Over 10,000 units', 30)]),
      q('t_exclusive', 'Wants exclusivity', 'yes_no', null, { points: 10 })] },
    { id: 'saas', name: 'Tech / SaaS', fields: [
      q('t_users', 'Number of users', 'dropdown', [opt('1–10', 5), opt('11–100', 15), opt('100+', 30)]),
      q('t_current', 'Current solution', 'text'),
      q('t_demo', 'Wants a demo', 'yes_no', null, { points: 25 }),
      q('t_integrations', 'Must integrate with', 'multi', [opt('ERP'), opt('CRM'), opt('Accounting'), opt('E-commerce')])] },
    { id: 'food', name: 'Food & beverage', fields: [
      q('t_channel', 'Sales channel', 'multi', [opt('Supermarkets', 10), opt('Restaurants / HoReCa', 10), opt('Online', 5), opt('Export', 15)]),
      q('t_samples', 'Wants samples', 'yes_no', null, { points: 15 }),
      q('t_certs', 'Certificates needed', 'multi', [opt('Halal'), opt('Organic'), opt('ISO 22000'), opt('HACCP')]),
      q('t_moq', 'First order quantity', 'number')] },
    { id: 'realestate', name: 'Real estate', fields: [
      q('t_purpose', 'Buying for', 'single', [opt('Living', 15), opt('Investment', 20)]),
      q('t_budget', 'Budget', 'dropdown', [opt('Under 1M', 5), opt('1M–3M', 15), opt('Over 3M', 30)]),
      q('t_beds', 'Bedrooms', 'single', [opt('Studio'), opt('1'), opt('2'), opt('3+')]),
      q('t_visit', 'Wants a site visit', 'yes_no', null, { points: 25 })] },
    { id: 'health', name: 'Healthcare', fields: [
      q('t_facility', 'Facility type', 'single', [opt('Hospital', 25), opt('Clinic', 15), opt('Pharmacy', 10), opt('Laboratory', 15)]),
      q('t_dept', 'Department', 'text'),
      q('t_tender', 'Buys through a tender', 'yes_no', null, { points: 10 })] },
    { id: 'education', name: 'Education', fields: [
      q('t_level', 'Interested in', 'single', [opt('Bachelor'), opt('Master'), opt('Short course'), opt('Partnership', 25)]),
      q('t_start', 'Start date', 'date'),
      q('t_scholarship', 'Needs a scholarship', 'yes_no')] },
    { id: 'recruitment', name: 'Recruitment', fields: [
      q('t_position', 'Position of interest', 'text'),
      q('t_experience', 'Years of experience', 'number'),
      q('t_available', 'Available from', 'date'),
      q('t_cv', 'Will send CV', 'yes_no', null, { points: 20 })] },
    { id: 'investors', name: 'Investors', fields: [
      q('t_inv_type', 'Investor type', 'single', [opt('Angel', 15), opt('VC fund', 30), opt('Corporate', 25), opt('Family office', 25)]),
      q('t_ticket', 'Ticket size', 'dropdown', [opt('Under 100k', 5), opt('100k–1M', 20), opt('Over 1M', 30)]),
      q('t_stage', 'Stage', 'multi', [opt('Pre-seed'), opt('Seed'), opt('Series A+')]),
      q('t_meeting', 'Wants a meeting', 'yes_no', null, { points: 20 })] },
  ];

  /* ---------------- rules used by the scanner and the reports ---------------- */
  const asList = v => Array.isArray(v) ? v.map(String) : v == null || v === '' ? [] : [typeof v === 'boolean' ? (v ? 'yes' : 'no') : String(v)];
  function visible(f, answers) {
    if (!f || f.hidden) return false;
    if (!f.show_if || !f.show_if.field) return true;
    const want = asList(f.show_if.in).map(s => s.toLowerCase());
    return asList((answers || {})[f.show_if.field]).some(v => want.includes(v.toLowerCase()));
  }
  function score(fields, answers, st) {
    let s = 0;
    (fields || []).forEach(f => {
      if (f.kind === 'standard' || !visible(f, answers)) return;
      const v = (answers || {})[f.id];
      if (CHOICE.has(f.type)) asList(v).forEach(x => { const o = (f.options || []).find(o => String(o.value) === x); if (o) s += Number(o.points) || 0; });
      else if (f.type === 'yes_no' && (v === true || v === 'yes')) s += Number(f.points) || 0;
      else if (f.type === 'rating' && Number(v) > 0) s += (Number(f.points) || 0) * Number(v);
    });
    s = Math.max(0, Math.min(100, Math.round(s)));
    const hot = Number((st || {}).hot) || 60, warm = Number((st || {}).warm) || 30;
    return { score: s, priority: s >= hot ? 'hot' : s >= warm ? 'warm' : 'cold' };
  }
  function answerText(f, v) {
    if (v == null || v === '' || (Array.isArray(v) && !v.length)) return '';
    if (f && MEDIA.has(f.type)) return f.type === 'photo' ? 'Photo attached' : f.type === 'voice' ? 'Voice note attached' : 'Signed';
    if (!f && typeof v === 'string' && /\/answer_[^/]+\.(jpe?g|png|webm|m4a|mp4)$/i.test(v)) return 'File attached';
    if (f && CHOICE.has(f.type)) return asList(v).map(x => { const o = (f.options || []).find(o => String(o.value) === x); return o ? o.label : x; }).join(', ');
    if (f && f.type === 'yes_no') return v === true || v === 'yes' ? 'Yes' : 'No';
    if (Array.isArray(v)) return v.join(', ');
    return String(v);
  }

  /* ---------------- styles (prefixed lfb-, so they fit the dashboard and the app) ---------------- */
  function css() {
    if (document.getElementById('lfb-css')) return;
    const s = document.createElement('style'); s.id = 'lfb-css';
    s.textContent = `
.lfb{display:grid;grid-template-columns:minmax(0,1fr) 340px;gap:18px;align-items:start;font-size:14px}
@media(max-width:980px){.lfb{grid-template-columns:minmax(0,1fr)}.lfb-prev{position:static!important}}
.lfb-top{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-bottom:12px}
.lfb-top .lfb-sp{flex:1}
.lfb-btn{font:inherit;font-size:13px;font-weight:600;border:1px solid #CBD2E1;background:#fff;color:#14213D;border-radius:8px;padding:7px 12px;cursor:pointer;display:inline-flex;gap:6px;align-items:center}
.lfb-btn:hover{border-color:#14213D}.lfb-btn.pri{background:#1E7168;border-color:#1E7168;color:#fff}.lfb-btn.pri:disabled{opacity:.6}
.lfb-btn.sm{padding:4px 9px;font-size:12px}.lfb-btn.ghost{border-color:transparent;background:transparent}
.lfb-list{display:flex;flex-direction:column;gap:8px}
.lfb-f{border:1px solid #DDE2ED;border-radius:12px;background:#fff;padding:10px 12px}
.lfb-f.off{opacity:.55;background:#F7F8FB}.lfb-f.lock{border-left:4px solid #8A5A00}.lfb-f.open{border-color:#1E7168;box-shadow:0 0 0 3px rgba(30,113,104,.12)}
.lfb-h{display:flex;gap:8px;align-items:center}
.lfb-h b{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:600}
.lfb-tag{font-size:11px;font-weight:700;padding:2px 8px;border-radius:999px;background:#EEF1F8;color:#4A5570;white-space:nowrap}
.lfb-tag.req{background:#FDE4E1;color:#B42318}.lfb-tag.org{background:#FFF4DB;color:#7A5600}.lfb-tag.logic{background:#E7F1FF;color:#1D4ED8}
.lfb-ic{border:0;background:transparent;cursor:pointer;color:#6B7386;font-size:15px;padding:2px 5px;border-radius:6px}.lfb-ic:hover{background:#EEF1F8;color:#14213D}.lfb-ic:disabled{opacity:.3;cursor:default}
.lfb-body{margin-top:10px;display:grid;gap:10px;grid-template-columns:1fr 1fr}
.lfb-body label{display:flex;flex-direction:column;gap:4px;font-size:12px;font-weight:600;color:#4A5570}
.lfb-body .full{grid-column:1/-1}
.lfb-body input[type=text],.lfb-body input[type=number],.lfb-body select,.lfb-body textarea{font:inherit;font-size:13.5px;border:1px solid #CBD2E1;border-radius:8px;padding:7px 9px;background:#fff;color:#14213D;width:100%;box-sizing:border-box}
.lfb-chk{flex-direction:row!important;align-items:center;gap:8px!important;font-weight:500!important;color:#14213D!important}
.lfb-opts{display:flex;flex-direction:column;gap:6px}
.lfb-opt{display:grid;grid-template-columns:minmax(0,1fr) 84px 28px;gap:6px;align-items:center}
.lfb-note{font-size:12px;color:#6B7386;margin:0}.lfb-warn{font-size:12.5px;background:#FFF6E5;color:#8A5A00;border-radius:8px;padding:8px 12px;margin:0 0 10px}
.lfb-err{font-size:12.5px;background:#FDE4E1;color:#B42318;border-radius:8px;padding:8px 12px;margin:0 0 10px}
.lfb-menu{position:relative}.lfb-menu>div{position:absolute;z-index:20;top:110%;left:0;background:#fff;border:1px solid #DDE2ED;border-radius:10px;box-shadow:0 14px 30px -12px rgba(16,30,59,.3);padding:6px;min-width:220px;display:flex;flex-direction:column}
.lfb-menu>div button{font:inherit;font-size:13px;text-align:left;border:0;background:transparent;padding:8px 10px;border-radius:7px;cursor:pointer}.lfb-menu>div button:hover{background:#EEF1F8}
.lfb-prev{position:sticky;top:12px;border:10px solid #14213D;border-radius:28px;background:#F4F6FB;min-height:420px;max-height:76vh;overflow:auto;padding:14px 12px}
.lfb-prev h4{margin:0 0 2px;font-size:14px}.lfb-prev p.s{margin:0 0 10px;font-size:11.5px;color:#6B7386}
.lfb-pf{margin-bottom:10px;font-size:12.5px}.lfb-pf>span{display:block;font-weight:600;margin-bottom:4px;color:#14213D}.lfb-pf i{color:#B42318;font-style:normal}
.lfb-pf .in{border:1px solid #CBD2E1;background:#fff;border-radius:8px;height:30px}.lfb-pf .in.tall{height:54px}
.lfb-pf .ch{display:flex;flex-wrap:wrap;gap:5px}.lfb-pf .ch em{font-style:normal;border:1px solid #CBD2E1;background:#fff;border-radius:999px;padding:3px 9px;font-size:11.5px}
.lfb-pf.cond{border-left:3px solid #93B4F5;padding-left:8px}
.lfb-set{border:1px solid #DDE2ED;border-radius:12px;background:#fff;padding:12px;margin-top:12px;display:grid;gap:10px;grid-template-columns:repeat(3,minmax(0,1fr))}
.lfb-set label{display:flex;flex-direction:column;gap:4px;font-size:12px;font-weight:600;color:#4A5570}.lfb-set .full{grid-column:1/-1}
.lfb-tr summary{cursor:pointer;font-size:12.5px;font-weight:600;color:#4A5570;display:flex;gap:8px;align-items:center}
.lfb-trb{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;margin-top:8px}
.lfb-trb label{display:flex;flex-direction:column;gap:4px;font-size:12px;font-weight:600;color:#4A5570}
.lfb-trb input,.lfb-trb select{font:inherit;font-size:13.5px;border:1px solid #CBD2E1;border-radius:8px;padding:7px 9px;width:100%;box-sizing:border-box}
.lfb-trb .lfb-note{grid-column:1/-1}
.lfb-set input,.lfb-set select,.lfb-set textarea{font:inherit;font-size:13.5px;border:1px solid #CBD2E1;border-radius:8px;padding:7px 9px;width:100%;box-sizing:border-box}
@media(max-width:600px){.lfb-body,.lfb-set{grid-template-columns:1fr}}`;
    document.head.appendChild(s);
  }

  /* ---------------- the editor ---------------- */
  function mount(el, o) {
    css();
    const mode = o.mode === 'organizer' ? 'organizer' : 'company';
    const ctl = o.controls || {}, feats = o.features || {};
    const orgById = new Map((o.orgFields || []).map(f => [f.id, f]));
    const S = { fields: JSON.parse(JSON.stringify(o.fields || [])), settings: Object.assign({ mode: 'full', hot: 60, warm: 30 }, o.settings || {}),
                open: null, menu: false, busy: false, msg: '', dirty: false, trLang: 'ar', trOpen: false };
    const isOrg = f => mode === 'company' && orgById.has(f.id);
    const orgF = f => orgById.get(f.id) || {};
    const may = {
      edit: f => mode === 'organizer' || !isOrg(f) || (!orgF(f).locked && ctl.exh_edit_defaults),
      hide: f => mode === 'organizer' || !isOrg(f) || (!orgF(f).locked && !orgF(f).required && ctl.exh_hide_defaults),
      remove: f => f.kind !== 'standard' && (mode === 'organizer' || !isOrg(f) || (!orgF(f).locked && !orgF(f).required && ctl.exh_delete_defaults)),
      add: () => mode === 'organizer' || ctl.exh_add_questions !== false,
      logic: () => mode === 'organizer' || !!feats.form_logic,
    };
    const visibleQuestions = () => S.fields.filter(f => f.kind !== 'standard' && !f.hidden).length;
    const newId = base => { let i = 1, id; do { id = (base || 'q') + '_' + Date.now().toString(36).slice(-4) + i++; } while (S.fields.some(f => f.id === id)); return id; };
    const touch = () => { S.dirty = true; draw(); };

    function fieldCard(f, i) {
      const lockedHere = mode === 'company' && isOrg(f) && orgF(f).locked;
      const tags = [
        f.kind === 'standard' ? '<span class="lfb-tag">Contact</span>' : `<span class="lfb-tag">${esc(TYPE_LABEL[f.type] || f.type)}</span>`,
        f.required ? '<span class="lfb-tag req">Required</span>' : '',
        (mode === 'organizer' && f.locked) || lockedHere ? '<span class="lfb-tag org">Locked</span>' : isOrg(f) ? '<span class="lfb-tag org">Organizer</span>' : '',
        f.show_if && f.show_if.field ? '<span class="lfb-tag logic">Shown if…</span>' : '',
      ].join('');
      const head = `<div class="lfb-h">
        <button type="button" class="lfb-ic" data-up="${i}" ${i ? '' : 'disabled'} title="Move up" aria-label="Move up">↑</button>
        <button type="button" class="lfb-ic" data-down="${i}" ${i < S.fields.length - 1 ? '' : 'disabled'} title="Move down" aria-label="Move down">↓</button>
        <b>${esc(f.label)}</b>${tags}
        ${may.hide(f) ? `<button type="button" class="lfb-ic" data-hide="${i}" title="${f.hidden ? 'Show on the form' : 'Hide from the form'}">${f.hidden ? '🚫' : '👁'}</button>` : ''}
        <button type="button" class="lfb-ic" data-open="${i}" title="Edit" aria-label="Edit ${esc(f.label)}">✎</button>
        ${may.remove(f) ? `<button type="button" class="lfb-ic" data-del="${i}" title="Remove" aria-label="Remove ${esc(f.label)}">✕</button>` : ''}</div>`;
      if (S.open !== i) return `<div class="lfb-f ${f.hidden ? 'off' : ''} ${lockedHere || (mode === 'organizer' && f.locked) ? 'lock' : ''}">${head}</div>`;
      const ed = may.edit(f), dis = ed ? '' : 'disabled';
      const before = S.fields.slice(0, i).filter(x => x.kind !== 'standard' && ['single', 'multi', 'dropdown', 'yes_no'].includes(x.type));
      const src = before.find(x => f.show_if && x.id === f.show_if.field);
      const srcOpts = src ? (src.type === 'yes_no' ? [{ value: 'yes', label: 'Yes' }, { value: 'no', label: 'No' }] : src.options || []) : [];
      return `<div class="lfb-f open ${f.hidden ? 'off' : ''}">${head}<div class="lfb-body">
        <label class="full">Label<input type="text" maxlength="200" data-k="label" value="${esc(f.label)}" ${dis}></label>
        ${f.kind === 'standard' ? '' : `<label>Type<select data-k="type" ${dis}>${TYPES.map(([v, l]) => `<option value="${v}" ${f.type === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>`}
        ${f.kind !== 'standard' && ['yes_no', 'rating'].includes(f.type) ? `<label>${f.type === 'yes_no' ? 'Points for Yes' : 'Points per star'}<input type="number" min="-100" max="100" data-k="points" value="${esc(f.points || 0)}" ${dis}></label>` : ''}
        <label class="lfb-chk ${f.kind === 'standard' ? '' : ''}"><input type="checkbox" data-k="required" ${f.required ? 'checked' : ''} ${mode === 'company' && isOrg(f) && orgF(f).required ? 'disabled' : ''}> Required</label>
        ${mode === 'organizer' ? `<label class="lfb-chk"><input type="checkbox" data-k="locked" ${f.locked ? 'checked' : ''}> Locked: exhibitors cannot change or hide it</label>` : ''}
        ${CHOICE.has(f.type) ? `<div class="full"><label>Choices and points</label><div class="lfb-opts">
            ${(f.options || []).map((o, j) => `<div class="lfb-opt"><input type="text" maxlength="200" data-opt="${j}" value="${esc(o.label)}" ${dis} aria-label="Choice ${j + 1}">
              <input type="number" min="-100" max="100" data-pts="${j}" value="${esc(o.points || 0)}" ${dis} aria-label="Points for choice ${j + 1}" title="Points">
              <button type="button" class="lfb-ic" data-optdel="${j}" ${ed && (f.options || []).length > 1 ? '' : 'disabled'} aria-label="Remove choice">✕</button></div>`).join('')}
            ${ed ? '<button type="button" class="lfb-btn sm" data-optadd>+ Add a choice</button>' : ''}
            <p class="lfb-note">Points add up to the lead's score: ${esc(S.settings.hot)}+ = Hot, ${esc(S.settings.warm)}+ = Warm.</p></div></div>` : ''}
        ${f.kind !== 'standard' ? `<label class="full">Help text <em style="font-weight:400">(optional)</em><input type="text" maxlength="300" data-k="help" value="${esc(f.help || '')}" ${dis}></label>` : ''}
        ${f.kind !== 'standard' && may.logic() && before.length ? `<label>Show only if<select data-si="field"><option value="">Always show</option>${before.map(x => `<option value="${esc(x.id)}" ${f.show_if && f.show_if.field === x.id ? 'selected' : ''}>${esc(x.label)}</option>`).join('')}</select></label>
          ${src ? `<label>is one of<select data-si="in" multiple size="${Math.min(4, srcOpts.length)}">${srcOpts.map(x => `<option value="${esc(x.value)}" ${(f.show_if.in || []).map(String).includes(String(x.value)) ? 'selected' : ''}>${esc(x.label)}</option>`).join('')}</select></label>` : ''}` : ''}
        ${f.kind !== 'standard' && !may.logic() ? '<p class="lfb-note full">Show/hide rules are part of the Enterprise plan.</p>' : ''}
        ${!ed ? '<p class="lfb-note full">This is the organizer\'s question: the organizer decides its wording.</p>' : ''}
        ${ed ? `<details class="full lfb-tr" ${S.trOpen ? 'open' : ''}><summary>Translations ${Object.keys(f.i18n || {}).length ? `<span class="lfb-tag">${Object.keys(f.i18n).map(esc).join(' · ')}</span>` : ''}</summary>
          <div class="lfb-trb"><label>Language<select data-trlang>${LANGS.map(([c, n]) => `<option value="${c}" ${S.trLang === c ? 'selected' : ''}>${esc(n)}${(f.i18n || {})[c] ? ' ✓' : ''}</option>`).join('')}</select></label>
            <label>Label in ${esc((LANGS.find(x => x[0] === S.trLang) || [, ''])[1])}<input type="text" maxlength="200" data-trk="label" dir="${RTL.has(S.trLang) ? 'rtl' : 'auto'}" value="${esc(((f.i18n || {})[S.trLang] || {}).label || '')}" placeholder="${esc(f.label)}"></label>
            ${f.kind !== 'standard' && f.help ? `<label>Help text<input type="text" maxlength="300" data-trk="help" dir="${RTL.has(S.trLang) ? 'rtl' : 'auto'}" value="${esc(((f.i18n || {})[S.trLang] || {}).help || '')}" placeholder="${esc(f.help)}"></label>` : ''}
            ${CHOICE.has(f.type) ? (f.options || []).map((o, j) => `<label>${esc(o.label)}<input type="text" maxlength="200" data-tropt="${j}" dir="${RTL.has(S.trLang) ? 'rtl' : 'auto'}" value="${esc((((f.i18n || {})[S.trLang] || {}).options || [])[j] || '')}" placeholder="${esc(o.label)}"></label>`).join('') : ''}
            <p class="lfb-note">Staff who use the scanner in this language see these texts. Empty = the original text.</p></div></details>` : ''}
      </div></div>`;
    }
    function preview() {
      const ans = {};
      const row = f => {
        const star = f.required ? ' <i>*</i>' : '';
        let ctl2 = '<div class="in"></div>';
        if (CHOICE.has(f.type)) ctl2 = f.type === 'dropdown' ? '<div class="in"></div>' : `<div class="ch">${(f.options || []).slice(0, 6).map(o => `<em>${esc(o.label)}</em>`).join('')}</div>`;
        else if (f.type === 'yes_no') ctl2 = '<div class="ch"><em>Yes</em><em>No</em></div>';
        else if (f.type === 'rating') ctl2 = '<div class="ch"><em>★ 1</em><em>2</em><em>3</em><em>4</em><em>5</em></div>';
        else if (f.type === 'product') ctl2 = `<div class="ch">${(o.products || ['Product A', 'Product B']).slice(0, 5).map(p => `<em>${esc(p)}</em>`).join('')}</div>`;
        else if (f.type === 'long_text') ctl2 = '<div class="in tall"></div>';
        else if (f.type === 'photo') ctl2 = '<div class="ch"><em>📷 Take photo</em></div>';
        else if (f.type === 'voice') ctl2 = '<div class="ch"><em>🎙 Record</em></div>';
        else if (f.type === 'signature') ctl2 = '<div class="ch"><em>✍ Sign</em></div>';
        return `<div class="lfb-pf ${f.show_if && f.show_if.field ? 'cond' : ''}"><span>${esc(f.label)}${star}</span>${ctl2}</div>`;
      };
      const shown = S.fields.filter(f => !f.hidden);
      return `<h4>${S.settings.mode === 'quick' ? 'Quick mode' : 'Full form'}</h4><p class="s">${S.settings.mode === 'quick' ? 'Contact + Hot / Warm / Cold. The questions can be filled in later.' : 'What booth staff see after each scan.'}</p>
        ${shown.filter(f => f.kind === 'standard').map(row).join('')}
        <div class="lfb-pf"><span>Priority</span><div class="ch"><em>Hot</em><em>Warm</em><em>Cold</em><em>Auto</em></div></div>
        ${S.settings.mode === 'quick' ? '' : shown.filter(f => f.kind !== 'standard').map(row).join('')}
        <div class="lfb-pf"><span>Notes</span><div class="in tall"></div></div>
        ${mode === 'organizer' && S.settings.consent_text ? `<div class="lfb-pf"><span>☐ ${esc(S.settings.consent_text)}</span></div>` : ''}`;
    }
    function draw() {
      const vq = visibleQuestions(), max = Number(ctl.max_questions) || 0;
      const orgVisible = (o.orgFields || []).filter(f => f.kind !== 'standard' && !f.hidden).length;
      const limit = Math.max(max, orgVisible);
      el.innerHTML = `
        ${S.msg ? `<p class="${S.msgBad ? 'lfb-err' : 'lfb-warn'}">${esc(S.msg)}</p>` : ''}
        ${vq > 6 ? `<p class="lfb-warn">${vq} questions on the form. Forms with more than 6 questions slow the booth down: think about hiding some, or use Quick mode.</p>` : ''}
        ${mode === 'company' && max && vq > limit ? `<p class="lfb-err">The organizer allows at most ${limit} visible questions.</p>` : ''}
        <div class="lfb"><div>
          <div class="lfb-top">
            ${may.add() ? `<button type="button" class="lfb-btn" data-add>+ Add a question</button>
              <span class="lfb-menu"><button type="button" class="lfb-btn" data-tpl>Templates ▾</button>${S.menu ? `<div>${TEMPLATES.map(t => `<button type="button" data-usetpl="${t.id}">${esc(t.name)} <small style="color:#6B7386">(${t.fields.length} questions)</small></button>`).join('')}</div>` : ''}</span>`
              : '<span class="lfb-note">The organizer does not allow extra questions at this event.</span>'}
            <span class="lfb-sp"></span>
            <button type="button" class="lfb-btn pri" data-save ${S.busy ? 'disabled' : ''}>${S.busy ? 'Saving…' : S.dirty ? 'Save form' : 'Saved'}</button>
          </div>
          <div class="lfb-list">${S.fields.map(fieldCard).join('')}</div>
          <div class="lfb-set">
            <label>Default capture mode<select data-st="mode"><option value="full" ${S.settings.mode !== 'quick' ? 'selected' : ''}>Full form after each scan</option><option value="quick" ${S.settings.mode === 'quick' ? 'selected' : ''}>Quick: contact + Hot/Warm/Cold</option></select></label>
            <label>Hot from<input type="number" min="1" max="100" data-st="hot" value="${esc(S.settings.hot)}"></label>
            <label>Warm from<input type="number" min="0" max="100" data-st="warm" value="${esc(S.settings.warm)}"></label>
            ${mode === 'organizer' ? `<details class="full lfb-tr"><summary>Consent text in other languages ${Object.keys(S.settings.consent_i18n || {}).length ? `<span class="lfb-tag">${Object.keys(S.settings.consent_i18n).map(esc).join(' · ')}</span>` : ''}</summary>
              <div class="lfb-trb">${LANGS.map(([c, n]) => `<label>${esc(n)}<input type="text" maxlength="1000" data-ci="${c}" dir="${RTL.has(c) ? 'rtl' : 'auto'}" value="${esc((S.settings.consent_i18n || {})[c] || '')}"></label>`).join('')}</div></details>` : ''}
            ${mode === 'organizer' ? `<label class="full">Consent text shown on every lead <em style="font-weight:400">(staff tick it after asking the visitor)</em><textarea rows="2" maxlength="1000" data-st="consent_text" placeholder="The visitor agreed that this exhibitor may contact them about its products.">${esc(S.settings.consent_text || '')}</textarea></label>` : ''}
          </div>
        </div><div class="lfb-prev" aria-label="Phone preview">${preview()}</div></div>`;
    }
    el.addEventListener('click', async e => {
      const b = e.target.closest('button'); if (!b || !el.contains(b)) return;
      const d = b.dataset, F = S.fields;
      if (d.up != null) { const i = +d.up; [F[i - 1], F[i]] = [F[i], F[i - 1]]; S.open = S.open === i ? i - 1 : S.open; return touch(); }
      if (d.down != null) { const i = +d.down; [F[i + 1], F[i]] = [F[i], F[i + 1]]; S.open = S.open === i ? i + 1 : S.open; return touch(); }
      if (d.open != null) { S.open = S.open === +d.open ? null : +d.open; return draw(); }
      if (d.hide != null) { const f = F[+d.hide]; f.hidden = !f.hidden; if (f.hidden) f.required = false; return touch(); }
      if (d.del != null) { const f = F[+d.del]; F.splice(+d.del, 1); F.forEach(x => { if (x.show_if && x.show_if.field === f.id) delete x.show_if; }); S.open = null; return touch(); }
      if (d.add != null) { F.push({ id: newId('q'), kind: 'question', label: 'New question', type: 'single', options: [opt('Option 1'), opt('Option 2')] }); S.open = F.length - 1; return touch(); }
      if (d.tpl != null) { S.menu = !S.menu; return draw(); }
      if (d.usetpl) {
        const t = TEMPLATES.find(x => x.id === d.usetpl); S.menu = false;
        const map = {};
        t.fields.forEach(f => { const c = JSON.parse(JSON.stringify(f)); const nid = newId(f.id); map[f.id] = nid; c.id = nid; if (c.show_if) { if (map[c.show_if.field] && may.logic()) c.show_if.field = map[c.show_if.field]; else delete c.show_if; } F.push(c); });
        return touch();
      }
      if (d.optadd != null) { const f = F[S.open]; f.options = (f.options || []).concat(opt('Option ' + ((f.options || []).length + 1))); return touch(); }
      if (d.optdel != null) { const f = F[S.open]; f.options.splice(+d.optdel, 1); return touch(); }
      if (d.save != null) {
        S.busy = true; S.msg = ''; draw();
        try { await o.onSave(JSON.parse(JSON.stringify(S.fields)), Object.assign({}, S.settings)); S.dirty = false; S.msg = 'Form saved. Scanners use it the next time they sync.'; S.msgBad = false; }
        catch (err) { S.msg = (err && err.message) || String(err); S.msgBad = true; }
        S.busy = false; draw();
      }
    });
    el.addEventListener('change', e => {
      const t = e.target, f = S.fields[S.open];
      if (t.dataset.st) { S.settings[t.dataset.st] = t.type === 'number' ? Number(t.value) : t.value; return touch(); }
      if (t.dataset.trlang != null) { S.trLang = t.value; S.trOpen = true; return draw(); }
      if (t.dataset.ci) { const m = Object.assign({}, S.settings.consent_i18n || {}); if (t.value.trim()) m[t.dataset.ci] = t.value.trim(); else delete m[t.dataset.ci]; S.settings.consent_i18n = m; S.dirty = true; return; }
      if (!f) return;
      if (t.dataset.k === 'required' || t.dataset.k === 'locked') { f[t.dataset.k] = t.checked; if (t.checked && t.dataset.k === 'required') f.hidden = false; return touch(); }
      if (t.dataset.k === 'type') {
        f.type = t.value;
        if (CHOICE.has(f.type) && !(f.options || []).length) f.options = [opt('Option 1'), opt('Option 2')];
        if (!CHOICE.has(f.type)) delete f.options;
        if (!['yes_no', 'rating'].includes(f.type)) delete f.points;
        S.fields.forEach(x => { if (x.show_if && x.show_if.field === f.id) delete x.show_if; });
        return touch();
      }
      if (t.dataset.k === 'points') { f.points = Number(t.value) || 0; return touch(); }
      if (t.dataset.si === 'field') { if (t.value) f.show_if = { field: t.value, in: [] }; else delete f.show_if; return touch(); }
      if (t.dataset.si === 'in') { f.show_if.in = [...t.selectedOptions].map(x => x.value); return touch(); }
      if (t.dataset.pts != null) { f.options[+t.dataset.pts].points = Number(t.value) || 0; return touch(); }
    });
    el.addEventListener('input', e => {
      const t = e.target, f = S.fields[S.open]; if (!f) return;
      if (t.dataset.trk || t.dataset.tropt != null) {
        const tr = Object.assign({}, (f.i18n || {})[S.trLang] || {});
        if (t.dataset.trk) tr[t.dataset.trk] = t.value; else { tr.options = (tr.options || []).slice(); tr.options[+t.dataset.tropt] = t.value; }
        const empty = !tr.label && !tr.help && !(tr.options || []).some(Boolean);
        f.i18n = Object.assign({}, f.i18n || {}); if (empty) delete f.i18n[S.trLang]; else f.i18n[S.trLang] = tr;
        S.dirty = true; S.trOpen = true; const b = el.querySelector('[data-save]'); if (b) b.textContent = 'Save form';
        return;
      }
      if (t.dataset.k === 'label' || t.dataset.k === 'help') {
        f[t.dataset.k] = t.value; S.dirty = true;
        const b = el.querySelector('[data-save]'); if (b) b.textContent = 'Save form';
        const h = el.querySelector('.lfb-f.open .lfb-h b'); if (h && t.dataset.k === 'label') h.textContent = t.value;
        const p = el.querySelector('.lfb-prev'); if (p) p.innerHTML = preview();
        return;
      }
      if (t.dataset.opt != null) {
        const op = f.options[+t.dataset.opt]; const keep = op.value !== op.label; op.label = t.value; if (!keep) op.value = t.value; S.dirty = true;
        const p = el.querySelector('.lfb-prev'); if (p) p.innerHTML = preview();
      }
    });
    draw();
    return { get: () => ({ fields: S.fields, settings: S.settings }), dirty: () => S.dirty };
  }

  g.EzLeadFormBuilder = { mount, visible, score, answerText, TYPES, TEMPLATES, STANDARD, LANGS };
})(typeof window !== 'undefined' ? window : globalThis);
