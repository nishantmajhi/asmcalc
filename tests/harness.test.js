// Checks for the test harness itself, so that a failure in calc.test.js
// means the calculator and not the screen reader.  Needs nothing but Node.

'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Terminal } = require('./lib/vt');
const { parseKeys, parseScreen } = require('./lib/machine');

test('terminal: cursor positioning, colours ignored, clear screen', () => {
  const t = new Terminal(5, 20);
  t.write('junk\x1b[2J\x1b[0m\x1b[37m\x1b[44m\x1b[02;04Hab\x1b[1;1Hz');
  assert.deepEqual(t.lines().map((l) => l.trimEnd()), ['z', '   ab', '', '', '']);
});

test('terminal: sequences and UTF-8 split across writes', () => {
  const t = new Terminal(3, 10);
  const bytes = Buffer.from('\x1b[2;3H═x', 'utf8');
  for (const b of bytes) t.write(Buffer.from([b]));
  assert.equal(t.lines()[1], '  ═x      ');
});

test('terminal: relative moves, erase to end of line, CR LF', () => {
  const t = new Terminal(3, 10);
  t.write('abcdef\x1b[3D\x1b[K\r\nxy\x1b[A\x1b[2CQ');
  assert.deepEqual(t.lines().map((l) => l.trimEnd()), ['abc Q', 'xy', '']);
});

test('keys: typed characters become PS/2 key presses', () => {
  assert.deepEqual(parseKeys('1+(N){up}c^.'), [
    ['1'], ['shift', 'equal'], ['shift', '9'], ['shift', 'n'], ['shift', '0'],
    ['up'], ['c'], ['shift', '6'], ['dot'],
  ]);
  assert.throws(() => parseKeys('{nope}'));
});

// A screen laid out the way core.inc draws it, frame corner at (row 2, col 3).
function fakeScreen({ expr = '', value = '0', mem = false, tape = [], sel = 23 }) {
  const lines = Array.from({ length: 25 }, () => Array(80).fill(' '));
  const put = (r, c, s) => [...s].forEach((ch, i) => { lines[r][c + i] = ch; });
  put(2, 15, ' Calculator ');
  put(5, 5, ` ${mem ? 'M' : ' '}${expr.padStart(29)} `);
  put(6, 5, `${value.padStart(32)} `);
  tape.forEach((t, i) => put(10 + i, 5, t));
  put(2 + 2 + Math.floor(sel / 4) * 3 + 1, 3 + 39 + (sel % 4) * 8 + 1, '►');
  return lines.map((l) => l.join(''));
}

test('screen: reads display, memory flag, history and selection', () => {
  const s = parseScreen(fakeScreen({ expr: '2*(3+', value: '4', mem: true, tape: ['1+1', '              = 2'], sel: 0 }));
  assert.equal(s.expr, '2*(3+');
  assert.equal(s.value, '4');
  assert.equal(s.memory, true);
  assert.deepEqual(s.tape.slice(0, 3), ['1+1', '= 2', '']);
  assert.equal(s.selected, 'MR');
  assert.deepEqual(s.origin, { row: 2, col: 3 });
});

test('screen: the frame may be anywhere (UEFI centres it)', () => {
  const lines = fakeScreen({ value: '7' }).map((l) => '          ' + l);
  lines.unshift('', '', '');
  const s = parseScreen(lines);
  assert.equal(s.value, '7');
  assert.equal(s.selected, '=');
  assert.deepEqual(s.origin, { row: 5, col: 13 });
});

test('screen: no calculator, no reading', () => {
  assert.equal(parseScreen(['Shell>']), null);
});
