# ta-lib-dispatch

[![crates.io](https://img.shields.io/crates/v/ta-lib-dispatch.svg)](https://crates.io/crates/ta-lib-dispatch) [![docs.rs](https://docs.rs/ta-lib-dispatch/badge.svg)](https://docs.rs/ta-lib-dispatch)

The run-time dispatch of the [`ta-lib`](https://crates.io/crates/ta-lib) crate,
part of the [TA-Lib](https://ta-lib.org) project. Every line of `unsafe` in the
pair is here, so that `ta-lib` itself can be `#![forbid(unsafe_code)]`.

## Fused multiply-add

[Fused multiply-add](https://en.wikipedia.org/wiki/Multiply%E2%80%93accumulate_operation)
(FMA) computes `a * b + c` in one rounding step instead of two, and has
been a hardware x86-64 instruction since 2013 (Haswell). A published crate
has to run on any x86-64 CPU, though, so it can't require that instruction
at compile time — the safe fallback is a software `fma()` call through
libm, which costs up to ~7x in execution speed on FMA-heavy code.

`dispatch_fma!` checks `is_x86_feature_detected!("fma")` once, then calls
whichever of two compiled clones — one built with
`#[target_feature(enable = "fma")]`, one without — matches the CPU. Both
produce identical, correctly-rounded results; only speed changes.

`try_fma!` and, on AArch64, `try_neon!` do the same for a clone written with
vectors, which has no other version: they answer `None` where the CPU lacks
them. `store` writes such a vector to an array.

## Vector math

On macOS on Apple Silicon, the `vmath` module gives slice-to-slice `sin`,
`exp`, `ln` and nine more from vForce, the array routines of Apple's
Accelerate framework. They are bound at run time with `dlopen`, never linked,
so a program that does not use them pays nothing at start-up. Their results
can differ from the `f64` methods' in the last bits. On every other platform
the module answers that there is no such library, and the caller uses the
`f64` methods.

## Do you need this crate directly?

Almost certainly not. `ta-lib` already depends on an exact-pinned version
of this crate — what is here is an internal contract between the two, not a
public API.

## License

BSD-3-Clause — see
[LICENSE](https://github.com/TA-Lib/ta-lib/blob/main/LICENSE).
