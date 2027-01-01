/* TA-LIB Copyright (c) 1999-2027, Mario Fortier
 * SPDX-License-Identifier: BSD-3-Clause
 */

//! Generated technical-analysis functions — one private module per indicator,
//! all exposed as methods on [`Core`].

// Types and Core struct are in types.rs (hand-written, not generated).
mod types;
pub use types::*;
mod c_math;
pub(crate) use c_math::*;
#[cfg(any(target_arch = "x86_64", target_arch = "aarch64"))]
mod lanes;

/// Moving-average type selected by an `optInMAType` parameter.
///
/// The values are pinned ABI, shared with C's `TA_MAType` and the Java and
/// C# `MAType`; the list is append-only. Convert a raw value in with
/// [`TryFrom<i32>`](MAType::try_from), and out with `as i32`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
#[non_exhaustive]
#[allow(non_camel_case_types)]
pub enum MAType {
    /// The `TA_MAType_SMA` moving average.
    SMA = 0,
    /// The `TA_MAType_EMA` moving average.
    EMA = 1,
    /// The `TA_MAType_WMA` moving average.
    WMA = 2,
    /// The `TA_MAType_DEMA` moving average.
    DEMA = 3,
    /// The `TA_MAType_TEMA` moving average.
    TEMA = 4,
    /// The `TA_MAType_TRIMA` moving average.
    TRIMA = 5,
    /// The `TA_MAType_KAMA` moving average.
    KAMA = 6,
    /// The `TA_MAType_MAMA` moving average.
    MAMA = 7,
    /// The `TA_MAType_T3` moving average.
    T3 = 8,
    /// The `TA_MAType_HMA` moving average.
    HMA = 9,
    /// Not a moving average: the input is copied through unchanged.
    DISABLED = 10,
    /// Not a moving average: selects the documented default of whichever parameter it is passed to.
    DEFAULT = 11,
    /// The `TA_MAType_ZLEMA` moving average.
    ZLEMA = 12,
    /// The `TA_MAType_RMA` moving average.
    RMA = 13,
    /// The `TA_MAType_VIDYA` moving average.
    VIDYA = 14,
    /// The `TA_MAType_ALMA` moving average.
    ALMA = 15,
    /// The `TA_MAType_SSF` moving average.
    SSF = 16,
    /// The `TA_MAType_USF` moving average.
    USF = 17,
}

impl TryFrom<i32> for MAType {
    type Error = RetCode;

    /// Convert a raw parameter value, as the Abstract API and the JSON-RPC
    /// server hold it.
    ///
    /// `i32::MIN` — C's `TA_INTEGER_DEFAULT` — resolves to the `DEFAULT`
    /// member, so a value arriving through the Abstract API still selects
    /// that parameter's documented default exactly as it does in C. Every
    /// other out-of-domain value is `BadParam`, which is what keeps the
    /// rejection in this crate rather than in a caller that wraps it.
    ///
    /// # Errors
    ///
    /// [`RetCode::BadParam`] if the value names no member.
    fn try_from(value: i32) -> Result<Self, Self::Error> {
        Ok(match value {
            0 => Self::SMA,
            1 => Self::EMA,
            2 => Self::WMA,
            3 => Self::DEMA,
            4 => Self::TEMA,
            5 => Self::TRIMA,
            6 => Self::KAMA,
            7 => Self::MAMA,
            8 => Self::T3,
            9 => Self::HMA,
            10 => Self::DISABLED,
            11 => Self::DEFAULT,
            12 => Self::ZLEMA,
            13 => Self::RMA,
            14 => Self::VIDYA,
            15 => Self::ALMA,
            16 => Self::SSF,
            17 => Self::USF,
            i32::MIN => Self::DEFAULT,
            _ => return Err(RetCode::BadParam),
        })
    }
}

/// How the EMA family is seeded: a setting, not a parameter, and no lookback depends on it.
///
/// Set with [`CoreBuilder::ema_variation`]. The values are pinned ABI, shared
/// with C's `TA_EMAVariation`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default)]
#[non_exhaustive]
pub enum EMAVariation {
    /// The default: each stage starts from the simple average of its first period inputs.
    #[default]
    SmaSeed = 0,
    /// Each stage fed by the input starts from the first value of the series in the caller's array, and each later stage from the first value the stage before it publishes: TA-Lib's MetaStock mode up to 0.7.1.
    FirstBarSeed = 1,
}

