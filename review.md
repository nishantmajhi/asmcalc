# asmcalc: review and cleanup record

Cleanup pass of 2026-11-28 (the Done-folder pass), branch `cleanup/2026-11-28`,
done 2026-12-03 to 2026-12-04. New project: imported from `asmcalc-main.zip`
into the new top-level `Assembly/` folder. Nothing pushed.

## Live consequences

None. No credentials anywhere in the project, nothing deployed, no remote.

## What it is

A calculator that boots on bare x86 hardware, in NASM: a 16-bit BIOS build
in the boot sectors and 32/64-bit UEFI builds on a FAT partition, all in one
disk image, sharing one calculator core (`src/core.inc`).

## Decisions the author made

- **`build/` is build output, not release artefacts** (asked 2026-12-03).
  The zip's prebuilt `BOOTX64.EFI`, `BOOTIA32.EFI` and 16 MB `calc.img` were
  copied into the working tree but never committed; `build/` is gitignored.
- **NASM, mtools and QEMU installed** into the existing MSYS2 at
  `D:\dev-tools\msys64` (ucrt64 packages `nasm` 3.02, `mtools` 4.0.49, `qemu`
  11.1.2, which ships the edk2/OVMF firmware in `ucrt64\share\qemu`).

## Bugs fixed

1. **Results of exactly 12 integer digits showed `Error`.** The README says
   numbers hold 12 digits before the point, and 12 can be typed, but the
   range check was `|x| < 999999999999`, so `999999999999 + 0`,
   `999999999998 + 1` and `999999999999.5 * 1` all gave `Error`, as did
   `M+` of a 12-digit number. The display itself (scale by 10^6, `fbstp`
   into 18 BCD digits) can show anything up to 999999999999.999999. The check
   now asks exactly what the display needs: `round(|x| * 10^6) < 10^18`,
   using the same rounding as `fbstp`, so a value is an error if and only if
   it cannot be printed. Five tests in `calc.test.js` failed against the
   original code and pass now, on all three builds.

## Verified against the README (and found right)

Everything else the README claims was checked by booting the image and typing
into it, on BIOS, x64 UEFI and IA32 UEFI: precedence, right-to-left `^`,
8-deep brackets (a ninth `(` is ignored), `=` closing open brackets, roots
via `^`, the negative-base rule, divide by zero, overflow (including
part-way through an expression), 12+6 digit entry limits, DEL/Backspace/
Delete, `C` keeping memory and history, `M+`/`MR`/the `M` flag and the
memory-clearing sequence, 6-entry history newest first, arrow keys with
wrap-around, Enter/Space pressing the highlight, and Esc (BIOS reboots; UEFI
exits to the firmware, which in QEMU shows the edk2 setup page).

Reading `core.inc` instruction by instruction also found the FPU stack
balanced on every path (an imbalance would surface as NaN after eight
operations), and the `fdivp`/`fsubp`/`fdivrp` operand orders correct for
NASM's Intel semantics.

## Build reproducibility (checked 2026-12-03)

A fresh build with NASM 3.02 against the zip's prebuilt files:

- `BOOTX64.EFI`, `BOOTIA32.EFI`: byte-identical.
- `bios.bin` (the first 5632 bytes of `calc.img`): two instructions differ,
  at 0x382 and 0x95D. Each is a 32-bit-address, 32-bit-operand instruction in
  16-bit code, and the two NASM versions emit its prefixes in opposite order
  (`66 67` in the zip, `67 66` now). Same instruction, same length.
- `calc.img`: also differs in FAT metadata only: the OEM name (mtools
  version, `MTOO4043` vs `MTOO4049`), the volume serial number and the
  directory-entry timestamps. `build.test.js` checks that two builds give
  identical programs, and that the image contains exactly those programs; it
  does not compare raw image bytes. Making the image reproducible would need
  `mformat -N` and fixed timestamps in `build.sh`; left alone as not needed.

## Tests

None before. Now 206, all passing (191 pass and 15 fail against the original
code: the five range-boundary cases on each build). Run with `node --test --test-concurrency=1 "tests/*.test.js"`
(Node 22+, with `sh`, `nasm`, mtools and QEMU on `PATH`):

- `build.test.js` (6): runs `build.sh`; boot sector, partition table, both PE
  headers, image layout and contents, reproducibility.
- `calc.test.js` (193: 64 on each build, plus a colour check under BIOS):
  boots each build headless in QEMU and drives it with PS/2 key presses over
  QMP. BIOS screens are read from VGA memory
  (`pmemsave 0xB8000`), which also lets one test check the highlight
  colour. UEFI has no text memory; OVMF mirrors the console to the serial
  port as escape sequences, which `tests/lib/vt.js` replays into a grid.
- `harness.test.js` (7): the terminal emulator, screen parser and key map.

A target whose QEMU or firmware is missing is skipped with the reason, so
the suite still runs on a machine with only NASM.

The harness drives the real binaries; nothing is a port of the logic to
another language.

## Deliberately left alone

- **`+/-` then a digit starts a new number** (`5`, `+/-`, `3` gives `3`, not
  `-53`), and `+/-` after a closing bracket does nothing. Neither is
  documented as otherwise; both are UX choices, not bugs.
- **No implicit multiplication**: a digit or `(` right after `)` is ignored.
- **Intermediate overflow is an error** even when the final result would fit
  (`1000000 * 1000000 / 1000000`). The README says overflow shows `Error`;
  this is consistent with it.
- **Value stack of 32 and operator stack of 40** entries: a long `^` chain can
  exceed them and gives `Error`. Undocumented and unreachable in practice.
- `0^0` is 1, the usual convention.
- Layout, colours, strings and key behaviour unchanged.

## Notes for whoever is next

- On Windows, run the suite with `D:\dev-tools\msys64\ucrt64\bin` at the end
  of `PATH` (after Git's tools, so Git Bash's `sh`, `dd`, `wc` are used).
- The full suite takes about 6 minutes under TCG emulation, mostly the two
  UEFI boots and the per-key delays. Keys sent too fast are occasionally
  dropped when the machine is busy; the delay per key is 120 ms for that
  reason.
- `.gitattributes` pins LF: this machine has `core.autocrlf=true`, which
  would otherwise check `build.sh` out with CRLF and break it.

## Commits on `cleanup/2026-11-28`

```
f6d05d4 Import asmcalc from asmcalc-main.zip
5b3bfff Ignore the whole build/ directory and pin LF line endings
5ad1831 Add a test suite that boots the real image in QEMU
5a6c8b4 Let results with 12 digits before the point be shown
24a2912 Rewrite the README from what the code and the tests show
d5fbd2c Add the author's personal-use licence
```

plus the commit adding this file. `main` holds only the import.
