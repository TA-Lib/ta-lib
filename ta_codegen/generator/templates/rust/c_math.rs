/* TA-LIB Copyright (c) 1999-2027, Mario Fortier
 * SPDX-License-Identifier: BSD-3-Clause
 */

//! C's `max`, `min`, `floor`, `ceil` and candle colour bounds, bit for bit, inline
//! where gcc inlines them.
//!
//! Hand-written, not generated: this file lives in
//! `ta_codegen/generator/templates/rust/c_math.rs` and is copied verbatim into
//! the crate by `generate`.

/// C's `max(a, b)` macro, `a > b ? a : b`: on a tie or a NaN it answers `b`,
/// where `f64::max` answers the non-NaN operand. One MAXSD.
#[inline(always)]
pub(crate) fn c_max(a: f64, b: f64) -> f64 {
    // An if-expression is lowered as control flow, and LLVM leaves it a branch
    // when its join is shared with an enclosing `if`.
    core::hint::select_unpredictable(a > b, a, b)
}

/// `a * b + c`, rounded once. On wasm32 `f64::mul_add` is a software routine;
/// `relaxed_madd` fuses only where the CPU has FMA, so a build enabling
/// `relaxed-simd` must check for FMA at load. It must also pass `-C no-vectorize-loops
/// -C no-vectorize-slp`, or replace each relaxed min/max with pmin/pmax after the
/// link: with the feature on, LLVM turns vectorised float selects into relaxed
/// min/max, whose NaN and signed-zero answers vary by engine.
///
/// A loop-carried `v` is written `fmadd!(a, v @ v_c, c)`, with `carry!(let v_c = v)`
/// ahead of the loop and `carry!(v_c = v)` after its other writes: on WASM `v_c`
/// keeps `v` splatted, which takes V8's re-splat off the recurrence's latency chain.
/// An addend that is itself carried is marked too: on ARM64 V8 splats a lane it has
/// just extracted with two inserts, which wait for the register's previous value.
/// Everywhere else `carry!` is empty and `@ v_c` is dropped, so the expansion is
/// the unmarked one token for token; keep it so, or native code moves.
///
/// `ta_lib_npm` is set only by the build of the npm package's WASM engine, which
/// answers with its TypeScript code's bits: a plain product and sum, rounded twice.
#[cfg(ta_lib_npm)]
macro_rules! fmadd {
    ($v:ident @ $vc:ident, $b:expr, $c:ident @ $cc:ident) => {
        ($v) * ($b) + $c
    };
    ($a:expr, $v:ident @ $vc:ident, $c:ident @ $cc:ident) => {
        ($a) * ($v) + $c
    };
    ($v:ident @ $vc:ident, $b:expr, $c:expr) => {
        ($v) * ($b) + ($c)
    };
    ($a:expr, $v:ident @ $vc:ident, $c:expr) => {
        ($a) * ($v) + ($c)
    };
    ($a:expr, $b:expr, $c:expr) => {
        ($a) * ($b) + ($c)
    };
}
#[cfg(all(not(ta_lib_npm), not(all(target_arch = "wasm32", target_feature = "relaxed-simd"))))]
macro_rules! fmadd {
    ($v:ident @ $vc:ident, $b:expr, $c:ident @ $cc:ident) => {
        ($v).mul_add($b, $c)
    };
    ($a:expr, $v:ident @ $vc:ident, $c:ident @ $cc:ident) => {
        ($a).mul_add($v, $c)
    };
    ($v:ident @ $vc:ident, $b:expr, $c:expr) => {
        ($v).mul_add($b, $c)
    };
    ($a:expr, $v:ident @ $vc:ident, $c:expr) => {
        ($a).mul_add($v, $c)
    };
    ($a:expr, $b:expr, $c:expr) => {
        ($a).mul_add($b, $c)
    };
}
#[cfg(not(all(not(ta_lib_npm), target_arch = "wasm32", target_feature = "relaxed-simd")))]
macro_rules! carry {
    (let $vc:ident = $v:ident) => {};
    ($vc:ident = $v:ident) => {};
}
#[cfg(all(not(ta_lib_npm), target_arch = "wasm32", target_feature = "relaxed-simd"))]
macro_rules! fmadd {
    ($v:ident @ $vc:ident, $b:expr, $c:ident @ $cc:ident) => {{
        $vc = core::arch::wasm32::f64x2_relaxed_madd($vc, core::arch::wasm32::f64x2_splat($b), $cc);
        core::arch::wasm32::f64x2_extract_lane::<0>($vc)
    }};
    ($a:expr, $v:ident @ $vc:ident, $c:ident @ $cc:ident) => {{
        $vc = core::arch::wasm32::f64x2_relaxed_madd(core::arch::wasm32::f64x2_splat($a), $vc, $cc);
        core::arch::wasm32::f64x2_extract_lane::<0>($vc)
    }};
    ($v:ident @ $vc:ident, $b:expr, $c:expr) => {{
        $vc = core::arch::wasm32::f64x2_relaxed_madd(
            $vc,
            core::arch::wasm32::f64x2_splat($b),
            core::arch::wasm32::f64x2_splat($c),
        );
        core::arch::wasm32::f64x2_extract_lane::<0>($vc)
    }};
    ($a:expr, $v:ident @ $vc:ident, $c:expr) => {{
        $vc = core::arch::wasm32::f64x2_relaxed_madd(
            core::arch::wasm32::f64x2_splat($a),
            $vc,
            core::arch::wasm32::f64x2_splat($c),
        );
        core::arch::wasm32::f64x2_extract_lane::<0>($vc)
    }};
    ($a:expr, $b:expr, fmadd!($($inner:tt)+)) => {
        core::arch::wasm32::f64x2_extract_lane::<0>(fmadd_wide!($a, $b, fmadd!($($inner)+)))
    };
    ($a:expr, $b:expr, $c:expr) => {
        core::arch::wasm32::f64x2_extract_lane::<0>(core::arch::wasm32::f64x2_relaxed_madd(
            core::arch::wasm32::f64x2_splat($a),
            core::arch::wasm32::f64x2_splat($b),
            core::arch::wasm32::f64x2_splat($c),
        ))
    };
}
#[cfg(all(not(ta_lib_npm), target_arch = "wasm32", target_feature = "relaxed-simd"))]
macro_rules! carry {
    (let $vc:ident = $v:ident) => {
        let mut $vc = core::arch::wasm32::f64x2_splat($v);
    };
    ($vc:ident = $v:ident) => {
        $vc = core::arch::wasm32::f64x2_splat($v);
    };
}
/// A nested `fmadd!`'s result, both lanes, so that no lane is extracted only to be
/// splatted again: on ARM64 V8 does that with two inserts.
#[cfg(all(not(ta_lib_npm), target_arch = "wasm32", target_feature = "relaxed-simd"))]
macro_rules! fmadd_wide {
    ($a:expr, $b:expr, fmadd!($($inner:tt)+)) => {
        core::arch::wasm32::f64x2_relaxed_madd(
            core::arch::wasm32::f64x2_splat($a),
            core::arch::wasm32::f64x2_splat($b),
            fmadd_wide!($($inner)+),
        )
    };
    ($a:expr, $b:expr, $c:expr) => {
        core::arch::wasm32::f64x2_relaxed_madd(
            core::arch::wasm32::f64x2_splat($a),
            core::arch::wasm32::f64x2_splat($b),
            core::arch::wasm32::f64x2_splat($c),
        )
    };
}
#[cfg(all(not(ta_lib_npm), target_arch = "wasm32", target_feature = "relaxed-simd"))]
pub(crate) use fmadd_wide;
pub(crate) use carry;
pub(crate) use fmadd;

