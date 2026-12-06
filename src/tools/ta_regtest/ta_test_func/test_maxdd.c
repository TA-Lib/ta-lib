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
 *  JK       John Kingola
 *  MF       Mario Fortier
 *  CC       Claude Code (AI assistant)
 *
 * Change history:
 *
 *  MMDDYY BY     Description
 *  -------------------------------------------------------------------
 *  120526 JK     Initial Version (#666).
 *  120626 MF,CC  Leg I: bitwise against a per-bar rescan on long series.
 */

/* Description:
 *
 *   Test TA_MAXDD (Rolling Maximum Drawdown).
 *
 *   Legs:
 *     A. EXTERNAL ORACLE: trading-signals goldens on the 252-bar reference
 *        close, bitwise, and the hand case 8, 6, 7, 2, 9.
 *     B. Lookback and output range, including one bar short and one bar.
 *     C. Exact +0.0 inside a strictly rising run and on flat series.
 *     D. Range invariance and in-place, bitwise.
 *     E. The definition evaluated in double-double, at a measured bound.
 *     F. Finite, non-negative output on zero-peak and negative input; +0.0
 *        where no peak of the window is positive; at most 100 on positive input.
 *     G. Scale invariance by powers of two, bitwise, with a control.
 *     H. Cross-language: hand, zero-peak and negative series.
 *     I. Bitwise against a per-bar rescan, the definition's own spelling, on
 *        long series with falls past 50%, zeros, negatives and plateaus, at
 *        periods 9 to 3000 and shifted startIdx, in place too.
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
#define MD_CAP 1024   /* > history->nbBars */

#define MD_HAND_NB 102
static const double mdHand[MD_HAND_NB] =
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
#define MD_RISE_FIRST 10
#define MD_RISE_LAST  44

#define MD_RISING_NB 6
static const double mdRising[MD_RISING_NB] = { 10.0, 11.0, 12.0, 13.0, 14.0, 15.0 };

/* Per period N, every N-bar window inside a strict rise: the hand series'
 * 35-bar run at N = 2, 3, 14, 25 and the 6-bar mdRising at N = 3. */
#define MD_NB_RISE_WINDOWS ( ( 34 + 33 + 22 + 11 ) + 4 )
/* 3 levels x 40 bars at N = 2 and 14. */
#define MD_NB_FLAT_WINDOWS ( 3 * ( 39 + 27 ) )

#define MD_ZERO_NB 11
static const double mdZeroPeak[MD_ZERO_NB] = { 0, 0, -1, -2, 1, 0.5, 0, 0, 0, 2, 1 };
/* Windows with no positive value at N = 2..4: 5 + 3 + 1 of mdZeroPeak and
 * 9 + 8 + 7 of mdNeg. */
#define MD_NB_NONPOS_WINDOWS ( ( 5 + 3 + 1 ) + ( 9 + 8 + 7 ) )

#define MD_NEG_NB 10
static const double mdNeg[MD_NEG_NB] = { -5, -4, -6, -3, -3.5, -7, -6.5, -2, -2.5, -4 };

#define MD_SMALL_NB 5
static const double mdSmall[MD_SMALL_NB] = { 8, 6, 7, 2, 9 };

typedef struct { const char *tag; const double *in; int nb; } MdSeries;

typedef struct { int period; int bar; double want; } MdGolden;

/* trading-signals 8.3.0, `getMaxDrawdown(slice)` on each N-bar slice of the
 * 252 reference closes. Tolerance zero: both reach the same correctly rounded
 * (peak-low)/peak, the drawdown never shrinking as the value falls for a fixed
 * positive peak, then a multiply by 100, with no summation and nothing to fuse, and x -> 100x is monotone under rounding, so taking the max before
 * or after the multiply gives the same double. N = 252 at bar 251 is the
 * whole-sample maximum drawdown. A want of 0 must be exactly +0.0. */
static const MdGolden mdOracle[] =
{
   {  14,  13, 8.7563451776649739 },
   {  14, 100, 10.085365853658537 },
   {  14, 202, 25.409836065573771 },
   {  14, 251, 2.4612579762989997 },
   {   2,   1, 0.0 },
   {   2, 202, 14.953271028037381 },
   {   2, 251, 0.80919540229884634 },
   {   3, 100, 1.7989417989417988 },
   {  25,  24, 15.736040609137056 },
   {  25, 251, 9.5366925938451139 },
   {  63, 213, 33.148148148148152 },
   { 126, 213, 34.544531476646355 },
   { 252, 251, 34.544531476646355 },
};
#define NB_MD_ORACLE ((int)(sizeof(mdOracle)/sizeof(mdOracle[0])))

/* The same oracle on mdSmall, worked by hand: at N = 5 the peak 8 falls to 2. */
static const double mdSmallN5 = 75.0;
static const double mdSmallN2[4] = { 25.0, 0.0, 71.428571428571431, 0.0 };

/* About three times the largest relative gap measured between the body and
 * the double-double definition over every case of leg E (2.2e-16). */
#define MD_DEF_REL 6.6e-16

/**** Local functions declarations. ****/
static ErrorNumber test_md_oracle( const TA_History *history, int *nbCompared );
static ErrorNumber test_md_small( int *nbCompared );
static ErrorNumber test_md_range( const TA_History *history, int *nbCalls );
static ErrorNumber test_md_zero( int *nbRise, int *nbFlat );
static ErrorNumber test_md_invariance( const MdSeries *s, int period, int *nbCompared );
static ErrorNumber test_md_inplace( const MdSeries *s, int period, int *nbCompared );
static ErrorNumber test_md_definition( const MdSeries *s, int period, int *nbCompared );
static ErrorNumber test_md_finite( const MdSeries *s, int period, int *nbCompared,
                                   int *nbNonPos );
static ErrorNumber test_md_scale( const MdSeries *s, int period, int *nbCompared,
                                  int *nbControlMoved );
static ErrorNumber test_md_route( const MdSeries *s, int period, int *nbRouted );
static ErrorNumber test_md_rescan( int *nbShort, int *nbLong, int *nbInPlace );

/**** Global functions definitions. ****/
ErrorNumber test_func_maxdd( TA_History *history )
{
   static const int invPeriod[] = { 2, 3, 14, 25 };
   MdSeries close, hand, zero, neg, small;
   MdSeries defSeries[4];
   ErrorNumber e;
   int nbOracle = 0, nbSmall = 0, nbRangeCalls = 0, nbRise = 0, nbFlat = 0;
   int nbInv = 0, nbInPlace = 0, nbDef = 0, nbFinite = 0, nbNonPos = 0;
   int nbScale = 0, nbScaleMoved = 0, nbRouted = 0;
   int nbRescanShort = 0, nbRescan = 0, nbRescanInPlace = 0;
   int s, p, period;

   TA_SetUnstablePeriod( TA_FUNC_UNST_ALL, 0 );

   close.tag = "reference close"; close.in = history->close; close.nb = (int)history->nbBars;
   hand.tag  = "hand";            hand.in  = mdHand;         hand.nb  = MD_HAND_NB;
   zero.tag  = "zero-peak";       zero.in  = mdZeroPeak;     zero.nb  = MD_ZERO_NB;
   neg.tag   = "negative";        neg.in   = mdNeg;          neg.nb   = MD_NEG_NB;
   small.tag = "8,6,7,2,9";       small.in = mdSmall;        small.nb = MD_SMALL_NB;

   e = test_md_oracle( history, &nbOracle );
   if( e != TA_TEST_PASS ) return e;
   e = test_md_small( &nbSmall );
   if( e != TA_TEST_PASS ) return e;
   if( nbOracle != NB_MD_ORACLE || nbSmall != 5 )
   {
      printf( "MAXDD oracle Fail: compared %d goldens and %d hand values, expected %d and 5\n",
              nbOracle, nbSmall, NB_MD_ORACLE );
      return TA_TESTUTIL_TFRR_BAD_CALCULATION;
   }

   e = test_md_range( history, &nbRangeCalls );
   if( e != TA_TEST_PASS ) return e;

   e = test_md_zero( &nbRise, &nbFlat );
   if( e != TA_TEST_PASS ) return e;
   if( nbRise != MD_NB_RISE_WINDOWS || nbFlat != MD_NB_FLAT_WINDOWS )
   {
      printf( "MAXDD zero Fail: checked %d rising and %d flat windows, expected %d and %d\n",
              nbRise, nbFlat, MD_NB_RISE_WINDOWS, MD_NB_FLAT_WINDOWS );
      return TA_TESTUTIL_TFRR_BAD_CALCULATION;
   }

   for( p = 0; p < (int)(sizeof(invPeriod)/sizeof(invPeriod[0])); p++ )
   {
      e = test_md_invariance( &close, invPeriod[p], &nbInv );
      if( e != TA_TEST_PASS ) return e;
      e = test_md_invariance( &hand, invPeriod[p], &nbInv );
      if( e != TA_TEST_PASS ) return e;
      e = test_md_inplace( &close, invPeriod[p], &nbInPlace );
      if( e != TA_TEST_PASS ) return e;
      e = test_md_inplace( &hand, invPeriod[p], &nbInPlace );
      if( e != TA_TEST_PASS ) return e;
   }

   defSeries[0] = close; defSeries[1] = hand; defSeries[2] = zero; defSeries[3] = neg;
   for( s = 0; s < 4; s++ )
   {
      for( period = 2; period <= 41; period++ )
      {
         e = test_md_definition( &defSeries[s], period == 41 ? 100 : period, &nbDef );
         if( e != TA_TEST_PASS ) return e;
      }
   }

   for( period = 2; period <= 4; period++ )
   {
      e = test_md_finite( &zero, period, &nbFinite, &nbNonPos );
      if( e != TA_TEST_PASS ) return e;
      e = test_md_finite( &neg, period, &nbFinite, &nbNonPos );
      if( e != TA_TEST_PASS ) return e;
   }
   e = test_md_finite( &close, 14, &nbFinite, &nbNonPos );
   if( e != TA_TEST_PASS ) return e;
   e = test_md_finite( &hand, 25, &nbFinite, &nbNonPos );
   if( e != TA_TEST_PASS ) return e;
   if( nbNonPos != MD_NB_NONPOS_WINDOWS )
   {
      printf( "MAXDD non-positive Fail: checked %d windows, expected %d\n",
              nbNonPos, MD_NB_NONPOS_WINDOWS );
      return TA_TESTUTIL_TFRR_BAD_CALCULATION;
   }

   e = test_md_scale( &close, 14, &nbScale, &nbScaleMoved );
   if( e != TA_TEST_PASS ) return e;
   e = test_md_scale( &hand, 3, &nbScale, &nbScaleMoved );
   if( e != TA_TEST_PASS ) return e;
   if( nbScaleMoved == 0 )
   {
      printf( "MAXDD scale Fail: the x3 control left every series bit-identical, so "
              "the leg cannot fail\n" );
      return TA_TESTUTIL_TFRR_BAD_CALCULATION;
   }

   e = test_md_rescan( &nbRescanShort, &nbRescan, &nbRescanInPlace );
   if( e != TA_TEST_PASS ) return e;

   if( nbRescanShort == 0 || nbRescan == 0 || nbRescanInPlace == 0 )
   {
      printf( "MAXDD rescan Fail: compared %d values below period 10, %d from 10 and %d "
              "in place\n", nbRescanShort, nbRescan, nbRescanInPlace );
      return TA_TESTUTIL_TFRR_BAD_CALCULATION;
   }

   if( nbRangeCalls == 0 || nbInv == 0 || nbInPlace == 0 || nbDef == 0 ||
       nbFinite == 0 || nbScale == 0 )
   {
      printf( "MAXDD Fail: a leg compared nothing (range %d, invariance %d, in-place %d, "
              "definition %d, finite %d, scale %d)\n", nbRangeCalls, nbInv, nbInPlace,
              nbDef, nbFinite, nbScale );
      return TA_TESTUTIL_TFRR_BAD_CALCULATION;
   }

   if( server_verify_active() )
   {
      static const struct { int series; int period; } route[] =
      {
         { 0, 2 }, { 0, 3 }, { 0, 25 }, { 1, 2 }, { 1, 4 }, { 2, 3 }, { 3, 5 }, { 3, 2 },
      };
      const MdSeries *rs[4];
      unsigned int r;

      rs[0] = &hand; rs[1] = &zero; rs[2] = &neg; rs[3] = &small;
      for( r = 0; r < sizeof(route)/sizeof(route[0]); r++ )
      {
         e = test_md_route( rs[route[r].series], route[r].period, &nbRouted );
         if( e != TA_TEST_PASS ) return e;
      }
      if( nbRouted != (int)(sizeof(route)/sizeof(route[0])) )
      {
         printf( "MAXDD route Fail: routed %d calls\n", nbRouted );
         return TA_SV_ROUTED_VACUOUS;
      }
   }

   return TA_TEST_PASS;
}

/**** Local functions definitions. ****/

static ErrorNumber md_call( const char *label, const double *in, int startIdx, int endIdx,
                            int period, int wantBeg, int wantNb, double *out )
{
   TA_Integer begIdx, nbElement;
   TA_RetCode retCode;

   retCode = TA_MAXDD( startIdx, endIdx, in, period, &begIdx, &nbElement, out );
   if( retCode != TA_SUCCESS )
   {
      printf( "MAXDD Fail [%s N=%d %d..%d]: retCode = %d\n",
              label, period, startIdx, endIdx, (int)retCode );
      return TA_TESTUTIL_TFRR_BAD_RETCODE;
   }
   if( nbElement != wantNb || ( wantNb != 0 && begIdx != wantBeg ) )
   {
      printf( "MAXDD Fail [%s N=%d %d..%d]: shape got (%d,%d) expected (%d,%d)\n",
              label, period, startIdx, endIdx, begIdx, nbElement, wantBeg, wantNb );
      return nbElement != wantNb ? TA_TESTUTIL_TFRR_BAD_OUTNBELEMENT
                                 : TA_TESTUTIL_TFRR_BAD_BEGIDX;
   }
   return TA_TEST_PASS;
}

static int md_same_bits( double a, double b )
{
   return memcmp( &a, &b, sizeof(double) ) == 0;
}

static int md_is_pos_zero( double v )
{
   return md_same_bits( v, 0.0 );
}

static ErrorNumber test_md_oracle( const TA_History *history, int *nbCompared )
{
   static double out[MD_CAP];
   int nbBars = (int)history->nbBars;
   int k, lastPeriod = -1;

   if( nbBars != 252 )
   {
      printf( "MAXDD oracle Fail: goldens need the 252-bar corpus, got %d\n", nbBars );
      return TA_TESTUTIL_TFRR_BAD_PARAM;
   }

   for( k = 0; k < NB_MD_ORACLE; k++ )
   {
      int lookback = mdOracle[k].period - 1;
      double got;

      if( mdOracle[k].period != lastPeriod )
      {
         ErrorNumber e;
         lastPeriod = mdOracle[k].period;
         e = md_call( "oracle", history->close, 0, nbBars - 1, lastPeriod,
                      lookback, nbBars - lookback, out );
         if( e != TA_TEST_PASS ) return e;
      }

      got = out[mdOracle[k].bar - lookback];
      ( *nbCompared )++;
      if( !md_same_bits( got, mdOracle[k].want ) )
      {
         printf( "MAXDD oracle Fail [trading-signals N=%d] at bar %d: got %.17g expected "
                 "%.17g bit for bit\n", mdOracle[k].period, mdOracle[k].bar, got,
                 mdOracle[k].want );
         return TA_TESTUTIL_TFRR_BAD_CALCULATION;
      }
   }
   return TA_TEST_PASS;
}

static ErrorNumber test_md_small( int *nbCompared )
{
   double out[MD_SMALL_NB];
   ErrorNumber e;
   int i;

   e = md_call( "8,6,7,2,9", mdSmall, 0, MD_SMALL_NB - 1, 5, 4, 1, out );
   if( e != TA_TEST_PASS ) return e;
   ( *nbCompared )++;
   if( !md_same_bits( out[0], mdSmallN5 ) )
   {
      printf( "MAXDD hand Fail [N=5]: got %.17g expected exactly 75\n", out[0] );
      return TA_TESTUTIL_TFRR_BAD_CALCULATION;
   }

   e = md_call( "8,6,7,2,9", mdSmall, 0, MD_SMALL_NB - 1, 2, 1, 4, out );
   if( e != TA_TEST_PASS ) return e;
   for( i = 0; i < 4; i++ )
   {
      ( *nbCompared )++;
      if( !md_same_bits( out[i], mdSmallN2[i] ) )
      {
         printf( "MAXDD hand Fail [N=2] at bar %d: got %.17g expected %.17g bit for bit\n",
                 i + 1, out[i], mdSmallN2[i] );
         return TA_TESTUTIL_TFRR_BAD_CALCULATION;
      }
   }
   return TA_TEST_PASS;
}

static ErrorNumber test_md_range( const TA_History *history, int *nbCalls )
{
   static const int periods[] = { 2, 3, 14, 25, 100, 10000 };
   static const int rejected[] = { 1, 10001 };
   static double out[MD_CAP];
   int nbBars = (int)history->nbBars;
   unsigned int p;
   TA_Integer begIdx, nbElement;
   TA_RetCode retCode;
   ErrorNumber e;

   for( p = 0; p < sizeof(periods)/sizeof(periods[0]); p++ )
   {
      int period = periods[p];
      int lookback = period - 1;

      if( TA_MAXDD_Lookback( period ) != lookback )
      {
         printf( "MAXDD lookback Fail [N=%d]: got %d expected %d\n",
                 period, TA_MAXDD_Lookback( period ), lookback );
         return TA_TESTUTIL_TFRR_BAD_BEGIDX;
      }
      ( *nbCalls )++;
      if( lookback >= nbBars )
      {
         e = md_call( "longer than the series", history->close, 0, nbBars - 1, period,
                      0, 0, out );
         if( e != TA_TEST_PASS ) return e;
         ( *nbCalls )++;
         continue;
      }
      e = md_call( "full", history->close, 0, nbBars - 1, period,
                   lookback, nbBars - lookback, out );
      if( e != TA_TEST_PASS ) return e;
      e = md_call( "one short", history->close, 0, lookback - 1, period, 0, 0, out );
      if( e != TA_TEST_PASS ) return e;
      e = md_call( "one bar", history->close, 0, lookback, period, lookback, 1, out );
      if( e != TA_TEST_PASS ) return e;
      e = md_call( "single bar past", history->close, lookback + 5, lookback + 5, period,
                   lookback + 5, 1, out );
      if( e != TA_TEST_PASS ) return e;
      e = md_call( "inner", history->close, lookback + 3, nbBars - 2, period,
                   lookback + 3, nbBars - lookback - 4, out );
      if( e != TA_TEST_PASS ) return e;
      e = md_call( "start before", history->close, lookback / 2, nbBars - 1, period,
                   lookback, nbBars - lookback, out );
      if( e != TA_TEST_PASS ) return e;
      e = md_call( "(0,0)", history->close, 0, 0, period, 0, 0, out );
      if( e != TA_TEST_PASS ) return e;
      *nbCalls += 7;
   }

   if( TA_MAXDD_Lookback( TA_INTEGER_DEFAULT ) != 13 )
   {
      printf( "MAXDD lookback Fail [default]: got %d expected 13\n",
              TA_MAXDD_Lookback( TA_INTEGER_DEFAULT ) );
      return TA_TESTUTIL_TFRR_BAD_BEGIDX;
   }
   e = md_call( "default", history->close, 0, nbBars - 1, TA_INTEGER_DEFAULT,
                13, nbBars - 13, out );
   if( e != TA_TEST_PASS ) return e;
   *nbCalls += 2;

   for( p = 0; p < sizeof(rejected)/sizeof(rejected[0]); p++ )
   {
      int lb = TA_MAXDD_Lookback( rejected[p] );
      retCode = TA_MAXDD( 0, nbBars - 1, history->close, rejected[p], &begIdx, &nbElement, out );
      if( lb != -1 || retCode != TA_BAD_PARAM )
      {
         printf( "MAXDD reject Fail [N=%d]: lookback %d, retCode %d; expected -1 and "
                 "TA_BAD_PARAM\n", rejected[p], lb, (int)retCode );
         return TA_TESTUTIL_TFRR_BAD_RETCODE;
      }
      *nbCalls += 2;
   }
   return TA_TEST_PASS;
}

static ErrorNumber md_expect_zero( const char *label, const double *in, int nb, int period,
                                   int firstBar, int lastBar, int *nbChecked )
{
   static double out[MD_CAP];
   int lookback = period - 1;
   int i;
   ErrorNumber e;

   e = md_call( label, in, 0, nb - 1, period, lookback, nb - lookback, out );
   if( e != TA_TEST_PASS ) return e;
   for( i = firstBar; i <= lastBar; i++ )
   {
      ( *nbChecked )++;
      if( !md_is_pos_zero( out[i - lookback] ) )
      {
         printf( "MAXDD %s Fail [N=%d] at bar %d: %.17g, expected exactly +0.0\n",
                 label, period, i, out[i - lookback] );
         return TA_TESTUTIL_TFRR_BAD_CALCULATION;
      }
   }
   return TA_TEST_PASS;
}

static ErrorNumber test_md_zero( int *nbRise, int *nbFlat )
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
      e = md_expect_zero( "rising", mdHand, MD_HAND_NB, risePeriod[p],
                          MD_RISE_FIRST + risePeriod[p] - 1, MD_RISE_LAST, nbRise );
      if( e != TA_TEST_PASS ) return e;
   }
   e = md_expect_zero( "rising", mdRising, MD_RISING_NB, 3, 2, MD_RISING_NB - 1, nbRise );
   if( e != TA_TEST_PASS ) return e;

   for( l = 0; l < sizeof(level)/sizeof(level[0]); l++ )
   {
      for( i = 0; i < 40; i++ )
         flat[i] = level[l];
      for( p = 0; p < sizeof(flatPeriod)/sizeof(flatPeriod[0]); p++ )
      {
         e = md_expect_zero( "flat", flat, 40, flatPeriod[p], flatPeriod[p] - 1, 39, nbFlat );
         if( e != TA_TEST_PASS ) return e;
      }
   }
   return TA_TEST_PASS;
}

