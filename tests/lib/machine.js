// Boots build/calc.img in QEMU and drives the calculator like a person would:
// key presses go in through the emulated PS/2 keyboard (QMP send-key), and
// the screen is read back from the machine itself.
//
//   bios  qemu-system-i386, SeaBIOS.  The screen is VGA text memory at
//         0xB8000, dumped with QMP pmemsave: characters and colours exactly.
//   x64   qemu-system-x86_64 with the edk2 (OVMF) firmware QEMU ships.
//   ia32  qemu-system-i386 with the 32-bit edk2 firmware.
//         UEFI has no text memory; the firmware draws its console on the
//         serial port too, so the serial stream is replayed into a terminal
//         emulator (vt.js).  Box-drawing characters arrive as ASCII there.

'use strict';

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { Terminal } = require('./vt');

const ROOT = path.resolve(__dirname, '..', '..');
const IMAGE = path.join(ROOT, 'build', 'calc.img');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function which(name) {
  const exts = process.platform === 'win32' ? ['.exe', ''] : [''];
  for (const dir of (process.env.PATH || '').split(path.delimiter)) {
    for (const ext of exts) {
      const p = path.join(dir, name + ext);
      if (dir && fs.existsSync(p)) return p;
    }
  }
  return null;
}

// edk2 firmware files ship with QEMU: <prefix>/share/qemu on MSYS2 and
// Linux, <install dir>/share on the Windows installer.  OVMF_DIR overrides.
function firmware(file) {
  const qemu = which('qemu-system-x86_64') || which('qemu-system-i386');
  const dirs = [process.env.OVMF_DIR];
  if (qemu) {
    const bin = path.dirname(qemu);
    dirs.push(path.join(bin, '..', 'share', 'qemu'), path.join(bin, 'share'));
  }
  dirs.push('/usr/share/qemu', '/usr/local/share/qemu');
  for (const d of dirs) {
    if (d && fs.existsSync(path.join(d, file))) return path.join(d, file);
  }
  return null;
}

const TARGETS = {
  bios: { qemu: 'qemu-system-i386', code: null },
  x64: { qemu: 'qemu-system-x86_64', code: 'edk2-x86_64-code.fd' },
  ia32: { qemu: 'qemu-system-i386', code: 'edk2-i386-code.fd' },
};