/// Opens the else of a divisor guard (`if( d > 0.0 ) x += a/d;`), which LLVM
/// otherwise if-converts into a blend, silently slower than the predicted
/// branch gcc keeps. Keep it `#[inline]`: under `#[inline(never)]` a build with
/// several codegen units, cargo's default release profile, keeps a real call,
/// and every float live across it spills.
#[cold]
#[inline]
pub(crate) fn cold_arm() {}

/// Opens a rare then-arm (`TA_UNLIKELY`, or a once-per-call float guard). Once
/// inlined, `#[cold]` leaves no trace, and LLVM silently folds the arm's
/// assignments into the hot path as selects and copies; the empty `black_box`
/// keeps the arm a block of its own and emits no instruction. Keep it out of
/// `cold_arm`: it stops a guarded loop unrolling.
#[cold]
#[inline]
pub(crate) fn unlikely_arm() {
    core::hint::black_box(());
}

/// Opens a once-per-call float guard's then-arm: `unlikely_arm` on x86-64
/// only. The blend it avoids costs a cycle per FMA on Intel P-cores alone;
/// elsewhere the branch only stops the SLP vectorizer packing the setup.
macro_rules! guard_arm {
    () => {
        #[cfg(target_arch = "x86_64")]
        unlikely_arm();
    };
}
pub(crate) use guard_arm;

