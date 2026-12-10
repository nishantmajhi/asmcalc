// Builds with build.sh and checks what comes out: the boot sector and its
// partition table, the two hand-written PE headers, the disk image layout,
// and that building twice gives the same bytes.
//
// Needs sh, nasm and mtools on PATH.

'use strict';

const { test, before } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { which, ROOT } = require('./lib/machine');

const BUILD = path.join(ROOT, 'build');
const PART_START = 2048;
const PART_SECTORS = 30720;
const IMG = (f) => path.join(BUILD, f);

const need = ['sh', 'nasm', 'mformat', 'mcopy', 'mmd'].filter((t) => !which(t));
const skip = need.length ? `not on PATH: ${need.join(', ')}` : false;

const build = () => execFileSync('sh', ['build.sh'], { cwd: ROOT, stdio: 'pipe' });
const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');

before(() => { if (!skip) build(); });

test('the BIOS build is a boot sector plus at most 17 sectors', { skip }, () => {
  const bin = fs.readFileSync(IMG('bios.bin'));
  assert.equal(bin.length % 512, 0);
  assert.ok(bin.length <= 18 * 512, `${bin.length} bytes`);
  assert.equal(bin.readUInt16LE(510), 0xaa55);
  assert.equal(bin[0], 0xeb, 'starts with a short jump');
  // The int 13h read in the boot sector: mov ax, 0x0200 | sectors
  const sectors = bin.length / 512 - 1;
  assert.ok(bin.includes(Buffer.from([0xb8, sectors, 0x02])), 'reads exactly the stage-2 sectors');
});

test('the partition table describes one active EFI system partition', { skip }, () => {
  const e = fs.readFileSync(IMG('bios.bin')).subarray(0x1be, 0x1ce);
  assert.equal(e[0], 0x80);
  assert.equal(e[4], 0xef);
  assert.equal(e.readUInt32LE(8), PART_START);
  assert.equal(e.readUInt32LE(12), PART_SECTORS);
  const rest = fs.readFileSync(IMG('bios.bin')).subarray(0x1ce, 0x1fe);
  assert.ok(rest.every((b) => b === 0), 'other three entries empty');
});

for (const [file, machine, magic] of [['BOOTX64.EFI', 0x8664, 0x20b], ['BOOTIA32.EFI', 0x14c, 0x10b]]) {
  test(`${file} has a valid PE header for an EFI application`, { skip }, () => {
    const b = fs.readFileSync(IMG(file));
    assert.equal(b.toString('latin1', 0, 2), 'MZ');
    const pe = b.readUInt32LE(0x3c);
    assert.equal(b.toString('latin1', pe, pe + 4), 'PE\0\0');
    assert.equal(b.readUInt16LE(pe + 4), machine);
    const opt = pe + 24;
    assert.equal(b.readUInt16LE(opt), magic);
    assert.equal(b.readUInt16LE(opt + 68), 10, 'subsystem: EFI application');
    const sizeOfImage = b.readUInt32LE(opt + 56);
    assert.equal(sizeOfImage, b.length, 'file is laid out exactly as loaded');
    const entry = b.readUInt32LE(opt + 16);
    assert.ok(entry >= 0x1000 && entry < sizeOfImage);
  });
}

test('the disk image holds the BIOS build in front and both EFI files in the FAT partition', { skip }, () => {
  const img = fs.readFileSync(IMG('calc.img'));
  assert.equal(img.length, (PART_START + PART_SECTORS) * 512);
  const bin = fs.readFileSync(IMG('bios.bin'));
  assert.ok(img.subarray(0, bin.length).equals(bin));
  const fat = img.subarray(PART_START * 512, PART_START * 512 + 512);
  assert.equal(fat.readUInt16LE(510), 0xaa55);
  assert.equal(fat.toString('latin1', 54, 62), 'FAT16   ');

  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'asmcalc-fat-'));
  try {
    for (const f of ['BOOTX64.EFI', 'BOOTIA32.EFI']) {
      // relative target: mtools reads "C:" in an absolute path as its own drive letter
      execFileSync('mcopy', ['-n', '-i', `${IMG('calc.img')}@@${PART_START * 512}`, `::/EFI/BOOT/${f}`, f], { cwd: out });
      assert.ok(fs.readFileSync(path.join(out, f)).equals(fs.readFileSync(IMG(f))), f);
    }
  } finally {
    fs.rmSync(out, { recursive: true, force: true });
  }
});

test('building twice gives byte-identical programs', { skip }, () => {
  const files = ['bios.bin', 'BOOTX64.EFI', 'BOOTIA32.EFI'];
  const first = files.map((f) => sha(IMG(f)));
  build();
  assert.deepEqual(files.map((f) => sha(IMG(f))), first);
});
