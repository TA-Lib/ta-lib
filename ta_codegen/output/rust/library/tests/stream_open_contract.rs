/* TA-LIB Copyright (c) 1999-2027, Mario Fortier
 * SPDX-License-Identifier: BSD-3-Clause
 */

//! An empty history for the Rust streaming openers: rule rS7
//! (`https://ta-lib.org/spec/streaming/#rs7`), issue #268.
//!
//! An empty history answers `InsufficientHistory`, after every argument check,
//! like any history too short to open.
//!
//! No cross-language gate reaches it. The JSON-RPC servers hand every opener the
//! full series, so a backend that went back to `BadParam` here stays green in
//! `--codegen` and `--xlang-hash` alike — and the four backends have to agree,
//! because that is the whole point of giving the fault its own code.
//!
//! Rule rS5 — the fill output's capacity — is here too, for the same reason:
//! the servers hand every opener an output the length of the whole history, so
//! nothing cross-language reaches a short one.

#![allow(non_snake_case)]

use ta_lib::{Core, MAType, RetCode};

fn series(n: usize) -> Vec<f64> {
    (0..n).map(|i| 100.0 + 10.0 * (0.1 * i as f64).sin()).collect()
}

#[test]
fn an_empty_history_is_insufficient() {
    let core = Core::new();
    let empty: [f64; 0] = [];
    let mut out = [0.0_f64; 8];

    assert_eq!(core.sma_open(&empty, 30).err(), Some(RetCode::InsufficientHistory));
    assert_eq!(
        core.sma_open_and_fill(&empty, 30, &mut out).err(),
        Some(RetCode::InsufficientHistory)
    );
    // After every argument check: a bad parameter or an absent output wins.
    assert_eq!(core.sma_open(&empty, 0).err(), Some(RetCode::BadParam));
    assert_eq!(
        core.sma_open_and_fill(&empty, 30, &mut []).err(),
        Some(RetCode::BadParam)
    );
    // A candlestick reaches it through four legs, and the dispatch tier and the
    // period bank hand-roll their own prologue.
    assert_eq!(
        core.cdldoji_open(&empty, &empty, &empty, &empty).err(),
        Some(RetCode::InsufficientHistory)
    );
    assert_eq!(
        core.ma_open(&empty, 30, MAType::EMA).err(),
        Some(RetCode::InsufficientHistory)
    );
    // MAMA's discarded FAMA scratch is sized by the history.
    assert_eq!(
        core.ma_open_and_fill(&empty, 30, MAType::MAMA, &mut out).err(),
        Some(RetCode::InsufficientHistory)
    );
    assert_eq!(
        core.mavp_open(&empty, &empty, 2, 30, MAType::SMA).err(),
        Some(RetCode::InsufficientHistory)
    );
    assert_eq!(
        core.mavp_open(&empty, &empty, 30, 2, MAType::SMA).err(),
        Some(RetCode::BadParam)
    );
}

/// A history one bar longer than the index domain holds. The allocation is
/// zeroed and never read, so no memory is committed for it; keep the length
/// check ahead of every read of the series or this test starts costing 800 MB.
#[cfg(target_pointer_width = "64")]
#[test]
fn a_history_past_the_index_domain_is_an_index_fault() {
    let core = Core::new();
    let long = vec![0.0_f64; Core::INDEX_MAX + 2];
    let mut out = [0.0_f64; 8];

    assert_eq!(core.sma_open(&long, 30).err(), Some(RetCode::OutOfRangeEndIndex));
    assert_eq!(
        core.sma_open_and_fill(&long, 30, &mut out).err(),
        Some(RetCode::OutOfRangeEndIndex)
    );
    assert_eq!(
        core.cdldoji_open(&long, &long, &long, &long).err(),
        Some(RetCode::OutOfRangeEndIndex)
    );
    assert_eq!(
        core.ma_open(&long, 30, MAType::EMA).err(),
        Some(RetCode::OutOfRangeEndIndex)
    );
    assert_eq!(
        core.mavp_open(&long, &long, 2, 30, MAType::SMA).err(),
        Some(RetCode::OutOfRangeEndIndex)
    );
    // Ahead of a combination only the lookback refuses.
    assert_eq!(core.frama_open(&long, &long, 17).err(), Some(RetCode::OutOfRangeEndIndex));
    assert_eq!(
        core.mavp_open(&long, &long, 30, 2, MAType::SMA).err(),
        Some(RetCode::OutOfRangeEndIndex)
    );
}

