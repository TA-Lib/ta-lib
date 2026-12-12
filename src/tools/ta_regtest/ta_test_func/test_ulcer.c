/* TA-LIB Copyright (c) 1999-2026, Mario Fortier
 * All rights reserved.
 *
 * Redistribution and use in source and binary forms, with or
 * without modification, are permitted provided that the following
 * conditions are met:
 *
 * - Redistributions of source code must retain the above copyright
 *   notice, this list of conditions and the following disclaimer.
 *
 * - Redistributions in binary form must reproduce the above copyright
 *   notice, this list of conditions and the following disclaimer
 *   in the documentation and/or other materials provided with the
 *   distribution.
 *
 * - Neither name of author nor the names of its contributors
 *   may be used to endorse or promote products derived from this
 *   software without specific prior written permission.
 *
 * THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS
 * ``AS IS'' AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT
 * LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS
 * FOR A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE
 * REGENTS OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT,
 * INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES
 * (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR
 * SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION)
 * HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT,
 * STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE)
 * ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED
 * OF THE POSSIBILITY OF SUCH DAMAGE.
 */

/* List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  KM       Kartik Maheshwari
 *  MF       Mario Fortier
 *  CC       Claude Code (AI assistant)
 *  QI       QuantIntellect
 *
 * Change history:
 *
 *  MMDDYY BY     Description
 *  -------------------------------------------------------------------
 *  120226 KM     Initial Version (#627).
 *  120226 MF,CC  Oracle goldens, range, zero, invariance, definition, finite
 *                and cross-language legs (#627).
 *  121226 QI     Leg I: peaks under 100/DBL_MAX; 2^-1025 in leg G.
 */

/* Description:
 *
 *   Test TA_ULCER (Peter Martin's Ulcer Index).
 *
 *   Legs:
 *     A. EXTERNAL ORACLE: trading-signals goldens on the 252-bar reference
 *        close, and Martin and McCann's worked example.
 *     B. Lookback and output range, including one bar short and one bar.
 *     C. Exact +0.0 inside a strictly rising run and on flat series.
 *     D. Range invariance and in-place, bitwise.
 *     E. The definition evaluated in double-double, at a measured bound.
 *     F. Finite output on zero-peak and negative input; +0.0 where every
 *        running peak is 0.
 *     G. Scale invariance by powers of two, bitwise, with a control.
 *     H. Cross-language: hand, zero-peak and negative series.
 *     I. Peaks under 100/DBL_MAX: the oracle goldens on the closes times
 *        2^-1025, range invariance and in-place on the hand series times
 *        2^-1025, finite output on it times 2^-1064 (subnormal), both
 *        routed to the language servers; a window that opens on a peak
 *        under 100/DBL_MAX and then meets an ordinary one, by hand.
 *
 *   Pin no bit of the body beyond what every fresh-window evaluation must
 *   give: exact zeros, power-of-two scaling, independence from startIdx and
 *   in-place equality. The summation order is free.
 */

/**** Headers ****/
#include <stdio.h>
#include <string.h>
#include <math.h>

#include "ta_test_priv.h"
#include "ta_test_func.h"
#include "ta_utility.h"
#include "server_verify.h"

/**** Local declarations. ****/
#define UL_CAP 1024   /* > history->nbBars */

#define UL_HAND_NB 102
static const double ulHand[UL_HAND_NB] =
{
   40.00, 40.50, 39.75, 40.25, 40.50, 41.10, 40.80, 41.10, 40.90, 41.10,
   41.20, 41.55, 41.90, 42.25, 42.60, 42.95, 43.30, 43.65, 44.00, 44.35,
   44.70, 45.05, 45.40, 45.75, 46.10, 46.45, 46.80, 47.15, 47.50, 47.85,
   48.20, 48.55, 48.90, 49.25, 49.60, 49.95, 50.30, 50.65, 51.00, 51.35,
   51.70, 52.05, 52.40, 52.75, 53.10, 52.40, 51.05, 49.80, 47.15, 45.60,
   42.30, 40.75, 38.10, 36.45, 33.90, 31.20, 29.85, 27.40, 26.10, 24.75,
   23.90, 25.35, 24.20, 23.15, 24.60, 26.80, 29.45, 32.10, 31.25, 35.70,
   38.90, 42.15, 45.60, 44.85, 48.30, 50.95, 53.10, 52.40, 53.10, 53.10,
   48.25, 48.25, 48.25, 48.25, 48.25, 48.25, 48.25, 48.25, 48.25, 48.25,
   48.25, 48.25, 49.60, 51.75, 53.10, 54.35, 53.80, 55.20, 55.20, 54.10,
   56.45, 55.90,
};
#define UL_RISE_FIRST 10
#define UL_RISE_LAST  44

#define UL_RISING_NB 6
static const double ulRising[UL_RISING_NB] = { 10.0, 11.0, 12.0, 13.0, 14.0, 15.0 };

/* Per period N, every N-bar window inside a strict rise: the hand series'
 * 35-bar run at N = 2, 3, 14, 25 and the 6-bar ulRising at N = 3. */