impl TryFrom<i32> for EMAVariation {
    type Error = RetCode;

    /// Convert C's integer value.
    ///
    /// # Errors
    ///
    /// [`RetCode::BadParam`] if the value names no member.
    fn try_from(value: i32) -> Result<Self, Self::Error> {
        Ok(match value {
            0 => Self::SmaSeed,
            1 => Self::FirstBarSeed,
            _ => return Err(RetCode::BadParam),
        })
    }
}

// Hand-written test-only modules (not generated; see templates/rust/).
#[cfg(test)]
mod div_zero;
#[cfg(test)]
mod scratch_election;
#[cfg(test)]
mod stream_finite;
#[cfg(test)]
mod stream_out_range;

// Generated test-only modules.
#[cfg(test)]
mod no_phantom_io;

// Generated indicator modules:
mod ac;
mod accbands;
mod acos;
mod ad;
mod add;
mod adosc;
mod adr;
mod adx;
mod adxr;
mod alligator;
mod alma;
mod ao;
mod apo;
mod aroon;
mod aroonosc;
mod asi;
mod asin;
mod atan;
mod atr;
mod avgdev;
mod avgprice;
mod bbands;
mod bbw;
mod beta;
mod bop;
mod cci;
mod cdl2crows;
mod cdl3blackcrows;
mod cdl3inside;
mod cdl3linestrike;
mod cdl3outside;
mod cdl3starsinsouth;
mod cdl3whitesoldiers;
mod cdlabandonedbaby;
mod cdladvanceblock;
mod cdlbelthold;
mod cdlbreakaway;
mod cdlclosingmarubozu;
mod cdlconcealbabyswall;
mod cdlcounterattack;
mod cdldarkcloudcover;
mod cdldoji;
mod cdldojistar;
mod cdldragonflydoji;
mod cdlengulfing;
mod cdleveningdojistar;
mod cdleveningstar;
mod cdlgapsidesidewhite;
mod cdlgravestonedoji;
mod cdlhammer;
mod cdlhangingman;
mod cdlharami;
mod cdlharamicross;
mod cdlhighwave;
mod cdlhikkake;
mod cdlhikkakemod;
mod cdlhomingpigeon;
mod cdlidentical3crows;
mod cdlinneck;
mod cdlinvertedhammer;
mod cdlkicking;
mod cdlkickingbylength;
mod cdlladderbottom;
mod cdllongleggeddoji;
mod cdllongline;
mod cdlmarubozu;
mod cdlmatchinglow;
mod cdlmathold;
mod cdlmorningdojistar;
mod cdlmorningstar;
mod cdlonneck;
mod cdlpiercing;
mod cdlrickshawman;
mod cdlrisefall3methods;
mod cdlseparatinglines;
mod cdlshootingstar;
mod cdlshortline;
mod cdlspinningtop;
mod cdlstalledpattern;
mod cdlsticksandwich;
mod cdltakuri;
mod cdltasukigap;
mod cdlthrusting;
mod cdltristar;
mod cdlunique3river;
mod cdlupsidegap2crows;
mod cdlxsidegap3methods;
mod ce;
mod ceil;
mod cg;
mod chop;
mod choptr;
mod cksp;
mod cmf;
mod cmo;
mod cmou;
mod coppock;
mod correl;
mod cos;
mod cosh;
mod cpr;
mod crsi;
mod cti;
mod cumsum;
mod cvi;
mod dema;
mod disparity;
mod div;
mod dmi;
mod donchian;
mod dosc;
mod dpo;
mod dx;
mod efi;
mod ema;
mod emv;
mod er;
mod eri;
mod exp;
mod fisher;
mod floor;
mod fosc;
mod fractal;
mod frama;
mod gator;
mod ha;
mod hma;
mod ht_dcperiod;
mod ht_dcphase;
mod ht_phasor;
mod ht_sine;
mod ht_trendline;
mod ht_trendmode;
mod hv;
mod ibs;
mod ichimoku;
mod imi;
mod kama;
mod kc;
mod kdj;
mod kst;
mod kstext;
mod kurtosis;
mod kvo;
mod linearreg;
mod linearreg_angle;
mod linearreg_intercept;
mod linearreg_slope;
mod ln;
mod log10;
mod lrsi;
mod ma;
mod macd;
mod macdext;
mod macdfix;
mod macdv;
mod maenv;
mod mama;
mod marketfi;
mod massi;
mod mavp;
mod max;
mod maxdd;
mod maxindex;
mod mcgd;
mod median;
mod medprice;
mod mfi;
mod midpoint;
mod midprice;
mod min;
mod minindex;
mod minmax;
mod minmaxindex;
mod minus_di;
mod minus_dm;
mod mom;
mod mult;
mod natr;
mod nvi;
mod obv;
mod percentb;
mod percentile;
mod percentrank;
mod plus_di;
mod plus_dm;
mod ppo;
mod pso;
mod psy;
mod pvi;
mod pvo;
mod pvt;
mod qstick;
mod rma;
mod roc;
mod rocp;
mod rocr;
mod rocr100;
mod rogerssatchell;
mod roofing;
mod rsi;
mod rvi;
mod rvir;
mod rvol;
mod sar;
mod sarext;
mod sharpe;
mod si;
mod sin;
mod sinh;
mod sinwma;
mod skew;
mod sma;
mod smi;
mod sortino;
mod sqrt;
mod sqzmom;
mod ssf;
mod stc;
mod stddev;
mod stoch;
mod stochf;
mod stochrsi;
mod sub;
mod sum;
mod supertrend;
mod swak_2php;
mod swak_bp;
mod swak_butter;
mod swak_gauss;
mod swak_hp;
mod swma;
mod t3;
mod tan;
mod tanh;
mod tema;
mod trange;
mod trima;
mod trix;
mod tsf;
mod tsi;
mod typprice;
mod ulcer;
mod ulcer_roll;
mod ultosc;
mod uniosc;
mod usf;
mod var;
mod vhf;
mod vidya;
mod vortex;
mod vwap;
mod vwma;
mod wad;
mod wavetrend;
mod wclprice;
mod willr;
mod wma;
mod zigzag;
mod zlema;
mod zscore;

