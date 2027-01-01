/* TA-LIB Copyright (c) 1999-2027, Mario Fortier
 * SPDX-License-Identifier: BSD-3-Clause
 */

// Crate docs = README.md verbatim (single source for crates.io + docs.rs;
// see README.md for the actual text).
#![doc = include_str!("../README.md")]

pub mod vmath;

/// Dispatch one indicator call to its hardware-FMA clone when the CPU supports
/// FMA, else to the portable implementation.
///
/// Both paths compute IEEE-754 correctly-rounded fused multiply-adds (`vfmadd`
/// vs libm `fma()`), so which one runs can change speed, never bits.
///
/// # Contract (enforced by ta_codegen, not checkable by a macro)
///
/// `$fma` must name a method whose only `#[target_feature]` requirement is
/// `fma`; the generator emits the clone and this dispatch call as a pair.
#[macro_export]
macro_rules! dispatch_fma {
    ($core:expr, $fma:ident, $plain:ident, ( $($arg:expr),* $(,)? )) => {
        if std::arch::is_x86_feature_detected!("fma") {
            // SAFETY: $fma's only target_feature requirement is "fma", proven
            // present on this CPU by the guard above.
            unsafe { $core.$fma($($arg),*) }
        } else {
            $core.$plain($($arg),*)
        }
    };
}

/// `Some` of the call to a clone whose only `#[target_feature]` requirement is
/// `fma`, or `None` where the CPU has none.
#[macro_export]
macro_rules! try_fma {
    ($core:expr, $fma:ident, ( $($arg:expr),* $(,)? )) => {
        if std::arch::is_x86_feature_detected!("fma") {
            // SAFETY: $fma's only target_feature requirement is "fma", proven
            // present on this CPU by the guard above.
            Some(unsafe { $core.$fma($($arg),*) })
        } else {
            None
        }
    };
}

/// The same on AArch64, where the only requirement is `neon`.
#[macro_export]
macro_rules! try_neon {
    ($core:expr, $neon:ident, ( $($arg:expr),* $(,)? )) => {
        if std::arch::is_aarch64_feature_detected!("neon") {
            // SAFETY: $neon's only target_feature requirement is "neon", proven
            // present on this CPU by the guard above.
            Some(unsafe { $core.$neon($($arg),*) })
        } else {
            None
        }
    };
}

/// Writes four values at once, where `Cell::set` for each leaves LLVM with two
/// writes of two.
///
/// # Safety
///
/// The CPU must have AVX, which the compiler asks of the caller.
#[cfg(target_arch = "x86_64")]
#[target_feature(enable = "avx")]
#[inline]
pub fn store(to: &[core::cell::Cell<f64>; 4], values: core::arch::x86_64::__m256d) {
    // SAFETY: `to` is four consecutive doubles, writable through their cells,
    // and the instruction needs no alignment.
    unsafe { core::arch::x86_64::_mm256_storeu_pd(to.as_ptr().cast::<f64>().cast_mut(), values) }
}

/// Two values at once, which no safe intrinsic reads.
#[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
#[inline(always)]
pub fn load2(from: &[f64; 2]) -> core::arch::wasm32::v128 {
    // SAFETY: `from` is 16 readable bytes, and the instruction needs no alignment.
    unsafe { core::arch::wasm32::v128_load(from.as_ptr().cast()) }
}

/// Writes two values at once.
#[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
#[inline(always)]
pub fn store2(to: &mut [f64; 2], values: core::arch::wasm32::v128) {
    // SAFETY: `to` is 16 writable bytes, and the instruction needs no alignment.
    unsafe { core::arch::wasm32::v128_store(to.as_mut_ptr().cast(), values) }
}