#define UL_NB_RISE_WINDOWS ( ( 34 + 33 + 22 + 11 ) + 4 )
/* 3 levels x 40 bars at N = 2 and 14. */
#define UL_NB_FLAT_WINDOWS ( 3 * ( 39 + 27 ) )

#define UL_ZERO_NB 11
static const double ulZeroPeak[UL_ZERO_NB] = { 0, 0, -1, -2, 1, 0.5, 0, 0, 0, 2, 1 };
/* Windows of ulZeroPeak at N = 2..4 whose running peak is 0 at every bar. */
#define UL_NB_ZERO_PEAK_WINDOWS 8

#define UL_NEG_NB 10
static const double ulNeg[UL_NEG_NB] = { -5, -4, -6, -3, -3.5, -7, -6.5, -2, -2.5, -4 };

/* Martin and McCann, The Investor's Guide to Fidelity Funds (1989), Table
 * 6-2: 21 closes, printed 6.68. */
#define UL_BOOK_NB 21
static const double ulBook[UL_BOOK_NB] =
{
   20.65, 20.58, 21.13, 20.41, 20.56, 19.30, 17.57, 18.37, 18.57,
   19.06, 18.99, 20.11, 20.64, 20.61, 20.56, 21.03, 21.01, 21.72,
   22.31, 22.95, 23.41
};
#define UL_BOOK_PRINTED 6.68
#define UL_BOOK_PRINTED_TOL 0.005
#define UL_BOOK_EXACT 6.6775089242449281

typedef struct { const char *tag; const double *in; int nb; } UlSeries;

typedef struct { int period; int bar; double want; } UlGolden;

/* trading-signals 8.3.0, `new UlcerIndex(N)`, over the 252 reference closes.
 * ta4j 0.22.6 (UlcerIndexIndicator, DoubleNumFactory) agrees, and both are
 * within 3 ULP of exact rational arithmetic on these windows, so 1e-14
 * relative leaves room for any re-spelling of the body and none for a wrong
 * definition. A want of 0 must be exactly +0.0. */
#define UL_ORACLE_REL 1e-14
static const UlGolden ulOracle[] =
{
   { 14,  13, 2.9915096753793819 },
   { 14,  26, 6.6342741732444788 },
   { 14, 100, 4.9718250961057233 },
   { 14, 251, 1.179648703497884 },
   {  2,   1, 0.0 },
   {  2, 251, 0.57218755627049067 },
   { 25,  24, 7.5351442526874131 },
   { 25, 251, 6.167555618329235 },
};
#define NB_UL_ORACLE ((int)(sizeof(ulOracle)/sizeof(ulOracle[0])))

/* About three times the largest relative gap measured between the body and
 * the double-double definition over every case of leg E (5.8e-16). */
#define UL_DEF_REL 1.7e-15

/* Times 2^-1025, every reference close and hand value is still a normal
 * double, and every peak is under 100/DBL_MAX, where 100/peak overflows. */
#define UL_TINY_POW2 (-1025)
/* Times 2^-1064, every hand value is subnormal. */
#define UL_SUBNORMAL_POW2 (-1064)
/* Leg I's in-place and finite values at N = 2, 3, 14 on the hand series, and
 * the 5 single-bar calls on the mixed series. */
#define UL_NB_TINY ( 2 * ( 101 + 100 + 89 ) + 5 )

/**** Local functions declarations. ****/
static ErrorNumber test_ul_oracle( const TA_History *history, int pow2, int *nbCompared );
static ErrorNumber test_ul_book( int *nbCompared );
static ErrorNumber test_ul_range( const TA_History *history, int *nbCalls );
static ErrorNumber test_ul_zero( int *nbRise, int *nbFlat );
static ErrorNumber test_ul_invariance( const UlSeries *s, int period, int *nbCompared );
static ErrorNumber test_ul_inplace( const UlSeries *s, int period, int *nbCompared );
static ErrorNumber test_ul_definition( const UlSeries *s, int period, int *nbCompared );
static ErrorNumber test_ul_finite( const UlSeries *s, int period, int *nbCompared,
                                   int *nbZeroPeak );
static ErrorNumber test_ul_scale( const UlSeries *s, int period, int *nbCompared,
                                  int *nbControlMoved );
static ErrorNumber test_ul_route( const UlSeries *s, int period, int *nbRouted );
static ErrorNumber test_ul_tiny( int *nbCompared );