/* Load-bearing: a peak carried from the previous window moves a value with
 * startIdx. */
static ErrorNumber test_md_invariance( const MdSeries *s, int period, int *nbCompared )
{
   static double full[MD_CAP], part[MD_CAP];
   int lookback = period - 1;
   int last = s->nb - 1;
   int startIdx, beg;
   ErrorNumber e;

   e = md_call( s->tag, s->in, 0, last, period, lookback, s->nb - lookback, full );
   if( e != TA_TEST_PASS ) return e;

   for( startIdx = 0; startIdx <= last; startIdx++ )
   {
      beg = startIdx > lookback ? startIdx : lookback;
      e = md_call( s->tag, s->in, startIdx, last, period, beg, last - beg + 1, part );
      if( e != TA_TEST_PASS ) return e;
      if( memcmp( part, &full[beg - lookback], (size_t)( last - beg + 1 ) * sizeof(double) ) != 0 )
      {
         printf( "MAXDD invariance Fail [%s N=%d startIdx %d]: a value differs "
                 "from the startIdx=0 call\n", s->tag, period, startIdx );
         return TA_TESTUTIL_TFRR_BAD_CALCULATION;
      }
      *nbCompared += last - beg + 1;
   }
   return TA_TEST_PASS;
}

static ErrorNumber test_md_inplace( const MdSeries *s, int period, int *nbCompared )
{
   static double sep[MD_CAP], buf[MD_CAP];
   int lookback = period - 1;
   int nbOut = s->nb - lookback;
   ErrorNumber e;

   e = md_call( s->tag, s->in, 0, s->nb - 1, period, lookback, nbOut, sep );
   if( e != TA_TEST_PASS ) return e;
   memcpy( buf, s->in, (size_t)s->nb * sizeof(double) );
   e = md_call( "in-place", buf, 0, s->nb - 1, period, lookback, nbOut, buf );
   if( e != TA_TEST_PASS ) return e;
   if( memcmp( buf, sep, (size_t)nbOut * sizeof(double) ) != 0 )
   {
      printf( "MAXDD in-place Fail [%s N=%d]: differs from the separate-buffer call\n",
              s->tag, period );
      return TA_TESTUTIL_TFRR_BAD_CALCULATION;
   }
   *nbCompared += nbOut;
   return TA_TEST_PASS;
}

