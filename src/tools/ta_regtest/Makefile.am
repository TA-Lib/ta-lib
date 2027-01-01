
# ta_regrest is used for testing and should
# not be installed. noinst, not check_PROGRAMS: packagers run the binary that
# a plain `make` leaves behind.
noinst_PROGRAMS = ta_regtest
# The libtool wrapper, so `make check` tests the library in this build tree.
TESTS = ta_regtest

ta_regtest_SOURCES = ta_regtest.c \
	test_data.c \
	test_util.c \
	meta_ride.c \
	test_abstract.c \
	test_spike.c \
	codegen_pipe.c \
	test_codegen.c \
	server_verify.c \
	ta_test_reference.c \
	ta_test_reference_golden.c \
	ta_test_func/test_adx.c \
	ta_test_func/test_mom.c \
	ta_test_func/test_sar.c \
	ta_test_func/test_rsi.c \
	ta_test_func/test_candlestick.c \
	ta_test_func/test_per_ema.c \
	ta_test_func/test_per_hlc.c \
	ta_test_func/test_stoch.c \
	ta_test_func/test_macd.c \
	ta_test_func/test_minmax.c \
	ta_test_func/test_rolling_extremum.c \
	ta_test_func/test_per_hlcv.c \
	ta_test_func/test_per_cv.c \
	ta_test_func/test_1in_1out.c \
	ta_test_func/test_1in_2out.c \
	ta_test_func/test_per_ohlc.c \
	ta_test_func/test_stddev.c \
	ta_test_func/test_correl.c \
	ta_test_func/test_cti.c \
	ta_test_func/test_beta.c \
	ta_test_func/test_linearreg.c \
	ta_test_func/test_wma.c \
	ta_test_func/test_reference.c \
	ta_test_func/test_bbands.c \
	ta_test_func/test_ma.c \
	ta_test_func/test_median.c \
	ta_test_func/test_po.c \
	ta_test_func/test_per_hl.c \
	ta_test_func/test_trange.c \
	ta_test_func/test_imi.c \
	ta_test_func/test_avgdev.c \
	ta_test_func/test_period_boundary.c \
	ta_test_func/test_quote_unit.c \
	ta_test_func/test_mavp.c \
	ta_test_func/test_s_overflow.c \
	ta_test_func/test_div_zero.c \
	ta_test_func/test_flat_decay.c \
	ta_test_func/test_stream_finite.c \
	ta_test_func/test_open_contract.c \
	ta_test_func/test_composite1.c \
	ta_test_func/test_composite2.c \
	ta_test_func/test_marketfi.c \
	ta_test_func/test_fisher.c \
	ta_test_func/test_kvo.c \
	ta_test_func/test_ichimoku.c \
	ta_test_func/test_dosc.c \
	ta_test_func/test_sqzmom.c \
	ta_test_func/test_pso.c \
	ta_test_func/test_rogerssatchell.c \
	ta_test_func/test_emv.c \
	ta_test_func/test_kst.c \
	ta_test_func/test_kstext.c \
	ta_test_func/test_chop.c \
	ta_test_func/test_vwap.c \
	ta_test_func/test_cmf.c \
	ta_test_func/test_alligator.c \
	ta_test_func/test_gator.c \
	ta_test_func/test_kc.c \
	ta_test_func/test_maenv.c \
	ta_test_func/test_cpr.c \
	ta_test_func/test_kurtosis.c \
	ta_test_func/test_skew.c \
	ta_test_func/test_sharpe.c \
	ta_test_func/test_hv.c \
	ta_test_func/test_sortino.c \
	ta_test_func/test_donchian.c \
	ta_test_func/test_rma.c \
	ta_test_func/test_cksp.c \
	ta_test_func/test_ce.c \
	ta_test_func/test_macdv.c \
	ta_test_func/test_supertrend.c \
	ta_test_func/test_mfi.c \
	ta_test_func/test_cmou.c \
	ta_test_func/test_vortex.c \
	ta_test_func/test_eri.c \
	ta_test_func/test_cumsum.c \
	ta_test_func/test_zlema.c \
	ta_test_func/test_zigzag.c \
	ta_test_func/test_wavetrend.c \
	ta_test_func/test_vhf.c \
	ta_test_func/test_rvi.c \
	ta_test_func/test_rvir.c \
	ta_test_func/test_ibs.c \
	ta_test_func/test_frama.c \
	ta_test_func/test_mcgd.c \
	ta_test_func/test_vidya.c \
	ta_test_func/test_alma.c \
	ta_test_func/test_stc.c \
	ta_test_func/test_auto_stabilization.c \
	ta_test_func/test_transcendental_ref.c \
	ta_test_func/test_ssf.c \
	ta_test_func/test_lrsi.c \
	ta_test_func/test_roofing.c \
	ta_test_func/test_uniosc.c \
	ta_test_func/test_usf.c \
	ta_test_func/test_swak.c \
	ta_test_func/test_fractal.c \
	ta_test_func/test_ha.c \
	ta_test_func/test_tsi.c \
	ta_test_func/test_kdj.c \
	ta_test_func/test_fosc.c \
	ta_test_func/test_dpo.c \
	ta_test_func/test_percentrank.c \
	ta_test_func/test_crsi.c \
	ta_test_func/test_bbw.c \
	ta_test_func/test_cg.c \
	ta_test_func/test_percentb.c \
	ta_test_func/test_si.c \
	ta_test_func/test_percentile.c \
	ta_test_func/test_cvi.c \
	ta_test_func/test_massi.c \
	ta_test_func/test_ema_variation.c \
	ta_test_func/test_adr.c \
	ta_test_func/test_rvol.c \
	ta_test_func/test_swma.c \
	ta_test_func/test_sinwma.c \
	ta_test_func/test_dmi.c \
	ta_test_func/test_ulcer_roll.c \
	ta_test_func/test_ulcer.c \
	ta_test_func/test_maxdd.c \
	ta_test_func/test_psy.c \
	ta_test_func/test_zscore.c \
	ta_test_func/test_disparity.c \
	ta_test_func/test_variants.c \
	ta_test_func/test_rebuild.c \
	ta_test_func/test_lanes.c \
	ta_test_legacy.c \
	test_internals.c

ta_regtest_CPPFLAGS = -I$(top_srcdir)/include \
		      -I$(top_srcdir)/src/ta_func \
		      -I$(top_srcdir)/src/ta_common \
		      -I$(top_srcdir)/src/ta_abstract
ta_regtest_LDFLAGS = -no-undefined
# Keep linking the libtool library: packagers install and run
# .libs/ta_regtest, which libtool creates only for a libtool-linked binary.
ta_regtest_LDADD = ../../libta-lib.la $(LIBM)

all-local: ta_regtest
	$(LIBTOOL) --mode=execute $(srcdir)/../post-build-bin.sh ta_regtest

clean-local:
	-rm -f $(top_builddir)/bin/ta_regtest$(EXEEXT)