/**** Global functions definitions. ****/
ErrorNumber test_func_ulcer( TA_History *history )
{
   static const int invPeriod[] = { 2, 3, 14, 25 };
   UlSeries close, hand, zero, neg;
   UlSeries defSeries[4];
   ErrorNumber e;
   int nbOracle = 0, nbBook = 0, nbRangeCalls = 0, nbRise = 0, nbFlat = 0;
   int nbInv = 0, nbInPlace = 0, nbDef = 0, nbFinite = 0, nbZeroPeak = 0;
   int nbScale = 0, nbScaleMoved = 0, nbRouted = 0, nbOracleTiny = 0, nbTiny = 0;
   int s, p, period;

   TA_SetUnstablePeriod( TA_FUNC_UNST_ALL, 0 );

   close.tag = "reference close"; close.in = history->close; close.nb = (int)history->nbBars;
   hand.tag  = "hand";            hand.in  = ulHand;         hand.nb  = UL_HAND_NB;
   zero.tag  = "zero-peak";       zero.in  = ulZeroPeak;     zero.nb  = UL_ZERO_NB;
   neg.tag   = "negative";        neg.in   = ulNeg;          neg.nb   = UL_NEG_NB;

   e = test_ul_oracle( history, 0, &nbOracle );
   if( e != TA_TEST_PASS ) return e;
   e = test_ul_oracle( history, UL_TINY_POW2, &nbOracleTiny );
   if( e != TA_TEST_PASS ) return e;
   e = test_ul_book( &nbBook );
   if( e != TA_TEST_PASS ) return e;
   if( nbOracle != NB_UL_ORACLE || nbOracleTiny != NB_UL_ORACLE || nbBook != 1 )
   {
      printf( "ULCER oracle Fail: compared %d goldens, %d at 2^%d and %d book values, "
              "expected %d, %d and 1\n", nbOracle, nbOracleTiny, UL_TINY_POW2, nbBook,
              NB_UL_ORACLE, NB_UL_ORACLE );
      return TA_TESTUTIL_TFRR_BAD_CALCULATION;
   }

   e = test_ul_range( history, &nbRangeCalls );
   if( e != TA_TEST_PASS ) return e;

   e = test_ul_zero( &nbRise, &nbFlat );
   if( e != TA_TEST_PASS ) return e;
   if( nbRise != UL_NB_RISE_WINDOWS || nbFlat != UL_NB_FLAT_WINDOWS )
   {
      printf( "ULCER zero Fail: checked %d rising and %d flat windows, expected %d and %d\n",
              nbRise, nbFlat, UL_NB_RISE_WINDOWS, UL_NB_FLAT_WINDOWS );
      return TA_TESTUTIL_TFRR_BAD_CALCULATION;
   }

   for( p = 0; p < (int)(sizeof(invPeriod)/sizeof(invPeriod[0])); p++ )
   {
      e = test_ul_invariance( &close, invPeriod[p], &nbInv );
      if( e != TA_TEST_PASS ) return e;
      e = test_ul_invariance( &hand, invPeriod[p], &nbInv );
      if( e != TA_TEST_PASS ) return e;
      e = test_ul_inplace( &close, invPeriod[p], &nbInPlace );
      if( e != TA_TEST_PASS ) return e;
      e = test_ul_inplace( &hand, invPeriod[p], &nbInPlace );
      if( e != TA_TEST_PASS ) return e;
   }

   defSeries[0] = close; defSeries[1] = hand; defSeries[2] = zero; defSeries[3] = neg;
   for( s = 0; s < 4; s++ )
   {
      for( period = 2; period <= 41; period++ )
      {
         e = test_ul_definition( &defSeries[s], period == 41 ? 100 : period, &nbDef );
         if( e != TA_TEST_PASS ) return e;
      }
   }

   for( period = 2; period <= 4; period++ )
   {
      e = test_ul_finite( &zero, period, &nbFinite, &nbZeroPeak );
      if( e != TA_TEST_PASS ) return e;
      e = test_ul_finite( &neg, period, &nbFinite, &nbZeroPeak );
      if( e != TA_TEST_PASS ) return e;
   }
   if( nbZeroPeak != UL_NB_ZERO_PEAK_WINDOWS )
   {
      printf( "ULCER zero-peak Fail: checked %d windows, expected %d\n",
              nbZeroPeak, UL_NB_ZERO_PEAK_WINDOWS );
      return TA_TESTUTIL_TFRR_BAD_CALCULATION;
   }

   e = test_ul_scale( &close, 14, &nbScale, &nbScaleMoved );
   if( e != TA_TEST_PASS ) return e;
   e = test_ul_scale( &hand, 3, &nbScale, &nbScaleMoved );
   if( e != TA_TEST_PASS ) return e;
   e = test_ul_tiny( &nbTiny );
   if( e != TA_TEST_PASS ) return e;
   if( nbTiny != UL_NB_TINY )
   {
      printf( "ULCER tiny Fail: compared %d values, expected %d\n", nbTiny, UL_NB_TINY );
      return TA_TESTUTIL_TFRR_BAD_CALCULATION;
   }

   if( nbScaleMoved == 0 )
   {
      printf( "ULCER scale Fail: the x3 control left every series bit-identical, so "
              "the leg cannot fail\n" );
      return TA_TESTUTIL_TFRR_BAD_CALCULATION;
   }

   if( nbRangeCalls == 0 || nbInv == 0 || nbInPlace == 0 || nbDef == 0 ||
       nbFinite == 0 || nbScale == 0 )
   {
      printf( "ULCER Fail: a leg compared nothing (range %d, invariance %d, in-place %d, "
              "definition %d, finite %d, scale %d)\n", nbRangeCalls, nbInv, nbInPlace,
              nbDef, nbFinite, nbScale );
      return TA_TESTUTIL_TFRR_BAD_CALCULATION;
   }

   if( server_verify_active() )
   {
      static const struct { int series; int period; } route[] =
      {
         { 0, 2 }, { 0, 3 }, { 0, 25 }, { 1, 2 }, { 1, 4 }, { 2, 3 },
      };
      const UlSeries *rs[3];
      unsigned int r;

      rs[0] = &hand; rs[1] = &zero; rs[2] = &neg;
      for( r = 0; r < sizeof(route)/sizeof(route[0]); r++ )
      {
         e = test_ul_route( rs[route[r].series], route[r].period, &nbRouted );
         if( e != TA_TEST_PASS ) return e;
      }
      if( nbRouted != (int)(sizeof(route)/sizeof(route[0])) )
      {
         printf( "ULCER route Fail: routed %d calls\n", nbRouted );
         return TA_SV_ROUTED_VACUOUS;
      }
   }

   return TA_TEST_PASS;
}

