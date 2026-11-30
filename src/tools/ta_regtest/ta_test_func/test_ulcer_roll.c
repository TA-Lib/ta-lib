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
 *   notice, this list of conditions and the following disclaimer in
 *   the documentation and/or other materials provided with the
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
 * (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS
 * OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS
 * INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY,
 * WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE
 * OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE,
 * EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
 */

/* List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  MF       Mario Fortier
 *  CC       Claude Code (AI assistant)
 *
 * Change history:
 *
 *  MMDDYY BY     Description
 *  -------------------------------------------------------------------
 *  112826 MF,CC  Initial Version (#628).
 */

/* Description:
 *
 *   Test TA_ULCER_ROLL (Ulcer Index over a rolling high).
 *
 *   Legs:
 *     A. EXTERNAL ORACLE: Pine goldens on the 252-bar reference close.
 *     B. Lookback and output range, including one bar short and one bar.
 *     C. Exact +0.0 inside a strictly rising run and on flat series.
 *     D. Range invariance, bitwise, for every startIdx.
 *     E. The definition evaluated the slow way, bitwise.
 *     F. Finite output on zero-high and negative input.
 *     G. Cross-language: hand, zero-high and negative series.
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
#define UR_CAP 1024   /* > history->nbBars */

#define UR_HAND_NB 110
static const double urHand[UR_HAND_NB] =
{
   50.0, 50.0, 50.0, 50.0, 50.0, 50.0, 50.0, 50.0, 50.0, 50.0,
   50.0, 50.0, 50.0, 50.0, 50.0, 50.0, 50.0, 50.0, 50.0, 50.0,
   50.0, 50.0, 50.0, 50.0, 50.0, 50.0, 50.0, 50.0, 50.0, 50.0,
   50.25, 50.50, 50.75, 51.00, 51.25, 51.50, 51.75, 52.00, 52.25, 52.50,
   52.75, 53.00, 53.25, 53.50, 53.75, 54.00, 54.25, 54.50, 54.75, 55.00,
   55.25, 55.50, 55.75, 56.00, 56.25, 56.50, 56.75, 57.00, 57.25, 57.50,
   57.13, 56.76, 56.39, 56.02, 55.65, 55.28, 54.91, 54.54, 54.17, 53.80,
   53.43, 53.06, 52.69, 52.32, 51.95, 51.58, 51.21, 50.84, 50.47, 50.10,
   49.73, 49.36, 48.99, 48.62, 48.25, 47.88, 47.51, 47.14, 46.77, 46.40,
   46.4, 47.1, 57.5, 57.5, 56.9, 57.5, 55.0, 55.0, 55.0, 56.2,
   57.5, 58.0, 58.0, 57.1, 57.1, 59.3, 58.8, 58.8, 60.0, 60.0,
};
#define UR_RISE_FIRST 30
#define UR_RISE_LAST  59

#define UR_ZERO_NB 11
static const double urZeroHigh[UR_ZERO_NB] = { 0, 0, -1, -2, 1, 0.5, 0, 0, 0, 2, 1 };

#define UR_NEG_NB 10
static const double urNeg[UR_NEG_NB] = { -5, -4, -6, -3, -3.5, -7, -6.5, -2, -2.5, -4 };

typedef struct { const char *tag; const double *in; int nb; } UrSeries;

typedef struct { int period; int bar; double want; } UrGolden;

/* PyneCore 6.8.14 (Python 3.11.18) running TradingView's help-page Ulcer
 * Index formula as Pine (`ta.highest`, `((close - highest) / highest) * 100`,
 * `math.sum(dd * dd, length) / length`, `math.sqrt`) over the 252 reference
 * closes, by capture_628_ulcer_roll.py at ta-lib-oracles 58e98b9 (issue
 * #628). What Pine specifies, not what TradingView computes. 1e-13 relative:
 * the measured maximum difference at N >= 14 is 1.04e-14 relative, set by
 * PyneCore's compensated rolling sum. */
#define UR_ORACLE_REL 1e-13
static const UrGolden urOracle[] =
{
   { 14,  26, 11.194806595550965 },
   { 14,  27, 10.995490069678347 },
   { 14, 251, 6.9823924091851692 },
   { 25,  48, 9.9652253929384091 },
   { 25,  49, 9.4906158590683418 },
   { 25, 251, 6.3438916261710903 },
};
#define NB_UR_ORACLE ((int)(sizeof(urOracle)/sizeof(urOracle[0])))

/**** Local functions declarations. ****/
static ErrorNumber test_ur_oracle( const TA_History *history, int *nbCompared );
static ErrorNumber test_ur_range( const TA_History *history, int *nbCalls );
static ErrorNumber test_ur_zero( int *nbRise, int *nbFlat );
static ErrorNumber test_ur_invariance( const UrSeries *s, int period, int *nbCompared );
static ErrorNumber test_ur_definition( const UrSeries *s, int period, int *nbCompared );
static ErrorNumber test_ur_finite( const UrSeries *s, int period, int *nbCompared );
static ErrorNumber test_ur_route( const UrSeries *s, int period, int *nbRouted );

/**** Global functions definitions. ****/
ErrorNumber test_func_ulcer_roll( TA_History *history )
{
   static const int invPeriod[] = { 2, 3, 14, 25 };
   UrSeries close, hand, zero, neg;
   UrSeries defSeries[4];
   ErrorNumber e;
   int nbOracle = 0, nbRangeCalls = 0, nbRise = 0, nbFlat = 0;
   int nbInv = 0, nbDef = 0, nbFinite = 0, nbRouted = 0;
   int s, p, period;

   TA_SetUnstablePeriod( TA_FUNC_UNST_ALL, 0 );

   close.tag = "reference close"; close.in = history->close; close.nb = (int)history->nbBars;
   hand.tag  = "hand";            hand.in  = urHand;         hand.nb  = UR_HAND_NB;
   zero.tag  = "zero-high";       zero.in  = urZeroHigh;     zero.nb  = UR_ZERO_NB;
   neg.tag   = "negative";        neg.in   = urNeg;          neg.nb   = UR_NEG_NB;

   e = test_ur_oracle( history, &nbOracle );
   if( e != TA_TEST_PASS ) return e;
   if( nbOracle != NB_UR_ORACLE )
   {
      printf( "ULCER_ROLL oracle Fail: compared %d values, expected %d\n",
              nbOracle, NB_UR_ORACLE );
      return TA_TESTUTIL_TFRR_BAD_CALCULATION;
   }

   e = test_ur_range( history, &nbRangeCalls );
   if( e != TA_TEST_PASS ) return e;

   e = test_ur_zero( &nbRise, &nbFlat );
   if( e != TA_TEST_PASS ) return e;

   for( p = 0; p < (int)(sizeof(invPeriod)/sizeof(invPeriod[0])); p++ )
   {
      e = test_ur_invariance( &close, invPeriod[p], &nbInv );
      if( e != TA_TEST_PASS ) return e;
      e = test_ur_invariance( &hand, invPeriod[p], &nbInv );
      if( e != TA_TEST_PASS ) return e;
   }

   defSeries[0] = close; defSeries[1] = hand; defSeries[2] = zero; defSeries[3] = neg;
   for( s = 0; s < 4; s++ )
   {
      for( period = 2; period <= 41; period++ )
      {
         e = test_ur_definition( &defSeries[s], period == 41 ? 100 : period, &nbDef );
         if( e != TA_TEST_PASS ) return e;
      }
   }

   for( period = 2; period <= 4; period++ )
   {
      e = test_ur_finite( &zero, period, &nbFinite );
      if( e != TA_TEST_PASS ) return e;
      e = test_ur_finite( &neg, period, &nbFinite );
      if( e != TA_TEST_PASS ) return e;
   }

   if( nbRangeCalls == 0 || nbInv == 0 || nbDef == 0 || nbFinite == 0 )
   {
      printf( "ULCER_ROLL Fail: a leg compared nothing (range %d, invariance %d, "
              "definition %d, finite %d)\n", nbRangeCalls, nbInv, nbDef, nbFinite );
      return TA_TESTUTIL_TFRR_BAD_CALCULATION;
   }

   if( server_verify_active() )
   {
      static const struct { int series; int period; } route[] =
      {
         { 0, 2 }, { 0, 3 }, { 0, 14 }, { 1, 2 }, { 1, 3 }, { 2, 2 },
      };
      const UrSeries *rs[3];
      unsigned int r;

      rs[0] = &hand; rs[1] = &zero; rs[2] = &neg;
      for( r = 0; r < sizeof(route)/sizeof(route[0]); r++ )
      {
         e = test_ur_route( rs[route[r].series], route[r].period, &nbRouted );
         if( e != TA_TEST_PASS ) return e;
      }
   }

   return TA_TEST_PASS;
}

/**** Local functions definitions. ****/

static ErrorNumber ur_call( const char *label, const double *in, int startIdx, int endIdx,
                            int period, int wantBeg, int wantNb, double *out )
{
   TA_Integer begIdx, nbElement;
   TA_RetCode retCode;

   retCode = TA_ULCER_ROLL( startIdx, endIdx, in, period, &begIdx, &nbElement, out );
   if( retCode != TA_SUCCESS )
   {
      printf( "ULCER_ROLL Fail [%s N=%d %d..%d]: retCode = %d\n",
              label, period, startIdx, endIdx, (int)retCode );
      return TA_TESTUTIL_TFRR_BAD_RETCODE;
   }
   if( nbElement != wantNb || ( wantNb != 0 && begIdx != wantBeg ) )
   {
      printf( "ULCER_ROLL Fail [%s N=%d %d..%d]: shape got (%d,%d) expected (%d,%d)\n",
              label, period, startIdx, endIdx, begIdx, nbElement, wantBeg, wantNb );
      return nbElement != wantNb ? TA_TESTUTIL_TFRR_BAD_OUTNBELEMENT
                                 : TA_TESTUTIL_TFRR_BAD_BEGIDX;
   }
   return TA_TEST_PASS;
}

static ErrorNumber test_ur_oracle( const TA_History *history, int *nbCompared )
{
   static double out[UR_CAP];
   int nbBars = (int)history->nbBars;
   int k, lastPeriod = -1;

   if( nbBars != 252 )
   {
      printf( "ULCER_ROLL oracle Fail: goldens need the 252-bar corpus, got %d\n", nbBars );
      return TA_TESTUTIL_TFRR_BAD_PARAM;
   }

   for( k = 0; k < NB_UR_ORACLE; k++ )
   {
      int lookback = 2 * ( urOracle[k].period - 1 );
      double got, want = urOracle[k].want;

      if( urOracle[k].period != lastPeriod )
      {
         ErrorNumber e;
         lastPeriod = urOracle[k].period;
         e = ur_call( "oracle", history->close, 0, nbBars - 1, lastPeriod,
                      lookback, nbBars - lookback, out );
         if( e != TA_TEST_PASS ) return e;
      }

      got = out[urOracle[k].bar - lookback];
      ( *nbCompared )++;
      if( !( fabs( got - want ) <= UR_ORACLE_REL * fabs( want ) ) )
      {
         printf( "ULCER_ROLL oracle Fail [Pine N=%d] at bar %d: got %.17g expected %.17g "
                 "(rel %.3e > %.0e)\n", urOracle[k].period, urOracle[k].bar, got, want,
                 fabs( got - want ) / fabs( want ), UR_ORACLE_REL );
         return TA_TESTUTIL_TFRR_BAD_CALCULATION;
      }
   }
   return TA_TEST_PASS;
}

static ErrorNumber test_ur_range( const TA_History *history, int *nbCalls )
{
   static const int periods[] = { 2, 3, 14, 25, 100 };
   static double out[UR_CAP];
   int nbBars = (int)history->nbBars;
   unsigned int p;
   ErrorNumber e;

   for( p = 0; p < sizeof(periods)/sizeof(periods[0]); p++ )
   {
      int period = periods[p];
      int lookback = 2 * period - 2;

      if( TA_ULCER_ROLL_Lookback( period ) != lookback )
      {
         printf( "ULCER_ROLL lookback Fail [N=%d]: got %d expected %d\n",
                 period, TA_ULCER_ROLL_Lookback( period ), lookback );
         return TA_TESTUTIL_TFRR_BAD_BEGIDX;
      }
      e = ur_call( "full", history->close, 0, nbBars - 1, period,
                   lookback, nbBars - lookback, out );
      if( e != TA_TEST_PASS ) return e;
      e = ur_call( "one short", history->close, 0, lookback - 1, period, 0, 0, out );
      if( e != TA_TEST_PASS ) return e;
      e = ur_call( "one bar", history->close, 0, lookback, period, lookback, 1, out );
      if( e != TA_TEST_PASS ) return e;
      *nbCalls += 3;
   }
   return TA_TEST_PASS;
}

static int ur_is_pos_zero( double v )
{
   static const double posZero = 0.0;
   return memcmp( &v, &posZero, sizeof(double) ) == 0;
}

static ErrorNumber test_ur_zero( int *nbRise, int *nbFlat )
{
   static const int risePeriod[] = { 2, 3, 14 };
   static const int flatPeriod[] = { 2, 14 };
   static const double level[] = { 0.0, 5.0, 1e-300, 1e300, -3.0 };
   static double flat[40], out[UR_CAP];
   unsigned int p, l;
   int i;
   ErrorNumber e;

   for( p = 0; p < sizeof(risePeriod)/sizeof(risePeriod[0]); p++ )
   {
      int period = risePeriod[p];
      int lookback = 2 * period - 2;

      e = ur_call( "hand", urHand, 0, UR_HAND_NB - 1, period,
                   lookback, UR_HAND_NB - lookback, out );
      if( e != TA_TEST_PASS ) return e;
      for( i = UR_RISE_FIRST + lookback; i <= UR_RISE_LAST; i++ )
      {
         ( *nbRise )++;
         if( !ur_is_pos_zero( out[i - lookback] ) )
         {
            printf( "ULCER_ROLL rising Fail [N=%d] at bar %d: %.17g, expected exactly +0.0\n",
                    period, i, out[i - lookback] );
            return TA_TESTUTIL_TFRR_BAD_CALCULATION;
         }
      }
   }

   for( l = 0; l < sizeof(level)/sizeof(level[0]); l++ )
   {
      for( i = 0; i < 40; i++ )
         flat[i] = level[l];
      for( p = 0; p < sizeof(flatPeriod)/sizeof(flatPeriod[0]); p++ )
      {
         int period = flatPeriod[p];
         int lookback = 2 * period - 2;

         e = ur_call( "flat", flat, 0, 39, period, lookback, 40 - lookback, out );
         if( e != TA_TEST_PASS ) return e;
         for( i = 0; i < 40 - lookback; i++ )
         {
            ( *nbFlat )++;
            if( !ur_is_pos_zero( out[i] ) )
            {
               printf( "ULCER_ROLL flat Fail [level %g N=%d] at bar %d: %.17g, expected "
                       "exactly +0.0\n", level[l], period, lookback + i, out[i] );
               return TA_TESTUTIL_TFRR_BAD_CALCULATION;
            }
         }
      }
   }

   if( *nbRise == 0 || *nbFlat == 0 )
   {
      printf( "ULCER_ROLL zero Fail: rising checked %d, flat checked %d\n", *nbRise, *nbFlat );
      return TA_TESTUTIL_TFRR_BAD_CALCULATION;
   }
   return TA_TEST_PASS;
}

/* Load-bearing: a running sum, or a ring summed by slot number, moves the
 * last bit of a value with startIdx. */
static ErrorNumber test_ur_invariance( const UrSeries *s, int period, int *nbCompared )
{
   static double full[UR_CAP], part[UR_CAP];
   int lookback = 2 * period - 2;
   int last = s->nb - 1;
   int startIdx, beg;
   ErrorNumber e;

   e = ur_call( s->tag, s->in, 0, last, period, lookback, s->nb - lookback, full );
   if( e != TA_TEST_PASS ) return e;

   for( startIdx = 0; startIdx <= last; startIdx++ )
   {
      beg = startIdx > lookback ? startIdx : lookback;
      e = ur_call( s->tag, s->in, startIdx, last, period, beg, last - beg + 1, part );
      if( e != TA_TEST_PASS ) return e;
      if( memcmp( part, &full[beg - lookback], (size_t)( last - beg + 1 ) * sizeof(double) ) != 0 )
      {
         printf( "ULCER_ROLL invariance Fail [%s N=%d startIdx %d]: a value differs "
                 "from the startIdx=0 call\n", s->tag, period, startIdx );
         return TA_TESTUTIL_TFRR_BAD_CALCULATION;
      }
      *nbCompared += last - beg + 1;
   }
   return TA_TEST_PASS;
}

/* A direct transcription of the definition, for structural coverage of the
 * cached high and the ring. NOT an oracle: it shares the formula with the
 * function it checks. */
static void ur_definition( const double *in, int nb, int period, double *out )
{
   int t, k, j;

   for( t = 2 * period - 2; t < nb; t++ )
   {
      double sum = 0.0;
      for( k = t - period + 1; k <= t; k++ )
      {
         double peak = in[k], r = 0.0;
         for( j = k - period + 1; j <= k; j++ )
            if( in[j] > peak )
               peak = in[j];
         if( peak != 0.0 )
            r = ( 100.0 * ( in[k] - peak ) ) / peak;
         sum += r * r;
      }
      out[t - ( 2 * period - 2 )] = sqrt( sum / (double)period );
   }
}

static ErrorNumber test_ur_definition( const UrSeries *s, int period, int *nbCompared )
{
   static double got[UR_CAP], want[UR_CAP];
   int lookback = 2 * period - 2;
   int i;
   ErrorNumber e;

   if( 2 * period - 1 > s->nb )
      return TA_TEST_PASS;

   e = ur_call( s->tag, s->in, 0, s->nb - 1, period, lookback, s->nb - lookback, got );
   if( e != TA_TEST_PASS ) return e;
   ur_definition( s->in, s->nb, period, want );
   for( i = 0; i < s->nb - lookback; i++ )
   {
      ( *nbCompared )++;
      if( memcmp( &got[i], &want[i], sizeof(double) ) != 0 )
      {
         printf( "ULCER_ROLL definition Fail [%s N=%d] at bar %d: got %.17g definition %.17g\n",
                 s->tag, period, lookback + i, got[i], want[i] );
         return TA_TESTUTIL_TFRR_BAD_CALCULATION;
      }
   }
   return TA_TEST_PASS;
}

static ErrorNumber test_ur_finite( const UrSeries *s, int period, int *nbCompared )
{
   static double out[UR_CAP];
   int lookback = 2 * period - 2;
   int i;
   ErrorNumber e;

   e = ur_call( s->tag, s->in, 0, s->nb - 1, period, lookback, s->nb - lookback, out );
   if( e != TA_TEST_PASS ) return e;
   for( i = 0; i < s->nb - lookback; i++ )
   {
      ( *nbCompared )++;
      if( !isfinite( out[i] ) )
      {
         printf( "ULCER_ROLL finite Fail [%s N=%d] at bar %d: %.17g\n",
                 s->tag, period, lookback + i, out[i] );
         return TA_TESTUTIL_TFRR_BAD_CALCULATION;
      }
   }
   return TA_TEST_PASS;
}

static ErrorNumber test_ur_route( const UrSeries *s, int period, int *nbRouted )
{
   static double out[UR_CAP];
   int lookback = 2 * period - 2;
   int cmpBefore;
   double optIn[1];
   ErrorNumber e;

   e = ur_call( s->tag, s->in, 0, s->nb - 1, period, lookback, s->nb - lookback, out );
   if( e != TA_TEST_PASS ) return e;

   optIn[0] = (double)period;
   cmpBefore = server_verify_comparisons();
   e = server_verify( "ULCER_ROLL", 0, s->nb - 1, s->nb,
                      TA_SUCCESS, lookback, s->nb - lookback,
                      (const TA_Real*[]){ s->in, NULL }, optIn, 1,
                      (const TA_Real*[]){ out, NULL }, NULL );
   if( e != TA_TEST_PASS ) return e;
   if( server_verify_comparisons() == cmpBefore )
   {
      printf( "ULCER_ROLL route [%s N=%d]: compared no server despite live pipes\n",
              s->tag, period );
      return TA_SV_ROUTED_VACUOUS;
   }
   ( *nbRouted )++;
   return TA_TEST_PASS;
}