/// The last bar a stream counts is `INDEX_MAX`.
#[cfg(target_pointer_width = "64")]
#[test]
fn a_stream_refuses_the_bar_past_the_index_domain() {
    let core = Core::new();
    let data = series(60);
    macro_rules! walk {
        ($($open:expr),+ $(,)?) => {$({
            let mut s = $open.unwrap().0;
            let at = s.out_range();
            for _ in at.beg_idx + at.count..Core::INDEX_MAX {
                s.advance().unwrap();
            }
            s.clone().advance().unwrap();
            assert_eq!(s.peek(101.0), s.update(101.0));
            let (full, held) = (s.out_range(), s.value());
            assert_eq!(full.beg_idx + full.count, Core::INDEX_MAX + 1);
            assert_eq!(s.advance().err(), Some(RetCode::OutOfRangeEndIndex));
            // Another bar: at a period of 1 the value is the bar.
            assert_eq!(s.update(102.0).err(), Some(RetCode::OutOfRangeEndIndex));
            assert!(s.peek(101.0).is_ok());
            assert_eq!((s.out_range(), s.value()), (full, held));
        })+};
    }
    walk!(
        core.sma_open(&data, 14),
        core.ema_open(&data, 1),
        core.ema_open(&data, 14),
    );
}

/// The controls, without which the assertions above would pass against an
/// opener that answered `InsufficientHistory` for everything.
#[test]
fn the_other_rejections_keep_their_own_codes() {
    let core = Core::new();
    let data = series(252);

    // A one-bar history is short too, but is checked after the arguments.
    assert_eq!(
        core.sma_open(&data[..1], 30).err(),
        Some(RetCode::InsufficientHistory)
    );
    assert_eq!(
        core.sma_open_and_fill(&data[..1], 30, &mut []).err(),
        Some(RetCode::BadParam)
    );
    // A parameter outside its range is still the catch-all.
    assert_eq!(core.sma_open(&data, 0).err(), Some(RetCode::BadParam));
    // So is a second input of a different length — `historyLen` is the FIRST
    // input's, so a later one disagreeing is an argument fault, not an empty
    // history.
    assert_eq!(
        core.stoch_open(&data, &data[..100], &data, 5, 3, MAType::SMA, 3, MAType::SMA).err(),
        Some(RetCode::BadParam)
    );
    // ...including when the disagreeing one is the empty slice.
    assert_eq!(
        core.stoch_open(&data, &[], &data, 5, 3, MAType::SMA, 3, MAType::SMA).err(),
        Some(RetCode::BadParam)
    );
    // And a full history still opens.
    assert!(core.sma_open(&data, 30).is_ok());
}

/// Rule rS5, from both sides. The bound is `historyLen - lookback` — the count
/// the fill actually writes, not the width of the history — so an
/// exactly-sized output has to be ACCEPTED and one element shorter REJECTED.
/// Only the pair pins the arithmetic: a bound of `historyLen` would reject the
/// first, and no bound at all would accept the second.
#[test]
fn the_fill_output_bound_from_both_sides() {
    let core = Core::new();
    let data = series(252);
    let lb = core.sma_lookback(30).expect("a valid period");
    let produced = data.len() - lb;

    assert_eq!(lb, 29, "the probe needs a lookback it can be one short of");
    assert!(produced < data.len(), "the produced count is shorter than the history");

    let mut exact = vec![0.0_f64; produced];
    let (_h, range) = core.sma_open_and_fill(&data, 30, &mut exact).expect("an exactly-sized output");
    assert_eq!(range.beg_idx, lb);
    assert_eq!(range.count, produced, "the fill wrote exactly the bound");

    let mut short = vec![0.0_f64; produced - 1];
    assert_eq!(
        core.sma_open_and_fill(&data, 30, &mut short).err(),
        Some(RetCode::BadParam),
        "one element short of the produced count is rejected"
    );

    // ...and rejected rather than panicked, which is the whole point: the
    // undersized slice used to fault inside the fill with the buffer already
    // partly written.
    let mut short2 = vec![0.0_f64; produced - 1];
    assert!(
        !panics(|| {
            let _ = core.sma_open_and_fill(&data, 30, &mut short2);
        }),
        "the public frame answers before the bounds assert"
    );
    assert!(short2.iter().all(|v| *v == 0.0), "a rejected fill wrote nothing");

    // An oversized output is legal and produces the identical values: the bound
    // is a minimum, and this is what says the exact case above was not luck.
    let mut roomy = vec![0.0_f64; data.len()];
    let (_h2, r2) = core.sma_open_and_fill(&data, 30, &mut roomy).expect("an oversized output");
    assert_eq!(r2.count, produced);
    assert!(
        exact.iter().zip(roomy.iter()).all(|(a, b)| a.to_bits() == b.to_bits()),
        "the exactly-sized fill is bit-identical to the roomy one"
    );
}