/**** Local functions definitions. ****/

static ErrorNumber ul_call( const char *label, const double *in, int startIdx, int endIdx,
                            int period, int wantBeg, int wantNb, double *out )
{
   TA_Integer begIdx, nbElement;
   TA_RetCode retCode;

   retCode = TA_ULCER( startIdx, endIdx, in, period, &begIdx, &nbElement, out );
   if( retCode != TA_SUCCESS )
   {
      printf( "ULCER Fail [%s N=%d %d..%d]: retCode = %d\n",
              label, period, startIdx, endIdx, (int)retCode );
      return TA_TESTUTIL_TFRR_BAD_RETCODE;
   }
   if( nbElement != wantNb || ( wantNb != 0 && begIdx != wantBeg ) )
   {
      printf( "ULCER Fail [%s N=%d %d..%d]: shape got (%d,%d) expected (%d,%d)\n",
              label, period, startIdx, endIdx, begIdx, nbElement, wantBeg, wantNb );
      return nbElement != wantNb ? TA_TESTUTIL_TFRR_BAD_OUTNBELEMENT
                                 : TA_TESTUTIL_TFRR_BAD_BEGIDX;
   }
   return TA_TEST_PASS;
}

static int ul_is_pos_zero( double v )
{
   static const double posZero = 0.0;
   return memcmp( &v, &posZero, sizeof(double) ) == 0;
}

static ErrorNumber test_ul_oracle( const TA_History *history, int pow2, int *nbCompared )
{
   static double out[UL_CAP], in[UL_CAP];
   int nbBars = (int)history->nbBars;
   int k, lastPeriod = -1;

   if( nbBars != 252 )
   {
      printf( "ULCER oracle Fail: goldens need the 252-bar corpus, got %d\n", nbBars );
      return TA_TESTUTIL_TFRR_BAD_PARAM;
   }
   for( k = 0; k < nbBars; k++ )
      in[k] = ldexp( history->close[k], pow2 );

   for( k = 0; k < NB_UL_ORACLE; k++ )
   {
      int lookback = ulOracle[k].period - 1;
      double got, want = ulOracle[k].want;
      int ok;

      if( ulOracle[k].period != lastPeriod )
      {
         ErrorNumber e;
         lastPeriod = ulOracle[k].period;
         e = ul_call( "oracle", in, 0, nbBars - 1, lastPeriod,
                      lookback, nbBars - lookback, out );
         if( e != TA_TEST_PASS ) return e;
      }

      got = out[ulOracle[k].bar - lookback];
      ok = want == 0.0 ? ul_is_pos_zero( got )
                       : fabs( got - want ) <= UL_ORACLE_REL * fabs( want );
      ( *nbCompared )++;
      if( !ok )
      {
         printf( "ULCER oracle Fail [trading-signals N=%d, x 2^%d] at bar %d: got %.17g "
                 "expected %.17g (rel %.3e > %.0e)\n", ulOracle[k].period, pow2,
                 ulOracle[k].bar, got, want,
                 want == 0.0 ? fabs( got ) : fabs( got - want ) / fabs( want ), UL_ORACLE_REL );
         return TA_TESTUTIL_TFRR_BAD_CALCULATION;
      }
   }
   return TA_TEST_PASS;
}

static ErrorNumber test_ul_book( int *nbCompared )
{
   double out[1], v;
   ErrorNumber e;

   e = ul_call( "book", ulBook, 0, UL_BOOK_NB - 1, UL_BOOK_NB, UL_BOOK_NB - 1, 1, out );
   if( e != TA_TEST_PASS ) return e;
   v = out[0];
   ( *nbCompared )++;
   if( !( fabs( v - UL_BOOK_PRINTED ) <= UL_BOOK_PRINTED_TOL ) ||
       !( fabs( v - UL_BOOK_EXACT ) <= UL_ORACLE_REL * UL_BOOK_EXACT ) )
   {
      printf( "ULCER book example Fail: got %.17g, printed %.2f, exact %.17g\n",
              v, UL_BOOK_PRINTED, UL_BOOK_EXACT );
      return TA_TESTUTIL_TFRR_BAD_CALCULATION;
   }
   return TA_TEST_PASS;
}