/// `v` through memory on x86-64, so that a load last wrote its register.
macro_rules! reload {
    ($v:expr) => {{
        #[cfg(target_arch = "x86_64")]
        let v = core::hint::black_box($v);
        #[cfg(not(target_arch = "x86_64"))]
        let v = $v;
        v
    }};
}
pub(crate) use reload;

/// `v` through memory on WASM. V8 moves a value it can compute again next to its
/// use, and into a loop where an exit comes before that use: a coefficient's
/// divide then runs on every pass. Everywhere else the expansion is `v` itself;
/// keep it so, or native code moves.
#[cfg(any(ta_lib_npm, all(target_arch = "wasm32", target_feature = "relaxed-simd")))]
macro_rules! settled {
    ($v:expr) => {
        core::hint::black_box($v)
    };
}
#[cfg(all(not(ta_lib_npm), not(all(target_arch = "wasm32", target_feature = "relaxed-simd"))))]
macro_rules! settled {
    ($v:expr) => {
        $v
    };
}
pub(crate) use settled;

/// The weight of a counted pair's second condition, so that both hold is one
/// compare and one branch. x86-64 LLVM folds the plain count into an `and` and
/// branches once per condition, so x86-64 alone weights it; on AArch64 the
/// plain count is already one branch and the weight costs a compare.
pub(crate) const COUNT_W: u32 = if cfg!(target_arch = "x86_64") { 2 } else { 1 };

/// C's `min(a, b)` macro, `a < b ? a : b`. One MINSD.
#[inline(always)]
pub(crate) fn c_min(a: f64, b: f64) -> f64 {
    core::hint::select_unpredictable(a < b, a, b)
}

/// C's `TA_COLOR_MAX(c, o)` / `TA_COLOR_MIN(c, o)`: the select's operand order
/// is load-bearing, answering as the `if` for every non-NaN pair, signed zeros
/// included. Macros, not functions: a call changes how the enclosing body
/// compiles, so each arm must expand to the inline text.
#[cfg(target_arch = "x86_64")]
macro_rules! c_color_max {
    ($c:expr, $o:expr) => {
        std::hint::select_unpredictable($o > $c, $o, $c)
    };
}
#[cfg(not(target_arch = "x86_64"))]
macro_rules! c_color_max {
    ($c:expr, $o:expr) => {
        if $c >= $o { $c } else { $o }
    };
}
pub(crate) use c_color_max;

#[cfg(target_arch = "x86_64")]
macro_rules! c_color_min {
    ($c:expr, $o:expr) => {
        std::hint::select_unpredictable($c < $o, $c, $o)
    };
}
#[cfg(not(target_arch = "x86_64"))]
macro_rules! c_color_min {
    ($c:expr, $o:expr) => {
        if $c >= $o { $o } else { $c }
    };
}
pub(crate) use c_color_min;

/// `fresh < bound || x > bound ? fresh : bound`: the lower of the two, unless
/// `x` crossed the bound. `released_max!` is the mirror. AArch64 selects on both
/// compares at once, with `|` so that no branch guards a load; elsewhere LLVM makes
/// a branch of that, but not of two picks in a row.
#[cfg(target_arch = "aarch64")]
macro_rules! released_min {
    ($fresh:expr, $bound:expr, $x:expr) => {
        if ($fresh < $bound) | ($x > $bound) { $fresh } else { $bound }
    };
}
#[cfg(not(target_arch = "aarch64"))]
macro_rules! released_min {
    ($fresh:expr, $bound:expr, $x:expr) => {{
        let t = if $x > $bound { $fresh } else { $bound };
        if $fresh < t { $fresh } else { t }
    }};
}
pub(crate) use released_min;

#[cfg(target_arch = "aarch64")]
macro_rules! released_max {
    ($fresh:expr, $bound:expr, $x:expr) => {
        if ($fresh > $bound) | ($x < $bound) { $fresh } else { $bound }
    };
}
#[cfg(not(target_arch = "aarch64"))]
macro_rules! released_max {
    ($fresh:expr, $bound:expr, $x:expr) => {{
        let t = if $x < $bound { $fresh } else { $bound };
        if $fresh > t { $fresh } else { t }
    }};
}
pub(crate) use released_max;