/// The bound on the tiers that hand-roll their own fill: the dispatch tier, the
/// period bank, and a multi-output composed function, whose sub-calls fill
/// scratch of their own rather than the caller's slices.
#[test]
fn the_fill_output_bound_holds_on_every_tier() {
    let core = Core::new();
    let data = series(252);
    let periods = vec![5.0_f64; 252];

    // Dispatch, including the identity arm, whose lookback is 0.
    for (period, ma) in [(30, MAType::EMA), (1, MAType::SMA)] {
        let lb = core.ma_lookback(period, ma).expect("a valid period");
        let produced = data.len() - lb;
        let mut exact = vec![0.0_f64; produced];
        assert!(core.ma_open_and_fill(&data, period, ma, &mut exact).is_ok(), "MA exact");
        let mut short = vec![0.0_f64; produced - 1];
        assert_eq!(
            core.ma_open_and_fill(&data, period, ma, &mut short).err(),
            Some(RetCode::BadParam),
            "MA one short"
        );
    }

    // Period bank.
    let lb = core.mavp_lookback(2, 30, MAType::SMA).expect("a valid window");
    let produced = data.len() - lb;
    let mut exact = vec![0.0_f64; produced];
    assert!(core.mavp_open_and_fill(&data, &periods, 2, 30, MAType::SMA, &mut exact).is_ok());
    let mut short = vec![0.0_f64; produced - 1];
    assert_eq!(
        core.mavp_open_and_fill(&data, &periods, 2, 30, MAType::SMA, &mut short).err(),
        Some(RetCode::BadParam)
    );

    // Composed, three outputs: each is checked separately, so a short THIRD
    // output is rejected while the first two are exact.
    let lb = core.bbands_lookback(20, 2.0, 2.0, MAType::SMA).expect("valid");
    let produced = data.len() - lb;
    let (mut a, mut b, mut c) = (vec![0.0; produced], vec![0.0; produced], vec![0.0; produced]);
    assert!(core.bbands_open_and_fill(&data, 20, 2.0, 2.0, MAType::SMA, &mut a, &mut b, &mut c).is_ok());
    let (mut a2, mut b2, mut c2) = (vec![0.0; produced], vec![0.0; produced], vec![0.0; produced - 1]);
    assert_eq!(
        core.bbands_open_and_fill(&data, 20, 2.0, 2.0, MAType::SMA, &mut a2, &mut b2, &mut c2).err(),
        Some(RetCode::BadParam),
        "each output is bounded separately"
    );
}

/// A history too short to produce anything must still reach rS7. The capacity
/// bound floors at zero for exactly this reason: `historyLen - lookback` is
/// negative there, and the caller's mistake is the history, not the buffer.
#[test]
fn a_short_history_reaches_the_warm_up_check_not_the_capacity_one() {
    let core = Core::new();
    let data = series(252);
    let lb = core.sma_lookback(30).expect("valid");
    // A full-size output is the only shape that can observe a write: the
    // capacity bound floors at zero here, so the body runs with the caller's
    // buffer bound and rejects from inside it. That is #389's class.
    const SENTINEL: f64 = -777.0;
    let mut armed = vec![SENTINEL; data.len()];
    assert_eq!(
        core.sma_open_and_fill(&data[..lb], 30, &mut armed).err(),
        Some(RetCode::InsufficientHistory)
    );
    assert!(armed.iter().all(|v| *v == SENTINEL), "a rejection from inside the body wrote nothing");

    let mut one = [0.0_f64; 1];
    assert_eq!(
        core.sma_open_and_fill(&data[..lb], 30, &mut one).err(),
        Some(RetCode::InsufficientHistory),
        "a history one short of lookback + 1 is rS7 for any output that is there"
    );

    // An empty output is an absent one, short history or not.
    let mut nothing: [f64; 0] = [];
    assert_eq!(
        core.sma_open_and_fill(&data[..lb], 30, &mut nothing).err(),
        Some(RetCode::BadParam)
    );
}

