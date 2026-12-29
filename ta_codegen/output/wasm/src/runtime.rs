//! The module's state and the checks every `<name>_batch` export shares.
//!
//! Hand-written, not generated: this file lives in
//! `ta_codegen/generator/templates/wasm/runtime.rs` and is copied verbatim into
//! the crate by `generate`.

use crate::{candle_setting_type_from_int, func_unst_id_from_int, CANDLE_SLOTS, UNSTABLE_SLOTS};
use std::cell::UnsafeCell;
use std::sync::atomic::{AtomicU32, AtomicU64, AtomicUsize, Ordering};
use std::sync::{LazyLock, Mutex, PoisonError};
use ta_lib::{CandleSetting, Core, EMAVariation, OutRange, RangeType, RetCode};

/// The settings every export reads. Only [`settings`] replaces them.
pub(crate) static CORE: InForce = InForce(LazyLock::new(|| Slot(UnsafeCell::new(Core::new()))));
static DEFAULTS: LazyLock<Core> = LazyLock::new(Core::new);

/// The settings [`settings`] reads from [`settings_words`], as 64-bit words:
/// each candle setting's factor, then 32-bit fields, two to a word, low half
/// first: each unstable-period slot, each candle setting's range type, each
/// one's average period, the EMA variation. The glue writes the same layout.
const CORE_INTS: usize = UNSTABLE_SLOTS + 2 * CANDLE_SLOTS + 1;
const CORE_WORDS: usize = CANDLE_SLOTS + CORE_INTS.div_ceil(2);

#[cfg(not(all(target_arch = "wasm32", not(target_feature = "atomics"))))]
compile_error!("CORE is sound only in a WebAssembly module with no threads");

pub(crate) struct InForce(LazyLock<Slot>);
struct Slot(UnsafeCell<Core>);

// SAFETY: a wasm32 module built without `atomics` has no shared memory, so
// only the one thread that instantiated it can reach the slot.
unsafe impl Sync for Slot {}

impl std::ops::Deref for InForce {
    type Target = Core;

    #[inline(always)]
    fn deref(&self) -> &Core {
        // SAFETY: `settings` alone writes the slot, and no `&Core` lives
        // across it: each export drops the one it takes before it returns, and
        // nothing runs between an export's call and its return, since the
        // module imports nothing, so a call never leaves it, and has no threads.
        unsafe { &*self.0 .0.get() }
    }
}

/// What an export returns when it refuses the call itself, before the crate
/// sees it. No `RetCode` negates to it.
pub(crate) const DECLINED: i32 = i32::MIN;

/// What an export returns for a slice not wholly inside the region the last
/// `scratch` call handed out: the glue and the module disagree about the
/// frame, which is a defect, never a call to answer from TypeScript.
pub(crate) const OUT_OF_FRAME: i32 = i32::MIN + 1;

static OUT_RANGE: [AtomicU32; 2] = [AtomicU32::new(0), AtomicU32::new(0)];

/// Address of two `u32`: the begin index and the count of the last call that
/// succeeded. Fixed for the life of the instance.
#[no_mangle]
pub extern "C" fn out_range() -> *const u32 {
    OUT_RANGE.as_ptr().cast()
}

static BATCH_CALLS: AtomicU32 = AtomicU32::new(0);

/// The `<name>_batch` calls this instance has entered. Only those exports
/// advance it, so a move by one proves an export was entered: not that it
/// returned, nor that the arrays the caller got back came from it.
#[no_mangle]
pub extern "C" fn batch_calls() -> u32 {
    BATCH_CALLS.load(Ordering::Relaxed)
}

pub(crate) fn entered() {
    BATCH_CALLS.fetch_add(1, Ordering::Relaxed);
}

const ALIGN: usize = 64;
static SCRATCH: Mutex<Vec<f64>> = Mutex::new(Vec::new());
static FRAME: [AtomicUsize; 2] = [AtomicUsize::new(0), AtomicUsize::new(0)];

/// At least `bytes` bytes from a 64-byte boundary, kept across calls: the
/// allocator aligns to 8 only, and a vectorised loop then splits a cache line on
/// every fourth access, enough to make it slower than the scalar one on Intel. A call that has
/// to grow it moves it and may grow linear memory, so take the pointer, then
/// every view on memory, after the last `scratch` call.
#[no_mangle]
pub extern "C" fn scratch(bytes: usize) -> *mut f64 {
    let mut buf = SCRATCH.lock().unwrap_or_else(PoisonError::into_inner);
    let words = bytes.div_ceil(size_of::<f64>()) + ALIGN / size_of::<f64>() - 1;
    if buf.len() < words {
        // Released before the larger one is allocated, which may then reuse its space.
        *buf = Vec::new();
        *buf = vec![0.0; words];
    }
    let at = buf.as_mut_ptr();
    let start = (at as usize).next_multiple_of(ALIGN);
    FRAME[0].store(start, Ordering::Relaxed);
    FRAME[1].store(start.saturating_add(bytes), Ordering::Relaxed);
    at.wrapping_byte_add(start - at as usize)
}

fn in_frame(spans: &[(usize, usize)]) -> bool {
    let (lo, hi) = (FRAME[0].load(Ordering::Relaxed), FRAME[1].load(Ordering::Relaxed));
    spans.iter().all(|&(at, bytes)| bytes == 0 || (at >= lo && at <= hi && bytes <= hi - at))
}

/// 0, or the code an export returns before it forms a slice. Keep it out of
/// line: inlined, it is copied into every export.
#[inline(never)]
pub(crate) fn refusal(outs: &[(usize, usize)], ins: &[(usize, usize)]) -> i32 {
    if !in_frame(outs) || !in_frame(ins) {
        OUT_OF_FRAME
    } else if disjoint(outs, ins) {
        0
    } else {
        DECLINED
    }
}

