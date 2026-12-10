# asmcalc

![The calculator running under legacy BIOS in QEMU](screenshots/bios.png)

![The calculator running under 64-bit UEFI in QEMU](screenshots/uefi.png)

A calculator that boots on its own, with no operating system, written
entirely in x86 assembly (NASM). It looks like a firmware setup screen: a
display and a history on the left, a keypad on the right.

One 16 MiB disk image, `build/calc.img`, boots it on three kinds of PC:

| Machine | What runs |
| --- | --- |
| BIOS PC, or UEFI with legacy (CSM) boot; 386 with FPU or later | the 16-bit real-mode build in the first sectors of the disk |
| 64-bit UEFI PC | `EFI/BOOT/BOOTX64.EFI` on the disk's FAT partition |
| 32-bit UEFI PC (some tablets, early Intel Macs) | `EFI/BOOT/BOOTIA32.EFI` on the same partition |

All three are built from the same calculator source.

## Using it

```
 MR   M+   DEL   C
 (    )    ^     /
 7    8    9     *
 4    5    6     -
 1    2    3     +
 +/-  0    .     =
```

- The arrow keys move the highlight (wrapping at the edges); Enter or Space
  presses the highlighted key. It starts on `=`.
- Or type: `0`-`9`, `.`, `+ - * / ^ ( )`, `=` for the result, Backspace or
  Delete for `DEL`, `C` to clear, `N` for `+/-`, `M` for `M+`, `R` for `MR`
  (letters in either case).
- Esc leaves. Under BIOS the PC reboots; under UEFI the program exits back to
  the firmware, which tries its next boot option or shows its own menu (in
  QEMU, the edk2 setup page).

How it calculates:

- Usual precedence: `^` before `* /` before `+ -`. `^` groups right to left,
  so `2^3^2` is 512.
- Brackets nest up to 8 deep; further `(` are ignored. `=` closes any
  brackets left open.
- `^` is the power key: `9^0.5` is a square root, `8^(1/3)` a cube root. A
  negative base needs a whole-number exponent.
- There is no minus sign for typing a negative number: type the number, then
  `+/-`. Negative numbers appear in brackets in the expression, as in `(-2)^3`.
- Pressing a second operator replaces the first (`5 + *` is `5 *`). An
  operator with nothing after it is dropped when you press `=`.
- After `=`, an operator carries the result into a new calculation; a digit
  starts a fresh one.
- `M+` adds the displayed number to memory and `MR` recalls it. An `M` shows
  at the left of the display while memory is not zero. To clear memory press
  `MR`, `+/-`, `M+`.
- `C` clears the calculation in progress; memory and history stay.
- The history under the display shows the last 6 calculations, newest at the
  top, each as its expression with the result below it.
- Numbers are typed with up to 12 digits before the point and 6 after; extra
  digits are ignored. Results are shown rounded to 6 decimal places.
- `Error` appears for division by zero, an invalid power (`0` to a negative
  power, a negative base to a fractional one) and any result, including one
  part-way through, too large for 12 digits before the point. The next key
  clears it.

## Building

Needs `nasm`, `mtools` (`mformat`, `mmd`, `mcopy`) and a POSIX
shell with `dd` and `wc`.

```sh
./build.sh
```

This writes `build/bios.bin`, `build/BOOTX64.EFI`, `build/BOOTIA32.EFI` and
`build/calc.img`. The whole `build/` directory is output and is not kept in
git.

On Windows, MSYS2 has all of it (`pacman -S mingw-w64-ucrt-x86_64-nasm
mingw-w64-ucrt-x86_64-mtools`); run `build.sh` from the MSYS2 shell or from Git
Bash with MSYS2's `ucrt64/bin` on `PATH`.

With the same NASM version, the three programs come out byte-for-byte the
same on every build. The disk
image does not: `mformat` gives the FAT volume a new serial number and `mmd`
and `mcopy` stamp the current time on the directory entries.

## Running it in QEMU

BIOS:

```sh
qemu-system-i386 -drive format=raw,file=build/calc.img
```

64-bit UEFI, using the edk2 (OVMF) firmware that comes with QEMU (in
`share/qemu`; Linux distributions also package it as `ovmf`, for example
`/usr/share/ovmf/OVMF.fd` with `-bios`):

