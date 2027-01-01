/* TA-LIB Copyright (c) 1999-2027, Mario Fortier
 * SPDX-License-Identifier: BSD-3-Clause
 */

//! Hand-written: the last loop of a recursive function, as four stretches of its
//! range side by side.
//!
//! Every operation gives each lane the bits the scalar code gives that bar, so
//! keep it that way: no `f64::min`/`max` or NEON's, whose answer for a NaN or a
//! signed zero differs from the conditional, and no fused product the scalar
//! code does not fuse.

/// One value in each lane.
#[cfg(target_arch = "x86_64")]
#[derive(Clone, Copy)]
pub(crate) struct V4(__m256d);
/// One condition in each lane.
#[cfg(target_arch = "x86_64")]
#[derive(Clone, Copy)]
pub(crate) struct M4(__m256d);

/// One value in each lane.
#[cfg(target_arch = "aarch64")]
#[derive(Clone, Copy)]
pub(crate) struct V4(float64x2_t, float64x2_t);
/// One condition in each lane.
#[cfg(target_arch = "aarch64")]
#[derive(Clone, Copy)]
pub(crate) struct M4(uint64x2_t, uint64x2_t);

use core::cell::Cell;

#[cfg(target_arch = "aarch64")]
use core::arch::aarch64::*;
#[cfg(target_arch = "x86_64")]
use core::arch::x86_64::*;

