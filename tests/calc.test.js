// Boots the real disk image under each firmware and uses the calculator
// through its keyboard, checking what it puts on the screen.  Every
// behaviour the README describes is exercised here on all three builds.
//
// Needs QEMU (qemu-system-i386, qemu-system-x86_64) on PATH, with the edk2
// firmware files QEMU ships for the UEFI builds, and build/calc.img (run
// build.sh first, or run tests/build.test.js, which builds it).

'use strict';

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { Machine, missing, sleep } = require('./lib/machine');

// [keys, value shown, expression in the history (or undefined: no new entry)]
const CALCULATIONS = [
  ['12+7=', '19', '12+7'],
  ['10-4-3=', '3', '10-4-3'],
  ['6*7=', '42', '6*7'],
  ['100/8/5=', '2.5', '100/8/5'],
  // precedence: ^ before * / before + -
  ['2+3*4=', '14', '2+3*4'],
  ['2*3+4=', '10', '2*3+4'],
  ['2*3^2=', '18', '2*3^2'],
  ['20-2^3/4=', '18', '20-2^3/4'],
  // ^ groups right to left
  ['2^3^2=', '512', '2^3^2'],
  // brackets, and = closing the ones left open
  ['(2+3)*4=', '20', '(2+3)*4'],
  ['2*(3+(4-1))=', '12', '2*(3+(4-1))'],
  ['(2+3*(4=', '14', '(2+3*(4))'],
  // decimals, shown rounded to 6 places
  ['0.1+0.2=', '0.3', '0.1+0.2'],
  ['.5+1=', '1.5', '0.5+1'],
  ['1/3=', '0.333333', '1/3'],
  ['2/3=', '0.666667', '2/3'],
  ['1/8=', '0.125', '1/8'],
  // powers and roots
  ['2^10=', '1024', '2^10'],
  ['9^0.5=', '3', '9^0.5'],
  ['8^(1/3)=', '2', '8^(1/3)'],
  ['2^0.5=', '1.414214', '2^0.5'],
  ['2^(0-3)=', '0.125', '2^(0-3)'],
  ['2N^3=', '-8', '(-2)^3'],
  ['(0-1)^65=', '-1', '(0-1)^65'],
  ['(0-1)^100=', '1', '(0-1)^100'],
  ['0.5^70=', '0', '0.5^70'],
  ['0^0.5=', '0', '0^0.5'],
  // errors
  ['5/0=', 'Error', '5/0'],
  ['5/(2-2)=', 'Error', '5/(2-2)'],
  ['2N^0.5=', 'Error', '(-2)^0.5'],
  ['0^(0-1)=', 'Error', '0^(0-1)'],
  ['999999999999+1=', 'Error', '999999999999+1'],
  ['1000000*1000000=', 'Error', '1000000*1000000'],
  ['2^70=', 'Error', '2^70'],
  // the top of the range: 12 digits before the point, 6 after
  ['999999999999+0=', '999999999999', '999999999999+0'],
  ['999999999998+1=', '999999999999', '999999999998+1'],
  ['999999999999.5*1=', '999999999999.5', '999999999999.5*1'],
  ['999999999999.999999-0=', '999999999999.999999', '999999999999.999999-0'],
  ['999999999999N-0=', '-999999999999', '(-999999999999)-0'],
  ['999999999999.999999+0.000001=', 'Error', '999999999999.999999+0.000001'],
  // key handling
  ['5+*2=', '10', '5*2'], // a second operator replaces the first
  ['5+=', '5', '5'], // a dangling operator is dropped
  ['5N+3=', '-2', '(-5)+3'],
  ['2+3c4=', '4', undefined], // C (either case) starts over; a lone number is not a calculation
];

const ENTRY = [
  // [keys, what the display shows while typing]
  ['1234567890123', '123456789012'], // 12 digits before the point
  ['1.12345678', '1.123456'], // 6 after
  ['0007', '7'],
  ['..5', '0.5'],
  ['123{bksp}', '12'],
  ['123{del}{del}', '1'],
  ['1{bksp}', '0'],
  ['5N', '-5'],
  ['2+3*', '3'],
  ['7x', '7'], // keys the calculator does not use are ignored
];

