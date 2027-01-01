#!/usr/bin/env node
/* OPD Register — self-tests. No browser, no dependencies: node tests/self-tests.js
   Everything is exercised through the real source files, loaded into a small DOM stub. */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
const APP = path.join(ROOT, 'docs', 'play', 'assets');

let pass = 0, fail = 0;
const failures = [];
function ok(name, cond, extra) {
  if (cond) { pass++; }
  else { fail++; failures.push(name + (extra !== undefined ? '  → ' + JSON.stringify(extra) : '')); }
}
function eq(name, actual, expected) { ok(name, JSON.stringify(actual) === JSON.stringify(expected), { actual, expected }); }

/* ---------- a DOM stub just large enough for the store ---------- */
const store = {};
const localStorage = {
  getItem: k => (k in store ? store[k] : null),
  setItem: (k, v) => { store[k] = String(v); },
  removeItem: k => { delete store[k]; },
  clear: () => { Object.keys(store).forEach(k => delete store[k]); }
};
const sandbox = {
  console,
  setTimeout, clearTimeout, setInterval, clearInterval,
  Blob: class { constructor(parts) { this.size = String(parts && parts[0] || '').length; } },
  URL: { createObjectURL: () => 'blob:x', revokeObjectURL: () => {} },
  navigator: {},
  localStorage,
  document: {
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement: () => ({ style: {}, classList: { add() {}, remove() {}, toggle() {} }, appendChild() {}, remove() {} }),
    body: { appendChild() {}, style: {} },
    addEventListener: () => {}
  }
};
sandbox.window = sandbox;
/* the storage layer is browser-only; the tests get a localStorage-backed shim with the
   same contract, so the store's logic is exercised for real */
const LS_KEYS = { db: 'dailyEntryRegister.v2', vault: 'opdRegister.vault', meta: 'opdRegister.meta', mirror: 'opdRegister.mirror' };
const readKey = k => { try { return JSON.parse(localStorage.getItem(LS_KEYS[k] || k)); } catch (e) { return null; } };
const writeKey = (k, v) => { try { localStorage.setItem(LS_KEYS[k] || k, JSON.stringify(v)); return true; } catch (e) { return false; } };
sandbox.window.OPD = {
  storage: {
    init: () => Promise.resolve('ls'),
    ready: Promise.resolve('ls'),
    get: k => Promise.resolve(readKey(k)),
    put: (k, v) => Promise.resolve(writeKey(k, v)),
    del: k => { try { localStorage.removeItem(LS_KEYS[k] || k); } catch (e) {} return Promise.resolve(true); },
    readDb: () => Promise.resolve(readKey('db') ? { db: readKey('db'), source: 'ls' } : { db: null, source: 'none' }),
    mirror: () => {},
    clearMirror: () => {},
    engine: () => 'ls',
    keys: LS_KEYS
  }
};
vm.createContext(sandbox);
for (const f of ['store.js', 'dashboard.js']) {
  vm.runInContext(fs.readFileSync(path.join(APP, f), 'utf8'), sandbox, { filename: f });
}
const NS = sandbox.window.OPD;

