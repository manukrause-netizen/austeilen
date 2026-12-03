/* Austeilen für ByCS-Drive – läuft als Lesezeichen in der angemeldeten ByCS-Drive-Sitzung.
   Schüler: eigene Spaces anlegen · Ordner: Struktur in allen Spaces · Austeilen: Dateien nummeriert verteilen */
(() => {
  if (!/drive\.bycs\.de$/.test(location.hostname)) return alert('Bitte zuerst ByCS-Drive öffnen und anmelden.');
  const old = document.getElementById('austeilen');
  if (old) return old.remove();

  /* ---------- ByCS-Drive (Graph + WebDAV) ---------- */
  const SEP = ' – ';
  const ROLES = ['3284f2d5-0070-4ad8-ac40-c247f7c1fb27', '58c63c02-1d89-4572-916a-870abc5a1b7d']; // Kann bearbeiten (Vorzug)
  const token = () => {
    const k = Object.keys(sessionStorage).find(k => k.startsWith('oc_oAuth.user'));
    if (!k) throw new Error('Nicht angemeldet – bitte ByCS-Drive neu laden.');
    return JSON.parse(sessionStorage.getItem(k)).access_token;
  };
  async function req(url, o = {}, ok = []) {
    const r = await fetch(url, { ...o, headers: { Authorization: 'Bearer ' + token(), ...o.headers } });
    if (!r.ok && !ok.includes(r.status)) throw new Error(`${o.method || 'GET'} ${r.status} ${await why(r)}`);
    return r;
  }
  const why = async r => { try { const t = await r.clone().text(); return (JSON.parse(t).error?.message || t).slice(0, 160); } catch { return ''; } };
  const json = async (url, o) => (await req(url, o)).json();
  const post = (url, body, ok) => req(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }, ok);

  async function spaces() {
    const v = (await json('/graph/v1.0/me/drives')).value || [];
    return v.filter(d => d.driveType === 'project' && !d.root?.deleted)
      .map(d => ({ id: d.id, name: d.name, dav: d.root.webDavUrl.replace(/\/$/, '') }));
  }
  const url = (s, p = '') => s.dav + (p ? '/' + p.split('/').map(encodeURIComponent).join('/') : '');
  async function ls(s, p = '') {
    const r = await req(url(s, p), { method: 'PROPFIND', headers: { Depth: '1' } }, [404]);
    if (r.status === 404) return [];
    const x = new DOMParser().parseFromString(await r.text(), 'application/xml');
    return [...x.getElementsByTagNameNS('DAV:', 'response')].slice(1).map(e => ({
      name: decodeURIComponent(e.getElementsByTagNameNS('DAV:', 'href')[0].textContent.replace(/\/$/, '').split('/').pop()),
      dir: e.getElementsByTagNameNS('DAV:', 'collection').length > 0
    })).filter(e => e.name && e.name[0] !== '.');
  }
  async function mkdirs(s, p) {
    let made = 0, cur = '';
    for (const part of p.split('/').filter(Boolean)) {
      cur += (cur ? '/' : '') + part;
      if ((await req(url(s, cur), { method: 'MKCOL' }, [405])).status !== 405) made++;
    }
    return made;
  }
  const put = (s, p, file) => req(url(s, p), { method: 'PUT', body: file });

  // Schüler in seinen Space einladen. Maßgeblich ist, ob er danach wirklich Mitglied ist –
  // ByCS meldet manchmal einen Fehler, obwohl die Einladung geklappt hat.
  async function invite(spaceId, userId) {
    const perms = async () => { try { return await json(`/graph/v1beta1/drives/${spaceId}/root/permissions`); } catch { return {}; } };
    const isMember = p => (p.value || []).some(x => x.grantedToV2?.user?.id === userId);
    let p = await perms();
    if (isMember(p)) return;
    const roles = p['@libre.graph.permissions.roles.allowedValues'] || [];
    const ids = [...ROLES.filter(id => roles.some(x => x.id === id)),
      ...roles.filter(x => /edit|bearbeit/i.test(x.displayName + x.description) && !/manag|verwalt/i.test(x.displayName)).map(x => x.id),
      ...(roles.length ? [] : ROLES)];
    let last = 'keine passende Rolle';
    for (const role of [...new Set(ids)]) {
      const r = await post(`/graph/v1beta1/drives/${spaceId}/root/invite`, { recipients: [{ objectId: userId, '@libre.graph.recipient.type': 'user' }], roles: [role] }, [400, 403, 409]);
      if (r.ok || r.status === 409 || isMember(await perms())) return;
      last = `${r.status} ${await why(r)}`;
    }
    throw new Error('Berechtigung abgelehnt: ' + last);
  }

  /* ---------- Bild → PDF (eine A4-Seite, läuft ohne Zusatzbausteine) ---------- */
  async function imageToPdf(file) {
    let img; try { img = await createImageBitmap(file); } catch {
      img = await new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => no(new Error('Bild lässt sich nicht öffnen')); i.src = URL.createObjectURL(file); });
    }
    const k = Math.min(1, 2400 / Math.max(img.width, img.height)), w = Math.round(img.width * k), h = Math.round(img.height * k);
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, w, h); g.drawImage(img, 0, 0, w, h);
    const jpg = new Uint8Array(await (await new Promise(r => c.toBlob(r, 'image/jpeg', .9))).arrayBuffer());
    const [PW, PH] = w > h ? [841.89, 595.28] : [595.28, 841.89], m = 20, sc = Math.min((PW - 2 * m) / w, (PH - 2 * m) / h);
    const dw = w * sc, dh = h * sc, draw = `q ${dw.toFixed(2)} 0 0 ${dh.toFixed(2)} ${((PW - dw) / 2).toFixed(2)} ${((PH - dh) / 2).toFixed(2)} cm /I Do Q`;
    const te = new TextEncoder(), parts = [], off = []; let len = 0;
    const add = x => { const b = typeof x === 'string' ? te.encode(x) : x; parts.push(b); len += b.length; };
    const obj = (n, body, stream) => { off[n] = len; add(`${n} 0 obj\n${body}`); if (stream) { add('\nstream\n'); add(stream); add('\nendstream'); } add('\nendobj\n'); };
    add('%PDF-1.4\n');
    obj(1, '<< /Type /Catalog /Pages 2 0 R >>');
    obj(2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>');
    obj(3, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PW} ${PH}] /Resources << /XObject << /I 4 0 R >> >> /Contents 5 0 R >>`);
    obj(4, `<< /Type /XObject /Subtype /Image /Width ${w} /Height ${h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpg.length} >>`, jpg);
    obj(5, `<< /Length ${draw.length} >>`, draw);
    const x = len; add(`xref\n0 6\n0000000000 65535 f \n${[1, 2, 3, 4, 5].map(n => String(off[n]).padStart(10, '0') + ' 00000 n \n').join('')}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${x}\n%%EOF\n`);
    return new Blob(parts, { type: 'application/pdf' });
  }

  /* ---------- Klassen & Ordnerstruktur ---------- */
  let all = [];
  const classes = () => [...new Set(all.map(s => s.name.split(SEP)[0]).filter((c, i) => all[i].name.includes(SEP)))]
    .sort((a, b) => a.localeCompare(b, 'de', { numeric: true }));
  const pupils = c => all.filter(s => s.name.startsWith(c + SEP)).sort((a, b) => a.name.localeCompare(b.name, 'de'));
  const pupilName = s => s.name.slice(s.name.indexOf(SEP) + SEP.length);

  const FAECHER = ['Mathematik', 'Deutsch', 'Englisch', 'Informatik', 'Religion-Ethik', 'GPG', 'NT', 'Kunst', 'Musik', 'ES', 'TE', 'WiB'];
  const store = { get: (k, d) => { try { return JSON.parse(localStorage.getItem('austeilen.' + k)) ?? d; } catch { return d; } },
                  set: (k, v) => { try { localStorage.setItem('austeilen.' + k, JSON.stringify(v)); } catch {} } };
  const node = n => typeof n === 'string' ? { name: n, kids: [] } : { name: n.name || '', kids: (n.kids || []).map(node) };   // alte Speicherform übernehmen
  let tree = store.get('ordner', FAECHER).map(node);
  const clean = n => n.trim().replace(/[\\/:*?"<>|]/g, '-');
  const paths = (ns = tree, pre = '') => ns.flatMap(n => clean(n.name) ? [pre + clean(n.name), ...paths(n.kids, pre + clean(n.name) + '/')] : []);

  /* ---------- Oberfläche ---------- */
  const host = document.createElement('div');
  host.id = 'austeilen';
  document.body.append(host);
  const root = host.attachShadow({ mode: 'open' });
  root.innerHTML = `<style>