static ErrorNumber test_ul_range( const TA_History *history, int *nbCalls )
{
   static const int periods[] = { 2, 3, 14, 25, 100, 10000 };
   static const int rejected[] = { 1, 10001 };
   static double out[UL_CAP];
   int nbBars = (int)history->nbBars;
   unsigned int p;
   TA_Integer begIdx, nbElement;
   TA_RetCode retCode;
   ErrorNumber e;

   for( p = 0; p < sizeof(periods)/sizeof(periods[0]); p++ )
   {
      int period = periods[p];
      int lookback = period - 1;

      if( TA_ULCER_Lookback( period ) != lookback )
      {
         printf( "ULCER lookback Fail [N=%d]: got %d expected %d\n",
                 period, TA_ULCER_Lookback( period ), lookback );
         return TA_TESTUTIL_TFRR_BAD_BEGIDX;
      }
      ( *nbCalls )++;
      if( lookback >= nbBars )
      {
         e = ul_call( "longer than the series", history->close, 0, nbBars - 1, period,
                      0, 0, out );
         if( e != TA_TEST_PASS ) return e;
         ( *nbCalls )++;
         continue;
      }
      e = ul_call( "full", history->close, 0, nbBars - 1, period,
                   lookback, nbBars - lookback, out );
      if( e != TA_TEST_PASS ) return e;
      e = ul_call( "one short", history->close, 0, lookback - 1, period, 0, 0, out );
      if( e != TA_TEST_PASS ) return e;
      e = ul_call( "one bar", history->close, 0, lookback, period, lookback, 1, out );
      if( e != TA_TEST_PASS ) return e;
      e = ul_call( "single bar past", history->close, lookback + 5, lookback + 5, period,
                   lookback + 5, 1, out );
      if( e != TA_TEST_PASS ) return e;
      e = ul_call( "inner", history->close, lookback + 3, nbBars - 2, period,
                   lookback + 3, nbBars - lookback - 4, out );
      if( e != TA_TEST_PASS ) return e;
      e = ul_call( "start before", history->close, lookback / 2, nbBars - 1, period,
                   lookback, nbBars - lookback, out );
      if( e != TA_TEST_PASS ) return e;
      e = ul_call( "(0,0)", history->close, 0, 0, period, 0, 0, out );
      if( e != TA_TEST_PASS ) return e;
      *nbCalls += 7;
   }

   if( TA_ULCER_Lookback( TA_INTEGER_DEFAULT ) != 13 )
   {
      printf( "ULCER lookback Fail [default]: got %d expected 13\n",
              TA_ULCER_Lookback( TA_INTEGER_DEFAULT ) );
      return TA_TESTUTIL_TFRR_BAD_BEGIDX;
   }
   e = ul_call( "default", history->close, 0, nbBars - 1, TA_INTEGER_DEFAULT,
                13, nbBars - 13, out );
   if( e != TA_TEST_PASS ) return e;
   *nbCalls += 2;

   for( p = 0; p < sizeof(rejected)/sizeof(rejected[0]); p++ )
   {
      int lb = TA_ULCER_Lookback( rejected[p] );
      retCode = TA_ULCER( 0, nbBars - 1, history->close, rejected[p], &begIdx, &nbElement, out );
      if( lb != -1 || retCode != TA_BAD_PARAM )
      {
         printf( "ULCER reject Fail [N=%d]: lookback %d, retCode %d; expected -1 and "
                 "TA_BAD_PARAM\n", rejected[p], lb, (int)retCode );
         return TA_TESTUTIL_TFRR_BAD_RETCODE;
      }
      *nbCalls += 2;
   }
   return TA_TEST_PASS;
}

static ErrorNumber ul_expect_zero( const char *label, const double *in, int nb, int period,
                                   int firstBar, int lastBar, int *nbChecked )
{
   static double out[UL_CAP];
   int lookback = period - 1;
   int i;
   ErrorNumber e;

   e = ul_call( label, in, 0, nb - 1, period, lookback, nb - lookback, out );
   if( e != TA_TEST_PASS ) return e;
   for( i = firstBar; i <= lastBar; i++ )
   {
      ( *nbChecked )++;
      if( !ul_is_pos_zero( out[i - lookback] ) )
      {
         printf( "ULCER %s Fail [N=%d] at bar %d: %.17g, expected exactly +0.0\n",
                 label, period, i, out[i - lookback] );
         return TA_TESTUTIL_TFRR_BAD_CALCULATION;
      }
   }
   return TA_TEST_PASS;
}