/* Double-double, ~106 bits out of plain doubles. */
typedef struct { double hi, lo; } MdDd;

static MdDd md_quick_two_sum( double a, double b )   /* |a| >= |b| */
{
   MdDd r;
   r.hi = a + b;
   r.lo = b - ( r.hi - a );
   return r;
}

static MdDd md_two_sum( double a, double b )
{
   MdDd r;
   double bb;
   r.hi = a + b;
   bb   = r.hi - a;
   r.lo = ( a - ( r.hi - bb ) ) + ( b - bb );
   return r;
}

static MdDd md_dd_add( MdDd a, MdDd b )
{
   MdDd s = md_two_sum( a.hi, b.hi );
   MdDd t = md_two_sum( a.lo, b.lo );
   s.lo += t.hi;
   s = md_quick_two_sum( s.hi, s.lo );
   s.lo += t.lo;
   return md_quick_two_sum( s.hi, s.lo );
}

static MdDd md_dd_mul_d( MdDd a, double b )
{
   MdDd p;
   p.hi = a.hi * b;
   p.lo = fma( a.hi, b, -p.hi );
   p.lo += a.lo * b;
   return md_quick_two_sum( p.hi, p.lo );
}

static MdDd md_dd_div_d( MdDd a, double b )
{
   MdDd p, r;
   double q1 = a.hi / b;
   p.hi = q1 * b;
   p.lo = fma( q1, b, -p.hi );
   r = md_dd_add( a, (MdDd){ -p.hi, -p.lo } );
   return md_quick_two_sum( q1, ( r.hi + r.lo ) / b );
}