// Generated stream handles (one per streamable indicator):
pub use ac::AcStream;
pub use accbands::AccbandsStream;
pub use acos::AcosStream;
pub use ad::AdStream;
pub use add::AddStream;
pub use adosc::AdoscStream;
pub use adr::AdrStream;
pub use adx::AdxStream;
pub use adxr::AdxrStream;
pub use alligator::AlligatorStream;
pub use alma::AlmaStream;
pub use ao::AoStream;
pub use apo::ApoStream;
pub use aroon::AroonStream;
pub use aroonosc::AroonoscStream;
pub use asi::AsiStream;
pub use asin::AsinStream;
pub use atan::AtanStream;
pub use atr::AtrStream;
pub use avgdev::AvgdevStream;
pub use avgprice::AvgpriceStream;
pub use bbands::BbandsStream;
pub use bbw::BbwStream;
pub use beta::BetaStream;
pub use bop::BopStream;
pub use cci::CciStream;
pub use cdl2crows::Cdl2crowsStream;
pub use cdl3blackcrows::Cdl3blackcrowsStream;
pub use cdl3inside::Cdl3insideStream;
pub use cdl3linestrike::Cdl3linestrikeStream;
pub use cdl3outside::Cdl3outsideStream;
pub use cdl3starsinsouth::Cdl3starsinsouthStream;
pub use cdl3whitesoldiers::Cdl3whitesoldiersStream;
pub use cdlabandonedbaby::CdlabandonedbabyStream;
pub use cdladvanceblock::CdladvanceblockStream;
pub use cdlbelthold::CdlbeltholdStream;
pub use cdlbreakaway::CdlbreakawayStream;
pub use cdlclosingmarubozu::CdlclosingmarubozuStream;
pub use cdlconcealbabyswall::CdlconcealbabyswallStream;
pub use cdlcounterattack::CdlcounterattackStream;
pub use cdldarkcloudcover::CdldarkcloudcoverStream;
pub use cdldoji::CdldojiStream;
pub use cdldojistar::CdldojistarStream;
pub use cdldragonflydoji::CdldragonflydojiStream;
pub use cdlengulfing::CdlengulfingStream;
pub use cdleveningdojistar::CdleveningdojistarStream;
pub use cdleveningstar::CdleveningstarStream;
pub use cdlgapsidesidewhite::CdlgapsidesidewhiteStream;
pub use cdlgravestonedoji::CdlgravestonedojiStream;
pub use cdlhammer::CdlhammerStream;
pub use cdlhangingman::CdlhangingmanStream;
pub use cdlharami::CdlharamiStream;
pub use cdlharamicross::CdlharamicrossStream;
pub use cdlhighwave::CdlhighwaveStream;
pub use cdlhikkake::CdlhikkakeStream;
pub use cdlhikkakemod::CdlhikkakemodStream;
pub use cdlhomingpigeon::CdlhomingpigeonStream;
pub use cdlidentical3crows::Cdlidentical3crowsStream;
pub use cdlinneck::CdlinneckStream;
pub use cdlinvertedhammer::CdlinvertedhammerStream;
pub use cdlkicking::CdlkickingStream;
pub use cdlkickingbylength::CdlkickingbylengthStream;
pub use cdlladderbottom::CdlladderbottomStream;
pub use cdllongleggeddoji::CdllongleggeddojiStream;
pub use cdllongline::CdllonglineStream;
pub use cdlmarubozu::CdlmarubozuStream;
pub use cdlmatchinglow::CdlmatchinglowStream;
pub use cdlmathold::CdlmatholdStream;
pub use cdlmorningdojistar::CdlmorningdojistarStream;
pub use cdlmorningstar::CdlmorningstarStream;
pub use cdlonneck::CdlonneckStream;
pub use cdlpiercing::CdlpiercingStream;
pub use cdlrickshawman::CdlrickshawmanStream;
pub use cdlrisefall3methods::Cdlrisefall3methodsStream;
pub use cdlseparatinglines::CdlseparatinglinesStream;
pub use cdlshootingstar::CdlshootingstarStream;
pub use cdlshortline::CdlshortlineStream;
pub use cdlspinningtop::CdlspinningtopStream;
pub use cdlstalledpattern::CdlstalledpatternStream;
pub use cdlsticksandwich::CdlsticksandwichStream;
pub use cdltakuri::CdltakuriStream;
pub use cdltasukigap::CdltasukigapStream;
pub use cdlthrusting::CdlthrustingStream;
pub use cdltristar::CdltristarStream;
pub use cdlunique3river::Cdlunique3riverStream;
pub use cdlupsidegap2crows::Cdlupsidegap2crowsStream;
pub use cdlxsidegap3methods::Cdlxsidegap3methodsStream;
pub use ce::CeStream;
pub use ceil::CeilStream;
pub use cg::CgStream;
pub use chop::ChopStream;
pub use choptr::ChoptrStream;
pub use cksp::CkspStream;
pub use cmf::CmfStream;
pub use cmo::CmoStream;
pub use cmou::CmouStream;
pub use coppock::CoppockStream;
pub use correl::CorrelStream;
pub use cos::CosStream;
pub use cosh::CoshStream;
pub use cpr::CprStream;
pub use crsi::CrsiStream;
pub use cti::CtiStream;
pub use cumsum::CumsumStream;
pub use cvi::CviStream;
pub use dema::DemaStream;
pub use disparity::DisparityStream;
pub use div::DivStream;
pub use dmi::DmiStream;
pub use donchian::DonchianStream;
pub use dosc::DoscStream;
pub use dpo::DpoStream;
pub use dx::DxStream;
pub use efi::EfiStream;
pub use ema::EmaStream;
pub use emv::EmvStream;
pub use er::ErStream;
pub use eri::EriStream;
pub use exp::ExpStream;
pub use fisher::FisherStream;
pub use floor::FloorStream;
pub use fosc::FoscStream;
pub use fractal::FractalStream;
pub use frama::FramaStream;
pub use gator::GatorStream;
pub use ha::HaStream;
pub use hma::HmaStream;
pub use ht_dcperiod::HtDcperiodStream;
pub use ht_dcphase::HtDcphaseStream;
pub use ht_phasor::HtPhasorStream;
pub use ht_sine::HtSineStream;
pub use ht_trendline::HtTrendlineStream;
pub use ht_trendmode::HtTrendmodeStream;
pub use hv::HvStream;
pub use ibs::IbsStream;
pub use ichimoku::IchimokuStream;
pub use imi::ImiStream;
pub use kama::KamaStream;
pub use kc::KcStream;
pub use kdj::KdjStream;
pub use kst::KstStream;
pub use kstext::KstextStream;
pub use kurtosis::KurtosisStream;
pub use kvo::KvoStream;
pub use linearreg::LinearregStream;
pub use linearreg_angle::LinearregAngleStream;
pub use linearreg_intercept::LinearregInterceptStream;
pub use linearreg_slope::LinearregSlopeStream;
pub use ln::LnStream;
pub use log10::Log10Stream;
pub use lrsi::LrsiStream;
pub use ma::MaStream;
pub use macd::MacdStream;
pub use macdext::MacdextStream;
pub use macdfix::MacdfixStream;
pub use macdv::MacdvStream;
pub use maenv::MaenvStream;
pub use mama::MamaStream;
pub use marketfi::MarketfiStream;
pub use massi::MassiStream;
pub use mavp::MavpStream;
pub use max::MaxStream;
pub use maxdd::MaxddStream;
pub use maxindex::MaxindexStream;
pub use mcgd::McgdStream;
pub use median::MedianStream;
pub use medprice::MedpriceStream;
pub use mfi::MfiStream;
pub use midpoint::MidpointStream;
pub use midprice::MidpriceStream;
pub use min::MinStream;
pub use minindex::MinindexStream;
pub use minmax::MinmaxStream;
pub use minmaxindex::MinmaxindexStream;
pub use minus_di::MinusDiStream;
pub use minus_dm::MinusDmStream;
pub use mom::MomStream;
pub use mult::MultStream;
pub use natr::NatrStream;
pub use nvi::NviStream;
pub use obv::ObvStream;
pub use percentb::PercentbStream;
pub use percentile::PercentileStream;
pub use percentrank::PercentrankStream;
pub use plus_di::PlusDiStream;
pub use plus_dm::PlusDmStream;
pub use ppo::PpoStream;
pub use pso::PsoStream;
pub use psy::PsyStream;
pub use pvi::PviStream;
pub use pvo::PvoStream;
pub use pvt::PvtStream;
pub use qstick::QstickStream;
pub use rma::RmaStream;
pub use roc::RocStream;
pub use rocp::RocpStream;
pub use rocr::RocrStream;
pub use rocr100::Rocr100Stream;
pub use rogerssatchell::RogerssatchellStream;
pub use roofing::RoofingStream;
pub use rsi::RsiStream;
pub use rvi::RviStream;
pub use rvir::RvirStream;
pub use rvol::RvolStream;
pub use sar::SarStream;
pub use sarext::SarextStream;
pub use sharpe::SharpeStream;
pub use si::SiStream;
pub use sin::SinStream;
pub use sinh::SinhStream;
pub use sinwma::SinwmaStream;
pub use skew::SkewStream;
pub use sma::SmaStream;
pub use smi::SmiStream;
pub use sortino::SortinoStream;
pub use sqrt::SqrtStream;
pub use sqzmom::SqzmomStream;
pub use ssf::SsfStream;
pub use stc::StcStream;
pub use stddev::StddevStream;
pub use stoch::StochStream;
pub use stochf::StochfStream;
pub use stochrsi::StochrsiStream;
pub use sub::SubStream;
pub use sum::SumStream;
pub use supertrend::SupertrendStream;
pub use swak_2php::Swak2phpStream;
pub use swak_bp::SwakBpStream;
pub use swak_butter::SwakButterStream;
pub use swak_gauss::SwakGaussStream;
pub use swak_hp::SwakHpStream;
pub use swma::SwmaStream;
pub use t3::T3Stream;
pub use tan::TanStream;
pub use tanh::TanhStream;
pub use tema::TemaStream;
pub use trange::TrangeStream;
pub use trima::TrimaStream;
pub use trix::TrixStream;
pub use tsf::TsfStream;
pub use tsi::TsiStream;
pub use typprice::TyppriceStream;
pub use ulcer::UlcerStream;
pub use ulcer_roll::UlcerRollStream;
pub use ultosc::UltoscStream;
pub use uniosc::UnioscStream;
pub use usf::UsfStream;
pub use var::VarStream;
pub use vhf::VhfStream;
pub use vidya::VidyaStream;
pub use vortex::VortexStream;
pub use vwap::VwapStream;
pub use vwma::VwmaStream;
pub use wad::WadStream;
pub use wavetrend::WavetrendStream;
pub use wclprice::WclpriceStream;
pub use willr::WillrStream;
pub use wma::WmaStream;
pub use zigzag::ZigzagStream;
pub use zlema::ZlemaStream;
pub use zscore::ZscoreStream;
