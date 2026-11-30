// 앱데이터 한 칸 5만 자 한계 → 여러 줄로 나눠 저장 · 합쳐 읽기 시험 (가짜 시트로 · node로 실행)
// 실행: node apps-script/test/appdata_chunks.test.js
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');

const LIMIT = 50000;
function makeSheet(rows) {
  // 진짜 시트처럼: 한 칸 5만 자 넘으면 거절 · 숫자처럼 보이면 숫자로 · '='로 시작하면 수식
  const conv = function (v) {
    if (typeof v !== 'string') return v;
    if (v.length > LIMIT) throw new Error('셀당 최대 50000자를 초과합니다');
    if (v[0] === '=') return '#ERROR!';
    if (/^-?\d+(\.\d+)?$/.test(v)) return Number(v);
    return v;
  };
  return {
    rows: rows,
    getDataRange: function () { const r = rows; return { getValues: function () { return r.map(function (x) { return x.slice(); }); } }; },
    getRange: function (r, c) { return { setValue: function (v) { rows[r - 1][c - 1] = conv(v); return this; }, setNumberFormat: function () { return this; } }; },
    appendRow: function (a) { rows.push(a.map(conv)); },
    getLastRow: function () { return rows.length; },
  };
}

function load(sheet) {
  const ss = { getSheetByName: function (n) { return n === '앱데이터' ? sheet : null; }, insertSheet: function () { return sheet; } };
  const ctx = {
    SpreadsheetApp: { getActiveSpreadsheet: function () { return ss; }, openById: function () { return ss; } },
    LockService: { getScriptLock: function () { return { waitLock: function () {}, releaseLock: function () {} }; } },
    ContentService: { MimeType: { JSON: 'json' }, createTextOutput: function (s) { return { setMimeType: function () { return this; }, getContent: function () { return s; } }; } },
    PropertiesService: { getScriptProperties: function () { return { getProperty: function () { return null; }, setProperty: function () {} }; } },
    Logger: { log: function () {} },
    Utilities: {},
    console: console,
  };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'WebappAPI.js'), 'utf8'), ctx);
  ctx.ss = ss;
  return ctx;
}

function getAppData(g) {
  const out = JSON.parse(g.doGet({ parameter: { mode: 'appdata' } }).getContent());
  assert.strictEqual(out.ok, true, JSON.stringify(out).slice(0, 300));
  return out.appData;
}
function maxCell(sheet) { return Math.max.apply(null, sheet.rows.map(function (r) { return String(r[1]).length; })); }
function post(g, body) { return JSON.parse(g.doPost({ postData: { contents: JSON.stringify(body) } }).getContent()); }

let n = 0;
function test(name, fn) { fn(); n++; console.log('ok -', name); }

const big = function (len, ch) { let s = ''; while (s.length < len) s += ch; return s.slice(0, len); };

test('예전 모양(한 줄)도 그대로 읽음', function () {
  const sh = makeSheet([['key', 'value'], ['stickies', JSON.stringify({ a: { text: '안녕' } })], ['todos', '{"2026-12-01":[]}']]);
  const g = load(sh);
  const ad = getAppData(g);
  assert.deepStrictEqual(ad.stickies, { a: { text: '안녕' } });
  assert.deepStrictEqual(ad.todos, { '2026-12-01': [] });
});

test('스티커 합계 11만 자 → 여러 줄로 저장 · 합쳐서 같게 읽힘 · 칸마다 5만 자 이하', function () {
  const sh = makeSheet([['key', 'value'], ['stickies', JSON.stringify({ a: { text: '작은 메모' } })], ['manualBlocks', '{}']]);
  const g = load(sh);
  const t1 = big(60000, '가나다 123 =SUM(A1) '), t2 = big(50000, '0123456789');
  const r = post(g, { ops: [
    { t: 'patch', k: 'stickies', p: ['b'], v: { text: t1, created: 1 } },
    { t: 'patch', k: 'stickies', p: ['c'], v: { text: t2, created: 2 } },
  ] });
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.ok(maxCell(sh) <= LIMIT, '칸 하나 ' + maxCell(sh));
  const names = sh.rows.map(function (x) { return x[0]; });
  assert.ok(names.indexOf('stickies#2') > 0 && names.indexOf('stickies#3') > 0, names.join(','));
  const ad = getAppData(g);
  assert.strictEqual(ad.stickies.b.text, t1);
  assert.strictEqual(ad.stickies.c.text, t2);
  assert.strictEqual(ad.stickies.a.text, '작은 메모');
  assert.deepStrictEqual(ad.manualBlocks, {});
  assert.ok(!('stickies#2' in ad), '조각이 따로 키로 보이면 안 됨');
  assert.strictEqual(JSON.stringify(g.readAppDataObj(g.ss).stickies), JSON.stringify(ad.stickies), '폰 위젯 요약도 같은 값');
});

test('조각이 숫자·수식처럼 시작해도 안 깨짐', function () {
  const sh = makeSheet([['key', 'value']]);
  const g = load(sh);
  const rowOf = {};
  const s1 = big(45000, 'x') + '12345', s2 = big(45000, 'y') + '=SUM(1)';
  g.writeAppVal(sh, rowOf, 'k1', s1);
  g.writeAppVal(sh, rowOf, 'k2', s2);
  const raw = g.appRows(sh.getDataRange().getValues()).raw;
  assert.strictEqual(raw.k1, s1);
  assert.strictEqual(raw.k2, s2);
});

test('다시 짧아지면 남는 조각 칸은 비움 · 다시 길어지면 그 줄 다시 씀', function () {
  const sh = makeSheet([['key', 'value'], ['stickies', '{}']]);
  const g = load(sh);
  post(g, { ops: [{ t: 'patch', k: 'stickies', p: ['b'], v: { text: big(120000, '긴') } }] });
  const rows0 = sh.rows.length;
  post(g, { ops: [{ t: 'patch', k: 'stickies', p: ['b'], v: null }] });       // 큰 메모 삭제
  const ad = getAppData(g);
  assert.deepStrictEqual(ad.stickies, {});
  assert.strictEqual(sh.rows.filter(function (x) { return /^stickies#/.test(x[0]); }).every(function (x) { return x[1] === ''; }), true);
  post(g, { ops: [{ t: 'patch', k: 'stickies', p: ['d'], v: { text: big(100000, '다') } }] });
  assert.strictEqual(sh.rows.length, rows0, '줄이 계속 늘지 않음');
  assert.strictEqual(getAppData(g).stickies.d.text, big(100000, '다'));
});

test('웹앱 통째 저장(key/value)도 길면 나눠서', function () {
  const sh = makeSheet([['key', 'value']]);
  const g = load(sh);
  const v = { x: big(70000, '웹') };
  const r = post(g, { key: 'see', value: v });
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.ok(maxCell(sh) <= LIMIT);
  assert.deepStrictEqual(getAppData(g).see, v);
});

test('한 줄짜리 키 이름에 #이 들어가도 (짝 없는 조각) 그냥 키로', function () {
  const sh = makeSheet([['key', 'value'], ['memo#2', '"혼자"']]);
  const g = load(sh);
  assert.strictEqual(getAppData(g)['memo#2'], '혼자');
});

console.log(n + '개 통과');