/* The window's peaks are taken newest first over a prefix maximum, a
 * different traversal from the body's, and every candidate is kept, not only
 * those below the peak. */
static double md_definition( const double *in, int t, int period )
{
   double peak[MD_CAP];
   MdDd best = { 0.0, 0.0 };
   int first = t - period + 1;
   int k, j;

   for( k = t; k >= first; k-- )
   {
      peak[k - first] = in[first];
      for( j = first + 1; j <= k; j++ )
         if( in[j] > peak[k - first] )
            peak[k - first] = in[j];
   }
   for( k = first; k <= t; k++ )
   {
      MdDd d;
      double p = peak[k - first];
      if( !( p > 0.0 ) )
         continue;
      d = md_two_sum( p, -in[k] );
      d = md_dd_div_d( d, p );
      d = md_dd_mul_d( d, 100.0 );
      if( d.hi > best.hi || ( d.hi == best.hi && d.lo > best.lo ) )
         best = d;
   }
   return best.hi + best.lo;
}

static ErrorNumber test_md_definition( const MdSeries *s, int period, int *nbCompared )
{
   static double got[MD_CAP];
   int lookback = period - 1;
   int t;
   ErrorNumber e;

   if( period > s->nb )
      return TA_TEST_PASS;

   e = md_call( s->tag, s->in, 0, s->nb - 1, period, lookback, s->nb - lookback, got );
   if( e != TA_TEST_PASS ) return e;
   for( t = lookback; t < s->nb; t++ )
   {
      double want = md_definition( s->in, t, period );
      double v = got[t - lookback];
      double rel = want == 0.0 ? ( md_is_pos_zero( v ) ? 0.0 : 1.0 )
                               : fabs( v - want ) / want;
      ( *nbCompared )++;
      if( !( rel <= MD_DEF_REL ) )
      {
         printf( "MAXDD definition Fail [%s N=%d] at bar %d: got %.17g definition %.17g "
                 "(rel %.3e > %.1e)\n", s->tag, period, t, v, want, rel, MD_DEF_REL );
         return TA_TESTUTIL_TFRR_BAD_CALCULATION;
      }
   }
   return TA_TEST_PASS;
}

