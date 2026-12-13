/* TA-LIB Copyright (c) 1999-2027, Mario Fortier
 * SPDX-License-Identifier: BSD-3-Clause
 */

//! Apple's vForce, the array routines of the Accelerate framework, behind safe
//! functions.
//!
//! Only macOS on Apple Silicon has them here: everywhere else [`kernel`] is
//! `None`, and the caller computes one value at a time with the `f64` methods.
//!
//! The routines are bound at run time, at the first [`kernel`] or [`loaded`]
//! call, and never linked: linking Accelerate adds its load to the start of
//! every program that depends on this crate, whatever it calls.

/// An elementary function [`kernel`] can have a routine for.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Function {
    /// `f64::acos`.
    Acos,
    /// `f64::asin`.
    Asin,
    /// `f64::atan`.
    Atan,
    /// `f64::cos`.
    Cos,
    /// `f64::cosh`.
    Cosh,
    /// `f64::exp`.
    Exp,
    /// `f64::ln`.
    Log,
    /// `f64::log10`.
    Log10,
    /// `f64::sin`.
    Sin,
    /// `f64::sinh`.
    Sinh,
    /// `f64::tan`.
    Tan,
    /// `f64::tanh`.
    Tanh,
}

/// A bound routine.
#[derive(Clone, Copy)]
pub struct Kernel(imp::Routine);

impl Kernel {
    /// `output[k] = f(input[k])` for every `k`. A result can differ from the
    /// `f64` method's in the last bits, in the sign of a zero and in the bits
    /// of a NaN.
    ///
    /// # Panics
    ///
    /// When the two slices differ in length.
    pub fn map(self, input: &[f64], output: &mut [f64]) {
        assert!(input.len() == output.len(), "one output per input");
        for (input, output) in input.chunks(MAX_COUNT).zip(output.chunks_mut(MAX_COUNT)) {
            imp::run(self.0, input, output);
        }
    }
}

/// vForce computes in blocks of this many values, and one value in a block can
/// change another's result.
const BLOCK: usize = 8;
/// The most values one call is given, a multiple of [`BLOCK`]. It is the C
/// library's: the same calls on both sides give the same bits, whatever the
/// values.
const MAX_COUNT: usize = 128;
const _: () = assert!(MAX_COUNT % BLOCK == 0);

/// The routine for `function`, or `None` where there is no vector library.
/// The answer never changes within a process, and is the same for every
/// function.
#[inline]
#[must_use]
pub fn kernel(function: Function) -> Option<Kernel> {
    imp::bound(function).map(Kernel)
}

/// Whether [`kernel`] has a routine, for every [`Function`] at once.
#[inline]
#[must_use]
pub fn loaded() -> bool {
    kernel(Function::Acos).is_some()
}

#[cfg(all(target_os = "macos", target_arch = "aarch64"))]
mod imp {
    use super::{Function, BLOCK, MAX_COUNT};
    use std::ffi::{c_char, c_int, c_void, CStr};
    use std::mem::MaybeUninit;
    use std::sync::OnceLock;

    /// `void vv<fn>( double *out, const double *in, const int *count )`.
    pub(super) type Routine = unsafe extern "C" fn(*mut f64, *const f64, *const c_int);

    /// In [`Function`]'s order.
    const SYMBOLS: [&CStr; 12] = [
        c"vvacos", c"vvasin", c"vvatan", c"vvcos", c"vvcosh", c"vvexp", c"vvlog", c"vvlog10",
        c"vvsin", c"vvsinh", c"vvtan", c"vvtanh",
    ];

    /// The first holds vForce alone and loads in a small fraction of the time
    /// the whole framework takes; the framework is the documented path, kept
    /// behind it.
    const IMAGES: [&CStr; 2] = [
        c"/System/Library/Frameworks/Accelerate.framework/Versions/A/Frameworks/vecLib.framework/Versions/A/libvMisc.dylib",
        c"/System/Library/Frameworks/Accelerate.framework/Versions/A/Accelerate",
    ];

    const RTLD_LAZY: c_int = 0x1;
    const RTLD_LOCAL: c_int = 0x4;

    extern "C" {
        fn dlopen(path: *const c_char, mode: c_int) -> *mut c_void;
        fn dlsym(handle: *mut c_void, symbol: *const c_char) -> *mut c_void;
    }

    /// Every routine, or none.
    static BOUND: OnceLock<Option<[Routine; SYMBOLS.len()]>> = OnceLock::new();

    fn open(image: &CStr) -> Option<[Routine; SYMBOLS.len()]> {
        // SAFETY: a NUL-terminated path, to a system library.
        let handle = unsafe { dlopen(image.as_ptr(), RTLD_LAZY | RTLD_LOCAL) };
        if handle.is_null() {
            return None;
        }
        // SAFETY: an open handle and a NUL-terminated name.
        let found = SYMBOLS.map(|symbol| unsafe { dlsym(handle, symbol.as_ptr()) });
        if found.iter().any(|address| address.is_null()) {
            return None;
        }
        // SAFETY: each address is a vForce array routine, whose C signature
        // `Routine` is. The handle is never closed, so it stays valid.
        Some(found.map(|address| unsafe { std::mem::transmute::<*mut c_void, Routine>(address) }))
    }

    #[inline]
    pub(super) fn bound(function: Function) -> Option<Routine> {
        BOUND
            .get_or_init(|| IMAGES.into_iter().find_map(open))
            .as_ref()
            .map(|routines| routines[function as usize])
    }

    /// At most [`MAX_COUNT`] values, in one call.
    pub(super) fn run(routine: Routine, input: &[f64], output: &mut [f64]) {
        assert!(input.len() == output.len() && input.len() <= MAX_COUNT);
        let count = input.len() as c_int;
        if input.len() % BLOCK == 0 {
            // SAFETY: the routine reads `count` values from `input` and writes
            // `count` values to `output`, which hold that many and cannot overlap.
            unsafe { routine(output.as_mut_ptr(), input.as_ptr(), &count) }
            return;
        }
        // The last block is filled up with an ordinary value, so that nothing
        // past the end of `input` is read.
        let mut padded = [const { MaybeUninit::<f64>::uninit() }; MAX_COUNT];
        for (slot, value) in padded.iter_mut().zip(input) {
            slot.write(*value);
        }
        // Not a fill of a range: that compiles to a call into the C library,
        // which a short input would feel.
        let mut end = input.len();
        while end % BLOCK != 0 {
            padded[end].write(0.5);
            end += 1;
        }
        // SAFETY: as above, from `padded`, whose every slot up to the end of the
        // block that holds the last value is written.
        unsafe { routine(output.as_mut_ptr(), padded.as_ptr().cast(), &count) }
    }
}

#[cfg(not(all(target_os = "macos", target_arch = "aarch64")))]
mod imp {
    use super::Function;

    #[derive(Clone, Copy)]
    pub(super) enum Routine {}

    #[inline(always)]
    pub(super) fn bound(_: Function) -> Option<Routine> {
        None
    }

    pub(super) fn run(routine: Routine, _: &[f64], _: &mut [f64]) {
        match routine {}
    }
}
