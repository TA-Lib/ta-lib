#!/usr/bin/env python3
"""Respells, in place, two kinds of shuffle of 64-bit lanes that V8 compiles on
AArch64 to 32-bit inserts, which wait on whatever the register last held:

- one lane kept and one taken from the other operand (V8 12.4, Node 22), as an
  extract_lane and a replace_lane;
- one lane copied to both (V8 before 14.3, Node 22 and 24), as an extract_lane
  and a splat.

LLVM turns any Rust spelling of them back into the shuffle, so this runs on the
linked module.

Usage: wasm_lane_moves.py <module.wasm>
"""
import sys

from check_wasm_module import scan

NOP = b'\x01'
DROP = 0x1a
SHUFFLE_BYTES = 18


def moves(mask):
    """The new instructions, or None. Of operands a, b: [a0, b?], [b?, a1], [a?, a?]."""
    lanes = [next((n for n in range(4) if mask[k:k + 8] == bytes(range(n * 8, n * 8 + 8))), None) for k in (0, 8)]
    if None in lanes:
        return None
    if lanes[0] == lanes[1] and lanes[0] < 2:
        return bytes([DROP, 0xfd, 0x21, lanes[0], 0xfd, 0x14])
    for kept in (0, 1):
        if lanes[kept] == kept and lanes[1 - kept] >= 2:
            return bytes([0xfd, 0x21, lanes[1 - kept] - 2, 0xfd, 0x22, 1 - kept])
    return None


def respell(data):
    """The module respelled, and how many shuffles were."""
    out, count = bytearray(data), 0
    for at, mask in scan(data)['shuffles']:
        code = moves(mask)
        if code:
            assert data[at:at + 2] == b'\xfd\x0d', 'a shuffle whose opcode is padded'
            out[at:at + SHUFFLE_BYTES] = code + NOP * (SHUFFLE_BYTES - len(code))
            count += 1
    return bytes(out), count


def main():
    if len(sys.argv) != 2:
        print(__doc__.strip().splitlines()[-1])
        return 2
    path = sys.argv[1]
    with open(path, 'rb') as f:
        data, count = respell(f.read())
    if not count:
        print(f'Error: {path}: no shuffle to respell; the paired loops hold some')
        return 1
    with open(path, 'wb') as f:
        f.write(data)
    print(f'{path}: {count} shuffles respelled')
    return 0


if __name__ == '__main__':
    sys.exit(main())
