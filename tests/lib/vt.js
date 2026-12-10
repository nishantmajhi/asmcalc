// A small terminal emulator: enough of VT100/ANSI to rebuild the screen that
// the UEFI firmware's serial console draws.  OVMF mirrors the Simple Text
// Output protocol to the serial port as escape sequences, so replaying the
// serial stream into this grid gives the same text the calculator drew.

'use strict';

class Terminal {
  constructor(rows = 50, cols = 200) {
    this.rows = rows;
    this.cols = cols;
    this.clear();
    this.row = 0;
    this.col = 0;
    this.pending = Buffer.alloc(0);
  }

  clear() {
    this.cells = Array.from({ length: this.rows }, () => Array(this.cols).fill(' '));
  }

  put(ch) {
    if (this.row < this.rows && this.col < this.cols) this.cells[this.row][this.col] = ch;
    this.col++;
  }

  // Feed raw bytes from the serial port.  Incomplete escape sequences or
  // UTF-8 characters at the end are kept until the next call.
  write(chunk) {
    let buf = Buffer.concat([this.pending, Buffer.from(chunk)]);
    let i = 0;
    while (i < buf.length) {
      const b = buf[i];
      if (b === 0x1b) {
        const end = this.escape(buf, i);
        if (end < 0) break;
        i = end;
        continue;
      }
      if (b >= 0x80) {
        const len = b >= 0xf0 ? 4 : b >= 0xe0 ? 3 : b >= 0xc0 ? 2 : 1;
        if (i + len > buf.length) break;
        this.put(buf.subarray(i, i + len).toString('utf8'));
        i += len;
        continue;
      }
      if (b === 0x0d) this.col = 0;
      else if (b === 0x0a) this.row = Math.min(this.row + 1, this.rows - 1);
      else if (b === 0x08) this.col = Math.max(this.col - 1, 0);
      else if (b >= 0x20) this.put(String.fromCharCode(b));
      i++;
    }
    this.pending = buf.subarray(i);
  }

  // Interpret the escape sequence starting at buf[i]; return the index after
  // it, or -1 if it is not complete yet.
  escape(buf, i) {
    if (i + 1 >= buf.length) return -1;
    if (buf[i + 1] !== 0x5b) return i + 2; // ESC x: ignored
    let j = i + 2;
    while (j < buf.length && (buf[j] < 0x40 || buf[j] > 0x7e)) j++;
    if (j >= buf.length) return -1;
    const params = buf.subarray(i + 2, j).toString('latin1');
    const final = String.fromCharCode(buf[j]);
    const n = params.replace(/^\?/, '').split(';').map((p) => (p === '' ? NaN : Number(p)));
    const arg = (k, dflt) => (Number.isNaN(n[k]) || n[k] === undefined ? dflt : n[k]);
    switch (final) {
      case 'H':
      case 'f':
        this.row = arg(0, 1) - 1;
        this.col = arg(1, 1) - 1;
        break;
      case 'A': this.row = Math.max(this.row - arg(0, 1), 0); break;
      case 'B': this.row = Math.min(this.row + arg(0, 1), this.rows - 1); break;
      case 'C': this.col += arg(0, 1); break;
      case 'D': this.col = Math.max(this.col - arg(0, 1), 0); break;
      case 'J':
        if (arg(0, 0) === 2) this.clear();
        break;
      case 'K':
        for (let c = this.col; c < this.cols; c++) this.cells[this.row][c] = ' ';
        break;
      default: // colours (m), cursor visibility (h/l) and the rest: no text
        break;
    }
    return j + 1;
  }

  lines() {
    return this.cells.map((r) => r.join(''));
  }
}

module.exports = { Terminal };