static ErrorNumber test_ul_zero( int *nbRise, int *nbFlat )
{
   static const int risePeriod[] = { 2, 3, 14, 25 };
   static const int flatPeriod[] = { 2, 14 };
   static const double level[] = { 0.0, 5.0, -3.0 };
   static double flat[40];
   unsigned int p, l;
   int i;
   ErrorNumber e;

   for( p = 0; p < sizeof(risePeriod)/sizeof(risePeriod[0]); p++ )
   {
      e = ul_expect_zero( "rising", ulHand, UL_HAND_NB, risePeriod[p],
                          UL_RISE_FIRST + risePeriod[p] - 1, UL_RISE_LAST, nbRise );
      if( e != TA_TEST_PASS ) return e;
   }
   e = ul_expect_zero( "rising", ulRising, UL_RISING_NB, 3, 2, UL_RISING_NB - 1, nbRise );
   if( e != TA_TEST_PASS ) return e;

   for( l = 0; l < sizeof(level)/sizeof(level[0]); l++ )
   {
      for( i = 0; i < 40; i++ )
         flat[i] = level[l];
      for( p = 0; p < sizeof(flatPeriod)/sizeof(flatPeriod[0]); p++ )
      {
         e = ul_expect_zero( "flat", flat, 40, flatPeriod[p], flatPeriod[p] - 1, 39, nbFlat );
         if( e != TA_TEST_PASS ) return e;
      }
   }
   return TA_TEST_PASS;
}

/* Load-bearing: a running sum, or a peak carried from the previous window,
 * moves a value with startIdx. */
static ErrorNumber test_ul_invariance( const UlSeries *s, int period, int *nbCompared )
{
   static double full[UL_CAP], part[UL_CAP];
   int lookback = period - 1;
   int last = s->nb - 1;
   int startIdx, beg;
   ErrorNumber e;

   e = ul_call( s->tag, s->in, 0, last, period, lookback, s->nb - lookback, full );
   if( e != TA_TEST_PASS ) return e;

   for( startIdx = 0; startIdx <= last; startIdx++ )
   {
      beg = startIdx > lookback ? startIdx : lookback;
      e = ul_call( s->tag, s->in, startIdx, last, period, beg, last - beg + 1, part );
      if( e != TA_TEST_PASS ) return e;
      if( memcmp( part, &full[beg - lookback], (size_t)( last - beg + 1 ) * sizeof(double) ) != 0 )
      {
         printf( "ULCER invariance Fail [%s N=%d startIdx %d]: a value differs "
                 "from the startIdx=0 call\n", s->tag, period, startIdx );
         return TA_TESTUTIL_TFRR_BAD_CALCULATION;
      }
      *nbCompared += last - beg + 1;
   }
   return TA_TEST_PASS;
}

static ErrorNumber test_ul_inplace( const UlSeries *s, int period, int *nbCompared )
{
   static double sep[UL_CAP], buf[UL_CAP];
   int lookback = period - 1;
   int nbOut = s->nb - lookback;
   ErrorNumber e;

   e = ul_call( s->tag, s->in, 0, s->nb - 1, period, lookback, nbOut, sep );
   if( e != TA_TEST_PASS ) return e;
   memcpy( buf, s->in, (size_t)s->nb * sizeof(double) );
   e = ul_call( "in-place", buf, 0, s->nb - 1, period, lookback, nbOut, buf );
   if( e != TA_TEST_PASS ) return e;
   if( memcmp( buf, sep, (size_t)nbOut * sizeof(double) ) != 0 )
   {
      printf( "ULCER in-place Fail [%s N=%d]: differs from the separate-buffer call\n",
              s->tag, period );
      return TA_TESTUTIL_TFRR_BAD_CALCULATION;
   }
   *nbCompared += nbOut;
   return TA_TEST_PASS;
}

/* Double-double, ~106 bits out of plain doubles. */
typedef struct { double hi, lo; } UlDd;

static UlDd ul_quick_two_sum( double a, double b )   /* |a| >= |b| */
{
   UlDd r;
   r.hi = a + b;
   r.lo = b - ( r.hi - a );
   return r;
}

static UlDd ul_two_sum( double a, double b )
{
   UlDd r;
   double bb;
   r.hi = a + b;
   bb   = r.hi - a;
   r.lo = ( a - ( r.hi - bb ) ) + ( b - bb );
   return r;
}

static UlDd ul_dd_add( UlDd a, UlDd b )
{
   UlDd s = ul_two_sum( a.hi, b.hi );
   UlDd t = ul_two_sum( a.lo, b.lo );
   s.lo += t.hi;
   s = ul_quick_two_sum( s.hi, s.lo );
   s.lo += t.lo;
   return ul_quick_two_sum( s.hi, s.lo );
}

static UlDd ul_dd_mul( UlDd a, UlDd b )
{
   UlDd p;
   p.hi = a.hi * b.hi;
   p.lo = fma( a.hi, b.hi, -p.hi );
   p.lo += a.hi * b.lo + a.lo * b.hi;
   return ul_quick_two_sum( p.hi, p.lo );
}

static UlDd ul_dd_div_d( UlDd a, double b )
{
   UlDd p, r;
   double q1 = a.hi / b;
   p.hi = q1 * b;
   p.lo = fma( q1, b, -p.hi );
   r = ul_dd_add( a, (UlDd){ -p.hi, -p.lo } );
   return ul_quick_two_sum( q1, ( r.hi + r.lo ) / b );
}