// Why a target cannot run here, or null if it can.
function missing(target) {
  const t = TARGETS[target];
  if (!which(t.qemu)) return `${t.qemu} is not on PATH`;
  if (t.code && !firmware(t.code)) return `${t.code} not found (set OVMF_DIR)`;
  if (t.code && !firmware('edk2-i386-vars.fd')) return 'edk2-i386-vars.fd not found (set OVMF_DIR)';
  if (!fs.existsSync(IMAGE)) return 'build/calc.img does not exist (run build.sh)';
  return null;
}

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.unref();
    s.on('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

async function connect(port, deadline) {
  for (;;) {
    try {
      return await new Promise((resolve, reject) => {
        const sock = net.connect(port, '127.0.0.1');
        sock.once('connect', () => resolve(sock));
        sock.once('error', reject);
      });
    } catch (e) {
      if (Date.now() > deadline) throw e;
      await sleep(100);
    }
  }
}

// --- QMP (QEMU's JSON control protocol) ---
class Qmp {
  constructor(sock) {
    this.sock = sock;
    this.buf = '';
    this.waiting = [];
    this.closed = false;
    sock.setEncoding('utf8');
    sock.on('close', () => {
      this.closed = true;
      for (const w of this.waiting.splice(0)) w.reject(new Error('QEMU closed the QMP connection'));
    });
    sock.on('data', (d) => {
      this.buf += d;
      let nl;
      while ((nl = this.buf.indexOf('\n')) >= 0) {
        const line = this.buf.slice(0, nl).trim();
        this.buf = this.buf.slice(nl + 1);
        if (!line) continue;
        const msg = JSON.parse(line);
        if ('return' in msg || 'error' in msg) {
          const w = this.waiting.shift();
          if (w) (msg.error ? w.reject(new Error(msg.error.desc)) : w.resolve(msg.return));
        }
      }
    });
  }

  cmd(execute, args) {
    return new Promise((resolve, reject) => {
      if (this.closed) return reject(new Error('QEMU closed the QMP connection'));
      this.waiting.push({ resolve, reject });
      const m = { execute };
      if (args) m.arguments = args;
      this.sock.write(JSON.stringify(m) + '\n');
    });
  }
}

// --- keys ---
const SHIFTED = { '+': 'equal', '*': '8', '^': '6', '(': '9', ')': '0' };
const PLAIN = { '.': 'dot', '-': 'minus', '/': 'slash', '=': 'equal', ' ': 'spc' };
const NAMED = {
  up: 'up', down: 'down', left: 'left', right: 'right', esc: 'esc',
  enter: 'ret', space: 'spc', bksp: 'backspace', del: 'delete', tab: 'tab',
};

// "12+{up}C" -> [['1'], ['2'], ['shift','equal'], ['up'], ['shift','c']]
function parseKeys(seq) {
  const out = [];
  for (let i = 0; i < seq.length; i++) {
    const ch = seq[i];
    if (ch === '{') {
      const end = seq.indexOf('}', i);
      const name = seq.slice(i + 1, end);
      if (!NAMED[name]) throw new Error(`unknown key {${name}}`);
      out.push([NAMED[name]]);
      i = end;
    } else if (/[0-9a-z]/.test(ch)) out.push([ch]);
    else if (/[A-Z]/.test(ch)) out.push(['shift', ch.toLowerCase()]);
    else if (SHIFTED[ch]) out.push(['shift', SHIFTED[ch]]);
    else if (PLAIN[ch]) out.push([PLAIN[ch]]);
    else throw new Error(`no key for ${JSON.stringify(ch)}`);
  }
  return out;
}

// --- reading the calculator's screen ---
// CP437 codes the calculator draws, for readable failure messages.
const CP437 = {
  0x10: '►', 0x11: '◄', 0x18: '↑', 0x19: '↓', 0x1a: '→', 0x1b: '←',
  0xb3: '│', 0xb4: '┤', 0xbb: '╗', 0xbc: '╝', 0xbf: '┐', 0xc0: '└', 0xc4: '─',
  0xc7: '╟', 0xc8: '╚', 0xc9: '╔', 0xcd: '═', 0xcf: '╧', 0xd1: '╤', 0xd9: '┘',
  0xda: '┌', 0xba: '║',
};

const LABELS = [
  'MR', 'M+', 'DEL', 'C', '(', ')', '^', '/', '7', '8', '9', '*',
  '4', '5', '6', '-', '1', '2', '3', '+', '+/-', '0', '.', '=',
];

// Layout constants from core.inc, relative to the frame's top left corner.
const L = {
  panel: 12, // " Calculator " starts this many columns right of the corner
  disp: 2, dispW: 33, exprRow: 3, valRow: 4, tapeRow: 8, tapeLines: 12,
  keyX: 39, keyY: 2,
};

function parseScreen(lines) {
  const row = lines.findIndex((l) => l.includes(' Calculator '));
  if (row < 0) return null;
  const left = lines[row].indexOf(' Calculator ') - L.panel;
  const slice = (r, c, w) => (lines[row + r] || '').slice(left + c, left + c + w);
  const expr = slice(L.exprRow, L.disp, L.dispW);
  const tape = [];
  for (let i = 0; i < L.tapeLines; i++) tape.push(slice(L.tapeRow + i, L.disp, L.dispW).trim());
  let selected = null;
  for (let k = 0; k < 24; k++) {
    const x = L.keyX + (k % 4) * 8 + 1;
    const y = L.keyY + Math.floor(k / 4) * 3 + 1;
    const ch = slice(y, x, 1);
    if (ch === '►' || ch === '>') selected = LABELS[k];
  }
  return {
    origin: { row, col: left },
    memory: expr[1] === 'M',
    expr: expr.slice(2).trim(),
    value: slice(L.valRow, L.disp, L.dispW).trim(),
    tape,
    selected,
  };
}

class Machine {
  constructor(target) {
    this.target = target;
    this.lastOutput = Date.now();
    this.exited = false;
  }

  static async boot(target, { timeout = 180000 } = {}) {
    const m = new Machine(target);
    await m.start(timeout);
    return m;
  }

  async start(timeout) {
    const t = TARGETS[this.target];
    this.tmp = fs.mkdtempSync(path.join(os.tmpdir(), `asmcalc-${this.target}-`));
    const qmpPort = await freePort();
    const args = [
      '-display', 'none', '-no-reboot', '-nic', 'none', '-m', '256',
      '-drive', `format=raw,file=${IMAGE},snapshot=on`,
      '-qmp', `tcp:127.0.0.1:${qmpPort},server=on,wait=off`,
    ];
    let serialPort = null;
    if (t.code) {
      const vars = path.join(this.tmp, 'vars.fd');
      fs.copyFileSync(firmware('edk2-i386-vars.fd'), vars);
      serialPort = await freePort();
      args.push(
        '-drive', `if=pflash,format=raw,readonly=on,file=${firmware(t.code)}`,
        '-drive', `if=pflash,format=raw,file=${vars}`,
        '-serial', `tcp:127.0.0.1:${serialPort},server=on,wait=on`,
      );
    } else {
      args.push('-serial', 'none');
    }
    this.proc = spawn(which(t.qemu), args, { stdio: ['ignore', 'ignore', 'pipe'] });
    this.stderr = '';
    this.proc.stderr.on('data', (d) => { this.stderr += d; });
    this.exitPromise = new Promise((r) => this.proc.on('exit', (code) => { this.exited = true; r(code); }));

    const deadline = Date.now() + 90000; // slow when other emulators share the machine
    if (serialPort) {
      this.term = new Terminal();
      this.serial = await connect(serialPort, deadline);
      this.serial.on('data', (d) => { this.term.write(d); this.lastOutput = Date.now(); });
      this.serial.on('error', () => {});
    }
    this.qmp = new Qmp(await connect(qmpPort, deadline));
    this.qmp.sock.on('error', () => {});
    await this.qmp.cmd('qmp_capabilities');

    const end = Date.now() + timeout;
    for (;;) {
      const s = await this.screen();
      if (s && s.value === '0' && s.selected === '=') break;
      if (this.exited) throw new Error(`QEMU exited: ${this.stderr}`);
      if (Date.now() > end) throw new Error(`calculator did not start:\n${(await this.lines()).join('\n')}`);
      await sleep(250);
    }
    await this.settle();
  }

  async lines() {
    if (this.term) return this.term.lines();
    const file = path.join(this.tmp, 'vga.bin');
    await this.qmp.cmd('pmemsave', { val: 0xb8000, size: 4000, filename: file.replace(/\\/g, '/') });
    const mem = fs.readFileSync(file);
    this.vga = mem;
    const out = [];
    for (let r = 0; r < 25; r++) {
      let s = '';
      for (let c = 0; c < 80; c++) {
        const b = mem[(r * 80 + c) * 2];
        s += b >= 0x20 && b < 0x7f ? String.fromCharCode(b) : CP437[b] || '?';
      }
      out.push(s);
    }
    return out;
  }

  // VGA colour attribute at a cell (BIOS only).
  attr(row, col) {
    return this.vga[(row * 80 + col) * 2 + 1];
  }

  async screen() {
    return parseScreen(await this.lines());
  }

  // Wait until the guest has finished reacting to the last key.
  async settle() {
    if (this.term) {
      const start = Date.now();
      while (Date.now() - this.lastOutput < 400 || Date.now() - start < 200) await sleep(50);
      return;
    }
    let prev = null;
    let same = 0;
    while (same < 2) {
      await sleep(100);
      const cur = (await this.lines()).join('\n');
      same = cur === prev ? same + 1 : 0;
      prev = cur;
    }
  }

  // Type keys without waiting for the screen (for keys that end the program).
  async send(seq) {
    for (const combo of parseKeys(seq)) {
      await this.qmp.cmd('send-key', {
        keys: combo.map((k) => ({ type: 'qcode', data: k })),
        'hold-time': 40,
      });
      await sleep(120);
    }
  }

  async press(seq) {
    await this.send(seq);
    await this.settle();
    return this.screen();
  }

  async stop() {
    if (!this.exited) {
      try { await this.qmp.cmd('quit'); } catch { /* already gone */ }
      await Promise.race([this.exitPromise, sleep(5000)]);
      if (!this.exited) this.proc.kill();
    }
    this.serial?.destroy();
    this.qmp?.sock.destroy();
    fs.rmSync(this.tmp, { recursive: true, force: true });
  }
}

module.exports = { Machine, missing, parseKeys, parseScreen, which, ROOT, IMAGE, sleep };