static ErrorNumber test_md_finite( const MdSeries *s, int period, int *nbCompared,
                                   int *nbNonPos )
{
   static double out[MD_CAP];
   int lookback = period - 1;
   int t, k;
   ErrorNumber e;

   e = md_call( s->tag, s->in, 0, s->nb - 1, period, lookback, s->nb - lookback, out );
   if( e != TA_TEST_PASS ) return e;
   for( t = lookback; t < s->nb; t++ )
   {
      double v = out[t - lookback];
      int anyPositive = 0, allPositive = 1;

      for( k = t - lookback; k <= t; k++ )
      {
         if( s->in[k] > 0.0 )
            anyPositive = 1;
         else
            allPositive = 0;
      }

      ( *nbCompared )++;
      if( !isfinite( v ) || !( v >= 0.0 ) || ( allPositive && !( v <= 100.0 ) ) )
      {
         printf( "MAXDD finite Fail [%s N=%d] at bar %d: %.17g\n", s->tag, period, t, v );
         return TA_TESTUTIL_TFRR_BAD_CALCULATION;
      }
      if( !anyPositive )
      {
         ( *nbNonPos )++;
         if( !md_is_pos_zero( v ) )
         {
            printf( "MAXDD non-positive Fail [%s N=%d] at bar %d: %.17g, expected exactly "
                    "+0.0\n", s->tag, period, t, v );
            return TA_TESTUTIL_TFRR_BAD_CALCULATION;
         }
      }
   }
   return TA_TEST_PASS;
}