/// Without SSE4.1 `f64::floor` is a libm call per element; gcc inlines it.
#[inline(always)]
#[allow(clippy::disallowed_methods)]
pub(crate) fn c_floor(x: f64) -> f64 {
    #[cfg(all(target_arch = "x86_64", not(target_feature = "sse4.1")))]
    {
        const TWO52: f64 = 4_503_599_627_370_496.0;
        // Zero at |x| >= 2^52, inf and NaN, where x is already integral.
        let c = (if x.abs() < TWO52 { TWO52 } else { 0.0 }).copysign(x);
        let r = (x + c) - c;
        let f = r - if r > x { 1.0 } else { 0.0 };
        // Restores -0.0 and returns a NaN with its own bits.
        if f < x { f } else { x }
    }
    #[cfg(not(all(target_arch = "x86_64", not(target_feature = "sse4.1"))))]
    {
        x.floor()
    }
}

/// `-floor(-x)`, spelled so its last select is one MAXSD.
#[inline(always)]
#[allow(clippy::disallowed_methods)]
pub(crate) fn c_ceil(x: f64) -> f64 {
    #[cfg(all(target_arch = "x86_64", not(target_feature = "sse4.1")))]
    {
        const TWO52: f64 = 4_503_599_627_370_496.0;
        let y = -x;
        let c = (if y.abs() < TWO52 { TWO52 } else { 0.0 }).copysign(y);
        let r = (y + c) - c;
        let f = -(r - if r > y { 1.0 } else { 0.0 });
        if f > x { f } else { x }
    }
    #[cfg(not(all(target_arch = "x86_64", not(target_feature = "sse4.1"))))]
    {
        x.ceil()
    }
}

/// NaN or infinite: `v - v` is `+0.0`, all bits zero, for every finite value
/// and NaN otherwise. `f64::is_finite` needs a 64-bit constant, which x86
/// reloads after each call to the library's `fma`. ARM64 reads the bits, since
/// Apple cores make one float compare a cycle.
#[allow(clippy::eq_op, clippy::inline_always)]
#[inline(always)]
pub(crate) fn not_finite(v: f64) -> bool {
    if cfg!(target_arch = "aarch64") {
        (v - v).to_bits() != 0
    } else {
        (v - v).is_nan()
    }
}

#[cfg(test)]
// `expect`, not `allow`: an emptied clippy.toml fails the lint run here.
#[expect(clippy::disallowed_methods)]
mod tests {
    use super::{c_ceil, c_floor, c_max, c_min};

    const TWO52: f64 = 4_503_599_627_370_496.0;

    /// A quiet NaN comes back with its own bits (payload and sign), as from
    /// gcc's inline floor. A signalling one may come back quieted, as from
    /// ROUNDSD on an SSE4.1 build.
    fn check(x: f64) {
        for (name, got, want) in [("c_floor", c_floor(x), x.floor()), ("c_ceil", c_ceil(x), x.ceil())] {
            if x.is_nan() {
                assert!(got.is_nan(), "{name}({:#018x}) must be NaN", x.to_bits());
                if x.to_bits() & (1 << 51) != 0 {
                    assert_eq!(got.to_bits(), x.to_bits(), "{name}({:#018x}) must keep the NaN's bits", x.to_bits());
                }
            } else {
                assert_eq!(got.to_bits(), want.to_bits(), "{name}({x:e} = {:#018x})", x.to_bits());
            }
        }
    }

    struct SplitMix(u64);
    impl SplitMix {
        fn next(&mut self) -> u64 {
            self.0 = self.0.wrapping_add(0x9E37_79B9_7F4A_7C15);
            let mut z = self.0;
            z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
            z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
            z ^ (z >> 31)
        }
    }

    #[test]
    fn floor_and_ceil_match_libm_on_special_values() {
        let bits = [
            0x0000_0000_0000_0000_u64, 0x8000_0000_0000_0000, // +-0
            0x7FF0_0000_0000_0000, 0xFFF0_0000_0000_0000, // +-inf
            0x7FF8_0000_0000_0000, 0xFFF8_0000_0000_0001, // quiet NaN
            0x7FF0_0000_0000_0001, 0xFFF4_0000_DEAD_BEEF, // signalling NaN
            0x0000_0000_0000_0001, 0x8000_0000_0000_0001, // +-min subnormal
            0x000F_FFFF_FFFF_FFFF, 0x800F_FFFF_FFFF_FFFF, // +-max subnormal
        ];
        for b in bits {
            check(f64::from_bits(b));
        }
        for v in [
            f64::MIN_POSITIVE, f64::MAX, f64::EPSILON, 0.5, 1.0, 1.5, 2.5, 0.499_999_999_999_999_94,
            0.999_999_999_999_999_9, TWO52 / 2.0 - 0.5, TWO52 - 0.5, TWO52 - 1.0, TWO52, TWO52 + 1.0,
            TWO52 * 2.0 - 1.0, TWO52 * 2.0, TWO52 * 2.0 + 2.0,
        ] {
            check(v);
            check(-v);
        }
    }