function suite(target) {
  const why = missing(target);
  describe(`${target} build`, { skip: why || false }, () => {
    let m;
    const fresh = (keys) => m.press(`C${keys}`);

    before(async () => { m = await Machine.boot(target); });
    after(async () => { await m?.stop(); });

    it('starts with 0 on the display, no memory and an empty history, "=" selected', async () => {
      const s = await m.screen();
      assert.equal(s.value, '0');
      assert.equal(s.expr, '');
      assert.equal(s.memory, false);
      assert.deepEqual(s.tape, Array(12).fill(''));
      assert.equal(s.selected, '=');
    });

    for (const [keys, value, expr] of CALCULATIONS) {
      it(`${keys} -> ${value}`, async () => {
        const before = (await m.screen()).tape;
        const s = await fresh(keys);
        assert.equal(s.value, value);
        if (expr === undefined) {
          assert.deepEqual(s.tape, before, 'history unchanged');
        } else {
          assert.equal(s.tape[0], expr, 'expression on the first history line');
          assert.equal(s.tape[1], `= ${value}`, 'result below it');
        }
      });
    }

    for (const [keys, shown] of ENTRY) {
      it(`typing ${keys} shows ${shown}`, async () => {
        assert.equal((await fresh(keys)).value, shown);
      });
    }

    it('shows the expression so far above the number', async () => {
      const s = await fresh('2*(3+4');
      assert.equal(s.expr, '2*(3+');
      assert.equal(s.value, '4');
    });

    it('the result can be carried into the next calculation', async () => {
      await fresh('2+3=');
      const s = await m.press('*4=');
      assert.equal(s.value, '20');
      assert.equal(s.tape[0], '5*4');
    });

    it('any key clears an error and then does its job', async () => {
      assert.equal((await fresh('1/0=')).value, 'Error');
      assert.equal((await m.press('7')).value, '7');
    });

    it('brackets nest 8 deep and a ninth "(" is ignored', async () => {
      const s = await fresh('(((((((((2=');
      assert.equal(s.value, '2');
      assert.equal(s.tape[0], '((((((((2))))))))');
    });

    it('M+ adds to memory, MR recalls it, M shows while it is not zero', async () => {
      let s = await fresh('');
      assert.equal(s.memory, false);
      s = await m.press('5M');
      assert.equal(s.memory, true);
      s = await m.press('3m');
      s = await fresh('R');
      assert.equal(s.value, '8');
      s = await m.press('+1=');
      assert.equal(s.value, '9');
      s = await fresh('RNM'); // the README's way to clear memory
      assert.equal(s.memory, false);
      assert.equal((await fresh('R')).value, '0');
    });

    it('C keeps the memory and the history', async () => {
      await fresh('4M');
      const before = await fresh('6*7=');
      const s = await m.press('C');
      assert.equal(s.value, '0');
      assert.equal(s.memory, true);
      assert.deepEqual(s.tape, before.tape);
      await fresh('RNM');
    });

    it('the history keeps the last 6 calculations, newest first', async () => {
      let s;
      for (let i = 1; i <= 7; i++) s = await fresh(`${i}+${i}=`);
      assert.deepEqual(s.tape, [
        '7+7', '= 14', '6+6', '= 12', '5+5', '= 10',
        '4+4', '= 8', '3+3', '= 6', '2+2', '= 4',
      ]);
    });

    it('arrow keys move the highlight, wrapping at the edges; Enter and Space press it', async () => {
      await fresh('');
      let s = await m.press('{up}');
      assert.equal(s.selected, '+');
      s = await m.press('{right}');
      assert.equal(s.selected, '1');
      s = await m.press('{enter}');
      assert.equal(s.value, '1');
      // + . 5 =, walking between them
      s = await m.press('{left}{space}{down}{left}{enter}{up}{up}{left}{enter}{right}{right}{down}{down}{space}');
      assert.equal(s.selected, '=');
      assert.equal(s.value, '1.5');
      assert.equal(s.tape[0], '1+0.5');
      s = await m.press('{down}');
      assert.equal(s.selected, 'C');
      s = await m.press('{up}{right}');
      assert.equal(s.selected, '+/-');
      s = await m.press('{down}');
      assert.equal(s.selected, 'MR');
      await m.press('{up}{left}');
      assert.equal((await m.screen()).selected, '=');
    });

    if (target === 'bios') {
      it('draws the selected key white with a double outline', async () => {
        const s = await fresh('');
        const { row, col } = s.origin;
        assert.equal(m.attr(row + 17, col + 39 + 24), 0x7f, '= key outline');
        assert.equal(m.attr(row + 2, col + 39), 0x70, 'MR key outline');
      });

      it('Esc reboots the machine', async () => {
        await m.send('{esc}');
        const code = await Promise.race([m.exitPromise, sleep(10000).then(() => 'still running')]);
        assert.notEqual(code, 'still running', 'QEMU (-no-reboot) exits when the guest resets');
      });
    } else {
      it('Esc hands control back to the firmware', async () => {
        await m.press('{esc}');
        await sleep(2000);
        await m.settle();
        assert.equal(await m.screen(), null, 'calculator no longer on screen');
        assert.equal(m.exited, false, 'machine still running');
      });
    }
  });
}

suite('bios');
suite('x64');
suite('ia32');