:host{all:initial}
*{box-sizing:border-box;margin:0;font:inherit;color:inherit}
.dim{position:fixed;inset:0;background:rgba(0,0,0,.32);z-index:2147483646;animation:f .2s}
.sheet{--bg:#f2f2f7;--card:#fff;--fill:#e9e9eb;--sep:rgba(60,60,67,.18);--label:#000;--sub:rgba(60,60,67,.6);--blue:#007aff;--red:#ff3b30;--green:#34c759;--seg:#fff;
  position:fixed;left:50%;top:50%;transform:translate(-50%,-50%);width:min(1040px,100vw - 24px);height:min(640px,100vh - 24px);
  background:var(--bg);color:var(--label);border-radius:14px;box-shadow:0 20px 60px rgba(0,0,0,.3);z-index:2147483647;
  display:flex;flex-direction:column;overflow:hidden;font:17px/1.3 -apple-system,BlinkMacSystemFont,"SF Pro Text","Segoe UI",system-ui,sans-serif;
  -webkit-font-smoothing:antialiased;animation:u .25s cubic-bezier(.2,.8,.2,1)}
@media (prefers-color-scheme:dark){.sheet{--bg:#000;--card:#1c1c1e;--fill:#2c2c2e;--sep:rgba(84,84,88,.6);--label:#fff;--sub:rgba(235,235,245,.6);--blue:#0a84ff;--red:#ff453a;--green:#30d158;--seg:#636366}}
@media (max-width:760px){.sheet{width:100vw;height:100vh;border-radius:0}main{overflow:auto}.cols{display:block!important;height:auto!important}.col{overflow:visible!important}}
@keyframes f{from{opacity:0}}@keyframes u{from{opacity:0;transform:translate(-50%,-46%)}}
header{display:grid;grid-template-columns:1fr auto 1fr;align-items:center;gap:12px;padding:14px 20px 12px;border-bottom:.5px solid var(--sep)}
header b{font-weight:700;font-size:19px;display:flex;align-items:center;gap:10px}header b i{width:28px;height:28px;border-radius:7px;background:#3f7a66;color:#fff;display:grid;place-items:center;font-style:normal;font-size:16px}
header>button{justify-self:end;font-weight:600}
.seg{display:flex;padding:2px;background:var(--fill);border-radius:9px;min-width:360px}
.seg button{flex:1;padding:6px 18px;border-radius:7px;font-size:15px;font-weight:500;color:var(--label)}
.seg .on{background:var(--seg);box-shadow:0 1px 3px rgba(0,0,0,.12)}
main{flex:1;min-height:0;overflow:hidden;padding:6px 20px 18px}
.cols{display:grid;grid-template-columns:minmax(0,1.15fr) minmax(0,1fr);gap:24px;height:100%}
.col{display:flex;flex-direction:column;min-height:0;overflow:auto}
.grow{flex:1 1 auto;min-height:60px;overflow:auto}
.push{margin-top:auto!important}
[hidden]{display:none!important}#files:empty{display:none}
#out{display:flex;flex-direction:column;min-height:0;flex:0 1 auto}#out #log{overflow:auto;max-height:180px}
h3{font-size:13px;color:var(--sub);text-transform:uppercase;letter-spacing:.02em;margin:14px 4px 6px}
.col>h3:first-child{margin-top:6px}
.foot{font-size:13px;color:var(--sub);margin:7px 16px 0}
.list{background:var(--card);border-radius:10px;overflow:hidden}
.row{display:flex;align-items:center;gap:12px;min-height:44px;padding:6px 16px;position:relative}
.row+.row:before{content:"";position:absolute;top:0;left:16px;right:0;border-top:.5px solid var(--sep)}
.row.in{padding-left:44px}.row.in:before{left:44px}
#tree .row:before{left:0}
.row>span{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.val{color:var(--sub);flex:none!important}
button{background:none;border:0;cursor:pointer;color:var(--blue);padding:0}
button:disabled{opacity:.35;cursor:default}
.act{color:var(--blue)}.del{color:var(--red)}
.plus{flex:none;width:22px;height:22px;border-radius:50%;background:var(--green);color:#fff;font-size:18px;line-height:20px}
.chev{flex:none;width:14px;color:var(--sub);font-size:13px}
.minus{flex:none;width:22px;height:22px;border-radius:50%;background:var(--red);color:#fff;font-size:18px;line-height:20px}
select,input{border:0;background:none;outline:none;min-width:0}
select{flex:1;text-align:right;text-align-last:right;color:var(--sub);-webkit-appearance:none;appearance:none;cursor:pointer}
input.t{flex:1}input.t::placeholder{color:var(--sub)}
.search{background:var(--fill);border-radius:10px;padding:8px 12px;display:flex;gap:8px;align-items:center}
.sw{flex:none;position:relative;width:51px;height:31px;-webkit-appearance:none;appearance:none;background:var(--fill);border-radius:16px;transition:.2s;cursor:pointer}
.sw:checked{background:var(--green)}.sw:after{content:"";position:absolute;top:2px;left:2px;width:27px;height:27px;border-radius:50%;background:#fff;box-shadow:0 2px 4px rgba(0,0,0,.2);transition:.2s}
.sw:checked:after{left:22px}
.big{display:block;width:100%;margin-top:16px;padding:14px;flex:none;border-radius:12px;background:var(--blue);color:#fff;font-weight:600}
.drop{flex:none;min-height:150px;display:grid;place-content:center;gap:6px;border:1.5px dashed var(--sep);border-radius:12px;padding:26px;text-align:center;color:var(--sub);cursor:pointer;background:var(--card)}
.drop.hot{border-color:var(--blue);color:var(--blue)}
.bar{height:4px;border-radius:2px;background:var(--fill);margin-top:16px;overflow:hidden}.bar i{display:block;height:100%;width:0;background:var(--blue);transition:width .2s}
.ok{color:var(--green)}.err{color:var(--red)}.sub{color:var(--sub);font-size:15px}
#files input.t{min-width:0}
.empty{padding:14px 16px;color:var(--sub);font-size:15px}
</style>
<div class="dim"></div>
<div class="sheet">
  <header><b><i>⇪</i>Austeilen</b><div class="seg"><button data-v="a" class="on">Austeilen</button><button data-v="o">Ordner</button><button data-v="s">Schüler</button></div><button id="x">Fertig</button></header>
  <main></main>
</div>`;
  const $ = s => root.querySelector(s), main = $('main');
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const opts = (list, sel) => list.map(([v, t]) => `<option value="${esc(v)}"${v === sel ? ' selected' : ''}>${esc(t)}</option>`).join('');
  $('#x').onclick = $('.dim').onclick = () => host.remove();

  let klasse = store.get('klasse', '');
  const classRow = id => {
    const cs = classes();
    if (!cs.includes(klasse)) klasse = cs[0] || '';
    return `<div class="row"><span>Klasse</span><select id="${id}">${cs.length ? opts(cs.map(c => [c, `${c} · ${pupils(c).length}`]), klasse) : '<option>keine</option>'}</select></div>`;
  };
  const bindClass = (id, after) => { const s = $('#' + id); if (s) s.onchange = () => { klasse = s.value; store.set('klasse', klasse); after(); }; };
  const progress = () => {
    $('#out')?.remove();
    ($('#right') || main).insertAdjacentHTML('beforeend', '<div id="out"><div class="bar"><i></i></div><h3>Ergebnis</h3><div class="list" id="log"></div></div>');
    return { bar: $('.bar i'), log: $('#log') };
  };
  const line = (log, text, cls = '') => log.insertAdjacentHTML('beforeend', `<div class="row"><span class="${cls}">${esc(text)}</span></div>`);

  const VIEWS = {};
  root.querySelectorAll('.seg button').forEach(b => b.onclick = () => show(b.dataset.v));
  async function show(v) {
    root.querySelectorAll('.seg button').forEach(b => b.classList.toggle('on', b.dataset.v === v));
    main.innerHTML = '<p class="empty">Lade …</p>';
    try { all = await spaces(); VIEWS[v](); } catch (e) { main.innerHTML = `<p class="empty err">${esc(e.message)}</p>`; }
  }

  /* ---------- 1 · Austeilen ---------- */
  let files = [], ziel = store.get('ziel', ''), nummer = store.get('nummer', true), pdfImg = store.get('pdf', true);
  VIEWS.a = async () => {
    main.innerHTML = `<div class="cols"><div class="col">
      <h3>Dateien</h3>
      <div class="drop" id="drop"><span style="font-size:34px;line-height:1">📄</span><span>Dateien hierher ziehen oder <button class="act">auswählen</button></span></div>
      <input type="file" id="fi" multiple hidden>
      <div class="list grow" id="files" style="margin-top:8px"></div>
      <div class="list" id="pdfRow" style="margin-top:8px;flex:none" hidden><div class="row"><span>Bilder als PDF austeilen</span><input type="checkbox" class="sw" id="pdf"${pdfImg ? ' checked' : ''}></div></div>
      <p class="foot" id="fhint" hidden>Namen antippen zum Ändern – so heißt die Datei dann bei den Schülern. Word, Excel &amp; Co. vorher mit <a href="https://claude.ai/artifact/3zAnfo6jV8zyZcE8WgRez6" target="_blank" rel="noopener" style="color:var(--blue)">In PDF umwandeln</a> in PDF verwandeln.</p>
      </div><div class="col" id="right">
      <h3>An</h3><div class="list">${classRow('cls')}</div>
      <h3>In Ordner</h3>
      <div class="list"><div class="row"><span>Ordner</span><select id="ziel"><option>lade …</option></select></div>
        <div class="row" id="zielPfad" style="min-height:0;padding-top:0;color:var(--sub);font-size:14px"></div>
        <div class="row"><span>Fortlaufend nummerieren</span><input type="checkbox" class="sw" id="num"${nummer ? ' checked' : ''}></div></div>
      <p class="foot" id="bsp"></p>
      <button class="big" id="go"></button></div></div>`;
    const fi = $('#fi'), drop = $('#drop');
    drop.onclick = () => fi.click();
    fi.onchange = () => { add([...fi.files]); fi.value = ''; };
    drop.ondragover = e => { e.preventDefault(); drop.classList.add('hot'); };
    drop.ondragleave = () => drop.classList.remove('hot');
    drop.ondrop = e => { e.preventDefault(); drop.classList.remove('hot'); add([...e.dataTransfer.files]); };
    bindClass('cls', () => { loadZiel(); update(); });
    $('#ziel').onchange = () => { ziel = $('#ziel').value; store.set('ziel', ziel); update(); };
    $('#pdf').onchange = () => { pdfImg = $('#pdf').checked; store.set('pdf', pdfImg); renderFiles(); update(); };
    $('#num').onchange = () => { nummer = $('#num').checked; store.set('nummer', nummer); update(); };
    $('#go').onclick = austeilen;
    renderFiles(); loadZiel(); update();
  };
  // Jede Datei: { f: Datei, base: Name ohne Endung (bearbeitbar), ext: Endung }
  const split = n => { const i = n.lastIndexOf('.'); return i > 0 ? [n.slice(0, i), n.slice(i)] : [n, '']; };
  const IMG = /\.(jpe?g|png|gif|webp|bmp|heic|heif)$/i;
  const asPdf = x => pdfImg && IMG.test(x.f.name);
  const fname = x => (clean(x.base) || split(x.f.name)[0]) + (asPdf(x) ? '.pdf' : x.ext);
  const add = fs => { fs.forEach(f => { files = files.filter(x => x.f.name !== f.name); const [base, ext] = split(f.name); files.push({ f, base, ext }); }); renderFiles(); update(); };
  function renderFiles() {
    const box = $('#files'); if (!box) return;
    box.hidden = $('#fhint').hidden = !files.length;
    box.innerHTML = files.map((x, i) => `<div class="row"><button class="minus" data-i="${i}">−</button><input class="t" data-i="${i}" value="${esc(x.base)}" placeholder="${esc(split(x.f.name)[0])}" title="Dateiname ändern"><span class="val">${asPdf(x) ? '.pdf' : esc(x.ext)}</span></div>`).join('');
    $('#pdfRow').hidden = !files.some(x => IMG.test(x.f.name));
    box.querySelectorAll('.minus').forEach(b => b.onclick = () => { files.splice(+b.dataset.i, 1); renderFiles(); update(); });
    box.querySelectorAll('input').forEach(inp => inp.oninput = () => { files[inp.dataset.i].base = inp.value; update(); });
  }
  async function loadZiel() {
    const sel = $('#ziel'), first = pupils(klasse)[0];
    const found = [];
    const scan = async (p, depth) => { for (const d of (await ls(first, p)).filter(e => e.dir)) { const q = (p ? p + '/' : '') + d.name; found.push(q); if (depth < 4) await scan(q, depth + 1); } };
    if (first) await scan('', 1);   // vorhandene Ordner beim ersten Schüler (bis 4 Ebenen)
    // Struktur zuerst, dann vorhandene Ordner – jeweils direkt unter ihrem Elternordner
    const every = [...new Set([...paths(), ...found])], list = [];
    const put = p => { if (list.includes(p)) return; const up = p.split('/').slice(0, -1).join('/'); if (up) put(up); list.push(p); };
    every.forEach(put);
    const order = []; const walk = pre => list.filter(p => p.split('/').slice(0, -1).join('/') === pre).forEach(p => { order.push(p); walk(p); });
    walk('');
    if (!sel.isConnected) return;
    sel.innerHTML = opts([['', 'Oberste Ebene'], ...order.map(p => [p, '\u2003'.repeat(p.split('/').length - 1) + p.split('/').pop()])], ziel);
    if (sel.value !== ziel) { ziel = sel.value; }
    update();
  }
  const numbered = n => /^(\d{1,3})[ _.-]+/.exec(n);
  const bare = n => n.replace(/^\d{1,3}[ _.-]+/, '');
  const pad = (n, w) => String(n).padStart(w, '0');
  function update() {
    const b = $('#go'); if (!b) return;
    const n = pupils(klasse).length;
    const zp = $('#zielPfad'); if (zp) { zp.textContent = ziel ? ziel.split('/').join(' › ') : ''; zp.hidden = !ziel.includes('/'); }
    b.textContent = n ? `An ${n} Schüler austeilen` : 'Austeilen';
    b.disabled = !n || !files.length;
    $('#bsp').textContent = nummer
      ? `Die Dateien bekommen die nächste freie Nummer im Ordner, z. B. „03 ${files[0] ? fname(files[0]) : 'Arbeitsblatt.pdf'}“. Schon ausgeteilte Dateien werden übersprungen.`
      : 'Dateien behalten ihren Namen. Schon vorhandene Dateien werden übersprungen.';
  }
  async function austeilen() {
    const kids = pupils(klasse), dir = ziel;
    if (!confirm(`${files.length} Datei(en) an ${kids.length} Schüler der ${klasse} austeilen?`)) return;
    $('#go').disabled = true;
    const { bar, log } = progress();
    // 1. Was liegt schon in den Zielordnern? → höchste Nummer über alle Schüler
    const have = new Map(); let max = 0;
    for (const s of kids) {
      const names = (await ls(s, dir)).map(e => e.name);
      have.set(s.id, new Set([...names, ...names.map(bare)]));   // auch ohne Nummer erkennen
      names.forEach(n => { const m = numbered(n); if (m) max = Math.max(max, +m[1]); });
    }
    // Nur Dateien nummerieren, die mindestens ein Schüler noch nicht hat
    const neu = files.map(x => ({ f: x.f, base: fname(x), pdf: asPdf(x) })).filter(x => kids.some(s => !have.get(s.id).has(x.base)));
    const width = Math.max(2, String(max + neu.length).length);
    const target = neu.map((x, i) => ({ f: x.f, base: x.base, pdf: x.pdf, name: nummer ? `${pad(max + 1 + i, width)} ${x.base}` : x.base }));
    for (const t of target) if (t.pdf) try { t.f = await imageToPdf(t.f); } catch (e) { line(log, `${t.base}: ${e.message}`, 'err'); t.skip = 1; }
    // 2. Hochladen
    let done = 0, ok = 0, bad = 0;
    for (const s of kids) {
      try {
        if (dir) await mkdirs(s, dir);
        let n = 0;
        for (const t of target) if (!t.skip && !have.get(s.id).has(t.base) && !have.get(s.id).has(t.name)) { await put(s, (dir ? dir + '/' : '') + t.name, t.f); n++; }
        line(log, `${pupilName(s)} – ${n ? n + ' Datei(en)' : 'schon vorhanden'}`, n ? '' : 'sub'); ok++;
      } catch (e) { line(log, `${pupilName(s)} – ${e.message}`, 'err'); bad++; }
      bar.style.width = (++done / kids.length * 100) + '%';
    }
    line(log, bad ? `Fertig mit ${bad} Fehler(n)` : target.length ? `Fertig · ${target.map(t => t.name).join(', ')}` : 'Alles war schon ausgeteilt', bad ? 'err' : 'ok');
    $('#go').disabled = false;
  }

  /* ---------- 2 · Ordner ---------- */
  VIEWS.o = () => {
    const save = () => store.set('ordner', tree);
    main.innerHTML = `<div class="cols"><div class="col">
      <h3>Ordnerstruktur</h3><div class="list grow" id="tree"></div>
      <p class="foot">Name antippen zum Ändern · <b style="color:var(--green)">+</b> legt darin einen Unterordner an – beliebig viele Ebenen · ▾ klappt ein. Gespeichert wird auf diesem Gerät.</p>
      </div><div class="col" id="right">
      <h3>Anlegen in</h3><div class="list">${classRow('cls')}</div>
      <p class="foot">Es werden nur fehlende Ordner ergänzt. Nichts wird gelöscht oder umbenannt.</p>
      <button class="big" id="go"></button></div></div>`;
    const zu = new WeakSet();   // eingeklappte Ordner
    const at = id => { const ix = id.split('.').map(Number); let arr = tree; ix.slice(0, -1).forEach(i => arr = arr[i].kids); const i = ix.at(-1); return { arr, n: arr[i], i }; };
    const render = focus => {
      const rows = (ns, pre, d) => ns.map((n, i) => {
        const id = pre + i, open = !zu.has(n), has = n.kids.length;
        return `<div class="row" style="padding-left:${10 + d * 22}px">
          <button class="chev" data-t="${id}" ${has ? '' : 'disabled style="visibility:hidden"'}>${open ? '▾' : '▸'}</button>
          <button class="minus" data-del="${id}">−</button>
          <input class="t" data-id="${id}" value="${esc(n.name)}" placeholder="${d ? 'Unterordner' : 'Fach'}"${d ? '' : ' style="font-weight:600"'}>
          <button class="plus" data-add="${id}" title="Unterordner anlegen">+</button></div>` + (open ? rows(n.kids, id + '.', d + 1) : '');
      }).join('');
      $('#tree').innerHTML = rows(tree, '', 0) + '<div class="row"><button class="act" id="addF">Fach hinzufügen</button></div>';
      $('#tree').querySelectorAll('input').forEach(inp => inp.oninput = () => { at(inp.dataset.id).n.name = inp.value; save(); count(); });
      $('#tree').querySelectorAll('[data-del]').forEach(b => b.onclick = () => {
        const { arr, n, i } = at(b.dataset.del), sub = paths(n.kids).length;
        if (sub && !confirm(`„${n.name || 'Ordner'}“ mit ${sub} Unterordner(n) aus der Struktur nehmen? Bei den Schülern wird nichts gelöscht.`)) return;
        arr.splice(i, 1); save(); render(); count();
      });
      $('#tree').querySelectorAll('[data-t]').forEach(b => b.onclick = () => { const { n } = at(b.dataset.t); zu.has(n) ? zu.delete(n) : zu.add(n); render(); });
      $('#tree').querySelectorAll('[data-add]').forEach(b => b.onclick = () => { const { n } = at(b.dataset.add); zu.delete(n); n.kids.push({ name: '', kids: [] }); save(); render(`input[data-id="${b.dataset.add}.${n.kids.length - 1}"]`); });
      $('#addF').onclick = () => { tree.push({ name: '', kids: [] }); save(); render(`input[data-id="${tree.length - 1}"]`); };
      if (focus) $('#tree').querySelector(focus)?.focus();
    };
    const count = () => { const n = pupils(klasse).length, b = $('#go'); b.textContent = `${paths().length} Ordner bei ${n} Schülern anlegen`; b.disabled = !n || !paths().length; };
    bindClass('cls', count);
    render(); count();
    $('#go').onclick = async () => {
      const kids = pupils(klasse), ps = paths();
      $('#go').disabled = true;
      const { bar, log } = progress();
      let done = 0;
      for (const s of kids) {
        try { let n = 0; for (const p of ps) n += await mkdirs(s, p); line(log, `${pupilName(s)} – ${n ? n + ' neu' : 'aktuell'}`, n ? '' : 'sub'); }
        catch (e) { line(log, `${pupilName(s)} – ${e.message}`, 'err'); }
        bar.style.width = (++done / kids.length * 100) + '%';
      }
      line(log, 'Fertig', 'ok'); count();
    };
  };

  /* ---------- 3 · Schüler ---------- */
  let picked = new Map();
  VIEWS.s = () => {
    main.innerHTML = `<div class="cols"><div class="col">
      <h3>Klasse</h3><div class="list"><div class="row"><span>Name der Klasse</span><input class="t" id="kl" placeholder="z. B. 9b" style="text-align:right" value="${esc(klasse)}"></div></div>
      <p class="foot">Jeder Schüler bekommt einen eigenen Space „Klasse – Name“ und darf darin bearbeiten.</p>
      <h3>Schüler suchen</h3>
      <div class="search"><span class="sub">⌕</span><input class="t" id="q" placeholder="Name oder Klassengruppe" enterkeyhint="search"></div>
      <div class="list grow" id="res" style="margin-top:8px" hidden></div>
      </div><div class="col" id="right">
      <h3 id="selh">Ausgewählt</h3><div class="list grow" id="sel"></div>
      <div class="list" style="margin-top:12px;flex:none"><div class="row"><span>Ordnerstruktur gleich anlegen</span><input type="checkbox" class="sw" id="mk" checked></div></div>
      <button class="big" id="go"></button></div></div>`;
    const q = $('#q'), res = $('#res');
    const render = () => {
      $('#selh').textContent = `Ausgewählt (${picked.size})`;
      $('#sel').innerHTML = picked.size ? [...picked].map(([id, n]) => `<div class="row"><button class="minus" data-id="${esc(id)}">−</button><span>${esc(n)}</span></div>`).join('')
        : '<p class="empty">Noch niemand – links suchen und hinzufügen.</p>';
      $('#sel').querySelectorAll('.minus').forEach(b => b.onclick = () => { picked.delete(b.dataset.id); render(); });
      const b = $('#go'); b.textContent = picked.size ? `${picked.size} Schüler anlegen` : 'Schüler anlegen'; b.disabled = !picked.size;
    };
    let t;
    q.oninput = () => { clearTimeout(t); t = setTimeout(search, 350); };
    async function search() {
      const v = q.value.trim(); res.hidden = !v; if (!v) return;
      res.innerHTML = '<p class="empty">Suche …</p>';
      try {
        const enc = encodeURIComponent(`"${v}"`);
        const [u, g] = await Promise.all([json(`/graph/v1.0/users?$search=${enc}`), json(`/graph/v1.0/groups?$search=${enc}`)]);
        const rows = [...(g.value || []).map(x => ({ ...x, group: 1 })), ...(u.value || [])].slice(0, 30);
        res.innerHTML = rows.length ? rows.map(x => `<div class="row"><span>${x.group ? '👥 ' : ''}${esc(x.displayName)}</span><button class="act" data-id="${esc(x.id)}" data-g="${x.group || ''}" data-n="${esc(x.displayName)}">${x.group ? 'Alle hinzufügen' : picked.has(x.id) ? '✓' : 'Hinzufügen'}</button></div>`).join('')
          : '<p class="empty">Nichts gefunden.</p>';
        res.querySelectorAll('button').forEach(b => b.onclick = async () => {
          if (!b.dataset.g) { picked.set(b.dataset.id, b.dataset.n); b.textContent = '✓'; return render(); }
          b.textContent = 'lade …';
          const m = (await json(`/graph/v1.0/groups/${b.dataset.id}?$expand=members`)).members || [];
          m.forEach(x => picked.set(x.id, x.displayName));
          b.textContent = `${m.length} hinzugefügt`; render();
        });
      } catch (e) { res.innerHTML = `<p class="empty err">${esc(e.message)}</p>`; }
    }
    render();
    $('#go').onclick = async () => {
      const kl = clean($('#kl').value).replace(/\s*–\s*$/, '');
      if (!kl) return $('#kl').focus();
      if (!confirm(`${picked.size} Space(s) „${kl} – Name“ anlegen? Lehrkräfte vorher aus der Liste entfernen.`)) return;
      klasse = kl; store.set('klasse', kl);
      $('#go').disabled = true;
      const { bar, log } = progress(), withDirs = $('#mk').checked;
      let done = 0;
      for (const [id, n] of picked) {
        const name = `${kl}${SEP}${clean(n)}`;
        try {
          let s = all.find(x => x.name === name);
          if (!s) { const d = await (await post('/graph/v1.0/drives', { name, driveType: 'project' })).json(); s = { id: d.id, name }; }
          if (withDirs) { all = await spaces(); const sp = all.find(x => x.id === s.id); if (sp) for (const p of paths()) await mkdirs(sp, p); }
          await invite(s.id, id);
          line(log, `${n} – angelegt`);
        } catch (e) { line(log, `${n} – ${e.message}`, 'err'); }
        bar.style.width = (++done / picked.size * 100) + '%';
      }
      line(log, 'Fertig', 'ok'); picked = new Map(); $('#go').disabled = false;
    };
  };

  show('a');
})();
