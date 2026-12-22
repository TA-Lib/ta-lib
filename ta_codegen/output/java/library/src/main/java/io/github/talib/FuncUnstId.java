/* TA-LIB Copyright (c) 1999-2027, Mario Fortier
 * SPDX-License-Identifier: BSD-3-Clause
 */

/* List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  MF       Mario Fortier
 *
 * Change history:
 *
 *  MMDDYY BY     Description
 *  -------------------------------------------------------------------
 *  121005 MF     First Version
 */

package io.github.talib;

public enum FuncUnstId {
	
	  /* 000 */  ADX(0),
	  /* 001 */  UNUSED_1(1),
	  /* 002 */  ATR(2),
	  /* 003 */  CMO(3),
	  /* 004 */  DX(4),
	  /* 005 */  EMA(5),
	  /* 006 */  HT_DCPERIOD(6),
	  /* 007 */  HT_DCPHASE(7),
	  /* 008 */  HT_PHASOR(8),
	  /* 009 */  HT_SINE(9),
	  /* 010 */  HT_TRENDLINE(10),
	  /* 011 */  HT_TRENDMODE(11),
	  /* 012 */  UNUSED_12(12),
	  /* 013 */  KAMA(13),
	  /* 014 */  MAMA(14),
	  /* 015 */  UNUSED_15(15),
	  /* 016 */  MINUS_DI(16),
	  /* 017 */  MINUS_DM(17),
	  /* 018 */  NATR(18),
	  /* 019 */  PLUS_DI(19),
	  /* 020 */  PLUS_DM(20),
	  /* 021 */  RSI(21),
	  /* 022 */  UNUSED_22(22),
	  /* 023 */  T3(23),
	  /* 024 */  RMA(24),
	  /* 025 */  HA(25),
	  /* 026 */  RVI(26),
	  /* 027 */  FRAMA(27),
	  /* 028 */  MCGD(28),
	  /* 029 */  VIDYA(29),
	  /* 030 */  STC(30),
	  /* 031 */  SWAK_GAUSS(31),
	  /* 032 */  SWAK_BUTTER(32),
	  /* 033 */  SWAK_HP(33),
	  /* 034 */  SWAK_2PHP(34),
	  /* 035 */  SWAK_BP(35),
	  /* 036 */  FISHER(36),
	  /* 037 */  SSF(37),
	  /* 038 */  LRSI(38),
	  /* 039 */  ROOFING(39),
	  /* 040 */  UNIOSC(40),
	  /* 041 */  USF(41),

	  /** Wildcard: sets the unstable period for every function at once.
	   *  Pinned, so adding an indicator can never move it. */
	             ALL(65535);

	/* Size of the unstable-period table: one past the highest function id.
	 * ALL selects every slot and is not one. Mirrors C's TA_FUNC_UNST_COUNT. */
	static final int COUNT = 42;

	private final int value;

	FuncUnstId(int value) { this.value = value; }

	/** The C {@code TA_FuncUnstId} value for this id. */
	public int value() { return value; }
};