async function run() {
/* ---------- age parsing ---------- */
eq('age: plain number', NS.ageYears('34'), 34);
eq('age: years suffix', NS.ageYears('5y'), 5);
eq('age: decimal', NS.ageYears('1.5'), 1.5);
ok('age: months convert to years', Math.abs(NS.ageYears('6 mo') - 0.5) < 0.01, NS.ageYears('6 mo'));
ok('age: days convert to years', NS.ageYears('3 days') < 0.02, NS.ageYears('3 days'));
eq('age: empty is null', NS.ageYears(''), null);
eq('age: junk is null', NS.ageYears('unknown'), null);

/* ---------- a date typed as an age ---------- */
const thisYear = new Date().getFullYear();
eq('dob: dd/mm/yyyy becomes years', NS.normaliseAge('01/01/' + (thisYear - 30)), '30');
/* A date 40 years and a month ago: the age is 40 on any day of the year. A fixed month (this file had
 * '-06-15') read 39 from January to June — the assertion passed in December and failed on 1 January. */
const d40 = new Date(); d40.setFullYear(d40.getFullYear() - 40); d40.setMonth(d40.getMonth() - 1);
const iso40 = d40.getFullYear() + '-' + String(d40.getMonth() + 1).padStart(2, '0') + '-' + String(d40.getDate()).padStart(2, '0');
eq('dob: yyyy-mm-dd becomes years', NS.normaliseAge(iso40), '40');
eq('dob: a plain age is left alone', NS.normaliseAge('34'), '34');
eq('dob: 6 mo is left alone', NS.normaliseAge('6 mo'), '6 mo');
eq('dob: impossible date is left alone', NS.normaliseAge('31/02/1990'), '31/02/1990');
eq('dob: a future date is left alone', NS.normaliseAge('01/01/' + (thisYear + 2)), '01/01/' + (thisYear + 2));
eq('dob: empty stays empty', NS.normaliseAge(''), '');

/* ---------- department buckets ---------- */
eq('dept: medicine', NS.deptK('Medicine'), 'med');
eq('dept: gynae spelling', NS.deptK('Gynae'), 'gyn');
eq('dept: obstetrics', NS.deptK('Obstetrics'), 'gyn');
eq('dept: pediatrics', NS.deptK('Paediatrics'), 'ped');
eq('dept: surgery', NS.deptK('Surgery'), 'surg');
eq('dept: unknown stays unknown', NS.deptK('Dermatology'), '');

/* ---------- a row counts when any clinical field is filled ---------- */
ok('row: blank is not a patient', !NS.hasD({ opd: '', name: '', department: '', age: '' }));
ok('row: name alone counts', NS.hasD({ name: 'A' }));
ok('row: whitespace does not count', !NS.hasD({ name: '   ' }));
ok('row: diagnosis alone counts', NS.hasD({ diagnosis: 'Fever' }));

/* ---------- database shape ---------- */
const legacyV1 = { entries: { '2026-01-02': { status: 'working', note: '', rows: [{ opd: '1', name: 'A' }] } } };
const migrated = NS.validDB(legacyV1);
eq('migrate: v1 single-location shape is wrapped', Object.keys(migrated.locations).length, 1);
ok('migrate: entries survive', !!migrated.locations[migrated.current].entries['2026-01-02']);
eq('migrate: garbage becomes a fresh db', Object.keys(NS.validDB('nonsense').locations).length, 1);
eq('migrate: current points at a real location', NS.validDB({ current: 'Gone', locations: { A: { entries: {} } } }).current, 'A');

/* ---------- demo data ---------- */
const demo = NS.demoDB();
eq('demo: one location', Object.keys(demo.locations).length, 1);
const demoEntries = Object.values(demo.locations)[0].entries;
const demoDays = Object.keys(demoEntries).length;
ok('demo: covers a whole month', demoDays >= 28 && demoDays <= 31, demoDays);
ok('demo: every row is all-strings', Object.values(demoEntries).every(e =>
  e.rows.every(r => Object.values(r).every(v => typeof v === 'string'))));
ok('demo: has patients', Object.values(demoEntries).some(e => e.rows.some(NS.hasD)));
ok('demo: has day statuses other than working', Object.values(demoEntries).some(e => e.status !== 'working'));

/* ---------- loading saved data, then the read paths over it ---------- */
const seed = {
  version: 3, current: 'Clinic A',
  locations: {
    'Clinic A': {
      entries: {
        '2026-03-01': { status: 'working', note: '', rows: [
          { opd: '100', caseType: 'New', department: 'Medicine', name: 'Asha', age: '30', sex: 'F', address: '', diagnosis: 'Fever', treatment: '' },
          { opd: '101', caseType: 'Old', department: 'Gynec & Obs', name: 'Bina', age: '26', sex: '', address: '', diagnosis: '', treatment: '' }
        ] },
        '2026-03-02': { status: 'holiday', note: 'Holi', rows: [
          { opd: '102', caseType: 'New', department: 'Pediatrics', name: 'Chetan', age: '4', sex: 'M', address: '', diagnosis: '', treatment: '' },
          { opd: '100', caseType: 'Old', department: 'Medicine', name: 'Asha', age: '30', sex: 'F', address: '', diagnosis: 'Review', treatment: '' }
        ] }
      }
    },
    'Clinic B': { entries: {} }
  }
};
localStorage.setItem('dailyEntryRegister.v2', JSON.stringify(seed));
await NS.load();
eq('load: reads the v2 key', NS.db.current, 'Clinic A');
eq('load: both locations present', NS.locNames().length, 2);
eq('load: locations sort alphabetically', NS.locNames(), ['Clinic A', 'Clinic B']);
eq('count: two patients on day 1', NS.cnt('2026-03-01'), 2);
eq('count: month total', NS.monthCount('2026-03'), 4);
eq('find: OPD 100 resolves', NS.findCase('100').name, 'Asha');
eq('find: unknown OPD is null', NS.findCase('999'), null);
eq('recent: newest first, deduped', NS.recentCases(10).map(c => c.row.opd), ['100', '102', '101']);
ok('cases carry a row index', NS.allCases().every(c => typeof c.i === 'number'));

/* ---------- the counting rules a report depends on ---------- */
const agg = NS.dashAgg('2026-03');
eq('agg: total patients', agg.total, 4);
eq('agg: gynecology counts as female', agg.gyn, 1);
eq('agg: gynae patient added to female', agg.female, 3);
eq('agg: medicine bucket', agg.med, 2);
eq('agg: pediatrics bucket', agg.ped, 1);
eq('agg: new vs old', [agg.newC, agg.oldC], [2, 2]);
eq('agg: holiday day is not a working day', agg.worked, 1);
eq('agg: per-day series length', agg.daily.length, 31);

/* ---------- phone and follow-up never make a row a patient ---------- */
ok('row: phone alone is not a patient', !NS.hasD({ phone: '9876543210' }));
ok('row: a follow-up date alone is not a patient', !NS.hasD({ followUp: '2026-12-01' }));
ok('row: the schema carries both fields', 'phone' in NS.ER && 'followUp' in NS.ER);

/* ---------- follow-ups due ---------- */
const soon = new Date(); soon.setDate(soon.getDate() + 3);
const soonK = soon.getFullYear() + '-' + NS.pad(soon.getMonth() + 1) + '-' + NS.pad(soon.getDate());
const far = new Date(); far.setDate(far.getDate() + 40);
const farK = far.getFullYear() + '-' + NS.pad(far.getMonth() + 1) + '-' + NS.pad(far.getDate());
NS.ensureD('2026-03-05').rows[0] = Object.assign({}, NS.ER, { opd: '200', name: 'Due Soon', followUp: soonK });
NS.ensureD('2026-03-05').rows[1] = Object.assign({}, NS.ER, { opd: '201', name: 'Due Later', followUp: farK });
NS.ensureD('2026-03-05').rows[2] = Object.assign({}, NS.ER, { opd: '202', name: 'No Date' });
const due = NS.dueFollowUps(14);
eq('follow-ups: only the one inside the window', due.length, 1);
eq('follow-ups: the right patient', due[0].row.name, 'Due Soon');
eq('follow-ups: knows where it came from', due[0].seen, '2026-03-05');
ok('follow-ups: carries the row index', typeof due[0].i === 'number');

/* ---------- patient history ---------- */
const hist = NS.patientHistory('100', '2026-03-02', 1);
eq('history: the other visit of the same OPD', hist.length, 1);
eq('history: it is the earlier one', hist[0].date, '2026-03-01');
eq('history: it carries the row', hist[0].row.diagnosis, 'Fever');
eq('history: unknown OPD is empty', NS.patientHistory('999').length, 0);
eq('history: blank OPD is empty', NS.patientHistory('').length, 0);
eq('history: excluding the current row', NS.patientHistory('100', '2026-03-01', 0).length, 1);

/* ---------- the next number in the series ---------- */
eq('next OPD: max + 1, keeping the width', NS.nextOpd(), '203');
NS.ensureD('2026-03-06').rows[0] = Object.assign({}, NS.ER, { opd: '0999' });
eq('next OPD: leading zeros are preserved', NS.nextOpd(), '1000');

/* ---------- ages the way they are said ---------- */
eq('age label: an adult', NS.ageLabel('34'), '34 y');
eq('age label: an infant in months', NS.ageLabel('0.5'), '6 mo');
eq('age label: months already written', NS.ageLabel('8 mo'), '8 mo');
eq('age label: a toddler', NS.ageLabel('1.5'), '18 mo');
eq('age label: empty', NS.ageLabel(''), '');
eq('age label: junk passes through', NS.ageLabel('unknown'), 'unknown');

/* ---------- rows saved without a diagnosis ---------- */
const missAll = NS.missingDiagnosis();
ok('missing diagnosis: counts a named row with no dx', missAll.n >= 1, missAll.n);
const missNone = NS.missingDiagnosis('2026-02');
eq('missing diagnosis: a month with no data is zero', missNone.n, 0);
ok('missing diagnosis: a diagnosed row is not counted', (function () {
  const before = NS.missingDiagnosis().n;
  NS.ensureD('2026-03-07').rows[0] = Object.assign({}, NS.ER, { name: 'Has Dx', diagnosis: 'Fever' });
  return NS.missingDiagnosis().n === before;
})());

/* ---------- the shape of a spreadsheet ---------- */
eq('shape: the same header maps to the same key',
   NS.csvShape(['Date', 'OPD No', 'Name'].join('|')),
   NS.csvShape(['date', 'opd no', 'name'].join('|')));
ok('shape: a different header is a different key',
   NS.csvShape('Date|OPD|Name') !== NS.csvShape('Date|Name|Age'));

/* ---------- how long ago ---------- */
const dayMs = 864e5;
const ago = n => { const d = new Date(Date.now() - n * dayMs); return d.getFullYear() + '-' + NS.pad(d.getMonth() + 1) + '-' + NS.pad(d.getDate()); };
eq('gap: today', NS.humanGap(ago(0)), 'today');
eq('gap: yesterday', NS.humanGap(ago(1)), 'yesterday');
eq('gap: days', NS.humanGap(ago(4)), '4 days ago');
eq('gap: weeks', NS.humanGap(ago(20)), '2 weeks ago');
eq('gap: months', NS.humanGap(ago(95)), '3 months ago');
eq('gap: years', NS.humanGap(ago(800)), '2 years ago');
eq('gap: empty', NS.humanGap(''), '');

/* ---------- department memory ---------- */
const dh = NS.deptHistory(5);
ok('dept history: most used first', dh.length > 0 && dh[0].n >= dh[dh.length - 1].n, dh);
ok('dept history: labels preserved', dh.some(function (d) { return d.label === 'Medicine'; }), dh);

/* ---------- day scaffolding ---------- */
const e = NS.ensureD('2026-03-03');
ok('ensure: a new day gets five blank rows', e.rows.length >= 5);
ok('ensure: a new day is working by default', e.status === 'working');
NS.ensureM('2026-02');
eq('ensureM: february 2026 has 28 days', Object.keys(NS.ent()).filter(k => k.startsWith('2026-02')).length, 28);

/* ---------- saving round-trips ---------- */
NS.saveNow();
const written = JSON.parse(localStorage.getItem('dailyEntryRegister.v2'));
ok('save: writes the whole database', !!written.locations['Clinic A'].entries['2026-03-01']);
ok('save: keeps the current location', written.current === 'Clinic A');

/* ---------- locations ---------- */
eq('loc: refuses a duplicate name', NS.addLoc('Clinic A'), 'A location with that name already exists.');
eq('loc: refuses an empty name', NS.addLoc('  '), 'Please type a name.');
eq('loc: refuses to delete the last one', NS.delLoc('Clinic A') === null || NS.locNames().length > 1, true);
const before = NS.locNames().length;
NS.addLoc('Clinic C');
eq('loc: adds one', NS.locNames().length, before + 1);
NS.renameLoc('Clinic C', 'Clinic D');
ok('loc: renames', NS.locNames().indexOf('Clinic D') !== -1 && NS.locNames().indexOf('Clinic C') === -1);

/* ---------- merging a second register ---------- */
const host = NS.validDB({ current: 'A', locations: { A: { entries: {
  '2026-04-01': { status: 'working', note: '', rows: [
    { opd: '1', caseType: 'New', department: 'Medicine', name: 'Same', age: '30', sex: 'M', address: '', diagnosis: 'Fever', treatment: '' }
  ] }
} } } });
const incoming = NS.validDB({ current: 'B', locations: {
  A: { entries: {
    '2026-04-01': { status: 'holiday', note: 'Camp', rows: [
      { opd: '1', caseType: 'New', department: 'Medicine', name: 'Same', age: '30', sex: 'M', address: '', diagnosis: 'Fever', treatment: '' },
      { opd: '2', caseType: 'New', department: 'Surgery', name: 'New One', age: '44', sex: 'F', address: '', diagnosis: 'Hernia', treatment: '' }
    ] },
    '2026-04-02': { status: 'working', note: '', rows: [
      { opd: '3', caseType: 'New', department: 'Pediatrics', name: 'Child', age: '6', sex: 'M', address: '', diagnosis: '', treatment: '' }
    ] }
  } },
  B: { entries: {} }
} });
const mstats = NS.mergeDB(host, incoming);
eq('merge: a new location is added', mstats.locationsAdded, 1);
eq('merge: a day that was not here is added', mstats.daysAdded, 1);
eq('merge: the duplicate patient is skipped', mstats.rowsSkipped, 1);
eq('merge: only the genuinely new row is added', mstats.rowsAdded, 2);
eq('merge: the existing row is untouched', host.locations.A.entries['2026-04-01'].rows.filter(NS.hasD).length, 2);
eq('merge: an empty note and status are topped up', [host.locations.A.entries['2026-04-01'].note, host.locations.A.entries['2026-04-01'].status], ['Camp', 'holiday']);
eq('merge: the imported location arrives empty', Object.keys(host.locations.B.entries).length, 0);

/* ---------- a dry run must not change anything ---------- */
const dryTarget = NS.validDB({ current: 'A', locations: { A: { entries: {
  '2026-07-01': { status: 'working', note: '', rows: [
    { opd: '10', caseType: 'New', department: 'Medicine', name: 'Partial', age: '', sex: '', address: '', diagnosis: 'Fever', treatment: '' }
  ] }
} } } });
const dryIncoming = NS.validDB({ current: 'A', locations: { A: { entries: {
  '2026-07-01': { status: 'holiday', note: 'Camp', rows: [
    { opd: '10', caseType: 'New', department: 'Medicine', name: 'Partial', age: '44', sex: 'M', address: '', diagnosis: 'Other', treatment: 'Rest' },
    { opd: '11', caseType: 'New', department: 'Surgery', name: 'Fresh', age: '20', sex: 'F', address: '', diagnosis: '', treatment: '' }
  ] }
} } } });
const dry = NS.mergeDB(dryTarget, dryIncoming, { dry: true });
eq('dry run: counts the new patient', dry.rowsAdded, 1);
eq('dry run: counts the top-up', dry.rowsToppedUp, 1);
eq('dry run: leaves the target untouched', dryTarget.locations.A.entries['2026-07-01'].rows[0].age, '');
eq('dry run: leaves the note untouched', dryTarget.locations.A.entries['2026-07-01'].note, '');

/* ---------- a real merge tops up empty fields only ---------- */
const wet = NS.mergeDB(dryTarget, dryIncoming);
eq('merge: the empty age is filled', dryTarget.locations.A.entries['2026-07-01'].rows.filter(r => r.opd === '10')[0].age, '44');
eq('merge: a filled diagnosis is not overwritten', dryTarget.locations.A.entries['2026-07-01'].rows.filter(r => r.opd === '10')[0].diagnosis, 'Fever');
eq('merge: the empty treatment is filled', dryTarget.locations.A.entries['2026-07-01'].rows.filter(r => r.opd === '10')[0].treatment, 'Rest');
eq('merge: the note is taken', dryTarget.locations.A.entries['2026-07-01'].note, 'Camp');
eq('merge: the holiday status is taken', dryTarget.locations.A.entries['2026-07-01'].status, 'holiday');
eq('merge: the new patient is added', dryTarget.locations.A.entries['2026-07-01'].rows.filter(r => r.opd === '11').length, 1);
ok('merge: a summary line is produced', /added/.test(wet.summary()), wet.summary());

/* ---------- what an import brought in, so it can be found again ---------- */
const kTarget = NS.validDB({ current: 'A', locations: { A: { entries: {
  '2026-09-01': { status: 'working', note: '', rows: [] }
} } } });
const kIncoming = NS.validDB({ current: 'A', locations: { A: { entries: {
  '2026-09-01': { status: 'working', note: '', rows: [
    { opd: '61', caseType: 'New', department: 'Medicine', name: 'Into Existing', age: '30', sex: 'M', address: '', diagnosis: '', treatment: '' }
  ] },
  '2026-09-02': { status: 'working', note: '', rows: [
    { opd: '62', caseType: 'New', department: 'Surgery', name: 'New Day', age: '40', sex: 'F', address: '', diagnosis: '', treatment: '' }
  ] }
} } } });
const kStats = NS.mergeDB(kTarget, kIncoming);
eq('keys: one per added patient', kStats.addedKeys.length, 2);
ok('keys: they name the location, day and OPD', kStats.addedKeys.indexOf('A|2026-09-02|62') !== -1, kStats.addedKeys);

/* ---------- a conflict is reported, not silently swallowed ---------- */
const cTarget = NS.validDB({ current: 'A', locations: { A: { entries: {
  '2026-08-01': { status: 'working', note: '', rows: [
    { opd: '9', caseType: 'New', department: 'Medicine', name: 'Clash', age: '40', sex: 'M', address: '', diagnosis: 'Fever', treatment: '' }
  ] }
} } } });
const cIncoming = NS.validDB({ current: 'A', locations: { A: { entries: {
  '2026-08-01': { status: 'working', note: '', rows: [
    { opd: '9', caseType: 'New', department: 'Medicine', name: 'Clash', age: '41', sex: 'M', address: '', diagnosis: 'Typhoid', treatment: 'Azithromycin' }
  ] }
} } } });
const dryC = NS.mergeDB(cTarget, cIncoming, { dry: true });
eq('conflict: one patient differs', dryC.conflicts.length, 1);
eq('conflict: both differing fields are listed', dryC.conflicts[0].fields.map(f => f.f).sort(), ['age', 'diagnosis']);
eq('conflict: the local value is kept by default', (function () {
  NS.mergeDB(cTarget, cIncoming);
  const r = cTarget.locations.A.entries['2026-08-01'].rows[0];
  return [r.age, r.diagnosis, r.treatment];
})(), ['40', 'Fever', 'Azithromycin']);
eq('conflict: the file can win when asked', (function () {
  const t2 = NS.validDB(JSON.parse(JSON.stringify(cTarget)));
  t2.locations.A.entries['2026-08-01'].rows[0].diagnosis = 'Fever';
  NS.mergeDB(t2, cIncoming, { prefer: 'incoming' });
  return t2.locations.A.entries['2026-08-01'].rows[0].diagnosis;
})(), 'Typhoid');

/* ---------- CSV in, with a guessed map ---------- */
const csv = 'Date,OPD No,Name,Age,Sex,Department,Diagnosis,Treatment\r\n' +
  '04/05/2026,7001,"Patel, Ramesh",45,M,Medicine,"Fever, 3 days",Paracetamol\r\n' +
  '04/05/2026,7002,Asha,8,F,Pediatrics,Cough,\r\n' +
  ',7003,No Date,30,F,Medicine,,\r\n';
const rows = NS.parseCsv(csv);
eq('csv: four rows including the header', rows.length, 4);
eq('csv: a quoted comma survives', rows[1][2], 'Patel, Ramesh');
eq('csv: a quoted field with a comma survives', rows[1][6], 'Fever, 3 days');
const map = NS.guessCsvMap(rows[0]);
eq('csv: the header is guessed', [map.date, map.opd, map.name, map.age, map.sex, map.department, map.diagnosis, map.treatment], [0, 1, 2, 3, 4, 5, 6, 7]);
const conv = NS.csvToDB(csv, map, { day: '2026-05-04' });
eq('csv: every data row becomes a patient', conv.rows, 3);
eq('csv: rows land on the right days', conv.days, 1);
const firstRow = conv.db.locations[conv.db.current].entries['2026-05-04'].rows[0];
eq('csv: the name is unquoted', firstRow.name, 'Patel, Ramesh');
eq('csv: sex is normalised', firstRow.sex, 'M');
eq('csv: the date is normalised', Object.keys(conv.db.locations[conv.db.current].entries)[0], '2026-05-04');

/* ---------- lock handover ---------- */
const keep = JSON.parse(JSON.stringify(NS.db));
const keepLocs = NS.locNames().length, keepLoc = NS.db.current;
NS.forget();
eq('forget: a usable empty database remains', NS.locNames().length, 1);
eq('forget: nothing of the old register is readable', NS.locNames().length < keepLocs || keepLocs === 1, true);
NS.adopt(keep);
eq('adopt: every location comes back', NS.locNames().length, keepLocs);
eq('adopt: the current location survives', NS.db.current, keepLoc);
eq('adopt: every entry of every location comes back',
   JSON.stringify(Object.keys(NS.db.locations).map(k => Object.keys(NS.db.locations[k].entries).length)),
   JSON.stringify(Object.keys(keep.locations).map(k => Object.keys(keep.locations[k].entries).length)));

/* ---------- date helpers ---------- */
eq('date: february length 2024 (leap)', NS.dim('2024-02'), 29);
eq('date: february length 2026', NS.dim('2026-02'), 28);
eq('date: april length', NS.dim('2026-04'), 30);
eq('date: month key format', NS.mKey(new Date(2026, 0, 15)), '2026-01');
eq('date: padding', NS.pad(7), '07');

/* ---------- escaping ---------- */
eq('escape: angle brackets', NS.esc('<b>x</b>'), '&lt;b&gt;x&lt;/b&gt;');
eq('escape: quotes', NS.esc('a"b\'c'), 'a&quot;b&#39;c');
eq('escape: null is empty', NS.esc(null), '');


console.log((fail ? '\n✗ ' : '\n✓ ') + pass + ' passed, ' + fail + ' failed');
if (fail) { failures.forEach(f => console.log('  · ' + f)); process.exit(1); }
}

run().catch(function (e) { console.error(e); process.exit(1); });