    #[test]
    fn floor_and_ceil_match_libm_across_every_exponent() {
        let mut rng = SplitMix(0x5EED);
        for sign in [0_u64, 1] {
            for exp in 0..2048_u64 {
                for m in 0..64_u64 {
                    for mant in [m, (1_u64 << 52) - 1 - m, rng.next() >> 12] {
                        check(f64::from_bits(sign << 63 | exp << 52 | mant));
                    }
                }
            }
        }
    }

    #[test]
    fn floor_and_ceil_match_libm_next_to_integers_and_two_to_the_52() {
        let mut centers: Vec<f64> = (0..4096).flat_map(|k| [f64::from(k), f64::from(k) + 0.5]).collect();
        centers.extend([TWO52 / 2.0, TWO52, TWO52 * 2.0]);
        for c in centers {
            for c in [c, -c] {
                let b = c.to_bits();
                for j in 0..64_u64 {
                    check(f64::from_bits(b + j));
                    if b & !(1 << 63) >= j {
                        check(f64::from_bits(b - j));
                    }
                }
            }
        }
    }

    #[test]
    fn floor_and_ceil_match_libm_on_random_bit_patterns() {
        let mut rng = SplitMix(0xF100_0C);
        for _ in 0..1_000_000 {
            check(f64::from_bits(rng.next()));
        }
    }

    #[test]
    fn max_and_min_answer_like_the_c_macros() {
        let nan = f64::NAN;
        assert!(c_max(1.0, nan).is_nan());
        assert!(c_min(1.0, nan).is_nan());
        assert_eq!(c_max(nan, 1.0), 1.0);
        assert_eq!(c_min(nan, 1.0), 1.0);
        assert_eq!(c_max(0.0, -0.0).to_bits(), (-0.0_f64).to_bits());
        assert_eq!(c_max(-0.0, 0.0).to_bits(), 0.0_f64.to_bits());
        assert_eq!(c_min(0.0, -0.0).to_bits(), (-0.0_f64).to_bits());
        assert_eq!(c_min(-0.0, 0.0).to_bits(), 0.0_f64.to_bits());
        assert_eq!(c_max(-2.0, 3.0), 3.0);
        assert_eq!(c_min(-2.0, 3.0), -2.0);
    }

    #[test]
    fn color_bounds_answer_like_the_if() {
        let v = [0.0, -0.0, 1.0, -1.0, 2.5, f64::MIN_POSITIVE, f64::MAX, f64::INFINITY, f64::NEG_INFINITY];
        for c in v {
            for o in v {
                let (hi, lo) = if c >= o { (c, o) } else { (o, c) };
                assert_eq!(c_color_max!(c, o).to_bits(), hi.to_bits(), "c_color_max!({c:e}, {o:e})");
                assert_eq!(c_color_min!(c, o).to_bits(), lo.to_bits(), "c_color_min!({c:e}, {o:e})");
            }
        }
    }
}

/// Whether the CPU is x86-64, where a float operation that makes a NaN of other
/// values sets its sign. WebAssembly leaves that sign open, so choose by this only
/// between ways to compute the same bits.
#[cfg(all(ta_lib_npm, target_arch = "wasm32", target_feature = "simd128"))]
pub(crate) fn on_x86_64() -> bool {
    let inf = core::hint::black_box(f64::INFINITY);
    (inf - inf).is_sign_negative()
}

/// [`c_max`], as a vector where `LANES`.
#[cfg(all(ta_lib_npm, target_arch = "wasm32", target_feature = "simd128"))]
#[inline(always)]
pub(crate) fn c_max_on<const LANES: bool>(a: f64, b: f64) -> f64 {
    use core::arch::wasm32::{f64x2_extract_lane, f64x2_pmax, f64x2_splat};
    if LANES { f64x2_extract_lane::<0>(f64x2_pmax(f64x2_splat(b), f64x2_splat(a))) } else { c_max(a, b) }
}

/// [`c_min`], as a vector where `LANES`.
#[cfg(all(ta_lib_npm, target_arch = "wasm32", target_feature = "simd128"))]
#[inline(always)]
pub(crate) fn c_min_on<const LANES: bool>(a: f64, b: f64) -> f64 {
    use core::arch::wasm32::{f64x2_extract_lane, f64x2_pmin, f64x2_splat};
    if LANES { f64x2_extract_lane::<0>(f64x2_pmin(f64x2_splat(b), f64x2_splat(a))) } else { c_min(a, b) }
}