/* x * 2^k scales every difference and every peak by the same exact factor, so
 * each drawdown ratio, and the max over them, keeps its bits. */
static ErrorNumber test_md_scale( const MdSeries *s, int period, int *nbCompared,
                                  int *nbControlMoved )
{
   static const int pow2[] = { -40, -1, 1, 30 };
   static double base[MD_CAP], scaled[MD_CAP], in[MD_CAP];
   int lookback = period - 1;
   int nbOut = s->nb - lookback;
   unsigned int p;
   int i;
   ErrorNumber e;

   e = md_call( s->tag, s->in, 0, s->nb - 1, period, lookback, nbOut, base );
   if( e != TA_TEST_PASS ) return e;

   for( p = 0; p < sizeof(pow2)/sizeof(pow2[0]); p++ )
   {
      for( i = 0; i < s->nb; i++ )
         in[i] = ldexp( s->in[i], pow2[p] );
      e = md_call( "scaled", in, 0, s->nb - 1, period, lookback, nbOut, scaled );
      if( e != TA_TEST_PASS ) return e;
      if( memcmp( scaled, base, (size_t)nbOut * sizeof(double) ) != 0 )
      {
         printf( "MAXDD scale Fail [%s N=%d x 2^%d]: a value changed bits\n",
                 s->tag, period, pow2[p] );
         return TA_TESTUTIL_TFRR_BAD_CALCULATION;
      }
      *nbCompared += nbOut;
   }

   for( i = 0; i < s->nb; i++ )
      in[i] = 3.0 * s->in[i];
   e = md_call( "x3 control", in, 0, s->nb - 1, period, lookback, nbOut, scaled );
   if( e != TA_TEST_PASS ) return e;
   if( memcmp( scaled, base, (size_t)nbOut * sizeof(double) ) != 0 )
      ( *nbControlMoved )++;
   return TA_TEST_PASS;
}

