/* OPD Register — store, storage and shared helpers.
   One global namespace (OPD), classic scripts: works from file://, a WebView and a static host. */
(function (NS) {
  'use strict';

  /* ---------- constants ---------- */
  var K2 = 'dailyEntryRegister.v2';   // kept from v2 so existing data loads untouched
  var K1 = 'dailyEntryRegister.v1';
  var KS = 'opdRegister.settings';
  var DROWS = 5;
  var DLOC = 'Default Location';

  var ST = {
    working:    { l: 'Working day',   s: 'Working',    cls: 'working' },
    holiday:    { l: 'Holiday',       s: 'Holiday',    cls: 'holiday' },
    nonworking: { l: 'Non-working',   s: 'Non-working',cls: 'nonworking' },
    noactivity: { l: 'No activity',   s: 'No activity',cls: 'noactivity' }
  };
  var SO = ['working', 'holiday', 'nonworking', 'noactivity'];
  var ER = { opd: '', caseType: 'New', department: '', name: '', age: '', sex: '',
             address: '', diagnosis: '', treatment: '', phone: '', followUp: '' };
  /* DF decides what makes a row a patient. Phone and follow-up date are deliberately
     NOT in it: a date alone is not a patient, and counting it would inflate every total. */
  var DF = ['opd', 'department', 'name', 'age', 'address', 'diagnosis', 'treatment'];
  var DF_ALL = ['opd', 'caseType', 'department', 'name', 'age', 'sex', 'address', 'diagnosis', 'treatment', 'phone', 'followUp'];

  /* ---------- helpers ---------- */
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };
  var pad = function (n) { return String(n).padStart(2, '0'); };
  var esc = function (s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  };
  var todayKey = function () { var d = new Date(); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); };
  var mKey = function (d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1); };
  var dim = function (mk) { var p = mk.split('-').map(Number); return new Date(p[0], p[1], 0).getDate(); };
  var hasD = function (r) { return DF.some(function (f) { return String((r && r[f]) || '').trim() !== ''; }); };
  var blankRows = function (n) { return Array.from({ length: n }, function () { return Object.assign({}, ER); }); };
  var fmtDay = function (k) {
    var d = new Date(k + 'T00:00:00');
    return d.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
  };
  var fmtMonth = function (mk) {
    var p = mk.split('-').map(Number);
    return new Date(p[0], p[1] - 1, 1).toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
  };
  var fmtMonthShort = function (mk) {
    var p = mk.split('-').map(Number);
    return new Date(p[0], p[1] - 1, 1).toLocaleDateString(undefined, { month: 'short', year: '2-digit' });
  };
  var debounce = function (fn, ms) {
    var t; return function () { var a = arguments, s = this; clearTimeout(t); t = setTimeout(function () { fn.apply(s, a); }, ms); };
  };

  /* age in years from free text: 5, 5y, 6 mo, 3 days, 1.5 */
  function ageYears(v) {
    if (v == null) return null;
    var s = String(v).trim().toLowerCase();
    if (!s) return null;
    var m = s.match(/(\d+(\.\d+)?)/);
    if (!m) return null;
    var n = parseFloat(m[0]);
    if (isNaN(n)) return null;
    if (/mo|month/.test(s)) return n / 12;
    if (/day|d\b/.test(s)) return n / 365;
    return n;
  }
  /* dd/mm/yyyy or yyyy-mm-dd typed into Age -> years. Anything else is returned untouched. */
  function normaliseAge(v) {
    var s = String(v == null ? '' : v).trim();
    if (!s) return '';
    var m = s.match(/^(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{2,4})$/);
    var y, mo, d;
    if (m) { d = +m[1]; mo = +m[2]; y = +m[3]; }
    else {
      var m2 = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
      if (!m2) return s;
      y = +m2[1]; mo = +m2[2]; d = +m2[3];
    }
    if (y < 100) y += (y > 30 ? 1900 : 2000);
    if (mo < 1 || mo > 12 || d < 1 || d > 31) return s;
    var dt = new Date(y, mo - 1, d);
    if (isNaN(dt.getTime()) || dt.getMonth() !== mo - 1) return s;
    /* Calendar years, not days divided by 365.2425. The division read one year low on a birthday:
     * 1997-01-01 to 2027-01-01 is 10957 days, 10957 / 365.2425 = 29.9993, floored to 29 — a patient's
     * age fell by a year on the morning of their birthday. */
    var now = new Date();
    var years = now.getFullYear() - y;
    var mdiff = now.getMonth() - (mo - 1);
    if (mdiff < 0 || (mdiff === 0 && now.getDate() < d)) years -= 1;
    if (years < 0 || years >= 130) return s;
    return String(years);
  }

  /* department bucket: med / surg / gyn / ped / '' */
  function deptK(d) {
    d = String(d || '').trim().toLowerCase();
    if (!d) return '';
    if (/gyn|obs|obst/.test(d)) return 'gyn';
    if (/ped|paed|child/.test(d)) return 'ped';
    if (/med/.test(d)) return 'med';
    if (/surg/.test(d)) return 'surg';
    return '';
  }

  /* ---------- state ---------- */
  var DB = null;
  var S = { theme: 'light', filter: 'all', statMode: 'day', statCols: null, curM: '', curD: '', open: {},
            colOrder: 'default', colOrderByLoc: {}, lockIdle: 10, target: 0, monthTarget: 0, lastImport: null,
            csvMaps: {}, lastBackup: 0, backupSnooze: 0, printCols: 'compact', paper: 'landscape',
            locked: false, lockedNow: false, lockChoice: '' };
  var events = {};
  var saveState = 'saved';

  function on(evt, fn) { (events[evt] = events[evt] || []).push(fn); }
  function emit(evt, payload) { (events[evt] || []).forEach(function (fn) { try { fn(payload); } catch (e) { console.error(e); } }); }

  /* ---------- storage ---------- */
  function defDB() {
    var o = { version: 3, current: DLOC, locations: {} };
    o.locations[DLOC] = { entries: {} };
    return o;
  }
  function validDB(o) {
    if (!o || typeof o !== 'object') return defDB();
    if (o.locations && typeof o.locations === 'object') {
      var L = {};
      Object.keys(o.locations).forEach(function (n) {
        var l = o.locations[n] || {};
        if (!l.entries || typeof l.entries !== 'object') l.entries = {};
        L[n] = l;
      });
      if (!Object.keys(L).length) L[DLOC] = { entries: {} };
      return { version: 3, current: (o.current && L[o.current]) ? o.current : Object.keys(L)[0], locations: L };
    }
    if (o.entries && typeof o.entries === 'object') {
      var one = { version: 3, current: DLOC, locations: {} };
      one.locations[DLOC] = { entries: o.entries };
      return one;
    }
    return defDB();
  }

  var booted = false;

  /* Load is asynchronous now: IndexedDB, the migration from localStorage, and the vault
     all resolve before the first render. Returns 'locked' when a passphrase is needed. */
  /* settings live in localStorage whatever the database engine is — they are tiny, and
     reading them synchronously keeps the first paint honest */
  function loadSettings() {
    try {
      var st = JSON.parse(localStorage.getItem(KS) || '{}');
      if (st && typeof st === 'object') {
        if (st.theme === 'dark' || st.theme === 'light') S.theme = st.theme;
        if (st.filter) S.filter = st.filter;
        if (st.colOrder) S.colOrder = st.colOrder;
        if (st.colOrderByLoc && typeof st.colOrderByLoc === 'object') S.colOrderByLoc = st.colOrderByLoc;
        if (typeof st.lockIdle === 'number') S.lockIdle = st.lockIdle;
        if (st.lastImport) S.lastImport = st.lastImport;
        if (st.csvMaps && typeof st.csvMaps === 'object') S.csvMaps = st.csvMaps;
        if (typeof st.lastBackup === 'number') S.lastBackup = st.lastBackup;
        if (typeof st.backupSnooze === 'number') S.backupSnooze = st.backupSnooze;
        if (st.printCols === 'all' || st.printCols === 'compact' || st.printCols === 'clinical') S.printCols = st.printCols;
        if (st.paper === 'landscape' || st.paper === 'portrait') S.paper = st.paper;
        if (typeof st.target === 'number') S.target = st.target;
        if (typeof st.monthTarget === 'number') S.monthTarget = st.monthTarget;
        if (st.lockChoice === 'on' || st.lockChoice === 'off') S.lockChoice = st.lockChoice;
      }
    } catch (e) {}
  }

  function load() {
    loadSettings();
    return NS.storage.init().then(function () {
      return NS.storage.get('vault');
    }).then(function (vault) {
      if (vault) {
        S.locked = true;
        S.lockedNow = true;
        DB = defDB();
        return 'locked';
      }
      return NS.storage.readDb().then(function (r) {
        DB = validDB(r.db);
        if (r.source === 'ls' || r.source === 'mirror') {
          /* one-time migration into the engine, and keep localStorage as it is */
          NS.storage.put('db', DB);
        }
        booted = true;
        return r.source;
      });
    });
  }

  /* drop the plain database from memory — used when the register is locked */
  function forget() { DB = defDB(); return DB; }

  /* after a successful unlock */
  function adopt(db) {
    DB = validDB(db);
    S.lockedNow = false;
    booted = true;
    return DB;
  }

  function settingsSave() {
    try {
      localStorage.setItem(KS, JSON.stringify({
        theme: S.theme, filter: S.filter, colOrder: S.colOrder, colOrderByLoc: S.colOrderByLoc,
        lockIdle: S.lockIdle, target: S.target, monthTarget: S.monthTarget,
        lockChoice: S.lockChoice, lastImport: S.lastImport, csvMaps: S.csvMaps,
        lastBackup: S.lastBackup, backupSnooze: S.backupSnooze, printCols: S.printCols, paper: S.paper
      }));
    } catch (e) {}
  }

  function prune() {
    var E = ent();
    Object.keys(E).forEach(function (k) {
      var e = E[k];
      var any = (e.rows || []).some(hasD);
      var note = String(e.note || '').trim() !== '';
      if (!any && !note && (e.status || 'working') === 'working') delete E[k];
    });
  }

  var DEMO = false;
  function setDemo(v) { DEMO = !!v; }
  function isDemo() { return DEMO; }

  function saveNow() {
    if (DEMO) { setSaveState('saved'); emit('saved'); return; }
    if (S.locked && S.lockedNow) { setSaveState('err'); return; }  /* no key in memory: nothing may be written */
    setSaveState('busy');
    var p = (S.locked && NS.lock) ? NS.lock.save(DB) : NS.storage.put('db', DB);
    p.then(function () {
      setSaveState('saved');
      emit('saved');
    }).catch(function () {
      setSaveState('err');
      toast('Could not save to this browser. Export a backup now.', 'Export', function () { NS.exportJson(); });
    });
  }
  var sched = debounce(saveNow, 250);

  function setSaveState(s) {
    saveState = s;
    var chip = $('#saveChip'), txt = $('#saveTxt');
    if (!chip || !txt) return;
    chip.classList.toggle('busy', s === 'busy');
    chip.classList.toggle('err', s === 'err');
    txt.textContent = s === 'busy' ? 'Saving…' : s === 'err' ? 'Not saved' : 'Saved';
  }

  function bytes() {
    try { return new Blob([JSON.stringify(DB)]).size; } catch (e) { return 0; }
  }
  function humanSize(b) {
    if (b < 1024) return b + ' B';
    if (b < 1048576) return (b / 1024).toFixed(1) + ' KB';
    return (b / 1048576).toFixed(2) + ' MB';
  }

  /* ---------- entries ---------- */
  function ent() { return DB.locations[DB.current].entries; }
  function locNames() { return Object.keys(DB.locations).sort(function (a, b) { return a.localeCompare(b, undefined, { sensitivity: 'base' }); }); }

  function ensureD(k) {
    var E = ent(), e = E[k];
    if (!e) e = E[k] = { status: 'working', note: '', rows: blankRows(DROWS) };
    if (!Array.isArray(e.rows)) e.rows = blankRows(DROWS);
    while (e.rows.length < DROWS) e.rows.push(Object.assign({}, ER));
    return e;
  }
  function ensureM(mk) {
    for (var d = 1, n = dim(mk); d <= n; d++) ensureD(mk + '-' + pad(d));
  }
  function cnt(k) {
    var e = ent()[k];
    if (!e || !e.rows) return 0;
    var n = 0;
    e.rows.forEach(function (r) { if (hasD(r)) n++; });
    return n;
  }
  function monthCount(mk) {
    var E = ent(), n = 0;
    Object.keys(E).forEach(function (k) { if (k.slice(0, 7) === mk) n += cnt(k); });
    return n;
  }
  function rowsOfDay(k) {
    var e = ent()[k];
    return (e && e.rows) || [];
  }

  /* ---------- cases / autofill ---------- */
  function allCases(opts) {
    opts = opts || {};
    var E = opts.allLoc ? null : ent(), out = [];
    var locs = opts.allLoc ? Object.keys(DB.locations) : [DB.current];
    locs.forEach(function (ln) {
      var L = DB.locations[ln].entries || {};
      Object.keys(L).sort().forEach(function (d) {
        ((L[d] || {}).rows || []).forEach(function (r, idx) {
          if (!String(r.opd || '').trim()) return;
          out.push({ loc: ln, date: d, row: r, i: idx });
        });
      });
    });
    return out;
  }
  function recentCases(n) {
    var seen = {}, out = [], list = allCases().reverse();
    for (var i = 0; i < list.length; i++) {
      var key = String(list[i].row.opd || '').trim().toLowerCase();
      if (seen[key]) continue;
      seen[key] = 1; out.push(list[i]);
      if (out.length >= n) break;
    }
    return out;
  }
  function findCase(opd) {
    var key = String(opd || '').trim().toLowerCase();
    if (!key) return null;
    var E = ent(), days = Object.keys(E).sort().reverse();
    for (var i = 0; i < days.length; i++) {
      var rows = (E[days[i]] || {}).rows || [];
      for (var j = rows.length - 1; j >= 0; j--) {
        if (String(rows[j].opd || '').trim().toLowerCase() === key) return rows[j];
      }
    }
    return null;
  }

  /* follow-ups due in the next N days, across the current location, oldest first */
  function dueFollowUps(days) {
    days = days == null ? 14 : days;
    var today = todayKey(), E = ent(), out = [];
    var limit = new Date(); limit.setDate(limit.getDate() + days);
    var limK = limit.getFullYear() + '-' + pad(limit.getMonth() + 1) + '-' + pad(limit.getDate());
    Object.keys(E).forEach(function (k) {
      ((E[k] || {}).rows || []).forEach(function (r, i) {
        var f = String(r.followUp || '').trim();
        if (!f || f < today || f > limK) return;
        out.push({ date: f, seen: k, i: i, row: r, overdue: false });
      });
    });
    out.sort(function (a, b) { return a.date < b.date ? -1 : a.date > b.date ? 1 : 0; });
    return out;
  }

  /* every other visit recorded under this OPD number, newest first */
  function patientHistory(opd, skipKey, skipIdx) {
    var key = String(opd || '').trim().toLowerCase();
    if (!key) return [];
    var E = ent(), out = [];
    Object.keys(E).sort().reverse().forEach(function (k) {
      ((E[k] || {}).rows || []).forEach(function (r, i) {
        if (String(r.opd || '').trim().toLowerCase() !== key) return;
        if (k === skipKey && i === skipIdx) return;
        out.push({ date: k, i: i, row: r });
      });
    });
    return out;
  }

  /* the next number in this location's series — a suggestion, never applied by itself */
  function nextOpd() {
    var E = ent(), best = 0, width = 0;
    Object.keys(E).forEach(function (k) {
      ((E[k] || {}).rows || []).forEach(function (r) {
        var raw = String(r.opd || '').trim();
        if (!/^\d+$/.test(raw)) return;
        var n = parseInt(raw, 10);
        if (n >= best) { best = n; width = Math.max(width, raw.length); }
      });
    });
    if (!best) return '';
    var next = String(best + 1);
    while (next.length < width) next = '0' + next;
    return next;
  }

  /* an age the way it is said out loud: 34, 8 mo, 1 y 6 mo */
  function ageLabel(v) {
    var s = String(v == null ? '' : v).trim();
    if (!s) return '';
    var y = ageYears(s);
    if (y == null) return s;
    if (y < 2) {
      var months = Math.round(y * 12);
      if (months <= 0) return s;
      return months + ' mo';
    }
    if (y < 10 && Math.abs(y - Math.round(y)) > 0.05) return y.toFixed(1) + ' y';
    return Math.round(y) + ' y';
  }

  /* rows that are a patient but carry neither a diagnosis nor a treatment */
  function missingDiagnosis(mk) {
    var E = ent(), n = 0, days = [];
    Object.keys(E).forEach(function (k) {
      if (mk && k.slice(0, 7) !== mk) return;
      ((E[k] || {}).rows || []).forEach(function (r) {
        if (!hasD(r)) return;
        if (String(r.diagnosis || '').trim() || String(r.treatment || '').trim()) return;
        n++; days.push(k);
      });
    });
    return { n: n, days: days };
  }

  /* the days of a month that hold a patient with no diagnosis and no treatment */
  function missingDays(mk) {
    var out = {};
    missingDiagnosis(mk).days.forEach(function (k) { out[k] = 1; });
    return out;
  }

  /* "3 months ago" — the interval matters as much as the visit */
  function humanGap(dateKey) {
    var k = String(dateKey || '').trim();
    if (!k) return '';
    var then = new Date(k + 'T00:00:00'), now = new Date();
    var days = Math.floor((now - then) / 864e5);
    if (isNaN(days)) return '';
    if (days <= 0) return 'today';
    if (days === 1) return 'yesterday';
    if (days < 7) return days + ' days ago';
    if (days < 30) { var w = Math.floor(days / 7); return w + ' week' + (w > 1 ? 's' : '') + ' ago'; }
    if (days < 365) { var m = Math.floor(days / 30.44); return m + ' month' + (m > 1 ? 's' : '') + ' ago'; }
    var y = Math.floor(days / 365.25);
    return y + ' year' + (y > 1 ? 's' : '') + ' ago';
  }

  /* the departments used in this location, most used first */
  function deptHistory(limit) {
    var counts = {}, E = ent();
    Object.keys(E).forEach(function (k) {
      ((E[k] || {}).rows || []).forEach(function (r) {
        var d = String(r.department || '').trim();
        if (!d) return;
        var key = d.toLowerCase();
        counts[key] = counts[key] || { label: d, n: 0 };
        counts[key].n++;
      });
    });
    return Object.keys(counts).map(function (k) { return counts[k]; })
      .sort(function (a, b) { return b.n - a.n || a.label.localeCompare(b.label); })
      .slice(0, limit || 8);
  }

  /* ---------- toast + undo ---------- */
  var toastT = null, toastAct = null;
  function toast(msg, actionLabel, action) {
    var el = $('#toast'), m = $('#toastMsg'), b = $('#toastAct');
    if (!el) return;
    m.textContent = msg;
    toastAct = action || null;
    if (actionLabel && action) { b.hidden = false; b.textContent = actionLabel; }
    else { b.hidden = true; }
    el.classList.add('on');
    clearTimeout(toastT);
    toastT = setTimeout(function () { el.classList.remove('on'); toastAct = null; }, action ? 7000 : 2600);
  }
  function bindToast() {
    var b = $('#toastAct');
    if (!b) return;
    b.addEventListener('click', function () {
      if (toastAct) toastAct();
      $('#toast').classList.remove('on');
      toastAct = null;
    });
  }

  /* snapshot for undo: deep clone of one day */
  function daySnapshot(k) {
    return JSON.parse(JSON.stringify(ent()[k] || null));
  }
  function restoreDay(k, snap) {
    if (snap) ent()[k] = snap; else delete ent()[k];
    saveNow(); emit('changed');
  }

  /* ---------- locations ---------- */
  function locOrder(name) {
    var o = S.colOrderByLoc[name];
    return o || S.colOrder || 'default';
  }

  function switchLoc(name) {
    if (!name || !DB.locations[name] || name === DB.current) return;
    S.colOrder = locOrder(name);
    saveNow();
    DB.current = name;
    saveNow();
    document.title = 'OPD Register — ' + name;
    emit('location');
  }
  function addLoc(name) {
    name = String(name || '').trim();
    if (!name) return 'Please type a name.';
    if (DB.locations[name]) return 'A location with that name already exists.';
    DB.locations[name] = { entries: {} };
    saveNow();
    switchLoc(name);
    return null;
  }
  function renameLoc(from, to) {
    to = String(to || '').trim();
    if (!to) return 'Please type a name.';
    if (to === from) return null;
    if (DB.locations[to]) return 'A location with that name already exists.';
    var L = {};
    Object.keys(DB.locations).forEach(function (k) { L[k === from ? to : k] = DB.locations[k]; });
    DB.locations = L;
    DB.current = to;
    saveNow(); emit('location');
    return null;
  }
  function delLoc(name) {
    if (locNames().length <= 1) return 'You must keep at least one location.';
    delete DB.locations[name];
    if (DB.current === name) DB.current = locNames()[0];
    saveNow(); emit('location');
    return null;
  }

  /* ---------- files ---------- */
  function download(filename, text, mime) {
    var blob = new Blob([text], { type: mime || 'text/plain;charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url; a.download = filename;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 2000);
  }

  function sha256Hex(text) {
    if (!(window.crypto && window.crypto.subtle)) return Promise.resolve('');
    var buf = new TextEncoder().encode(text);
    return crypto.subtle.digest('SHA-256', buf).then(function (h) {
      var b = new Uint8Array(h), out = '';
      for (var i = 0; i < b.length; i++) out += ('0' + b[i].toString(16)).slice(-2);
      return out;
    }).catch(function () { return ''; });
  }

  /* A backup carries a SHA-256 of its own contents, so a truncated file is refused rather
     than half-imported. Older backups without a checksum still open. */
  function exportJson() {
    saveNow();
    var body = JSON.stringify(DB);
    var canSign = !!(NS.lock && NS.lock.hasSigner && NS.lock.hasSigner());
    sha256Hex(body).then(function (sum) {
      return (canSign ? NS.lock.sign(body) : Promise.resolve('')).then(function (mac) {
        var payload = {
          app: 'opd-register', kind: 'backup', v: 1,
          exported: new Date().toISOString(), sha256: sum, hmac: mac || undefined, data: DB
        };
        download('opd-register-backup-' + todayKey() + '.json', JSON.stringify(payload, null, 2), 'application/json');
        S.lastBackup = Date.now();
        settingsSave();
        toast(mac ? 'Backup saved, signed with your passphrase.'
          : (sum ? 'Backup saved, with a checksum.' : 'Backup saved — every location, every month.'));
      });
    });
  }

  /* verify a wrapped backup; resolve with the database inside it */
  function openBackup(parsed) {
    if (!parsed || parsed.kind !== 'backup' || !parsed.data) return Promise.resolve(parsed);
    var body = JSON.stringify(parsed.data);
    return sha256Hex(body).then(function (sum) {
      if (parsed.sha256 && sum && sum !== parsed.sha256) {
        throw new Error('This backup is damaged: its checksum does not match. Nothing was imported.');
      }
      if (!parsed.hmac) return parsed.data;
      /* signed: the signature proves it came from someone holding the passphrase */
      if (!(NS.lock && NS.lock.hasSigner && NS.lock.hasSigner())) {
        throw new Error('This backup is signed. Unlock the register (or set the same passphrase) to verify it.');
      }
      return NS.lock.verify(body, parsed.hmac).then(function (ok) {
        if (!ok) throw new Error('This backup\'s signature does not match — it was not made with this passphrase. Nothing was imported.');
        return parsed.data;
      });
    });
  }

  function importJson(file, done) {
    var r = new FileReader();
    r.onload = function () {
      var parsed;
      try { parsed = JSON.parse(r.result); } catch (e) { toast('That file is not valid JSON.'); return; }
      var next = validDB(parsed);
      // normalise rows: every field present, strings only
      Object.keys(next.locations).forEach(function (ln) {
        var E = next.locations[ln].entries || {};
        Object.keys(E).forEach(function (k) {
          var e = E[k];
          if (!Array.isArray(e.rows)) e.rows = blankRows(DROWS);
          e.rows.forEach(function (x) {
            Object.keys(ER).forEach(function (f) { if (typeof x[f] !== 'string') x[f] = x[f] == null ? ER[f] : String(x[f]); });
          });
          if (!e.status) e.status = 'working';
          if (typeof e.note !== 'string') e.note = '';
        });
      });
      var previous = DB;
      DB = next;
      saveNow();
      if (NS.onImported) NS.onImported(previous);
      emit('location'); emit('changed');
      toast('Imported ' + Object.keys(DB.locations).length + ' location(s).');
      if (done) done();
    };
    r.readAsText(file);
  }

  /* ---------- CSV: enough of RFC 4180 to survive a spreadsheet ---------- */
  function parseCsv(text) {
    var rows = [], row = [], field = '', q = false, i = 0;
    text = String(text || '').replace(/^\ufeff/, '');
    while (i < text.length) {
      var c = text[i];
      if (q) {
        if (c === '"') {
          if (text[i + 1] === '"') { field += '"'; i += 2; continue; }
          q = false; i++; continue;
        }
        field += c; i++; continue;
      }
      if (c === '"') { q = true; i++; continue; }
      if (c === ',') { row.push(field); field = ''; i++; continue; }
      if (c === '\r') { i++; continue; }
      if (c === '\n') { row.push(field); rows.push(row); row = []; field = ''; i++; continue; }
      field += c; i++;
    }
    if (field !== '' || row.length) { row.push(field); rows.push(row); }
    return rows.filter(function (r) { return r.some(function (x) { return String(x).trim() !== ''; }); });
  }

  /* which column is which, guessed from the header */
  var CSV_HINTS = {
    opd: /^(opd|opd ?no|opd ?number|reg(istration)? ?no|uhid|patient ?id)/i,
    date: /^(date|visit ?date|day|dt)/i,
    name: /^(name|patient|patient ?name|full ?name)/i,
    age: /^(age|yrs|years|age ?\(y\))/i,
    sex: /^(sex|gender|m\/f)/i,
    department: /^(dept|department|speciality|specialty|unit)/i,
    address: /^(address|area|village|town|city)/i,
    diagnosis: /^(diagnosis|dx|complaint|complaints|presenting)/i,
    treatment: /^(treatment|rx|advice|prescription|medicines?)/i,
    phone: /^(phone|mobile|contact|cell)/i,
    followUp: /^(follow ?up|next ?visit|review ?date)/i
  };
  function guessCsvMap(headers) {
    var map = {};
    Object.keys(CSV_HINTS).forEach(function (f) {
      for (var i = 0; i < headers.length; i++) {
        if (CSV_HINTS[f].test(String(headers[i]).trim())) { map[f] = i; return; }
      }
    });
    return map;
  }

  /* the shape of a spreadsheet: its header, lowercased, so the same file maps itself */
  function csvShape(headers) {
    return String(headers || '').toLowerCase().replace(/[^a-z0-9|]+/g, ' ').trim().slice(0, 140);
  }

  function normSex(v) {
    var s = String(v || '').trim().toLowerCase();
    if (!s) return '';
    if (/^(m|male|1|boy)$/.test(s)) return 'M';
    if (/^(f|female|2|girl)$/.test(s)) return 'F';
    if (/^(o|other|3)$/.test(s)) return 'O';
    return '';
  }
  function normDate(v, fallback) {
    var s = String(v || '').trim();
    if (!s) return fallback;
    var m = s.match(/^(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{2,4})$/);
    if (m) {
      var y = +m[3]; if (y < 100) y += (y > 30 ? 1900 : 2000);
      return y + '-' + pad(+m[2]) + '-' + pad(+m[1]);
    }
    var m2 = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
    if (m2) return m2[1] + '-' + pad(+m2[2]) + '-' + pad(+m2[3]);
    return fallback;
  }

  /* turn mapped CSV rows into a database that the normal import path can take */
  function csvToDB(text, map, opts) {
    opts = opts || {};
    var rows = parseCsv(text);
    if (!rows.length) return { db: null, rows: 0, skipped: 0 };
    var start = opts.header === false ? 0 : 1;
    var fallbackDay = opts.day || todayKey();
    var loc = opts.location || DB.current;
    var db = { version: 3, current: loc, locations: {} };
    db.locations[loc] = { entries: {} };
    var used = 0, skipped = 0;
    for (var i = start; i < rows.length; i++) {
      var r = rows[i];
      var get = function (f) { var idx = map[f]; return idx == null || idx < 0 ? '' : String(r[idx] == null ? '' : r[idx]).trim(); };
      var day = normDate(get('date'), fallbackDay);
      var patient = {
        opd: get('opd'), caseType: 'New', department: get('department'), name: get('name'),
        age: normaliseAge(get('age')), sex: normSex(get('sex')), address: get('address'),
        diagnosis: get('diagnosis'), treatment: get('treatment'), phone: get('phone'),
        followUp: get('followUp') ? normDate(get('followUp'), '') : ''
      };
      if (!hasD(patient)) { skipped++; continue; }
      if (!db.locations[loc].entries[day]) db.locations[loc].entries[day] = { status: 'working', note: '', rows: [] };
      db.locations[loc].entries[day].rows.push(patient);
      used++;
    }
    Object.keys(db.locations[loc].entries).forEach(function (k) {
      var e = db.locations[loc].entries[k];
      while (e.rows.length < DROWS) e.rows.push(Object.assign({}, ER));
    });
    return { db: db, rows: used, skipped: skipped, days: Object.keys(db.locations[loc].entries).length };
  }

  /* ---------- merging an imported file into what is here ----------
     Replace is the default and the honest one for a restore. Merge is for the case that
     actually happens: two phones, one register. Same OPD number and name on the same day
     is treated as the same patient and is not duplicated. */
  function mergeDB(target, incoming, opts) {
    if (opts === true) opts = { dry: true };        /* the old boolean signature */
    opts = opts || {};
    var dry = !!opts.dry;
    var prefer = opts.prefer === 'incoming' ? 'incoming' : 'local';
    var base = dry ? JSON.parse(JSON.stringify(target)) : target;
    var stats = { locationsAdded: 0, daysAdded: 0, daysMerged: 0, rowsAdded: 0, rowsSkipped: 0, rowsToppedUp: 0,
                  conflicts: [], addedKeys: [] };
    var T = base.locations, I = incoming.locations || {};
    Object.keys(I).forEach(function (ln) {
      if (!T[ln]) { if (!dry) T[ln] = { entries: {} }; stats.locationsAdded++; }
      var te = (T[ln] && T[ln].entries) || {};
      if (!T[ln] && dry) te = {};
      if (T[ln] && !T[ln].entries && !dry) T[ln].entries = {};
      var ie = I[ln].entries || {};
      Object.keys(ie).forEach(function (k) {
        var src = ie[k] || {}, dst = te[k];
        if (!dst) {
          stats.daysAdded++;
          var fresh = (src.rows || []).filter(hasD);
          stats.rowsAdded += fresh.length;
          fresh.forEach(function (r) {
            if (stats.addedKeys.length < 2000) stats.addedKeys.push(ln + '|' + k + '|' + String(r.opd || '').trim());
          });
          if (!dry) te[k] = JSON.parse(JSON.stringify(src));
          return;
        }
        var changed = false;
        if ((!dst.status || dst.status === 'working') && src.status && src.status !== 'nonworking' && src.status !== 'working') {
          if (!dry) dst.status = src.status;
          changed = true;
        }
        if (!String(dst.note || '').trim() && String(src.note || '').trim()) {
          if (!dry) dst.note = src.note;
          changed = true;
        }
        if (!Array.isArray(dst.rows)) { if (!dry) dst.rows = []; }
        var rows = dst.rows || [];
        (src.rows || []).forEach(function (r) {
          if (!hasD(r)) return;
          var opd = String(r.opd || '').trim();
          var same = opd ? rows.filter(function (x) {
            return String(x.opd || '').trim() === opd && String(x.name || '') === String(r.name || '');
          })[0] : null;

          if (same) {
            /* the same patient on the same day: fill what is empty here. When both sides have
               a value and they differ, that is a conflict — reported, and resolved the way the
               caller asked (local wins unless told otherwise). */
            var filled = 0, differs = [];
            DF_ALL.forEach(function (f) {
              var mine = String(same[f] == null ? '' : same[f]).trim();
              var theirs = String(r[f] == null ? '' : r[f]).trim();
              if (!mine && theirs) { if (!dry) same[f] = r[f]; filled++; return; }
              if (mine && theirs && mine !== theirs) {
                differs.push({ f: f, mine: same[f], theirs: r[f] });
                if (prefer === 'incoming') { if (!dry) same[f] = r[f]; filled++; }
              }
            });
            if (differs.length) {
              stats.conflicts.push({ loc: ln, day: k, opd: opd, name: r.name || '', fields: differs });
            }
            if (filled) { stats.rowsToppedUp++; changed = true; }
            else if (!differs.length) stats.rowsSkipped++;
            return;
          }
          var slot = rows.findIndex(function (x) { return !hasD(x); });
          if (!dry) {
            if (slot === -1) rows.push(Object.assign({}, r));
            else rows[slot] = Object.assign({}, r);
          } else if (slot !== -1) {
            rows[slot] = r;           /* keep the dry run's own bookkeeping honest */
          } else {
            rows.push(r);
          }
          stats.rowsAdded++; changed = true;
          if (stats.addedKeys.length < 2000) stats.addedKeys.push(ln + '|' + k + '|' + String(r.opd || '').trim());
        });
        if (changed) stats.daysMerged++;
      });
    });
    stats.summary = function () {
      var bits = [];
      if (stats.locationsAdded) bits.push(stats.locationsAdded + ' location(s) added');
      if (stats.rowsAdded) bits.push(stats.rowsAdded + ' patient(s) added');
      if (stats.rowsToppedUp) bits.push(stats.rowsToppedUp + ' topped up');
      if (stats.rowsSkipped) bits.push(stats.rowsSkipped + ' already here');
      if (stats.conflicts.length) bits.push(stats.conflicts.length + ' differ');
      if (stats.daysAdded) bits.push(stats.daysAdded + ' day(s) added');
      return bits.length ? bits.join(', ') : 'nothing new';
    };
    return stats;
  }

  /* ---------- demo data (memory-safe: caller decides) ---------- */
  function demoDB() {
    var names = ['Ramesh Patel','Fatima Shaikh','Arjun Desai','Meena Joshi','Kiran Rao','Suresh Nair','Anita Shah','Vikram Singh','Priya Menon','Imran Qureshi','Lata Kulkarni','Devang Bhatt','Sneha Pillai','Mohan Yadav','Rekha Iyer','Aditya Verma'];
    var depts = ['Medicine','Gynec & Obs','Surgery','Pediatrics'];
    var dx = ['Fever, 3 days','Type 2 diabetes follow-up','Antenatal check, 28 weeks','Acute gastroenteritis','Hypertension, uncontrolled','URI with cough','Low back pain','Anemia, iron deficiency'];
    var tx = ['Tab Paracetamol 500 TDS','Metformin 500 BD, review 4 wk','Iron + folic acid, next visit 2 wk','ORS + Zinc, review 3 days','Amlodipine 5 OD','Levocetirizine 5 HS x 5 d','Physiotherapy + NSAID','Iron sucrose IV x 2'];
    var o = { version: 3, current: 'Akota OPD', locations: {} };
    var loc = o.locations['Akota OPD'] = { entries: {} };
    var base = new Date();
    var mk = mKey(base);
    var n = dim(mk);
    var opd = 24800;
    var pool = [];
    for (var d = 1; d <= n; d++) {
      var k = mk + '-' + pad(d);
      var wd = new Date(k + 'T00:00:00').getDay();
      var st = wd === 0 ? 'holiday' : (d % 17 === 0 ? 'noactivity' : 'working');
      var rows = blankRows(DROWS);
      var count = wd === 0 ? 0 : 4 + ((d * 7) % 6);
      for (var i = 0; i < count; i++) {
        var di = (d + i) % depts.length;
        /* sex must not follow the department index, or every surgeon is a woman */
        var nextNo = opd + 1;
        var sex = depts[di] === 'Gynec & Obs' ? 'F' : ((nextNo % 2) ? 'M' : 'F');
        /* roughly one in seven is a follow-up of someone already in the pool, so the
           history panel has something real to show — the same person, a new visit. */
        if (pool.length > 8 && (d * 3 + i * 5) % 7 === 0) {
          var prev = pool[(d * 7 + i * 11) % pool.length];
          var fu = new Date(); fu.setDate(fu.getDate() + ((d + i) % 14) + 1);
          rows[i] = {
            opd: prev.opd, caseType: 'Old', department: prev.department, name: prev.name,
            age: prev.age, sex: prev.sex, address: prev.address,
            diagnosis: dx[(d + i + 3) % dx.length] + ' (review)',
            treatment: tx[(d + i + 2) % tx.length],
            phone: prev.phone,
            followUp: ((d + i) % 4 === 0) ? (fu.getFullYear() + '-' + pad(fu.getMonth() + 1) + '-' + pad(fu.getDate())) : ''
          };
          continue;
        }
        opd = nextNo;
        var made = {
          opd: String(nextNo),
          caseType: 'New',
          department: depts[di],
          name: names[(d + i * 3) % names.length],
          age: String(depts[di] === 'Pediatrics' ? 2 + ((d + i) % 12) : 18 + ((d * 3 + i * 5) % 60)),
          sex: sex,
          address: ['Akota', 'Alkapuri', 'Gorwa', 'Karelibaug', 'Manjalpur'][(d + i) % 5],
          diagnosis: dx[(d + i) % dx.length],
          treatment: tx[(d + i) % tx.length],
          phone: '9' + String(700000000 + ((d * 37 + i * 911) % 99999999)).slice(0, 9),
          followUp: ((d + i) % 3 === 0)
            ? (function () {
                var f = new Date(); f.setDate(f.getDate() + ((d + i) % 18) + 1);
                return f.getFullYear() + '-' + pad(f.getMonth() + 1) + '-' + pad(f.getDate());
              })()
            : ''
        };
        rows[i] = made;
        pool.push(made);
      }
      while (rows.length < Math.max(DROWS, count + 1)) rows.push(Object.assign({}, ER));
      loc.entries[k] = { status: st, note: d === 5 ? 'Free camp — 40 screened' : '', rows: rows };
    }
    return o;
  }

  /* ---------- export ---------- */
  NS.$ = $; NS.$$ = $$; NS.esc = esc; NS.pad = pad; NS.dim = dim;
  NS.tKey = todayKey; NS.mKey = mKey; NS.fmtDay = fmtDay; NS.fmtMonth = fmtMonth; NS.fmtMonthShort = fmtMonthShort;
  NS.hasD = hasD; NS.blankRows = blankRows; NS.ageYears = ageYears; NS.deptK = deptK; NS.debounce = debounce;
  NS.normaliseAge = normaliseAge; NS.dueFollowUps = dueFollowUps; NS.deptHistory = deptHistory; NS.DF_ALL = DF_ALL;
  NS.patientHistory = patientHistory; NS.nextOpd = nextOpd; NS.ageLabel = ageLabel; NS.humanGap = humanGap;
  NS.missingDiagnosis = missingDiagnosis; NS.missingDays = missingDays;
  NS.ER = ER; NS.DF = DF; NS.DROWS = DROWS; NS.ST = ST; NS.SO = SO;
  NS.S = S;
  Object.defineProperty(NS, 'db', { get: function () { return DB; } });
  NS.load = load; NS.adopt = adopt; NS.forget = forget; NS.saveNow = saveNow; NS.sched = sched; NS.settingsSave = settingsSave;
  NS.setSaveState = setSaveState; NS.bytes = bytes; NS.humanSize = humanSize;
  NS.ent = ent; NS.locNames = locNames; NS.locOrder = locOrder; NS.ensureD = ensureD; NS.ensureM = ensureM;
  NS.cnt = cnt; NS.monthCount = monthCount; NS.rowsOfDay = rowsOfDay;
  NS.allCases = allCases; NS.recentCases = recentCases; NS.findCase = findCase;
  NS.on = on; NS.emit = emit;
  NS.toast = toast; NS.bindToast = bindToast;
  NS.daySnapshot = daySnapshot; NS.restoreDay = restoreDay;
  NS.switchLoc = switchLoc; NS.addLoc = addLoc; NS.renameLoc = renameLoc; NS.delLoc = delLoc;
  NS.download = download; NS.exportJson = exportJson; NS.openBackup = openBackup; NS.sha256Hex = sha256Hex; NS.importJson = importJson; NS.demoDB = demoDB;
  NS.validDB = validDB; NS.mergeDB = mergeDB;
  NS.parseCsv = parseCsv; NS.guessCsvMap = guessCsvMap; NS.csvShape = csvShape; NS.csvToDB = csvToDB; NS.normDate = normDate; NS.setDemo = setDemo; NS.isDemo = isDemo;
})(window.OPD = window.OPD || {});