static double ul_definition( const double *in, int t, int period )
{
   UlDd acc = { 0.0, 0.0 }, root;
   double peak = in[t - period + 1], s;
   int k;

   for( k = t - period + 1; k <= t; k++ )
   {
      UlDd r;
      if( in[k] > peak )
         peak = in[k];
      if( peak == 0.0 )
         continue;
      r = ul_two_sum( in[k], -peak );
      r = ul_dd_mul( r, (UlDd){ 100.0, 0.0 } );
      r = ul_dd_div_d( r, peak );
      acc = ul_dd_add( acc, ul_dd_mul( r, r ) );
   }
   acc = ul_dd_div_d( acc, (double)period );
   if( acc.hi <= 0.0 )
      return 0.0;
   s = sqrt( acc.hi );
   root = ul_dd_add( ul_dd_div_d( acc, s ), (UlDd){ s, 0.0 } );
   return 0.5 * ( root.hi + root.lo );
}

static ErrorNumber test_ul_definition( const UlSeries *s, int period, int *nbCompared )
{
   static double got[UL_CAP];
   int lookback = period - 1;
   int t;
   ErrorNumber e;

   if( period > s->nb )
      return TA_TEST_PASS;

   e = ul_call( s->tag, s->in, 0, s->nb - 1, period, lookback, s->nb - lookback, got );
   if( e != TA_TEST_PASS ) return e;
   for( t = lookback; t < s->nb; t++ )
   {
      double want = ul_definition( s->in, t, period );
      double v = got[t - lookback];
      double rel = want == 0.0 ? ( ul_is_pos_zero( v ) ? 0.0 : 1.0 )
                               : fabs( v - want ) / want;
      ( *nbCompared )++;
      if( !( rel <= UL_DEF_REL ) )
      {
         printf( "ULCER definition Fail [%s N=%d] at bar %d: got %.17g definition %.17g "
                 "(rel %.3e > %.1e)\n", s->tag, period, t, v, want, rel, UL_DEF_REL );
         return TA_TESTUTIL_TFRR_BAD_CALCULATION;
      }
   }
   return TA_TEST_PASS;
}

static ErrorNumber test_ul_finite( const UlSeries *s, int period, int *nbCompared,
                                   int *nbZeroPeak )
{
   static double out[UL_CAP];
   int lookback = period - 1;
   int t, k;
   ErrorNumber e;

   e = ul_call( s->tag, s->in, 0, s->nb - 1, period, lookback, s->nb - lookback, out );
   if( e != TA_TEST_PASS ) return e;
   for( t = lookback; t < s->nb; t++ )
   {
      double v = out[t - lookback];
      int peakAlwaysZero = s->in[t - lookback] == 0.0;

      ( *nbCompared )++;
      if( !isfinite( v ) )
      {
         printf( "ULCER finite Fail [%s N=%d] at bar %d: %.17g\n", s->tag, period, t, v );
         return TA_TESTUTIL_TFRR_BAD_CALCULATION;
      }
      for( k = t - lookback + 1; k <= t; k++ )
         if( s->in[k] > 0.0 )
            peakAlwaysZero = 0;
      if( peakAlwaysZero )
      {
         ( *nbZeroPeak )++;
         if( !ul_is_pos_zero( v ) )
         {
            printf( "ULCER zero-peak Fail [%s N=%d] at bar %d: %.17g, expected exactly "
                    "+0.0\n", s->tag, period, t, v );
            return TA_TESTUTIL_TFRR_BAD_CALCULATION;
         }
      }
   }
   return TA_TEST_PASS;
}

/* x * 2^k scales every difference and every peak by the same exact factor, so
 * each drawdown ratio, and every value built from them, keeps its bits. */
static ErrorNumber test_ul_scale( const UlSeries *s, int period, int *nbCompared,
                                  int *nbControlMoved )
{
   static const int pow2[] = { UL_TINY_POW2, -40, -1, 1, 30 };
   static double base[UL_CAP], scaled[UL_CAP], in[UL_CAP];
   int lookback = period - 1;
   int nbOut = s->nb - lookback;
   unsigned int p;
   int i;
   ErrorNumber e;

   e = ul_call( s->tag, s->in, 0, s->nb - 1, period, lookback, nbOut, base );
   if( e != TA_TEST_PASS ) return e;

   for( p = 0; p < sizeof(pow2)/sizeof(pow2[0]); p++ )
   {
      for( i = 0; i < s->nb; i++ )
         in[i] = ldexp( s->in[i], pow2[p] );
      e = ul_call( "scaled", in, 0, s->nb - 1, period, lookback, nbOut, scaled );
      if( e != TA_TEST_PASS ) return e;
      if( memcmp( scaled, base, (size_t)nbOut * sizeof(double) ) != 0 )
      {
         printf( "ULCER scale Fail [%s N=%d x 2^%d]: a value changed bits\n",
                 s->tag, period, pow2[p] );
         return TA_TESTUTIL_TFRR_BAD_CALCULATION;
      }
      *nbCompared += nbOut;
   }

   for( i = 0; i < s->nb; i++ )
      in[i] = 3.0 * s->in[i];
   e = ul_call( "x3 control", in, 0, s->nb - 1, period, lookback, nbOut, scaled );
   if( e != TA_TEST_PASS ) return e;
   if( memcmp( scaled, base, (size_t)nbOut * sizeof(double) ) != 0 )
      ( *nbControlMoved )++;
   return TA_TEST_PASS;
}