```sh
cp /usr/share/qemu/edk2-i386-vars.fd vars.fd
qemu-system-x86_64 \
    -drive if=pflash,format=raw,readonly=on,file=/usr/share/qemu/edk2-x86_64-code.fd \
    -drive if=pflash,format=raw,file=vars.fd \
    -drive format=raw,file=build/calc.img
```

32-bit UEFI: the same with `qemu-system-i386` and `edk2-i386-code.fd`.

## Running it on a real PC

Write the image to a USB stick. This erases the stick; replace `/dev/sdX`:

```sh
sudo dd if=build/calc.img of=/dev/sdX bs=1M conv=fsync
```

Then boot from the stick. On a UEFI PC, Secure Boot must be off, because the
program is not signed. Instead of writing the whole image you can copy
`BOOTX64.EFI` (or `BOOTIA32.EFI`) into `EFI/BOOT/` on any FAT-formatted stick.

## Tests

The tests build the image, boot it in QEMU under each firmware, type into the
calculator through the emulated keyboard and check what it draws. They need
Node.js 22 or later, everything the build needs, and QEMU
(`qemu-system-i386`, `qemu-system-x86_64` and the edk2 files QEMU ships) on
`PATH`.

```sh
node --test --test-concurrency=1 "tests/*.test.js"
```

- `tests/build.test.js` runs `build.sh` and checks the boot sector, the
  partition table, both PE headers, that the image holds the files it should,
  and that a second build gives identical programs.
- `tests/calc.test.js` boots the BIOS, x64 UEFI and IA32 UEFI builds and works
  through every behaviour described above on each: arithmetic, precedence,
  brackets, powers, the errors, the number limits, editing keys, memory,
  history, the arrow-key highlight and Esc.
- `tests/harness.test.js` checks the harness's own screen reader and key
  mapping.

Under BIOS the screen is read straight from VGA text memory. UEFI has no text
memory, so the harness reads the copy of the console that the firmware sends
to the serial port (`tests/lib/vt.js` replays it). A target whose emulator or
firmware is missing is skipped with the reason. Set `OVMF_DIR` if the edk2
files are somewhere the harness does not look.

## How it works

- `src/core.inc` is the calculator: key handling, the expression evaluator,
  number formatting and all drawing. It is assembled three times, as 16-bit
  real-mode, 32-bit and 64-bit code. Registers are written through macros
  (`xax`, `xsi`, ...) that become `eax` or `rax`, and every variable is
  addressed through `M(name)`, which becomes a plain address, an address
  relative to the load address in `ebp` (IA32 UEFI) or a RIP-relative one
  (x64 UEFI).
- Numbers are 80-bit x87 floating point values in all three builds, so the
  arithmetic is identical everywhere. Results are printed by scaling by 10^6
  and storing as packed BCD (`fbstp`), which gives 12 integer and 6 decimal
  digits.
- Expressions are evaluated as they are typed, with a value stack and an
  operator stack. An operator is held back until its right-hand operand
  arrives, which is what lets a second operator replace the first.
- `^` with a whole exponent up to 64 is repeated multiplication (exact, and
  right for negative bases); anything else goes through `fyl2x` and `f2xm1`.
- `src/bios.asm` is a boot sector with a partition table, which reads the
  rest of the program with one BIOS disk call, plus the BIOS platform layer:
  characters go straight into VGA text memory and keys come from `int 16h`.
- `src/uefi.asm` writes its own PE/COFF header in `db`/`dd` lines, so no
  linker is needed, and implements the platform layer on the UEFI Simple
  Text Output and Simple Text Input protocols. The code is position
  independent and the relocation table is empty.
- `build.sh` lays out the disk: an MBR partition table pointing at a 15 MiB
  FAT16 EFI system partition at 1 MiB, the BIOS program in the sectors before
  it, and the two EFI programs under the fallback names in `EFI/BOOT/`.

## Files

```
src/core.inc       calculator logic and drawing, for all three builds
src/data.inc       strings, key table, constants and variables
src/bios.asm       boot sector and BIOS platform layer
src/uefi.asm       PE header and UEFI platform layer
build.sh           assembles everything and builds the disk image
tests/             build checks and the QEMU test harness
screenshots/       the pictures above
```

## License

Source-available under a personal-use licence, not open source. You may
use, study and modify it for your own non-commercial use, but not
redistribute it. See [LICENSE](LICENSE).