static ErrorNumber test_md_route( const MdSeries *s, int period, int *nbRouted )
{
   static double out[MD_CAP];
   int lookback = period - 1;
   int cmpBefore;
   double optIn[1];
   ErrorNumber e;

   e = md_call( s->tag, s->in, 0, s->nb - 1, period, lookback, s->nb - lookback, out );
   if( e != TA_TEST_PASS ) return e;

   optIn[0] = (double)period;
   cmpBefore = server_verify_comparisons();
   e = server_verify( "MAXDD", 0, s->nb - 1, s->nb,
                      TA_SUCCESS, lookback, s->nb - lookback,
                      (const TA_Real*[]){ s->in, NULL }, optIn, 1,
                      (const TA_Real*[]){ out, NULL }, NULL );
   if( e != TA_TEST_PASS ) return e;
   if( server_verify_comparisons() == cmpBefore )
   {
      printf( "MAXDD route [%s N=%d]: compared no server despite live pipes\n",
              s->tag, period );
      return TA_SV_ROUTED_VACUOUS;
   }
   ( *nbRouted )++;
   return TA_TEST_PASS;
}

#define MD_LONG_NB 3000

static double md_lcg( unsigned int *state )
{
   *state = *state * 1664525u + 1013904223u;
   return (double)( *state >> 8 ) / 16777216.0;
}