/// Functions for a caller that has the CPU's vectors.
macro_rules! packed {
    ($($(#[$doc:meta])* fn $name:ident($($arg:ident: $of:ty),*) -> $ret:ty { $x86:expr; $arm:expr })*) => {$(
        $(#[$doc])*
        #[cfg(target_arch = "x86_64")]
        #[target_feature(enable = "fma")]
        #[inline]
        pub(crate) fn $name($($arg: $of),*) -> $ret { $x86 }
        $(#[$doc])*
        #[cfg(target_arch = "aarch64")]
        #[target_feature(enable = "neon")]
        #[inline]
        pub(crate) fn $name($($arg: $of),*) -> $ret { $arm }
    )*};
}

packed! {
    fn all(x: f64) -> V4 { V4(_mm256_set1_pd(x)); V4(vdupq_n_f64(x), vdupq_n_f64(x)) }
    fn of(x: [f64; 4]) -> V4 {
        V4(_mm256_setr_pd(x[0], x[1], x[2], x[3]));
        V4(vcombine_f64(vdup_n_f64(x[0]), vdup_n_f64(x[1])), vcombine_f64(vdup_n_f64(x[2]), vdup_n_f64(x[3])))
    }
    fn values(a: V4) -> [f64; 4] {
        {
            let (lo, hi) = (_mm256_castpd256_pd128(a.0), _mm256_extractf128_pd::<1>(a.0));
            [_mm_cvtsd_f64(lo), _mm_cvtsd_f64(_mm_unpackhi_pd(lo, lo)), _mm_cvtsd_f64(hi), _mm_cvtsd_f64(_mm_unpackhi_pd(hi, hi))]
        };
        [vgetq_lane_f64::<0>(a.0), vgetq_lane_f64::<1>(a.0), vgetq_lane_f64::<0>(a.1), vgetq_lane_f64::<1>(a.1)]
    }
    fn put(a: V4, to: &[Cell<f64>; 4]) -> () {
        ta_lib_dispatch::store(to, a.0);
        for (to, y) in to.iter().zip(values(a)) {
            to.set(y);
        }
    }
    fn add(a: V4, b: V4) -> V4 { V4(_mm256_add_pd(a.0, b.0)); V4(vaddq_f64(a.0, b.0), vaddq_f64(a.1, b.1)) }
    fn sub(a: V4, b: V4) -> V4 { V4(_mm256_sub_pd(a.0, b.0)); V4(vsubq_f64(a.0, b.0), vsubq_f64(a.1, b.1)) }
    fn mul(a: V4, b: V4) -> V4 { V4(_mm256_mul_pd(a.0, b.0)); V4(vmulq_f64(a.0, b.0), vmulq_f64(a.1, b.1)) }
    fn div(a: V4, b: V4) -> V4 { V4(_mm256_div_pd(a.0, b.0)); V4(vdivq_f64(a.0, b.0), vdivq_f64(a.1, b.1)) }
    /// `a * b + c`, rounded once.
    fn fma(a: V4, b: V4, c: V4) -> V4 { V4(_mm256_fmadd_pd(a.0, b.0, c.0)); V4(vfmaq_f64(c.0, a.0, b.0), vfmaq_f64(c.1, a.1, b.1)) }
    #[allow(dead_code)]
    fn neg(a: V4) -> V4 { V4(_mm256_xor_pd(a.0, _mm256_set1_pd(-0.0))); V4(vnegq_f64(a.0), vnegq_f64(a.1)) }
    fn abs(a: V4) -> V4 { V4(_mm256_andnot_pd(_mm256_set1_pd(-0.0), a.0)); V4(vabsq_f64(a.0), vabsq_f64(a.1)) }
    fn less(a: V4, b: V4) -> M4 { M4(_mm256_cmp_pd::<_CMP_LT_OQ>(a.0, b.0)); M4(vcltq_f64(a.0, b.0), vcltq_f64(a.1, b.1)) }
    fn less_eq(a: V4, b: V4) -> M4 { M4(_mm256_cmp_pd::<_CMP_LE_OQ>(a.0, b.0)); M4(vcleq_f64(a.0, b.0), vcleq_f64(a.1, b.1)) }
    fn equal(a: V4, b: V4) -> M4 { M4(_mm256_cmp_pd::<_CMP_EQ_OQ>(a.0, b.0)); M4(vceqq_f64(a.0, b.0), vceqq_f64(a.1, b.1)) }
    #[allow(dead_code)]
    fn and(a: M4, b: M4) -> M4 { M4(_mm256_and_pd(a.0, b.0)); M4(vandq_u64(a.0, b.0), vandq_u64(a.1, b.1)) }
    #[allow(dead_code)]
    fn or(a: M4, b: M4) -> M4 { M4(_mm256_or_pd(a.0, b.0)); M4(vorrq_u64(a.0, b.0), vorrq_u64(a.1, b.1)) }
    #[allow(dead_code)]
    fn not(a: M4) -> M4 {
        M4(_mm256_xor_pd(a.0, _mm256_castsi256_pd(_mm256_set1_epi64x(-1))));
        M4(veorq_u64(a.0, vdupq_n_u64(u64::MAX)), veorq_u64(a.1, vdupq_n_u64(u64::MAX)))
    }
    /// `m ? a : b`
    fn pick(m: M4, a: V4, b: V4) -> V4 { V4(_mm256_blendv_pd(b.0, a.0, m.0)); V4(vbslq_f64(m.0, a.0, b.0), vbslq_f64(m.1, a.1, b.1)) }
    /// `a > b ? a : b`
    fn larger(a: V4, b: V4) -> V4 { V4(_mm256_max_pd(a.0, b.0)); pick(less(b, a), a, b) }
    /// `a < b ? a : b`
    #[allow(dead_code)]
    fn smaller(a: V4, b: V4) -> V4 { V4(_mm256_min_pd(a.0, b.0)); pick(less(a, b), a, b) }
    /// `m ? a : +0.0`. Not `pick`: without AVX2, LLVM takes that apart.
    fn keep(m: M4, a: V4) -> V4 {
        V4(_mm256_and_pd(m.0, a.0));
        V4(vreinterpretq_f64_u64(vandq_u64(m.0, vreinterpretq_u64_f64(a.0))), vreinterpretq_f64_u64(vandq_u64(m.1, vreinterpretq_u64_f64(a.1))))
    }
    /// `m ? +0.0 : a`
    fn clear(m: M4, a: V4) -> V4 {
        V4(_mm256_andnot_pd(m.0, a.0));
        V4(vreinterpretq_f64_u64(vbicq_u64(vreinterpretq_u64_f64(a.0), m.0)), vreinterpretq_f64_u64(vbicq_u64(vreinterpretq_u64_f64(a.1), m.1)))
    }
    /// Four bars of each lane to four lanes of each bar, and back.
    fn turn(v: [V4; 4]) -> [V4; 4] {
        {
            let a = _mm256_permute2f128_pd::<0x20>(v[0].0, v[2].0);
            let b = _mm256_permute2f128_pd::<0x20>(v[1].0, v[3].0);
            let c = _mm256_permute2f128_pd::<0x31>(v[0].0, v[2].0);
            let d = _mm256_permute2f128_pd::<0x31>(v[1].0, v[3].0);
            [V4(_mm256_unpacklo_pd(a, b)), V4(_mm256_unpackhi_pd(a, b)), V4(_mm256_unpacklo_pd(c, d)), V4(_mm256_unpackhi_pd(c, d))]
        };
        {
            let [a, b, c, d] = v;
            [
                V4(vzip1q_f64(a.0, b.0), vzip1q_f64(c.0, d.0)),
                V4(vzip2q_f64(a.0, b.0), vzip2q_f64(c.0, d.0)),
                V4(vzip1q_f64(a.1, b.1), vzip1q_f64(c.1, d.1)),
                V4(vzip2q_f64(a.1, b.1), vzip2q_f64(c.1, d.1)),
            ]
        }
    }
}

/// Where a block starts in its window: the bars before it are the last of the
/// block before.
pub(crate) const NEW: usize = 4;

/// The shortest range any function's stretches are for.
pub(crate) const LEAST: usize = 256;

/// Bars a stretch starts early. `decay`: after which no bit of a start is left.
/// `delayed`: the filter also carries the bar before last. The two values must
/// agree at once, and rounding keeps them a few last bits apart for a time that
/// grows with the square of the period. The 256 is measured: fewer bars cost
/// stretches done twice, never a value.
pub(crate) fn warm(decay: i32, delayed: bool) -> usize {
    let decay = i64::from(decay);
    let bars = decay + if delayed { decay * decay / 256 } else { 0 };
    ((bars.clamp(0, 1 << 27) + 7) & !3) as usize
}

/// Bars from which the stretches are faster than the loop.
pub(crate) fn least(warm: usize, halves: usize) -> usize {
    (halves * (warm / 2)).max(LEAST)
}

/// A loop's remaining passes: `I` inputs, `C` values carried from pass to pass,
/// `K` that no pass changes and `O` outputs.
pub(crate) struct Lanes<'a, const I: usize, const C: usize, const K: usize, const O: usize> {
    /// Passes to make.
    pub(crate) bars: usize,
    /// Passes a lane makes before its output counts, a multiple of 4.
    pub(crate) warm: usize,
    /// Passes from which to split, at least `warm + 16`.
    pub(crate) least: usize,
    /// Each from the bar the first pass reads newest.
    pub(crate) inputs: [&'a [f64]; I],
    /// What the first pass finds at 1, 2, .. bars before that.
    pub(crate) before: [[f64; NEW]; I],
    pub(crate) carried: [f64; C],
    pub(crate) fixed: [f64; K],
    pub(crate) outs: [&'a mut [f64]; O],
}

impl<const I: usize, const C: usize, const K: usize, const O: usize> Lanes<'_, I, C, K, O> {
    /// All passes of the loop, four stretches side by side while they last.
    ///
    /// Lane 0 goes on from the bar before; a later one starts `warm` bars early,
    /// from zero, and counts only if it takes over on the bits the lane before
    /// it ended on. From the first that does not, the rest is split again.
    ///
    /// `block(carried, fixed, inputs)` makes four passes and answers the values
    /// to write. Bar `k` of the four, and of those before them, is at
    /// `inputs[_][NEW + k]`. Call it from one place: LLVM inlines it for that.
    #[cfg_attr(target_arch = "x86_64", target_feature(enable = "fma"))]
    #[cfg_attr(target_arch = "aarch64", target_feature(enable = "neon"))]
    #[inline]
    pub(crate) fn run(self, block: impl Fn(&mut [V4; C], &[V4; K], &[[V4; 8]; I]) -> [[V4; 4]; O]) {
        let Lanes { bars, warm, least, inputs, mut before, mut carried, fixed, outs } = self;
        let outs = outs.map(|out| Cell::from_mut(out).as_slice_of_cells());
        let mut k = [all(0.0); K];
        for (k, fixed) in k.iter_mut().zip(fixed) {
            *k = all(fixed);
        }
        let mut short = [[[0.0; 4]]; I];
        let short_outs = [(); O].map(|()| [[0.0; 4].map(Cell::new)]);
        let mut done = 0;
        while done < bars {
            let left = bars - done;
            // Too few to split: the same bars in every lane, and the last one to
            // three filled up to four.
            let split = left >= least;
            let filled = left < 4;
            let (lead, len) = if split { (warm, ((left - warm) / 4) & !3) } else { (0, left & !3) };
            let apart = if split { len } else { 0 };
            let fours = if filled { 1 } else { (lead + len) / 4 };
            if filled {
                for (short, input) in short.iter_mut().zip(inputs) {
                    short[0][..left].copy_from_slice(&input[done..bars]);
                }
            }

            let mut c = [all(0.0); C];
            for (c, carried) in c.iter_mut().zip(carried) {
                *c = if split { of([carried, 0.0, 0.0, 0.0]) } else { all(carried) };
            }
            let mut last = [[all(0.0); NEW]; I];
            for ((last, input), before) in last.iter_mut().zip(inputs).zip(before) {
                for (b, (last, before)) in last.iter_mut().rev().zip(before).enumerate() {
                    let bar = |lane: usize| if split { input[done + lane * apart - 1 - b] } else { before };
                    *last = of([before, bar(1), bar(2), bar(3)]);
                }
            }
            // Fours of one length, sliced here: no check is left in the loop.
            // Not `array::map`, which LLVM leaves in memory, and the checks in
            // place.
            let mut from: [[&[[f64; 4]]; 4]; I] = [[&[]; 4]; I];
            for ((from, input), short) in from.iter_mut().zip(inputs).zip(&short) {
                let lane = |lane: usize| if filled { &short[..fours] } else { &input[done + lane * apart..].as_chunks::<4>().0[..fours] };
                *from = [lane(0), lane(1), lane(2), lane(3)];
            }
            let mut to: [[&[[Cell<f64>; 4]]; 4]; O] = [[&[]; 4]; O];
            for ((to, out), short) in to.iter_mut().zip(outs).zip(&short_outs) {
                let lane = |lane: usize| if filled { &short[..fours] } else { &out[done + lane * apart..].as_chunks::<4>().0[..fours] };
                *to = [lane(0), lane(1), lane(2), lane(3)];
            }

            let mut start = c;
            for part in [0..lead / 4, lead / 4..fours] {
                start = c;
                for i in part {
                    let mut x = [[all(0.0); 8]; I];
                    for n in 0..I {
                        let (from, old) = (&from[n], last[n]);
                        let new = turn([of(from[0][i]), of(from[1][i]), of(from[2][i]), of(from[3][i])]);
                        x[n] = [old[0], old[1], old[2], old[3], new[0], new[1], new[2], new[3]];
                        last[n] = new;
                    }
                    // What a lane writes while it warms up, the lane before it
                    // writes again later.
                    let y = block(&mut c, &k, &x);
                    for n in 0..O {
                        for (to, y) in to[n].iter().zip(turn(y[n])) {
                            put(y, &to[i]);
                        }
                    }
                }
            }

            let (mut begun, mut ended) = ([[0.0; 4]; C], [[0.0; 4]; C]);
            for n in 0..C {
                begun[n] = values(start[n]);
                ended[n] = values(c[n]);
            }
            let joined = |lane: usize| (0..C).all(|n| begun[n][lane].to_bits() == ended[n][lane - 1].to_bits());
            let good = if split { (1..4).find(|lane| !joined(*lane)).unwrap_or(4) } else { 1 };
            carried = ended.map(|c| c[good - 1]);
            if filled {
                for (out, short) in outs.iter().zip(&short_outs) {
                    for (out, short) in out[done..bars].iter().zip(&short[0]) {
                        out.set(short.get());
                    }
                }
                break;
            }
            done += lead + good * len;
            before = inputs.map(|input| core::array::from_fn(|b| input[done - 1 - b]));
        }
    }
}