static ErrorNumber test_ul_route( const UlSeries *s, int period, int *nbRouted )
{
   static double out[UL_CAP];
   int lookback = period - 1;
   int cmpBefore;
   double optIn[1];
   ErrorNumber e;

   e = ul_call( s->tag, s->in, 0, s->nb - 1, period, lookback, s->nb - lookback, out );
   if( e != TA_TEST_PASS ) return e;

   optIn[0] = (double)period;
   cmpBefore = server_verify_comparisons();
   e = server_verify( "ULCER", 0, s->nb - 1, s->nb,
                      TA_SUCCESS, lookback, s->nb - lookback,
                      (const TA_Real*[]){ s->in, NULL }, optIn, 1,
                      (const TA_Real*[]){ out, NULL }, NULL );
   if( e != TA_TEST_PASS ) return e;
   if( server_verify_comparisons() == cmpBefore )
   {
      printf( "ULCER route [%s N=%d]: compared no server despite live pipes\n",
              s->tag, period );
      return TA_SV_ROUTED_VACUOUS;
   }
   ( *nbRouted )++;
   return TA_TEST_PASS;
}

static ErrorNumber test_ul_tiny( int *nbCompared )
{
   static const int periods[] = { 2, 3, 14 };
   static double tiny[UL_HAND_NB], sub[UL_HAND_NB];
   double mixed[7] = { 0.0, 2.0, 1.0, 1.5, 1.0, 2.0, 1.0 };
   double full[5], one[1];
   /* Bars 2 and 6 at N=3: a peak, then a bar at half of it. */
   const double halfOfPeak = sqrt( 2500.0 / 3.0 );
   UlSeries tinyS, subS;
   int dummy = 0, nbInv = 0, i;
   unsigned int p;
   ErrorNumber e;

   for( i = 0; i < UL_HAND_NB; i++ )
   {
      tiny[i] = ldexp( ulHand[i], UL_TINY_POW2 );
      sub[i]  = ldexp( ulHand[i], UL_SUBNORMAL_POW2 );
   }
   tinyS.tag = "hand x 2^-1025";    tinyS.in = tiny; tinyS.nb = UL_HAND_NB;
   subS.tag  = "hand x 2^-1064";    subS.in  = sub;  subS.nb  = UL_HAND_NB;

   for( p = 0; p < sizeof(periods)/sizeof(periods[0]); p++ )
   {
      e = test_ul_inplace( &tinyS, periods[p], nbCompared );
      if( e != TA_TEST_PASS ) return e;
      e = test_ul_finite( &subS, periods[p], nbCompared, &dummy );
      if( e != TA_TEST_PASS ) return e;
      e = test_ul_invariance( &tinyS, periods[p], &nbInv );
      if( e != TA_TEST_PASS ) return e;
   }
   if( nbInv == 0 )
      return TA_TESTUTIL_TFRR_BAD_CALCULATION;

   mixed[0] = ldexp( 1.0, -1030 );
   e = ul_call( "mixed", mixed, 0, 6, 3, 2, 5, full );
   if( e != TA_TEST_PASS ) return e;
   for( i = 2; i <= 6; i++ )
   {
      e = ul_call( "mixed, one bar", mixed, i, i, 3, i, 1, one );
      if( e != TA_TEST_PASS ) return e;
      ( *nbCompared )++;
      if( memcmp( one, &full[i - 2], sizeof(double) ) != 0 )
      {
         printf( "ULCER mixed Fail [N=3] at bar %d: one-bar call %.17g, full call %.17g\n",
                 i, one[0], full[i - 2] );
         return TA_TESTUTIL_TFRR_BAD_CALCULATION;
      }
   }
   if( full[0] != halfOfPeak || full[4] != halfOfPeak )
   {
      printf( "ULCER mixed Fail [N=3]: bars 2 and 6 %.17g and %.17g, expected sqrt(2500/3) "
              "= %.17g\n", full[0], full[4], halfOfPeak );
      return TA_TESTUTIL_TFRR_BAD_CALCULATION;
   }

   if( server_verify_active() )
   {
      int nbRouted = 0;
      e = test_ul_route( &tinyS, 3, &nbRouted );
      if( e != TA_TEST_PASS ) return e;
      e = test_ul_route( &subS, 2, &nbRouted );
      if( e != TA_TEST_PASS ) return e;
      if( nbRouted != 2 )
      {
         printf( "ULCER tiny route Fail: routed %d calls\n", nbRouted );
         return TA_SV_ROUTED_VACUOUS;
      }
   }
   return TA_TEST_PASS;
}