/// Rule rS5 on each output of a two-output opener: either one short is
/// rejected, and both exactly sized are accepted.
#[test]
fn every_fill_output_is_bounded() {
    let core = Core::new();
    let data = series(252);
    let produced = data.len() - core.mama_lookback(0.5, 0.05).expect("valid");

    let (mut mama, mut fama) = (vec![0.0_f64; produced], vec![0.0_f64; produced]);
    let (_h, range) = core
        .mama_open_and_fill(&data, 0.5, 0.05, &mut mama, &mut fama)
        .expect("both outputs exactly sized");
    assert_eq!(range.count, produced);

    for (m, f) in [(produced - 1, produced), (produced, produced - 1)] {
        let (mut mama, mut fama) = (vec![0.0_f64; m], vec![0.0_f64; f]);
        assert_eq!(
            core.mama_open_and_fill(&data, 0.5, 0.05, &mut mama, &mut fama).err(),
            Some(RetCode::BadParam),
            "an output one short ({m}, {f})"
        );
    }
}

/// Run `f` with the panic message suppressed, and say whether it panicked.
fn panics(f: impl FnOnce()) -> bool {
    let prior = std::panic::take_hook();
    std::panic::set_hook(Box::new(|_| {}));
    let outcome = std::panic::catch_unwind(std::panic::AssertUnwindSafe(f));
    std::panic::set_hook(prior);
    outcome.is_err()
}

/// These handles keep their last two values: `value` and `advance` must agree with
/// `update` on which one is the last.
#[test]
fn value_and_advance_agree_with_update() {
    let core = Core::new();
    let input: Vec<f64> = (0..64).map(|i| 100.0 + 10.0 * (f64::from(i) / 7.0).sin()).collect();
    macro_rules! check {
        ($name:literal, $open:expr, $update:expr) => {
            for period in [1, 2, 5] {
                for n in 40..42 {
                    let mut handle = $open(n, period);
                    let mut plain = handle.clone();
                    for (i, &x) in input[n..].iter().enumerate() {
                        if i % 3 == 1 {
                            let (before, count) = (handle.value(), handle.out_range().count);
                            handle.advance().unwrap();
                            assert_eq!((handle.value(), handle.out_range().count), (before, count + 1), "{}({period}) from {n}, bar {i}", $name);
                        }
                        let (got, want) = ($update(&mut handle, x), $update(&mut plain, x));
                        assert_eq!((got, handle.value()), (want, want), "{}({period}) from {n}, bar {i}", $name);
                    }
                }
            }
        };
    }
    check!("EMA", |n: usize, p| core.ema_open(&input[..n], p).unwrap().0, |h: &mut ta_lib::EmaStream, x| h.update(x).unwrap());
    check!("ZLEMA", |n: usize, p| core.zlema_open(&input[..n], p).unwrap().0, |h: &mut ta_lib::ZlemaStream, x| h.update(x).unwrap());
    check!("EFI", |n: usize, p| core.efi_open(&input[..n], &input[..n], p).unwrap().0, |h: &mut ta_lib::EfiStream, x| h.update(x, x).unwrap());
}

/// At a period of 1 `peek` runs the ordinary bar, whose coefficients must leave
/// every input as it is, whatever bar came before it.
#[test]
fn a_period_of_1_returns_each_bar_down_to_the_sign_of_a_zero() {
    let core = Core::new();
    let mut handle = core.ema_open(&[3.0, -2.0], 1).unwrap().0;
    for x in [0.0, -0.0, 5.5, -0.0, 0.0, -7.25, -0.0, 0.0, 1e-300, -1e30, f64::MIN_POSITIVE] {
        assert_eq!(handle.peek(x).unwrap().to_bits(), x.to_bits(), "peek {x:?}");
        assert_eq!(handle.update(x).unwrap().to_bits(), x.to_bits(), "update {x:?}");
        assert_eq!(handle.value().to_bits(), x.to_bits(), "value {x:?}");
    }
}
