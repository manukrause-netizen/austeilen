/* ByCS-Drive Austeil-Werkzeug – läuft in der eigenen, angemeldeten ByCS-Drive-Sitzung der Lehrkraft.
   Funktionen: (1) Schüler-Spaces anlegen, (2) Datei/Ordner gleichzeitig in alle Schüler-Spaces kopieren. */
(function () {
  if (!/drive\.bycs\.de$/.test(location.hostname)) { alert('Bitte zuerst ByCS-Drive (drive.bycs.de) öffnen und anmelden, dann das Lesezeichen erneut antippen.'); return; }
  var old = document.getElementById('jpw-austeilen'); if (old) { old.remove(); return; }

  var ROLE_EDITOR_IDS = ['58c63c02-1d89-4572-916a-870abc5a1b7d', '3284f2d5-0070-4ad8-ac40-c247f7c1fb27', 'fb6c3e19-e378-47e5-b277-9732f9de6e21'];
  var ROLE_VIEWER_IDS = ['a8d5fe5e-96e3-418d-825b-534dbdf22b99', 'b1e2218d-eef8-4d4c-b82d-0f1a1b48f3b5'];

  /* ---------- Schnittstelle ---------- */
  function token() {
    var k = Object.keys(sessionStorage).find(function (x) { return x.indexOf('oc_oAuth.user') === 0; });
    if (!k) throw new Error('Nicht angemeldet – bitte ByCS-Drive neu laden und anmelden.');
    return JSON.parse(sessionStorage.getItem(k)).access_token;
  }
  async function req(url, opt) {
    opt = opt || {};
    var h = Object.assign({ Authorization: 'Bearer ' + token() }, opt.headers || {});
    var r = await fetch(url, Object.assign({}, opt, { headers: h }));
    if (!r.ok && !(opt.ok || []).includes(r.status)) {
      var t = ''; try { t = (await r.text()).slice(0, 200); } catch (e) {}
      throw new Error((opt.method || 'GET') + ' ' + r.status + ' ' + t);
    }
    return r;
  }
  async function json(url, opt) { return (await req(url, opt)).json(); }

  async function listDrives() {
    var j = await json('/graph/v1.0/me/drives');
    return (j.value || []).filter(function (d) { return (d.driveType === 'project' || d.driveType === 'personal') && !(d.root && d.root.deleted); })
      .map(function (d) { return { id: d.id, name: d.driveType === 'personal' ? 'Persönlich' : d.name, type: d.driveType, dav: d.root.webDavUrl.replace(/\/$/, '') }; })
      .sort(function (a, b) { return a.type === b.type ? a.name.localeCompare(b.name, 'de') : (a.type === 'personal' ? -1 : 1); });
  }
  function enc(path) { return path.split('/').filter(Boolean).map(encodeURIComponent).join('/'); }
  function url(drive, path) { var p = enc(path || ''); return drive.dav + (p ? '/' + p : ''); }

  var PROPS = '<?xml version="1.0"?><d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/><d:getcontentlength/></d:prop></d:propfind>';
  async function list(drive, path) {
    var r = await req(url(drive, path), { method: 'PROPFIND', headers: { Depth: '1', 'Content-Type': 'application/xml' }, body: PROPS });
    var x = new DOMParser().parseFromString(await r.text(), 'application/xml');
    var out = [], base = decodeURIComponent(new URL(url(drive, path)).pathname).replace(/\/$/, '');
    Array.prototype.forEach.call(x.getElementsByTagNameNS('DAV:', 'response'), function (resp) {
      var href = decodeURIComponent(resp.getElementsByTagNameNS('DAV:', 'href')[0].textContent).replace(/^https?:\/\/[^/]+/, '').replace(/\/{2,}/g, '/').replace(/\/$/, '');
      if (href === base.replace(/\/{2,}/g, '/')) return;
      var name = href.split('/').pop();
      if (!name || name.charAt(0) === '.') return;
      out.push({ name: name, dir: resp.getElementsByTagNameNS('DAV:', 'collection').length > 0 });
    });
    return out.sort(function (a, b) { return a.dir === b.dir ? a.name.localeCompare(b.name, 'de') : (a.dir ? -1 : 1); });
  }
  async function exists(drive, path) {
    var r = await req(url(drive, path), { method: 'PROPFIND', headers: { Depth: '0' }, ok: [404] });
    return r.status !== 404;
  }
  async function mkdirs(drive, path) {
    var parts = path.split('/').filter(Boolean), cur = '';
    for (var i = 0; i < parts.length; i++) { cur += '/' + parts[i]; await req(url(drive, cur), { method: 'MKCOL', ok: [405] }); }
  }
  async function copyFallback(src, sPath, dst, dPath, isDir) {
    if (!isDir) {
      var blob = await (await req(url(src, sPath))).blob();
      await req(url(dst, dPath), { method: 'PUT', body: blob });
      return;
    }
    await req(url(dst, dPath), { method: 'MKCOL', ok: [405] });
    var kids = await list(src, sPath);
    for (var i = 0; i < kids.length; i++) await copyFallback(src, sPath + '/' + kids[i].name, dst, dPath + '/' + kids[i].name, kids[i].dir);
  }
  async function copy(src, sPath, dst, dPath, isDir, overwrite) {
    var r = await req(url(src, sPath), { method: 'COPY', headers: { Destination: url(dst, dPath), Overwrite: overwrite ? 'T' : 'F' }, ok: [400, 403, 409, 412, 415, 501, 502] });
    if (r.ok) return 'kopiert';
    if (r.status === 412) return 'existiert';
    await copyFallback(src, sPath, dst, dPath, isDir); // z. B. wenn COPY zwischen Spaces nicht erlaubt ist
    return 'kopiert (einzeln übertragen)';
  }

  /* ---------- Bild → PDF (läuft komplett im Browser) ---------- */
  var IMG_RE = /\.(jpe?g|png|gif|webp|heic|heif|bmp)$/i, WORD_RE = /\.(docx?|odt|rtf)$/i;
  function pdfName(n) { return n.replace(/\.[^.]+$/, '') + '.pdf'; }
  function pdfFromJpeg(jpg, w, h) {
    var landscape = w > h, PW = landscape ? 841.89 : 595.28, PH = landscape ? 595.28 : 841.89, M = 20;
    var s = Math.min((PW - 2 * M) / w, (PH - 2 * M) / h), dw = w * s, dh = h * s, x = (PW - dw) / 2, y = (PH - dh) / 2;
    var te = new TextEncoder(), parts = [], len = 0, offs = [];
    function add(x2) { var b = typeof x2 === 'string' ? te.encode(x2) : x2; parts.push(b); len += b.length; }
    var content = 'q ' + dw.toFixed(2) + ' 0 0 ' + dh.toFixed(2) + ' ' + x.toFixed(2) + ' ' + y.toFixed(2) + ' cm /Im0 Do Q';
    add('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n');
    function obj(n, body, stream) { offs[n] = len; add(n + ' 0 obj\n' + body); if (stream) { add('\nstream\n'); add(stream); add('\nendstream'); } add('\nendobj\n'); }
    obj(1, '<< /Type /Catalog /Pages 2 0 R >>');
    obj(2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>');
    obj(3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ' + PW + ' ' + PH + '] /Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>');
    obj(4, '<< /Type /XObject /Subtype /Image /Width ' + w + ' /Height ' + h + ' /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ' + jpg.length + ' >>', jpg);
    obj(5, '<< /Length ' + content.length + ' >>', content);
    var xref = len, t = 'xref\n0 6\n0000000000 65535 f \n';
    for (var i = 1; i <= 5; i++) t += String(offs[i]).padStart(10, '0') + ' 00000 n \n';
    add(t + 'trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n' + xref + '\n%%EOF\n');
    var out = new Uint8Array(len), p = 0; parts.forEach(function (b) { out.set(b, p); p += b.length; });
    return new Blob([out], { type: 'application/pdf' });
  }
  async function imageToPdf(blob) {
    var img;
    try { img = await createImageBitmap(blob); } catch (e) {
      img = await new Promise(function (res, rej) { var i = new Image(); i.onload = function () { res(i); }; i.onerror = function () { rej(new Error('Bild lässt sich nicht lesen')); }; i.src = URL.createObjectURL(blob); });
    }
    var w = img.width, h = img.height, k = Math.min(1, 2400 / Math.max(w, h));
    w = Math.round(w * k); h = Math.round(h * k);
    var c = document.createElement('canvas'); c.width = w; c.height = h;
    var g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, w, h); g.drawImage(img, 0, 0, w, h);
    var jb = await new Promise(function (res) { c.toBlob(res, 'image/jpeg', 0.9); });
    return pdfFromJpeg(new Uint8Array(await jb.arrayBuffer()), w, h);
  }
  // Kopiert mit Umwandlung: Bilder werden einmal umgewandelt (cache) und als PDF hochgeladen, alles andere normal kopiert
  async function copyConvert(src, sPath, dst, dPath, isDir, overwrite, cache, notes) {
    if (isDir) {
      await req(url(dst, dPath), { method: 'MKCOL', ok: [405] });
      var kids = await list(src, sPath);
      for (var i = 0; i < kids.length; i++) {
        var k = kids[i], tn = (!k.dir && IMG_RE.test(k.name)) ? pdfName(k.name) : k.name;
        if (!overwrite && await exists(dst, dPath + '/' + tn)) continue;
        await copyConvert(src, sPath + '/' + k.name, dst, dPath + '/' + tn, k.dir, overwrite, cache, notes);
      }
      return;
    }
    if (IMG_RE.test(sPath)) {
      if (!cache[sPath]) cache[sPath] = imageToPdf(await (await req(url(src, sPath))).blob());
      await req(url(dst, dPath), { method: 'PUT', body: await cache[sPath], headers: { 'Content-Type': 'application/pdf' } });
      notes.__n = (notes.__n || 0) + 1;
      return;
    }
    if (WORD_RE.test(sPath)) notes[sPath] = 1;
    await copy(src, sPath, dst, dPath, false, overwrite);
    notes.__n = (notes.__n || 0) + 1;
  }

  /* ---------- Ordnerstruktur ---------- */
  var BEISPIEL = ['Mathematik', 'Deutsch', 'Englisch', 'Informatik', 'Religion-Ethik', 'GPG', 'NT', 'Kunst', 'Musik', 'ES', 'TE', 'WiB']
    .join('\n');
  function getStruct() {
    var v = localStorage.getItem('jpw-struct');
    if (v && v === BEISPIEL.split('\n').map(function (f) { return f + '/Thema 1'; }).join('\n')) { localStorage.removeItem('jpw-struct'); v = null; }
    return v || BEISPIEL;
  }
  function parseStruct(t) {
    return t.split('\n').map(function (l) { return l.trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '').replace(/\/{2,}/g, '/'); })
      .filter(function (l) { return l && !/(^|\/)\.\.?(\/|$)/.test(l); });
  }
  async function listDirs(drive, path, depth, out) {
    out = out || [];
    if (depth < 1) return out;
    var items = await list(drive, path);
    for (var i = 0; i < items.length; i++) if (items[i].dir) {
      var p = (path ? path + '/' : '') + items[i].name; out.push(p);
      await listDirs(drive, p, depth - 1, out);
    }
    return out;
  }

  async function searchUsers(q) {
    var j = await json('/graph/v1.0/users?$search=' + encodeURIComponent('"' + q + '"'));
    return j.value || [];
  }
  async function searchGroups(q) {
    var j = await json('/graph/v1.0/groups?$search=' + encodeURIComponent('"' + q + '"'));
    return j.value || [];
  }
  async function groupMembers(id) {
    var j = await json('/graph/v1.0/groups/' + id + '?$expand=members');
    return j.members || [];
  }
  async function createSpace(name) {
    return json('/graph/v1.0/drives', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: name, driveType: 'project' }) });
  }
  /* Rollen: bekannte IDs bekommen deutsche Namen, sonst gilt der Name vom Server */
  var ROLE_DE = {
    'a8d5fe5e-96e3-418d-825b-534dbdf22b99': 'Kann anzeigen',
    '3284f2d5-0070-4ad8-ac40-c247f7c1fb27': 'Kann bearbeiten',
    '58c63c02-1d89-4572-916a-870abc5a1b7d': 'Kann bearbeiten mit Versionen',
    '312c0871-5ef7-4b3a-85b6-0e4074c64049': 'Kann verwalten'
  };
  async function perms(driveId) { return json('/graph/v1beta1/drives/' + driveId + '/root/permissions'); }
  async function getRoles(driveId) {
    var roles = (await perms(driveId))['@libre.graph.permissions.roles.allowedValues'] || [];
    return roles.map(function (r) { return { id: r.id, label: ROLE_DE[r.id] || r.displayName || r.id, w: r['@libre.graph.weight'] || 0 }; })
      .sort(function (a, b) { return a.w - b.w; });
  }
  function defaultRole(roles, wantEdit) {
    var ids = wantEdit ? ['3284f2d5-0070-4ad8-ac40-c247f7c1fb27'].concat(ROLE_EDITOR_IDS) : ROLE_VIEWER_IDS;
    for (var i = 0; i < ids.length; i++) if (roles.some(function (r) { return r.id === ids[i]; })) return ids[i];
    var re = wantEdit ? /edit|bearbeit/i : /view|anzeig|lesen/i;
    var hit = roles.find(function (r) { return re.test(r.label) && !/manag|verwalt/i.test(r.label); });
    return hit ? hit.id : (roles[0] && roles[0].id);
  }
  async function invite(driveId, recId, roleId, isGroup) {
    return req('/graph/v1beta1/drives/' + driveId + '/root/invite', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ recipients: [{ objectId: recId, '@libre.graph.recipient.type': isGroup ? 'group' : 'user' }], roles: [roleId] }), ok: [409] });
  }
  async function members(driveId) {
    var j = await perms(driveId);
    return (j.value || []).filter(function (p) { return p.grantedToV2 && (p.grantedToV2.user || p.grantedToV2.group); }).map(function (p) {
      var g = p.grantedToV2.group, u = p.grantedToV2.user, who = g || u;
      return { permId: p.id, id: who.id, name: who.displayName || who.id, group: !!g, role: (p.roles || [])[0] || '' };
    }).sort(function (a, b) { return a.name.localeCompare(b.name, 'de'); });
  }
  async function setRole(driveId, permId, roleId) {
    return req('/graph/v1beta1/drives/' + driveId + '/root/permissions/' + encodeURIComponent(permId), { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ roles: [roleId] }) });
  }
  async function removeMember(driveId, permId) {
    return req('/graph/v1beta1/drives/' + driveId + '/root/permissions/' + encodeURIComponent(permId), { method: 'DELETE' });
  }

  /* ---------- Oberfläche ---------- */
  var host = document.createElement('div'); host.id = 'jpw-austeilen';
  document.body.appendChild(host);
  var root = host.attachShadow({ mode: 'open' });
  root.innerHTML = '<style>' +
    ':host{all:initial}*{box-sizing:border-box;font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text","Segoe UI",system-ui,sans-serif}' +
    '.bg{position:fixed;inset:0;background:rgba(15,23,32,.38);backdrop-filter:blur(3px);-webkit-backdrop-filter:blur(3px);z-index:2147483646}' +
    '.w{--bg:#f4f6f9;--card:#fff;--ink:#16202a;--mute:#6a7786;--line:#e2e7ee;--acc:#2563eb;--soft:#eaf1ff;--ok:#15803d;--bad:#c0262d;' +
      'position:fixed;left:50%;top:50%;transform:translate(-50%,-50%);width:min(640px,calc(100% - 32px));max-height:calc(100% - 32px);background:var(--bg);color:var(--ink);border-radius:20px;box-shadow:0 24px 64px rgba(10,20,40,.35);z-index:2147483647;display:flex;flex-direction:column;overflow:hidden;font-size:15px}' +
    '@media (prefers-color-scheme:dark){.w{--bg:#101419;--card:#1a2028;--ink:#e9eef4;--mute:#97a3b1;--line:#2b333e;--acc:#6b9bff;--soft:#1d2a45;--ok:#4ade80;--bad:#ff7b7b}}' +
    'header{display:flex;align-items:center;gap:10px;padding:16px 18px 10px}header b{flex:1;font-size:19px;font-weight:650;letter-spacing:-.01em}' +
    '.x{width:34px;height:34px;border-radius:50%;border:0;background:var(--line);color:var(--ink);font-size:17px;cursor:pointer}' +
    'nav{display:flex;gap:4px;margin:0 18px 6px;padding:4px;background:var(--line);border-radius:12px}' +
    'nav button{flex:1;border:0;background:transparent;color:var(--mute);padding:8px 4px;border-radius:9px;font-size:14px;font-weight:550;cursor:pointer;white-space:nowrap}' +
    'nav button.on{background:var(--card);color:var(--ink);box-shadow:0 1px 3px rgba(0,0,0,.12)}' +
    'main{flex:1;overflow:auto;padding:8px 18px 18px}' +
    '.card{background:var(--card);border-radius:16px;padding:16px;margin-top:12px;border:1px solid var(--line)}' +
    '.pane{background:var(--card);border-radius:16px;padding:16px;margin-top:12px;border:1px solid var(--line)}' +
    '.st{display:flex;align-items:center;gap:10px;font-weight:650;font-size:16px;margin-bottom:10px}' +
    '.num{width:26px;height:26px;border-radius:50%;background:var(--soft);color:var(--acc);display:grid;place-items:center;font-size:14px;font-weight:700;flex:none}' +
    'label{display:block;font-weight:600;font-size:13px;color:var(--mute);margin:12px 0 5px}' +
    'select,input[type=text],textarea{width:100%;padding:11px 12px;border:1px solid var(--line);border-radius:11px;font-size:16px;background:var(--bg);color:var(--ink);outline:none;-webkit-appearance:none;appearance:none}' +
    'select{background-image:linear-gradient(45deg,transparent 50%,var(--mute) 50%),linear-gradient(135deg,var(--mute) 50%,transparent 50%);background-position:calc(100% - 18px) 50%,calc(100% - 13px) 50%;background-size:5px 5px;background-repeat:no-repeat;padding-right:34px}' +
    'select:focus,input:focus,textarea:focus{border-color:var(--acc);box-shadow:0 0 0 3px var(--soft)}' +
    '.row{display:flex;gap:8px;align-items:center}.row>*{flex:1;min-width:0}' +
    '.btn{background:var(--acc);color:#fff;border:0;border-radius:12px;padding:11px 16px;font-size:15px;font-weight:600;cursor:pointer;flex:none}' +
    '.btn.alt{background:var(--soft);color:var(--acc)}.btn:disabled{opacity:.45}' +
    '.go{width:100%;margin-top:14px;padding:15px;font-size:16px;border-radius:14px}' +
    '.drop{border:1.5px dashed var(--line);border-radius:14px;padding:16px;text-align:center;cursor:pointer;color:var(--mute);background:var(--bg);transition:.15s}' +
    '.drop b{color:var(--acc);display:block;font-size:15px;margin-bottom:2px}.drop.hot{border-color:var(--acc);background:var(--soft)}' +
    '.or{display:flex;align-items:center;gap:10px;color:var(--mute);font-size:12px;margin:12px 0 2px}.or:before,.or:after{content:"";flex:1;height:1px;background:var(--line)}' +
    '.chips{display:flex;flex-wrap:wrap;gap:6px;margin-top:10px}.chip{background:var(--soft);color:var(--ink);border-radius:999px;padding:5px 10px;font-size:13px;cursor:pointer}.chip i{color:var(--mute);font-style:normal;margin-left:4px}' +
    '.box{border:1px solid var(--line);border-radius:11px;max-height:220px;overflow:auto;padding:4px;background:var(--bg)}' +
    '.it{padding:8px 9px;border-radius:8px;cursor:pointer;display:flex;gap:8px;align-items:center}.it:hover{background:var(--soft)}.it.sel{background:var(--soft);font-weight:600}' +
    '.chk{display:flex;gap:9px;align-items:center;padding:6px 6px;font-weight:500;color:var(--ink);font-size:15px;margin:0}.chk input{width:18px;height:18px;accent-color:var(--acc)}' +
    'details{margin-top:12px}summary{cursor:pointer;color:var(--mute);font-size:14px;font-weight:600;padding:4px 0}' +
    '.tree{border:1px solid var(--line);border-radius:12px;background:var(--bg);padding:4px;max-height:52vh;overflow:auto}' +
    '.tr{display:flex;align-items:center;gap:6px;padding:3px 6px;border-radius:9px}.tr:hover{background:var(--soft)}.tr+.tr{border-top:1px solid var(--line)}' +
    '.ic{width:20px;text-align:center;color:var(--mute);flex:none}' +
    '.nm{flex:1;min-width:0;border:1px solid transparent!important;background:transparent!important;padding:8px 6px!important;border-radius:8px!important;box-shadow:none!important}.nm:focus{border-color:var(--acc)!important;background:var(--card)!important}' +
    '.tb{flex:none;width:32px;height:32px;border:0;border-radius:8px;background:transparent;color:var(--mute);font-size:16px;cursor:pointer}.tb:hover{background:var(--line);color:var(--ink)}.tb.add{color:var(--acc)}' +
    '.muted{color:var(--mute);font-size:13px}.hint{color:var(--mute);font-size:13px;margin-top:6px}' +
    '.log{background:var(--bg);border:1px solid var(--line);font-family:ui-monospace,Menlo,monospace;font-size:12.5px;padding:10px 12px;border-radius:12px;white-space:pre-wrap;max-height:200px;overflow:auto;margin-top:12px}' +
    '.ok{color:var(--ok)}.err{color:var(--bad)}.path{font-size:13px;margin:4px 0;color:var(--acc)}' +
    '@media (max-width:520px){.w{width:100%;max-height:100%;height:100%;border-radius:0}.row.s{flex-direction:column;align-items:stretch}nav button{font-size:13px}}' +
    '</style><div class="bg" id="bg"></div><div class="w"><header><b>Austeilen</b><button class="x" id="x" aria-label="Schließen">✕</button></header>' +
    '<nav><button data-t="a" class="on">Austeilen</button><button data-t="o">Ordner</button><button data-t="s">Klasse</button><button data-t="p">Rechte</button></nav><main id="m"></main></div>';
  var $ = function (s) { return root.querySelector(s); };
  function close() { host.remove(); }
  $('#x').onclick = close; $('#bg').onclick = close;
  var drives = [];
  var state = { prefix: localStorage.getItem('jpw-prefix') || '', src: null, item: null, local: [] };

  function log(el, msg, cls) { el.hidden = false; var d = document.createElement('div'); if (cls) d.className = cls; d.textContent = msg; el.appendChild(d); el.scrollTop = el.scrollHeight; }
  function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function opt(v, t, sel) { return '<option value="' + esc(v) + '"' + (sel ? ' selected' : '') + '>' + esc(t) + '</option>'; }
  var SEP = ' – ';
  // Klassen = gemeinsamer Namensanfang der Schüler-Spaces („9b – Name“)
  function classes() {
    var map = {};
    drives.forEach(function (d) { if (d.type !== 'project') return; var i = d.name.indexOf(SEP); if (i < 1) return; var p = d.name.slice(0, i + SEP.length); (map[p] = map[p] || []).push(d); });
    return Object.keys(map).sort(function (a, b) { return a.localeCompare(b, 'de', { numeric: true }); }).map(function (p) { return { prefix: p, name: p.slice(0, -SEP.length), spaces: map[p].sort(function (a, b) { return a.name.localeCompare(b.name, 'de'); }) }; });
  }
  function classSelect(sel) {
    var cs = classes();
    if (!cs.length) { sel.innerHTML = opt('', 'Noch keine Klasse – unter „Klasse“ anlegen'); return cs; }
    if (!cs.some(function (c) { return c.prefix === state.prefix; })) state.prefix = cs[0].prefix;
    sel.innerHTML = cs.map(function (c) { return opt(c.prefix, c.name + ' · ' + c.spaces.length + (c.spaces.length === 1 ? ' Schüler' : ' Schüler'), c.prefix === state.prefix); }).join('');
    return cs;
  }
  function spacesOf(prefix) { var c = classes().find(function (x) { return x.prefix === prefix; }); return c ? c.spaces : []; }
  function setPrefix(p) { state.prefix = p; try { localStorage.setItem('jpw-prefix', p); } catch (e) {} }

  var VIEWS = {};
  root.querySelectorAll('nav button').forEach(function (b) {
    b.onclick = function () { root.querySelectorAll('nav button').forEach(function (x) { x.classList.toggle('on', x === b); }); VIEWS[b.dataset.t](); };
  });
  async function loadDrives(m) {
    m.innerHTML = '<div class="card muted">Lade …</div>';
    try { drives = await listDrives(); return true; } catch (e) { m.innerHTML = '<div class="card err">' + esc(e.message) + '</div>'; return false; }
  }

  /* ---- Austeilen ---- */
  VIEWS.a = async function viewDistribute() {
    var m = $('#m'); if (!await loadDrives(m)) return;
    m.innerHTML =
      '<div class="card"><div class="st"><span class="num">1</span>Was möchtest du austeilen?</div>' +
        '<div class="drop" id="drop"><b>Dateien hierher ziehen</b>oder tippen, um vom Gerät zu wählen</div><input type="file" id="fi" multiple hidden>' +
        '<div class="chips" id="loc"></div>' +
        '<div class="or">oder aus ByCS-Drive</div>' +
        '<div class="row"><select id="srcd"></select></div><div class="row" style="margin-top:8px"><select id="srcf"></select></div>' +
        '<div class="hint" id="wordhint" hidden>Word-Dateien gehen unverändert raus. Für Stift-Arbeitsblätter vorher in Word als PDF exportieren.</div></div>' +
      '<div class="card"><div class="st"><span class="num">2</span>An wen?</div>' +
        '<div class="row s"><select id="cls"></select><select id="who">' + opt('all', 'Alle Schüler') + opt('some', 'Einzelne auswählen …') + '</select></div>' +
        '<div class="box" id="tgts" hidden style="margin-top:8px"></div></div>' +
      '<div class="card"><div class="st"><span class="num">3</span>Wohin?</div>' +
        '<div class="row s"><select id="fach"></select><select id="thema"></select></div>' +
        '<input type="text" id="neu" placeholder="Name des neuen Ordners" style="margin-top:8px" hidden>' +
        '<div class="hint" id="ziel"></div>' +
        '<details><summary>Optionen</summary>' +
          '<label class="chk"><input type="checkbox" id="cv" checked> Bilder als PDF austeilen (zum Beschreiben mit dem Stift)</label>' +
          '<label class="chk"><input type="checkbox" id="ow"> Vorhandene Dateien überschreiben</label>' +
        '</details>' +
        '<button class="btn go" id="go">Austeilen</button><div class="log" id="lg" hidden></div></div>';

    // 1 · Quelle
    var srcd = $('#srcd');
    srcd.innerHTML = drives.map(function (d, i) { return opt(i, (d.type === 'personal' ? '🏠 ' : '🗂 ') + d.name); }).join('');
    if (state.src) { var k = drives.findIndex(function (d) { return d.id === state.src.id; }); if (k >= 0) srcd.value = k; }
    srcd.onchange = function () { state.src = drives[+srcd.value]; state.item = null; loadSrc(); };
    state.src = drives[+srcd.value];
    $('#srcf').onchange = function () {
      var v = $('#srcf').value; state.item = v ? JSON.parse(v) : null;
      if (state.item && state.local.length) { state.local = []; renderLocal(); }
      updateGo();
    };
    loadSrc();
    var dz = $('#drop'), fi = $('#fi');
    ['dragenter', 'dragover', 'drop'].forEach(function (t) { $('.w').addEventListener(t, function (e) { e.preventDefault(); e.stopPropagation(); }); });
    dz.addEventListener('dragover', function () { dz.classList.add('hot'); });
    dz.addEventListener('dragleave', function () { dz.classList.remove('hot'); });
    dz.addEventListener('drop', async function (e) { dz.classList.remove('hot'); addLocal(await readDrop(e.dataTransfer)); });
    dz.onclick = function () { fi.click(); };
    fi.onchange = function () { addLocal(Array.prototype.map.call(fi.files, function (f) { return { path: f.name, file: f }; })); fi.value = ''; };
    renderLocal();

    // 2 · Klasse
    classSelect($('#cls'));
    $('#cls').onchange = function () { setPrefix($('#cls').value); renderTargets(); loadFach(); };
    $('#who').onchange = function () { $('#tgts').hidden = $('#who').value !== 'some'; updateGo(); };
    renderTargets();

    // 3 · Ziel
    $('#fach').onchange = loadThema;
    $('#thema').onchange = function () { $('#neu').hidden = $('#thema').value !== '__new'; if ($('#thema').value !== '__new') state.thema = $('#thema').value; showZiel(); };
    $('#neu').oninput = showZiel;
    loadFach();
    $('#cv').onchange = renderLocal;
    $('#go').onclick = distribute;
  };
  async function loadSrc() {
    var sel = $('#srcf'); sel.innerHTML = opt('', 'lade …'); sel.disabled = true;
    var items = [];
    async function walk(path, depth) {
      var xs = await list(state.src, path);
      for (var i = 0; i < xs.length; i++) {
        var p = (path ? path + '/' : '') + xs[i].name;
        items.push({ name: xs[i].name, dir: xs[i].dir, path: p, depth: depth });
        if (xs[i].dir && depth < 2) await walk(p, depth + 1);
      }
    }
    try { await walk('', 0); } catch (e) { sel.innerHTML = opt('', 'Fehler: ' + e.message); return; }
    if (!sel.isConnected) return;
    sel.disabled = false;
    sel.innerHTML = opt('', items.length ? 'Datei oder Ordner wählen …' : 'leer') + items.map(function (it) {
      var label = '    '.repeat(it.depth) + (it.dir ? '📁 ' : '📄 ') + it.name;
      return opt(JSON.stringify({ name: it.name, dir: it.dir, path: it.path }), label, state.item && state.item.path === it.path);
    }).join('');
    updateGo();
  }
  function targetsAll() { return spacesOf(state.prefix); }
  function renderTargets() {
    var box = $('#tgts'); box.innerHTML = '';
    targetsAll().forEach(function (d) {
      var l = document.createElement('label'); l.className = 'chk';
      l.innerHTML = '<input type="checkbox" checked data-id="' + esc(d.id) + '"> ' + esc(d.name.slice(state.prefix.length));
      box.appendChild(l);
    });
    box.onchange = updateGo;
    updateGo();
  }
  function selectedIds() {
    if ($('#who').value === 'all') return targetsAll().map(function (d) { return d.id; });
    return Array.prototype.map.call(root.querySelectorAll('#tgts input:checked'), function (c) { return c.dataset.id; });
  }
  function updateGo() {
    if (!$('#go')) return;
    var n = selectedIds().length, what = state.local.length || (state.item ? 1 : 0), b = $('#go');
    b.textContent = n ? 'An ' + n + ' Schüler austeilen' : 'Austeilen';
    b.disabled = !n || !what;
    $('#wordhint').hidden = !(state.local.some(function (x) { return WORD_RE.test(x.path); }) || (state.item && (state.item.dir || WORD_RE.test(state.item.name))));
  }
  async function loadFach() {
    var f = $('#fach'), ids0 = selectedIds(), first = drives.find(function (d) { return d.id === ids0[0]; }) || targetsAll()[0];
    f.innerHTML = opt('', 'lade Fächer …');
    var dirs = [];
    if (first) { try { dirs = await listDirs(first, '', 8); } catch (e) {} }
    if (!f.isConnected) return;
    // Ordner beim Schüler + eigene Struktur (alle Ebenen), in Baum-Reihenfolge
    var all = [];
    function addP(p) { var parts = p.split('/'); for (var i = 1; i <= parts.length; i++) { var q = parts.slice(0, i).join('/'); if (all.indexOf(q) < 0) all.push(q); } }
    parseStruct(getStruct()).forEach(addP); dirs.forEach(addP);
    var ordered = [];
    (function walk(ns, pre) { ns.forEach(function (n) { var p = pre + n.name; ordered.push(p); walk(n.kids, p + '/'); }); })(toTree(all), '');
    state.dirs = ordered;
    var tops = ordered.filter(function (d) { return d.indexOf('/') < 0; });
    f.innerHTML = opt('', 'Ohne Fach (oberste Ebene)') + tops.map(function (t) { return opt(t, t); }).join('');
    if (state.fach && tops.indexOf(state.fach) >= 0) f.value = state.fach;
    loadThema();
  }
  function loadThema() {
    if (!$('#fach')) return;
    var f = $('#fach').value, t = $('#thema'); state.fach = f;
    if (!f) { t.innerHTML = opt('', '—'); t.disabled = true; $('#neu').hidden = true; showZiel(); return; }
    t.disabled = false;
    var subs = (state.dirs || []).filter(function (d) { return d.indexOf(f + '/') === 0; }).map(function (d) { return d.slice(f.length + 1); });
    t.innerHTML = opt('', 'direkt in ' + f) + subs.map(function (s) {
      var depth = s.split('/').length - 1;
      return opt(s, '\u00a0\u00a0\u00a0\u00a0'.repeat(depth) + (depth ? '↳ ' : '') + s.split('/').pop());
    }).join('') + opt('__new', '＋ Neuer Ordner in ' + f + ' …');
    t.title = 'Alle Unterordner von ' + f;
    if (state.thema && [].some.call(t.options, function (o) { return o.value === state.thema; })) t.value = state.thema;
    showZiel();
    $('#neu').hidden = true;
  }
  function showZiel() {
    var z = $('#ziel'); if (!z) return;
    var p = getSub(); z.textContent = p ? 'Ziel: ' + p.split('/').join(' › ') : 'Ziel: oberste Ebene im Schüler-Space';
  }
  function getSub() {
    var f = $('#fach').value, t = $('#thema').value;
    if (!f) return '';
    if (t === '__new') { var n = $('#neu').value.trim().replace(/\//g, '-'); return n ? f + '/' + n : f; }
    return t ? f + '/' + t : f;
  }
  async function readDrop(dt) {
    var out = [], items = dt.items ? Array.prototype.slice.call(dt.items) : [];
    var entries = items.map(function (it) { return it.webkitGetAsEntry ? it.webkitGetAsEntry() : null; }).filter(Boolean);
    if (!entries.length) return Array.prototype.map.call(dt.files || [], function (f) { return { path: f.name, file: f }; });
    async function walk(en, pre) {
      if (en.isFile) { var f = await new Promise(function (res, rej) { en.file(res, rej); }); if (f.name.charAt(0) !== '.') out.push({ path: pre + f.name, file: f }); return; }
      var rd = en.createReader(), batch;
      do { batch = await new Promise(function (res, rej) { rd.readEntries(res, rej); }); for (var i = 0; i < batch.length; i++) await walk(batch[i], pre + en.name + '/'); } while (batch.length);
    }
    for (var i = 0; i < entries.length; i++) await walk(entries[i], '');
    return out;
  }
  function addLocal(arr) {
    if (!arr.length) return;
    arr.forEach(function (x) { state.local = state.local.filter(function (y) { return y.path !== x.path; }); state.local.push(x); });
    state.item = null; if ($('#srcf')) $('#srcf').value = '';
    renderLocal();
  }
  function renderLocal() {
    var box = $('#loc'); if (!box) return;
    box.innerHTML = '';
    var conv = $('#cv').checked;
    state.local.forEach(function (x, i) {
      var c = document.createElement('span'); c.className = 'chip';
      c.innerHTML = esc(x.path) + (conv && IMG_RE.test(x.path) ? ' → PDF' : '') + '<i>✕</i>';
      c.title = 'Entfernen'; c.onclick = function () { state.local.splice(i, 1); renderLocal(); };
      box.appendChild(c);
    });
    updateGo();
  }
  async function distribute() {
    var lg = $('#lg'); lg.innerHTML = '';
    var ids = selectedIds(); if (!ids.length) return;
    var sub = getSub(), over = $('#ow').checked, wohin = sub ? ' in „' + sub.replace('/', ' › ') + '“' : '';
    var what = state.local.length ? state.local.length + ' Datei(en)' : '„' + state.item.name + '“';
    if (!confirm(what + ' an ' + ids.length + ' Schüler' + wohin + ' austeilen?')) return;
    $('#go').disabled = true;
    try {
      if (state.local.length) await distributeLocal(lg, ids, sub, over);
      else await distributeDrive(lg, ids, sub, over);
    } finally { $('#go').disabled = false; updateGo(); if ($('#thema').value === '__new') { state.fach = $('#fach').value; await loadFach(); var nv = $('#neu').value.trim().replace(/\//g, '-'); if (nv && [].some.call($('#thema').options, function (o) { return o.value === nv; })) $('#thema').value = nv; } }
  }
  async function distributeDrive(lg, ids, sub, over) {
    var ok = 0, skip = 0, bad = 0, conv = $('#cv').checked, cache = {}, notes = {};
    var useConv = conv && (state.item.dir || IMG_RE.test(state.item.name));
    var tName = (useConv && !state.item.dir) ? pdfName(state.item.name) : state.item.name;
    if (useConv && !state.item.dir) log(lg, 'Wandle „' + state.item.name + '“ in PDF um …');
    for (var i = 0; i < ids.length; i++) {
      var dst = drives.find(function (d) { return d.id === ids[i]; }), who = dst.name.slice(state.prefix.length) || dst.name;
      try {
        if (sub) await mkdirs(dst, sub);
        var dPath = (sub ? sub + '/' : '') + tName;
        if (!over && (!state.item.dir || !useConv) && await exists(dst, dPath)) { skip++; log(lg, '• ' + who + ': schon vorhanden'); continue; }
        var res;
        if (useConv) {
          notes.__n = 0;
          await copyConvert(state.src, state.item.path, dst, dPath, state.item.dir, over, cache, notes);
          if (state.item.dir && !notes.__n) { skip++; log(lg, '• ' + who + ': alles schon vorhanden'); continue; }
          res = state.item.dir ? notes.__n + ' Datei(en), Bilder als PDF' : 'als PDF';
        } else res = await copy(state.src, state.item.path, dst, dPath, state.item.dir, over);
        if (res === 'existiert') { skip++; log(lg, '• ' + who + ': schon vorhanden'); } else { ok++; log(lg, '✓ ' + who + ': ' + res, 'ok'); }
      } catch (e) { bad++; log(lg, '✗ ' + who + ': ' + e.message, 'err'); }
    }
    if (Object.keys(notes).some(function (k) { return k !== '__n'; }) || (!useConv && WORD_RE.test(state.item.name))) log(lg, 'Hinweis: Word-Dateien wurden unverändert ausgeteilt.');
    log(lg, 'Fertig: ' + ok + ' ausgeteilt · ' + skip + ' übersprungen · ' + bad + ' Fehler', bad ? 'err' : 'ok');
  }
  async function distributeLocal(lg, ids, sub, over) {
    var conv = $('#cv').checked, cache = {}, ok = 0, skip = 0, bad = 0;
    for (var i = 0; i < ids.length; i++) {
      var dst = drives.find(function (d) { return d.id === ids[i]; }), who = dst.name.slice(state.prefix.length) || dst.name, n = 0, sk = 0;
      try {
        for (var j = 0; j < state.local.length; j++) {
          var x = state.local[j], img = conv && IMG_RE.test(x.path);
          var rel = img ? x.path.replace(/[^/]+$/, pdfName(x.path.split('/').pop())) : x.path;
          var dPath = (sub ? sub + '/' : '') + rel, dir = dPath.split('/').slice(0, -1).join('/');
          if (dir) await mkdirs(dst, dir);
          if (!over && await exists(dst, dPath)) { sk++; continue; }
          var body = x.file;
          if (img) { if (!cache[x.path]) cache[x.path] = imageToPdf(x.file); body = await cache[x.path]; }
          await req(url(dst, dPath), { method: 'PUT', body: body, headers: img ? { 'Content-Type': 'application/pdf' } : {} });
          n++;
        }
        if (n) { ok++; log(lg, '✓ ' + who + ': ' + n + ' Datei(en)' + (sk ? ' · ' + sk + ' schon da' : ''), 'ok'); }
        else { skip++; log(lg, '• ' + who + ': alles schon vorhanden'); }
      } catch (e) { bad++; log(lg, '✗ ' + who + ': ' + e.message, 'err'); }
    }
    if (state.local.some(function (x) { return WORD_RE.test(x.path); })) log(lg, 'Hinweis: Word-Dateien wurden unverändert ausgeteilt.');
    log(lg, 'Fertig: ' + ok + ' ausgeteilt · ' + skip + ' übersprungen · ' + bad + ' Fehler', bad ? 'err' : 'ok');
  }

  /* ---- Ordner: Baum-Editor ---- */
  function toTree(paths) {
    var rootN = { kids: [] };
    paths.forEach(function (p) {
      var cur = rootN;
      p.split('/').forEach(function (n) {
        var k = cur.kids.find(function (x) { return x.name === n; });
        if (!k) { k = { name: n, kids: [] }; cur.kids.push(k); }
        cur = k;
      });
    });
    return rootN.kids;
  }
  function toPaths(tree) {
    var out = [];
    (function walk(ns, pre) {
      ns.forEach(function (n) {
        var nm = (n.name || '').trim().replace(/\//g, '-'); if (!nm) return;
        var p = pre + nm;
        if (!n.kids.some(function (k) { return (k.name || '').trim(); })) out.push(p); else walk(n.kids, p + '/');
      });
    })(tree, '');
    return out;
  }
  function countNodes(tree) { var n = 0; (function w(ns) { ns.forEach(function (x) { if ((x.name || '').trim()) { n++; w(x.kids); } }); })(tree); return n; }

  VIEWS.o = async function viewFolders() {
    var m = $('#m'); if (!await loadDrives(m)) return;
    m.innerHTML =
      '<div class="card"><div class="st"><span class="num">1</span>Für welche Klasse?</div><select id="cls4"></select></div>' +
      '<div class="card"><div class="st" style="margin-bottom:6px"><span class="num">2</span><span style="flex:1">Ordnerstruktur</span>' +
        '<select id="tpl" style="width:auto;padding:7px 30px 7px 10px;font-size:14px">' + opt('', 'Vorlage …') + opt('bsp', '12 Fächer (Beispiel)') + opt('stu', 'Vom ersten Schüler übernehmen') + opt('clr', 'Alles leeren') + '</select></div>' +
        '<div class="hint" style="margin:0 0 10px">Namen antippen zum Umbenennen · ＋ legt einen Unterordner an · ✕ entfernt ihn aus der Struktur</div>' +
        '<div class="tree" id="tree"></div>' +
        '<button class="btn alt" id="addTop" style="width:100%;margin-top:8px">＋ Fach hinzufügen</button>' +
        '<button class="btn go" id="mk4">Bei Schülern aktualisieren</button>' +
        '<div class="hint" style="text-align:center">Ergänzt nur fehlende Ordner. Bei den Schülern wird nichts gelöscht oder umbenannt.</div>' +
        '<div class="log" id="lg4" hidden></div></div>';
    classSelect($('#cls4'));
    var tree = toTree(parseStruct(getStruct()));
    function save() { try { localStorage.setItem('jpw-struct', toPaths(tree).join('\n')); } catch (e) {} }
    function updBtn() {
      var n = spacesOf(state.prefix).length, k = countNodes(tree), b = $('#mk4');
      b.textContent = n ? 'Bei ' + n + ' Schülern aktualisieren' : 'Bei Schülern aktualisieren';
      b.disabled = !n || !k;
    }
    function render(focusNode) {
      var box = $('#tree'); box.innerHTML = '';
      if (!tree.length) box.innerHTML = '<div class="muted" style="padding:14px;text-align:center">Noch keine Ordner. Tippe auf „＋ Fach hinzufügen“ oder wähle oben eine Vorlage.</div>';
      var focusEl = null;
      (function walk(ns, depth, parent) {
        ns.forEach(function (n, idx) {
          var row = document.createElement('div'); row.className = 'tr'; row.style.paddingLeft = (8 + depth * 22) + 'px';
          row.innerHTML = '<span class="ic">' + (depth ? '↳' : '📁') + '</span><input class="nm" type="text" spellcheck="false">' +
            (depth < 2 ? '<button class="tb add" title="Unterordner anlegen">＋</button>' : '') + '<button class="tb del" title="Entfernen">✕</button>';
          var inp = row.querySelector('.nm'); inp.value = n.name; inp.placeholder = depth ? 'Unterordner' : 'Fach';
          if (!depth) inp.style.fontWeight = '600';
          inp.oninput = function () { n.name = inp.value.replace(/\//g, '-'); save(); updBtn(); };
          inp.onkeydown = function (e) {
            if (e.key === 'Enter') { e.preventDefault(); var nn = { name: '', kids: [] }; ns.splice(idx + 1, 0, nn); save(); render(nn); }
            if (e.key === 'Backspace' && !inp.value) { e.preventDefault(); ns.splice(idx, 1); save(); render(); updBtn(); }
          };
          inp.onblur = function () { if (!n.name.trim() && !n.kids.length) { var i = ns.indexOf(n); if (i >= 0) { ns.splice(i, 1); save(); setTimeout(function () { render(); updBtn(); }, 0); } } };
          var add = row.querySelector('.add');
          if (add) add.onclick = function () { var nn = { name: '', kids: [] }; n.kids.push(nn); render(nn); updBtn(); };
          row.querySelector('.del').onclick = function () {
            var c = countNodes(n.kids);
            if (c && !confirm('„' + (n.name || 'Ordner') + '“ mit ' + c + ' Unterordner(n) aus der Struktur entfernen?')) return;
            ns.splice(ns.indexOf(n), 1); save(); render(); updBtn();
          };
          box.appendChild(row);
          if (n === focusNode) focusEl = inp;
          walk(n.kids, depth + 1, n);
        });
      })(tree, 0, null);
      if (focusEl) focusEl.focus();
    }
    render(); updBtn();
    $('#cls4').onchange = function () { setPrefix($('#cls4').value); updBtn(); };
    $('#addTop').onclick = function () { var nn = { name: '', kids: [] }; tree.push(nn); render(nn); updBtn(); };
    $('#tpl').onchange = async function () {
      var v = $('#tpl').value; $('#tpl').value = '';
      if (v === 'bsp') { if (tree.length && !confirm('Aktuelle Struktur durch das Beispiel (12 Fächer) ersetzen?')) return; tree = toTree(parseStruct(BEISPIEL)); }
      if (v === 'clr') { if (!confirm('Struktur leeren? (Bei den Schülern wird nichts gelöscht.)')) return; tree = []; }
      if (v === 'stu') {
        var sp = spacesOf(state.prefix)[0]; if (!sp) return;
        $('#tree').innerHTML = '<div class="muted" style="padding:14px">Lade Ordner von ' + esc(sp.name.slice(state.prefix.length)) + ' …</div>';
        try { var dirs = await listDirs(sp, '', 3); tree = toTree(dirs.filter(function (d) { return !dirs.some(function (e) { return e.indexOf(d + '/') === 0; }); })); }
        catch (e) { alert('Konnte Ordner nicht laden: ' + e.message); }
      }
      save(); render(); updBtn();
    };
    $('#mk4').onclick = async function () {
      var lg = $('#lg4'); lg.innerHTML = '';
      var paths = toPaths(tree), sp = spacesOf(state.prefix);
      if (!confirm(countNodes(tree) + ' Ordner bei ' + sp.length + ' Schülern ergänzen?')) return;
      save();
      $('#mk4').disabled = true;
      var ok = 0, bad = 0, tot = 0;
      for (var i = 0; i < sp.length; i++) {
        var who = sp[i].name.slice(state.prefix.length);
        try { var n = await makeStruct(sp[i], paths); ok++; tot += n; log(lg, '✓ ' + who + ': ' + (n ? n + ' neu' : 'aktuell'), 'ok'); }
        catch (e) { bad++; log(lg, '✗ ' + who + ': ' + e.message, 'err'); }
      }
      log(lg, 'Fertig: ' + ok + ' Schüler aktuell · ' + tot + ' Ordner ergänzt · ' + bad + ' Fehler', bad ? 'err' : 'ok');
      updBtn();
    };
  };

  /* ---- Gemeinsamer Baustein: Personen/Klassen suchen und auswählen ---- */
  function picker(container, opts) {
    // opts.groupMode: 'expand' (Klasse = einzelne Schüler) oder 'choose' (wählbar: als Gruppe oder einzeln)
    container.innerHTML =
      '<div class="row"><input type="text" class="q" placeholder="Name, Kennung oder Klasse (z. B. 9b)"><button class="btn alt su">Personen</button><button class="btn alt sg">Klasse</button></div>' +
      '<div class="box res" style="margin-top:8px"><div class="muted" style="padding:8px">Noch keine Suche.</div></div>' +
      '<label>Ausgewählt (<span class="n">0</span>)</label><div class="box pk"></div>';
    var q = container.querySelector('.q'), res = container.querySelector('.res'), pk = container.querySelector('.pk');
    var picked = {};
    function render() {
      pk.innerHTML = ''; var ks = Object.keys(picked); container.querySelector('.n').textContent = ks.length;
      if (!ks.length) pk.innerHTML = '<div class="muted" style="padding:8px">Noch niemand ausgewählt.</div>';
      ks.forEach(function (id) {
        var d = document.createElement('div'); d.className = 'it';
        d.innerHTML = (picked[id].group ? '👥 ' : '👤 ') + '<span style="flex:1">' + esc((opts.label ? opts.label(picked[id]) : picked[id].name)) + '</span><span class="muted">entfernen ✕</span>';
        d.onclick = function () { delete picked[id]; render(); }; pk.appendChild(d);
      });
    }
    function show(arr, isGroup) {
      res.innerHTML = '';
      if (!arr.length) { res.innerHTML = '<div class="muted" style="padding:8px">Nichts gefunden.</div>'; return; }
      arr.forEach(function (x) {
        var d = document.createElement('div'); d.className = 'it';
        var acts = isGroup ? (opts.groupMode === 'choose' ? '<button class="btn alt g1" style="padding:4px 8px">als Gruppe</button><button class="btn alt g2" style="padding:4px 8px">einzeln</button>' : '<button class="btn alt g2" style="padding:4px 8px">alle einzeln</button>') : '<span class="muted">hinzufügen</span>';
        d.innerHTML = (isGroup ? '👥 ' : '👤 ') + '<span style="flex:1">' + esc(x.displayName) + ' <span class="muted">' + esc(x.onPremisesSamAccountName || '') + '</span></span>' + acts;
        var st = document.createElement('span'); st.className = 'muted'; d.appendChild(st);
        d.onclick = async function (e) {
          if (!isGroup) { picked[x.id] = { name: x.displayName }; render(); return; }
          if (e.target.classList.contains('g1')) { picked[x.id] = { name: x.displayName, group: true }; render(); return; }
          if (!e.target.classList.contains('g2')) return;
          st.textContent = ' lade …';
          try {
            var mem = await groupMembers(x.id);
            mem.forEach(function (u) { picked[u.id] = { name: u.displayName }; });
            st.textContent = ' ' + mem.length + ' hinzugefügt – Lehrkräfte bitte unten entfernen';
          } catch (err) { st.textContent = ' Fehler: ' + err.message; }
          render();
        };
        res.appendChild(d);
      });
    }
    async function run(fn, isGroup) {
      if (!q.value.trim()) return;
      res.innerHTML = '<div class="muted" style="padding:8px">Suche …</div>';
      try { show(await fn(q.value.trim()), isGroup); } catch (e) { res.innerHTML = '<div class="log err">' + esc(e.message) + '</div>'; }
    }
    container.querySelector('.su').onclick = function () { run(searchUsers, false); };
    container.querySelector('.sg').onclick = function () { run(searchGroups, true); };
    q.onkeydown = function (e) { if (e.key === 'Enter') run(searchUsers, false); };
    render();
    return { picked: picked, render: render, clear: function () { Object.keys(picked).forEach(function (k) { delete picked[k]; }); render(); } };
  }
  function roleSelect(sel, roles, selected) {
    sel.innerHTML = roles.map(function (r) { return '<option value="' + esc(r.id) + '"' + (r.id === selected ? ' selected' : '') + '>' + esc(r.label) + '</option>'; }).join('');
  }
  async function anyProjectRoles() {
    var ds = await listDrives(); var p = ds.find(function (d) { return d.type === 'project'; });
    if (!p) return [{ id: '3284f2d5-0070-4ad8-ac40-c247f7c1fb27', label: 'Kann bearbeiten' }, { id: 'a8d5fe5e-96e3-418d-825b-534dbdf22b99', label: 'Kann anzeigen' }];
    return getRoles(p.id);
  }

  async function makeStruct(drive, paths) {
    var made = 0, seen = {};
    for (var i = 0; i < paths.length; i++) {
      var parts = paths[i].split('/'), cur = '';
      for (var j = 0; j < parts.length; j++) {
        cur += (cur ? '/' : '') + parts[j];
        if (seen[cur]) continue; seen[cur] = 1;
        var r = await req(url(drive, cur), { method: 'MKCOL', ok: [405] });
        if (r.status !== 405) made++;
      }
    }
    return made;
  }

  /* ---- Ansicht 2: Schüler-Spaces anlegen ---- */
  async function viewSpaces() {
    var m = $('#m');
    m.innerHTML = '<div class="pane"><div class="st"><span class="num">＋</span>Klasse einrichten</div>' +
      '<div class="muted">Legt für jeden ausgewählten Schüler einen eigenen Space an und gibt ihm die gewählte Berechtigung. Du bist automatisch Verwalter. Vorhandene Spaces werden nicht doppelt angelegt, nur die Berechtigung wird ergänzt.</div>' +
      '<label>Klasse – wird der Anfang jedes Space-Namens, z. B. „9b – Anna Muster“</label><input type="text" id="pre2" placeholder="z. B. 9b">' +
      '<label>Berechtigung der Schüler im eigenen Space</label><select id="rl2"><option>lade …</option></select>' +
      '<label>Schüler suchen</label><div id="pk2"></div>' +
      '<label class="chk" style="font-weight:600"><input type="checkbox" id="ms" checked> Ordner (Fächer) gleich mit anlegen</label>' +
      '<label>Weitere Lehrkraft in alle neuen Spaces aufnehmen (optional)</label><div id="pk2b"></div><select id="rl2b" style="margin-top:6px"></select>' +
      '<button class="btn go" id="mk">Spaces anlegen</button><div class="log" id="lg2" hidden></div></div>';
    var klass = function () { return $('#pre2').value.trim().replace(/\s*[–-]\s*$/, ''); };
    $('#pre2').value = state.prefix ? state.prefix.slice(0, -SEP.length) : '';
    var P = picker($('#pk2'), { groupMode: 'expand', label: function (x) { return (klass() ? klass() + SEP : '') + x.name; } });
    var P2 = picker($('#pk2b'), { groupMode: 'none' });
    $('#pre2').oninput = P.render;
    try {
      var roles = await anyProjectRoles();
      roleSelect($('#rl2'), roles, defaultRole(roles, true));
      roleSelect($('#rl2b'), roles, roles.some(function (r) { return r.id === '312c0871-5ef7-4b3a-85b6-0e4074c64049'; }) ? '312c0871-5ef7-4b3a-85b6-0e4074c64049' : defaultRole(roles, true));
    } catch (e) { $('#rl2').innerHTML = '<option>Fehler: ' + esc(e.message) + '</option>'; }
    $('#mk').onclick = async function () {
      var ks = Object.keys(P.picked), extra = Object.keys(P2.picked), lg = $('#lg2'); lg.hidden = false; lg.innerHTML = '';
      if (!ks.length) { log(lg, 'Niemand ausgewählt.', 'err'); return; }
      if (!klass()) { log(lg, 'Bitte oben die Klasse eintragen, z. B. 9b.', 'err'); return; }
      setPrefix(klass() + SEP);
      var withStruct = $('#ms').checked;
      var role = $('#rl2').value, roleT = $('#rl2b').value, roleName = $('#rl2').selectedOptions[0].textContent;
      if (!confirm(ks.length + ' Schüler-Space(s) anlegen, Schüler-Berechtigung: „' + roleName + '“?')) return;
      $('#mk').disabled = true;
      var all = await listDrives(), ok = 0, bad = 0;
      for (var i = 0; i < ks.length; i++) {
        var name = state.prefix + P.picked[ks[i]].name;
        try {
          var d = all.find(function (x) { return x.type === 'project' && x.name === name; });
          if (!d) { d = await createSpace(name); log(lg, '✓ Space „' + name + '“ angelegt', 'ok'); } else log(lg, '• Space „' + name + '“ gab es schon');
          await invite(d.id, ks[i], role, false);
          log(lg, '  ✓ ' + P.picked[ks[i]].name + ': ' + roleName, 'ok');
          if (withStruct) {
            if (!d.dav) d = (await listDrives()).find(function (x) { return x.id === d.id; }) || d;
            if (d.dav) { var nn = await makeStruct(d, parseStruct(getStruct())); log(lg, '  ✓ ' + nn + ' Ordner angelegt', 'ok'); }
            else log(lg, '  • Ordner bitte im Reiter 2 anlegen (Space noch nicht bereit)');
          }
          for (var j = 0; j < extra.length; j++) { await invite(d.id, extra[j], roleT, false); log(lg, '  ✓ ' + P2.picked[extra[j]].name + ' aufgenommen', 'ok'); }
          ok++;
        } catch (e) { bad++; log(lg, '✗ ' + name + ': ' + e.message, 'err'); }
      }
      log(lg, '\nFertig: ' + ok + ' bereit, ' + bad + ' Fehler. Lade ByCS-Drive neu, damit die Spaces in der Liste erscheinen.', bad ? 'err' : 'ok');
      $('#mk').disabled = false;
    };
  }

  /* ---- Ansicht 3: Berechtigungen eines Spaces verwalten ---- */
  async function viewPerms() {
    var m = $('#m');
    m.innerHTML = '<div class="card muted">Lade …</div>';
    try { drives = await listDrives(); } catch (e) { m.innerHTML = '<div class="log err">' + esc(e.message) + '</div>'; return; }
    var projects = drives.filter(function (d) { return d.type === 'project'; });
    m.innerHTML = '<div class="pane"><div class="st"><span class="num">🔑</span>Rechte verwalten</div>' +
      '<div class="muted">Für jeden Space: wer ist drin, mit welcher Berechtigung. Hier nimmst du Schüler oder ganze Klassen auf (z. B. in einen Vorlagen-Space mit „Kann anzeigen“), änderst Rechte oder entfernst jemanden.</div>' +
      '<label>Space</label><select id="sp3"></select>' +
      '<label>Mitglieder</label><div class="box" id="mem3"></div>' +
      '<label>Aufnehmen</label><div id="pk3"></div>' +
      '<label>mit Berechtigung</label><select id="rl3"></select>' +
      '<button class="btn go" id="add3">Aufnehmen</button><div class="log" id="lg3" hidden></div></div>';
    var sp = $('#sp3');
    projects.forEach(function (d, i) { var o = document.createElement('option'); o.value = d.id; o.textContent = d.name; sp.appendChild(o); });
    if (!projects.length) { $('#mem3').innerHTML = '<div class="muted" style="padding:8px">Du hast noch keine Spaces.</div>'; return; }
    var P = picker($('#pk3'), { groupMode: 'choose' });
    var roles = [];
    async function load() {
      var box = $('#mem3'); box.innerHTML = '<div class="muted" style="padding:8px">Lade …</div>';
      try {
        roles = await getRoles(sp.value);
        if (!$('#rl3').options.length) roleSelect($('#rl3'), roles, defaultRole(roles, false));
        var ms = await members(sp.value);
        var MGR = '312c0871-5ef7-4b3a-85b6-0e4074c64049';
        var lastMgr = function (mb) { return mb.role === MGR && ms.filter(function (x) { return x.role === MGR; }).length < 2; };
        box.innerHTML = '';
        ms.forEach(function (mb) {
          var d = document.createElement('div'); d.className = 'it';
          d.innerHTML = (mb.group ? '👥 ' : '👤 ') + '<span style="flex:1">' + esc(mb.name) + '</span><select style="width:auto;padding:5px"></select><button class="btn alt" style="padding:5px 9px">✕</button>';
          var s = d.querySelector('select'); roleSelect(s, roles, mb.role);
          if (!roles.some(function (r) { return r.id === mb.role; })) s.insertAdjacentHTML('afterbegin', '<option selected>' + esc(mb.role || '–') + '</option>');
          s.onchange = async function () {
            if (lastMgr(mb) && s.value !== MGR) { alert('Der Space braucht mindestens einen Verwalter. Nimm zuerst eine andere Person als Verwalter auf.'); s.value = MGR; return; }
            try { await setRole(sp.value, mb.permId, s.value); s.style.outline = '2px solid #2e9e4f'; } catch (e) { alert('Ändern fehlgeschlagen: ' + e.message); load(); }
          };
          d.querySelector('button').onclick = async function () {
            if (lastMgr(mb)) { alert('Der letzte Verwalter kann nicht entfernt werden.'); return; }
            if (!confirm('„' + mb.name + '“ aus „' + sp.selectedOptions[0].textContent + '“ entfernen? Die Dateien im Space bleiben erhalten.')) return;
            try { await removeMember(sp.value, mb.permId); load(); } catch (e) { alert('Entfernen fehlgeschlagen: ' + e.message); }
          };
          box.appendChild(d);
        });
        if (!ms.length) box.innerHTML = '<div class="muted" style="padding:8px">Keine Mitglieder gefunden.</div>';
      } catch (e) { box.innerHTML = '<div class="log err">' + esc(e.message) + '</div>'; }
    }
    sp.onchange = load;
    load();
    $('#add3').onclick = async function () {
      var ks = Object.keys(P.picked), lg = $('#lg3'); lg.hidden = false; lg.innerHTML = '';
      if (!ks.length) { log(lg, 'Niemand ausgewählt.', 'err'); return; }
      var role = $('#rl3').value, rn = $('#rl3').selectedOptions[0].textContent;
      $('#add3').disabled = true;
      var ok = 0, bad = 0;
      for (var i = 0; i < ks.length; i++) {
        var x = P.picked[ks[i]];
        try { await invite(sp.value, ks[i], role, !!x.group); ok++; log(lg, '✓ ' + x.name + ': ' + rn, 'ok'); }
        catch (e) { bad++; log(lg, '✗ ' + x.name + ': ' + e.message, 'err'); }
      }
      log(lg, '\nFertig: ' + ok + ' aufgenommen, ' + bad + ' Fehler.', bad ? 'err' : 'ok');
      $('#add3').disabled = false; P.clear(); load();
    };
  }

  VIEWS.s = viewSpaces; VIEWS.p = viewPerms;
  VIEWS.a();
})();