static void md_long_series( int shape, double *x )
{
   unsigned int state = 2026u + (unsigned int)shape;
   double p = 100.0, u;
   int i;

   for( i = 0; i < MD_LONG_NB; i++ )
   {
      u = md_lcg( &state );
      switch( shape )
      {
      case 0:   /* 2-decimal walk */
         p = p * ( 0.97 + 0.06 * u );
         x[i] = (double)(long)( p * 100.0 + 0.5 ) / 100.0;
         break;
      case 1:   /* falls past 50%, where peak - value is inexact */
         p = p * ( 0.05 + 1.9 * u );
         if( p < 1e-3 ) p = 1e3 * u + 1.0;
         x[i] = p;
         break;
      case 2:   /* small integers: zeros, negatives, ties */
         x[i] = (double)(int)( u * 7.0 ) - 2.0;
         break;
      default:  /* plateaus */
         if( u > 0.4 )
            p = p * ( 0.98 + 0.04 * md_lcg( &state ) );
         x[i] = p;
         break;
      }
   }
}

/* The per-bar division of the definition, oldest bar first: a different
 * spelling from the library's, which must still give the same double. */
static double md_rescan( const double *in, int t, int period )
{
   double peak = in[t - period + 1], d, best = 0.0;
   int k;

   for( k = t - period + 2; k <= t; k++ )
   {
      if( in[k] > peak )
         peak = in[k];
      else if( peak != 0.0 )
      {
         d = ( peak - in[k] ) / peak;
         if( d > best )
            best = d;
      }
   }
   return 100.0 * best;
}

static ErrorNumber test_md_rescan( int *nbShort, int *nbLong, int *nbInPlace )
{
   static const int period[] = { 9, 10, 11, 17, 31, 64, 100, 252, 1000, MD_LONG_NB };
   static const int shift[] = { 0, 1, 7, 333 };
   static double x[MD_LONG_NB], out[MD_LONG_NB], buf[MD_LONG_NB];
   char tag[32];
   int shape, p, h, t, n, startIdx, beg, lookback;
   ErrorNumber e;

   for( shape = 0; shape < 4; shape++ )
   {
      md_long_series( shape, x );
      sprintf( tag, "long shape %d", shape );
      for( p = 0; p < (int)(sizeof(period)/sizeof(period[0])); p++ )
      {
         lookback = period[p] - 1;
         for( h = 0; h < (int)(sizeof(shift)/sizeof(shift[0])); h++ )
         {
            startIdx = lookback + shift[h];
            if( startIdx >= MD_LONG_NB )
               continue;
            n = MD_LONG_NB - startIdx;
            e = md_call( tag, x, startIdx, MD_LONG_NB - 1, period[p], startIdx, n, out );
            if( e != TA_TEST_PASS ) return e;
            for( t = startIdx; t < MD_LONG_NB; t++ )
            {
               double want = md_rescan( x, t, period[p] );
               if( !md_same_bits( out[t - startIdx], want ) )
               {
                  printf( "MAXDD rescan Fail [%s N=%d startIdx %d] at bar %d: got %.17g "
                          "rescan %.17g\n", tag, period[p], startIdx, t, out[t - startIdx], want );
                  return TA_TESTUTIL_TFRR_BAD_CALCULATION;
               }
               if( period[p] < 10 )
                  ( *nbShort )++;
               else
                  ( *nbLong )++;
            }
         }

         beg = lookback;
         memcpy( buf, x, sizeof(x) );
         e = md_call( "in-place", buf, 0, MD_LONG_NB - 1, period[p], beg, MD_LONG_NB - beg, buf );
         if( e != TA_TEST_PASS ) return e;
         for( t = beg; t < MD_LONG_NB; t++ )
         {
            if( !md_same_bits( buf[t - beg], md_rescan( x, t, period[p] ) ) )
            {
               printf( "MAXDD rescan in-place Fail [%s N=%d] at bar %d\n", tag, period[p], t );
               return TA_TESTUTIL_TFRR_BAD_CALCULATION;
            }
            ( *nbInPlace )++;
         }
      }
   }
   return TA_TEST_PASS;
}