static SETTINGS_WORDS: [AtomicU64; CORE_WORDS] = [const { AtomicU64::new(0) }; CORE_WORDS];

/// Address of the `CORE_WORDS` words [`settings`] reads. Fixed for the life
/// of the instance.
#[no_mangle]
pub extern "C" fn settings_words() -> *mut u64 {
    SETTINGS_WORDS.as_ptr().cast::<u64>().cast_mut()
}

/// Puts settings in force for every later export call: the defaults when
/// `from_words` is 0, else the `Core` the public builder makes of
/// [`settings_words`]. 0 once they are in force; any other return leaves the
/// settings in force as they were.
#[no_mangle]
pub extern "C" fn settings(from_words: i32) -> i32 {
    let core = if from_words == 0 {
        DEFAULTS.clone()
    } else if let Some(core) = configured() {
        core
    } else {
        return DECLINED;
    };
    // SAFETY: no `&Core` taken from `CORE` is alive, as its `deref` states.
    unsafe { *CORE.0 .0.get() = core };
    0
}

fn configured() -> Option<Core> {
    let word = |k: usize| SETTINGS_WORDS[k].load(Ordering::Relaxed);
    let int = |k: usize| (word(CANDLE_SLOTS + k / 2) >> (32 * (k % 2))) as u32 as i32;
    // Set every setting below: one left out keeps its default, with no error.
    // Keep `DEFAULTS` as the seed: a seed of inlined defaults triples this function.
    let mut builder = DEFAULTS.to_builder();
    for slot in 0..UNSTABLE_SLOTS {
        builder = builder.unstable_period(func_unst_id_from_int(slot)?, u32::try_from(int(slot)).ok()?);
    }
    for t in 0..CANDLE_SLOTS {
        let setting = CandleSetting {
            range_type: RangeType::try_from(int(UNSTABLE_SLOTS + t)).ok()?,
            avg_period: int(UNSTABLE_SLOTS + CANDLE_SLOTS + t),
            factor: f64::from_bits(word(t)),
        };
        builder = builder.candle_setting(candle_setting_type_from_int(t as i64)?, setting);
    }
    builder.ema_variation(EMAVariation::try_from(int(CORE_INTS - 1)).ok()?).build().ok()
}

/// `a * b + c` on run-time operands, through the instruction the crate's fused
/// sites use. Both arms must stay those of `fmadd!` in
/// `templates/rust/c_math.rs`, or the load check vouches for another one.
#[cfg(all(target_arch = "wasm32", target_feature = "relaxed-simd"))]
#[no_mangle]
pub extern "C" fn fma_probe(a: f64, b: f64, c: f64) -> f64 {
    use core::arch::wasm32::{f64x2_extract_lane, f64x2_relaxed_madd, f64x2_splat};
    f64x2_extract_lane::<0>(f64x2_relaxed_madd(f64x2_splat(a), f64x2_splat(b), f64x2_splat(c)))
}
#[cfg(not(all(target_arch = "wasm32", target_feature = "relaxed-simd")))]
#[no_mangle]
pub extern "C" fn fma_probe(a: f64, b: f64, c: f64) -> f64 {
    a.mul_add(b, c)
}

pub(crate) fn answer(result: Result<OutRange, RetCode>) -> i32 {
    match result {
        Ok(range) => {
            OUT_RANGE[0].store(range.beg_idx as u32, Ordering::Relaxed);
            OUT_RANGE[1].store(range.count as u32, Ordering::Relaxed);
            range.count as i32
        }
        Err(code) => -code.as_c_int(),
    }
}

pub(crate) fn enum_param<E: TryFrom<i32>>(value: i32, declined: &[i32]) -> Option<E> {
    if declined.contains(&value) {
        return None;
    }
    E::try_from(value).ok()
}

pub(crate) fn span<T>(ptr: *const T, len: usize) -> (usize, usize) {
    (ptr as usize, len.saturating_mul(size_of::<T>()))
}

/// Every output is disjoint from every other output and from every input:
/// a `&mut` slice overlapping any other slice is undefined behaviour that the
/// compiler optimises on, with no trap to show for it.
fn disjoint(outs: &[(usize, usize)], ins: &[(usize, usize)]) -> bool {
    let apart = |a: (usize, usize), b: (usize, usize)| {
        a.1 == 0 || b.1 == 0 || a.0.saturating_add(a.1) <= b.0 || b.0.saturating_add(b.1) <= a.0
    };
    outs.iter().enumerate().all(|(i, &o)| {
        outs[i + 1..].iter().all(|&p| apart(o, p)) && ins.iter().all(|&p| apart(o, p))
    })
}

fn well_formed<T>(ptr: *const T, len: usize) -> bool {
    len == 0
        || (!ptr.is_null()
            && ptr.is_aligned()
            && len <= isize::MAX as usize / size_of::<T>()
            && (ptr as usize).checked_add(len * size_of::<T>()).is_some())
}

/// # Safety
/// `ptr` must address `len` initialised elements in linear memory that no
/// `&mut` slice formed for the same call overlaps.
pub(crate) unsafe fn input<'a, T>(ptr: *const T, len: usize) -> Option<&'a [T]> {
    if !well_formed(ptr, len) {
        return None;
    }
    Some(if len == 0 { &[] } else { std::slice::from_raw_parts(ptr, len) })
}

/// # Safety
/// As [`input`], and no other slice formed for the same call may overlap it.
pub(crate) unsafe fn output<'a, T>(ptr: *mut T, len: usize) -> Option<&'a mut [T]> {
    if !well_formed(ptr, len) {
        return None;
    }
    Some(if len == 0 { &mut [] } else { std::slice::from_raw_parts_mut(ptr, len) })
}
