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
 *  JS       jseiden12
 *  CC       Claude Code (AI assistant)
 *  MF       Mario Fortier
 *
 * Change history:
 *
 *  MMDDYY BY     Description
 *  -------------------------------------------------------------------
 *  120826 JS,CC  First version (#685).
 *  120826 MF,CC  Scale leg: x * 2^k keeps every output's bits.
 */

/* Description:
 *
 *   Test TA_ZSCORE, the rolling population standard score.
 *
 *   Legs:
 *     A. EXTERNAL ORACLE: trading-signals goldens on the 252-bar reference
 *        close at N = 2, 20 and 50, and the one flat window at N = 2.
 *     B. Low-spread hand case with a closed-form answer: the body is accurate
 *        and SMA + STDDEV + divide is not. The second half is what makes the
 *        first a guard on the deviation-scale numerator.
 *     C. Composition cross-check against (x - SMA) / STDDEV(1.0) over a
 *        startIdx sweep, flat windows excluded.
 *     D. A constant series reads exactly +0.0 on every bar.
 *     E. Contract: period 1 rejected, lookback, outBegIdx.
 *     F. In place, bitwise, over ranges that cross the every-32N rebuild.
 *     G. The startIdx/endIdx range sweep.
 *     H. Cross-language: the hand case and the constant series, routed
 *        through server_verify().
 *     I. x * 2^k keeps every output's bits, so an absolute threshold down
 *        to about 1e-244 cannot stand in for the exact zero-variance test.
 *
 *   Legs A, C, D, F and I assert the exact number of values they compared.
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
#define ZS_CAP 1024   /* > history->nbBars */

typedef struct { int period; int bar; double want; } ZsGolden;

/* trading-signals 8.4.1 (Node 22.22.2), `new ZScore(N)` fed the 252 reference
 * closes bar by bar with update(); `want` is the value returned at the ABSOLUTE
 * bar index, printed by JSON.stringify, which round-trips. Per period: the
 * first three output bars, bars 100, 200 and 251, both extremes, the bar nearest
 * zero, and the bar where this body sits furthest from the oracle.
 *
 * Tolerance is absolute, sized at about 3x the largest difference over every
 * bar of the corpus. The residual is this body's, TA_VAR's running-sum
 * variance: trading-signals recomputes each window and sits about 1e-14 from
 * exact at N = 20 (measured on the spec issue). N = 2 gets its own bound: the
 * exact value is +-1 and the body is up to 3.7e-11 from it.
 */
#define ZS_ORACLE_TOL_N2   1e-10   /* measured 3.70e-11, bar 204 */
#define ZS_ORACLE_TOL      5e-13   /* measured 1.71e-13 at N = 20, bar 169;
                                      6.2e-14 at N = 50, bar 192 */

static const ZsGolden zsOracle[] =
{
   /* N = 2: outBegIdx 1, outNBElement 251 */
   {   2,   1, 1.0 },
   {   2,   2, -1.0 },
   {   2,   3, 1.0 },
   {   2, 100, -1.0 },
   {   2, 200, 1.0 },
   {   2, 204, -1.0 },
   {   2, 230, 0.9999999999999605 },
   {   2, 238, 1.0000000000000202 },
   {   2, 251, -1.0 },
   /* N = 20: outBegIdx 19, outNBElement 233 */
   {  20,  19, -1.1639406524224563 },
   {  20,  20, -1.5801113846865114 },
   {  20,  21, -1.62239669762743 },
   {  20,  35, 0.0004908763526896377 },
   {  20, 100, 0.5790586913325063 },
   {  20, 169, 2.0099415932417077 },
   {  20, 200, -1.387686555691061 },
   {  20, 202, -2.7541761128169777 },
   {  20, 223, 3.17826921361414 },
   {  20, 251, -0.8955236194981822 },
   /* N = 50: outBegIdx 49, outNBElement 203 */
   {  50,  49, 0.2972232154220184 },
   {  50,  50, -0.0628695487163229 },
   {  50,  51, -0.08881726957452582 },
   {  50,  77, 3.8492620160274127 },
   {  50, 100, 1.3240509074494493 },
   {  50, 140, -0.004607192626908467 },
   {  50, 192, -1.8804565610709272 },
   {  50, 200, -2.0909964792025235 },
   {  50, 202, -3.4689609945553723 },
   {  50, 251, 0.6596720787572589 },
};

/* Five bars 2^35 + k/256, k = 0, 1, 2, 3, 5: every value is exact in a double.
 * Deviations from the mean are (k - 2.2)/256 and the variance 2.96/256^2, so
 * the one output at N = 5 is exactly 2.8 / sqrt(2.96).
 */
#define ZS_HAND_NB 5
static const double zsHand[ZS_HAND_NB] =
{
   34359738368.0,
   34359738368.0 + 1.0/256.0,
   34359738368.0 + 2.0/256.0,
   34359738368.0 + 3.0/256.0,
   34359738368.0 + 5.0/256.0,
};
#define ZS_HAND_WANT 1.6274669424134698

/* The composition rounds the mean at the 2^35 level, about 3e-6, against a
 * deviation of 0.011: it misses by 2.8e-4 relative. Asserting it misses by at
 * least this keeps the hand case discriminating. */
#define ZS_HAND_COMPOSED_MISS 1e-5

/* Composition cross-check tolerance, absolute: about 3x the largest difference
 * measured over this file's whole sweep, 1.32e-12 at N = 3 (3.95e-14, 3.98e-13,
 * 7.9e-14, 3.8e-14, 3.3e-14, 3.1e-14 at N = 2, 5, 14, 20, 30, 50), every startIdx
 * with endIdx at the last bar. */
#define ZS_COMPOSE_TOL 4e-12

#define ZS_FLAT_NB 200

static int g_zsOracleCmp;
static int g_zsComposeCmp;
static int g_zsComposeFlat;
static int g_zsFlatCmp;
static int g_zsAliasCmp;
static int g_zsScaleCmp;

/**** Local functions declarations. ****/
static ErrorNumber test_zs_oracle( const TA_History *history );
static ErrorNumber test_zs_hand( void );
static ErrorNumber test_zs_compose( const TA_History *history );
static ErrorNumber test_zs_flat( void );
static ErrorNumber test_zs_contract( const TA_History *history );
static ErrorNumber test_zs_alias( const TA_History *history );
static ErrorNumber test_zs_range( const TA_History *history );
static ErrorNumber test_zs_route( void );
static ErrorNumber test_zs_scale( const TA_History *history );

/**** Global functions definitions. ****/
ErrorNumber test_func_zscore( TA_History *history )
{
   ErrorNumber err;

   TA_SetUnstablePeriod( TA_FUNC_UNST_ALL, 0 );

   g_zsOracleCmp = g_zsComposeCmp = g_zsComposeFlat = 0;
   g_zsFlatCmp = g_zsAliasCmp = g_zsScaleCmp = 0;

#define ZS_RUN(call) do { err = (call); if( err != TA_TEST_PASS ) return err; } while(0)
   ZS_RUN( test_zs_oracle( history ) );
   ZS_RUN( test_zs_hand() );
   ZS_RUN( test_zs_compose( history ) );
   ZS_RUN( test_zs_flat() );
   ZS_RUN( test_zs_contract( history ) );
   ZS_RUN( test_zs_alias( history ) );
   ZS_RUN( test_zs_range( history ) );
   ZS_RUN( test_zs_route() );
   ZS_RUN( test_zs_scale( history ) );
#undef ZS_RUN

   /* Literal counts: every leg above is decided from the inputs alone. */
   if( history->nbBars == 252 )
   {
      static const struct { const char *leg; int want; const int *got; } cov[] = {
         { "oracle",                30, &g_zsOracleCmp    },
         { "composition",       221089, &g_zsComposeCmp   },
         { "composition flat",     102, &g_zsComposeFlat  },
         { "flat",               14740, &g_zsFlatCmp      },
         { "alias",               2509, &g_zsAliasCmp     },
         { "scale",               1870, &g_zsScaleCmp     },
      };
      unsigned int c;

      for( c = 0; c < sizeof(cov)/sizeof(cov[0]); c++ )
      {
         if( *cov[c].got != cov[c].want )
         {
            printf( "ZSCORE Fail: the %s leg compared %d times, not the %d this "
                    "file was written with\n", cov[c].leg, *cov[c].got,
                    cov[c].want );
            return TA_TESTUTIL_TFRR_BAD_CALCULATION;
         }
      }
   }

   return TA_TEST_PASS;
}

/**** Local functions definitions. ****/

/* (A) */
static ErrorNumber test_zs_oracle( const TA_History *history )
{
   static TA_Real out[ZS_CAP];
   TA_Integer begIdx = 0, nbElement = 0;
   TA_RetCode retCode;
   int nbBars = (int)history->nbBars;
   int k, lastPeriod = -1;
   double got, tol;

   if( nbBars > ZS_CAP )
      nbBars = ZS_CAP;

   for( k = 0; k < (int)(sizeof(zsOracle)/sizeof(zsOracle[0])); k++ )
   {
      const ZsGolden *g = &zsOracle[k];

      if( g->period != lastPeriod )
      {
         retCode = TA_ZSCORE( 0, nbBars-1, history->close, g->period,
                              &begIdx, &nbElement, out );
         if( retCode != TA_SUCCESS || begIdx != g->period-1
             || nbElement != nbBars-(g->period-1) )
         {
            printf( "ZSCORE oracle Fail [N=%d]: rc=%d (%d,%d)\n",
                    g->period, (int)retCode, begIdx, nbElement );
            return TA_TESTUTIL_TFRR_BAD_BEGIDX;
         }
         lastPeriod = g->period;
      }

      got = out[g->bar - begIdx];
      tol = ( g->period == 2 ) ? ZS_ORACLE_TOL_N2 : ZS_ORACLE_TOL;
      if( !( fabs( got - g->want ) <= tol ) )
      {
         printf( "ZSCORE oracle Fail [N=%d] bar %d: got %.17g, trading-signals "
                 "%.17g, diff %.3g > %.3g\n", g->period, g->bar, got, g->want,
                 fabs( got - g->want ), tol );
         return TA_TESTUTIL_TFRR_BAD_CALCULATION;
      }
      g_zsOracleCmp++;
   }

   /* Bar 101 repeats bar 100's close, the one flat window of the corpus at
    * N = 2. trading-signals returns no value there; 0.0 is the ruling on the
    * spec issue, pinned here as +0.0. */
   retCode = TA_ZSCORE( 0, nbBars-1, history->close, 2, &begIdx, &nbElement, out );
   if( retCode != TA_SUCCESS || history->close[100] != history->close[101]
       || !( out[101-begIdx] == 0.0 ) || signbit( out[101-begIdx] ) )
   {
      printf( "ZSCORE oracle Fail [N=2] flat bar 101: rc=%d got %.17g\n",
              (int)retCode, out[101-begIdx] );
      return TA_TESTUTIL_TFRR_BAD_CALCULATION;
   }
   g_zsOracleCmp++;

   return TA_TEST_PASS;
}

static ErrorNumber zs_composed( const double *in, int startIdx, int endIdx, int period,
                                TA_Integer *begIdx, TA_Integer *nbElement,
                                double *sma, double *sd, double *out )
{
   TA_Integer b1, n1, b2, n2;
   TA_RetCode rc1, rc2;
   int i;

   rc1 = TA_SMA( startIdx, endIdx, in, period, &b1, &n1, sma );
   rc2 = TA_STDDEV( startIdx, endIdx, in, period, 1.0, &b2, &n2, sd );
   if( rc1 != TA_SUCCESS || rc2 != TA_SUCCESS || b1 != b2 || n1 != n2 )
   {
      printf( "ZSCORE composition Fail [N=%d]: SMA rc=%d (%d,%d), STDDEV rc=%d "
              "(%d,%d)\n", period, (int)rc1, b1, n1, (int)rc2, b2, n2 );
      return TA_TESTUTIL_TFRR_BAD_RETCODE;
   }
   /* Callers skip the bars where the deviation is zero. */
   for( i = 0; i < n1; i++ )
      out[i] = ( sd[i] == 0.0 ) ? 0.0 : ( in[b1+i] - sma[i] ) / sd[i];
   *begIdx = b1;
   *nbElement = n1;
   return TA_TEST_PASS;
}

/* 1 when the n values ending at bar `end` are all equal: decided from the
 * input alone, with exact comparisons. */
static int zs_window_flat( const double *in, int end, int n )
{
   int j;

   for( j = end-n+1; j < end; j++ )
   {
      if( in[j] != in[end] )
         return 0;
   }
   return 1;
}

/* (B) */
static ErrorNumber test_zs_hand( void )
{
   double out[ZS_HAND_NB], sma[ZS_HAND_NB], sd[ZS_HAND_NB], composed[ZS_HAND_NB];
   TA_Integer begIdx, nbElement;
   TA_RetCode retCode;
   ErrorNumber e;
   double rel;

   retCode = TA_ZSCORE( 0, ZS_HAND_NB-1, zsHand, 5, &begIdx, &nbElement, out );
   if( retCode != TA_SUCCESS || begIdx != 4 || nbElement != 1 )
   {
      printf( "ZSCORE hand Fail: rc=%d (%d,%d)\n", (int)retCode, begIdx, nbElement );
      return TA_TESTUTIL_TFRR_BAD_BEGIDX;
   }
   /* 1e-12 relative, the spec issue's bound. */
   rel = fabs( out[0] - ZS_HAND_WANT ) / ZS_HAND_WANT;
   if( !( rel <= 1e-12 ) )
   {
      printf( "ZSCORE hand Fail: got %.17g, want 2.8/sqrt(2.96) = %.17g, "
              "relative %.3g\n", out[0], ZS_HAND_WANT, rel );
      return TA_TESTUTIL_TFRR_BAD_CALCULATION;
   }

   e = zs_composed( zsHand, 0, ZS_HAND_NB-1, 5, &begIdx, &nbElement, sma, sd, composed );
   if( e != TA_TEST_PASS ) return e;
   if( begIdx != 4 || nbElement != 1 || sd[0] == 0.0 || !isfinite( composed[0] ) )
   {
      printf( "ZSCORE hand Fail: (x - SMA) / STDDEV gave (%d,%d), deviation "
              "%.17g, value %.17g; expected one finite value at bar 4\n",
              begIdx, nbElement, sd[0], composed[0] );
      return TA_TESTUTIL_TFRR_BAD_CALCULATION;
   }
   rel = fabs( composed[0] - ZS_HAND_WANT ) / ZS_HAND_WANT;
   if( !( rel >= ZS_HAND_COMPOSED_MISS ) )
   {
      printf( "ZSCORE hand Fail: (x - SMA) / STDDEV gave %.17g, only %.3g "
              "relative from 2.8/sqrt(2.96); the case no longer separates the "
              "two numerators\n", composed[0], rel );
      return TA_TESTUTIL_TFRR_BAD_CALCULATION;
   }

   return TA_TEST_PASS;
}

/* (C) ZSCORE takes the deviation at the shift's scale, the composition at
 * price scale, so the two agree to rounding only: never bit for bit. Every
 * startIdx is swept because the value depends on it in the last digits. Flat
 * windows are found from the input, checked against STDDEV == 0, and skipped. */
static ErrorNumber test_zs_compose( const TA_History *history )
{
   static const int periods[] = { 2, 3, 5, 14, 20, 30, 50 };
   static double out[ZS_CAP], sma[ZS_CAP], sd[ZS_CAP], composed[ZS_CAP];
   TA_Integer begIdx, nbElement, begIdx2, nbElement2;
   TA_RetCode retCode;
   ErrorNumber e;
   int nbBars = (int)history->nbBars;
   unsigned int p;
   int startIdx, i;

   if( nbBars > ZS_CAP )
      nbBars = ZS_CAP;

   for( p = 0; p < sizeof(periods)/sizeof(periods[0]); p++ )
   {
      int n = periods[p];

      for( startIdx = 0; startIdx < nbBars; startIdx++ )
      {
         retCode = TA_ZSCORE( startIdx, nbBars-1, history->close, n,
                              &begIdx, &nbElement, out );
         e = zs_composed( history->close, startIdx, nbBars-1, n,
                          &begIdx2, &nbElement2, sma, sd, composed );
         if( e != TA_TEST_PASS ) return e;
         if( retCode != TA_SUCCESS || begIdx != begIdx2 || nbElement != nbElement2 )
         {
            printf( "ZSCORE composition Fail [N=%d start %d]: rc=%d (%d,%d), "
                    "composition (%d,%d)\n", n, startIdx, (int)retCode,
                    begIdx, nbElement, begIdx2, nbElement2 );
            return TA_TESTUTIL_TFRR_BAD_BEGIDX;
         }
         for( i = 0; i < nbElement; i++ )
         {
            int flat = zs_window_flat( history->close, begIdx+i, n );

            if( flat != ( sd[i] == 0.0 ) )
            {
               printf( "ZSCORE composition Fail [N=%d start %d] bar %d: window "
                       "%s flat but STDDEV is %.17g\n", n, startIdx, begIdx+i,
                       flat ? "is" : "is not", sd[i] );
               return TA_TESTUTIL_TFRR_BAD_CALCULATION;
            }
            if( flat )
            {
               g_zsComposeFlat++;
               continue;
            }
            if( !( fabs( out[i] - composed[i] ) <= ZS_COMPOSE_TOL ) )
            {
               printf( "ZSCORE composition Fail [N=%d start %d] bar %d: got "
                       "%.17g, composition %.17g, diff %.3g\n", n, startIdx,
                       begIdx+i, out[i], composed[i], fabs( out[i] - composed[i] ) );
               return TA_TESTUTIL_TFRR_BAD_CALCULATION;
            }
            g_zsComposeCmp++;
         }
      }
   }

   return TA_TEST_PASS;
}

/* (D) The composition gives +Inf, -Inf or NaN on these, by constant and
 * period. */
static const double zsConstants[] =
{
   0.0, 1e-3, 0.1, 0.3, 1.7, 7.0, 99.99, 123.456, 1234.5678, 3.15e10
};
static const int zsFlatPeriods[] = { 2, 3, 5, 10, 14, 20, 30, 50 };

static ErrorNumber test_zs_flat( void )
{
   static double in[ZS_FLAT_NB], out[ZS_FLAT_NB];
   TA_Integer begIdx, nbElement;
   TA_RetCode retCode;
   unsigned int c, p;
   int i;

   for( c = 0; c < sizeof(zsConstants)/sizeof(zsConstants[0]); c++ )
   {
      for( i = 0; i < ZS_FLAT_NB; i++ )
         in[i] = zsConstants[c];

      for( p = 0; p < sizeof(zsFlatPeriods)/sizeof(zsFlatPeriods[0]); p++ )
      {
         int n = zsFlatPeriods[p];

         retCode = TA_ZSCORE( 0, ZS_FLAT_NB-1, in, n, &begIdx, &nbElement, out );
         if( retCode != TA_SUCCESS || begIdx != n-1 || nbElement != ZS_FLAT_NB-(n-1) )
         {
            printf( "ZSCORE flat Fail [%.17g N=%d]: rc=%d (%d,%d)\n",
                    zsConstants[c], n, (int)retCode, begIdx, nbElement );
            return TA_TESTUTIL_TFRR_BAD_BEGIDX;
         }
         for( i = 0; i < nbElement; i++ )
         {
            if( !( out[i] == 0.0 ) || signbit( out[i] ) )
            {
               printf( "ZSCORE flat Fail [%.17g N=%d] bar %d: got %.17g, want "
                       "+0.0\n", zsConstants[c], n, begIdx+i, out[i] );
               return TA_TESTUTIL_TFRR_BAD_CALCULATION;
            }
            g_zsFlatCmp++;
         }
      }
   }

   return TA_TEST_PASS;
}

/* (E) */
static ErrorNumber test_zs_contract( const TA_History *history )
{
   static double out[ZS_CAP];
   static const int bad[] = { -1, 0, 1, 100001 };
   TA_Integer begIdx, nbElement;
   TA_RetCode retCode;
   int nbBars = (int)history->nbBars;
   unsigned int b;
   int n, startIdx, want;

   if( nbBars > ZS_CAP )
      nbBars = ZS_CAP;

   for( b = 0; b < sizeof(bad)/sizeof(bad[0]); b++ )
   {
      retCode = TA_ZSCORE( 0, nbBars-1, history->close, bad[b], &begIdx, &nbElement, out );
      if( retCode != TA_BAD_PARAM || TA_ZSCORE_Lookback( bad[b] ) != -1 )
      {
         printf( "ZSCORE contract Fail: period %d gave rc=%d, lookback %d, "
                 "expected TA_BAD_PARAM and -1\n", bad[b], (int)retCode,
                 TA_ZSCORE_Lookback( bad[b] ) );
         return TA_TESTUTIL_TFRR_BAD_RETCODE;
      }
   }

   if( TA_ZSCORE_Lookback( 100000 ) != 99999 || TA_ZSCORE_Lookback( 20 ) != 19 )
   {
      printf( "ZSCORE contract Fail: lookback(100000) = %d, lookback(20) = %d\n",
              TA_ZSCORE_Lookback( 100000 ), TA_ZSCORE_Lookback( 20 ) );
      return TA_TESTUTIL_TFRR_BAD_CALCULATION;
   }

   for( n = 2; n <= 50; n += 48 )
   {
      for( startIdx = 0; startIdx <= n + 1; startIdx++ )
      {
         want = ( startIdx > n-1 ) ? startIdx : n-1;
         retCode = TA_ZSCORE( startIdx, nbBars-1, history->close, n,
                              &begIdx, &nbElement, out );
         if( retCode != TA_SUCCESS || begIdx != want || nbElement != nbBars - want )
         {
            printf( "ZSCORE contract Fail [N=%d start %d]: rc=%d (%d,%d), "
                    "expected (%d,%d)\n", n, startIdx, (int)retCode, begIdx,
                    nbElement, want, nbBars - want );
            return TA_TESTUTIL_TFRR_BAD_BEGIDX;
         }
      }
   }

   return TA_TEST_PASS;
}

/* (F) The body rebuilds its sums every 32N bars: N = 2 and 3 cross it on the
 * corpus, and each startIdx moves where they fall. */
static ErrorNumber test_zs_alias( const TA_History *history )
{
   static double clean[ZS_CAP], alias[ZS_CAP];
   static const int periods[] = { 2, 3, 20 };
   static const int starts[] = { 0, 1, 37, 120 };
   TA_Integer begIdx, nbElement, begIdx2, nbElement2;
   TA_RetCode retCode;
   int nbBars = (int)history->nbBars;
   unsigned int p, s;
   int i;

   if( nbBars > ZS_CAP )
      nbBars = ZS_CAP;

   for( p = 0; p < sizeof(periods)/sizeof(periods[0]); p++ )
   {
      for( s = 0; s < sizeof(starts)/sizeof(starts[0]); s++ )
      {
         int n = periods[p];

         retCode = TA_ZSCORE( starts[s], nbBars-1, history->close, n,
                              &begIdx, &nbElement, clean );
         if( retCode != TA_SUCCESS )
         {
            printf( "ZSCORE alias Fail [N=%d]: rc=%d\n", n, (int)retCode );
            return TA_TESTUTIL_TFRR_BAD_RETCODE;
         }

         for( i = 0; i < nbBars; i++ )
            alias[i] = history->close[i];
         retCode = TA_ZSCORE( starts[s], nbBars-1, alias, n, &begIdx2, &nbElement2, alias );
         if( retCode != TA_SUCCESS || begIdx2 != begIdx || nbElement2 != nbElement )
         {
            printf( "ZSCORE alias Fail [N=%d start %d]: rc=%d shape (%d,%d) vs "
                    "(%d,%d)\n", n, starts[s], (int)retCode, begIdx2, nbElement2,
                    begIdx, nbElement );
            return TA_TESTUTIL_TFRR_BAD_CALCULATION;
         }
         for( i = 0; i < nbElement; i++ )
         {
            if( memcmp( &clean[i], &alias[i], sizeof(double) ) != 0 )
            {
               printf( "ZSCORE alias Fail [N=%d start %d] bar %d: separate "
                       "%.17g, in-place %.17g\n", n, starts[s], begIdx+i,
                       clean[i], alias[i] );
               return TA_TESTUTIL_TFRR_BAD_CALCULATION;
            }
            g_zsAliasCmp++;
         }
      }
   }

   return TA_TEST_PASS;
}

/* (G) TA_STABLE_EPSILON, as VAR: the shift and the rebuild phase are seeded
 * from each call's own startIdx. At the default period the drift is about
 * 2e-11; at N = 2 it reaches 3e-10, past this class, so only the default is
 * swept. */
typedef struct { int period; const TA_Real *in; } ZsRangeParam;

static TA_RetCode zsRangeTestFunction( TA_Integer startIdx, TA_Integer endIdx,
                                       TA_Real *outputBuffer, TA_Integer *outputBufferInt,
                                       TA_Integer *outBegIdx, TA_Integer *outNbElement,
                                       TA_Integer *lookback, void *opaqueData,
                                       unsigned int outputNb, unsigned int *isOutputInteger )
{
   ZsRangeParam *p = (ZsRangeParam *)opaqueData;

   (void)outputNb;
   (void)outputBufferInt;
   *isOutputInteger = 0;

   *lookback = TA_ZSCORE_Lookback( p->period );
   return TA_ZSCORE( startIdx, endIdx, p->in, p->period,
                     outBegIdx, outNbElement, outputBuffer );
}

static ErrorNumber test_zs_range( const TA_History *history )
{
   ZsRangeParam param;

   param.period = 20;
   param.in     = history->close;

   return doRangeTestEx( zsRangeTestFunction, TA_STABLE_EPSILON,
                         TA_TEST_UNST_NONE, (void *)&param, 1, 0 );
}

/* (H) Hand-built inputs the generic sweep never sends. Each call must make at
 * least one server value comparison; server_verify() decides what each
 * active server compares. */
static ErrorNumber zs_route_one( const double *in, int nb, int period )
{
   static double out[ZS_FLAT_NB];
   TA_Integer begIdx, nbElement;
   TA_RetCode retCode;
   ErrorNumber e;
   double optIn[1];
   int cmpBefore;

   retCode = TA_ZSCORE( 0, nb-1, in, period, &begIdx, &nbElement, out );
   if( retCode != TA_SUCCESS )
   {
      printf( "ZSCORE route Fail [N=%d]: rc=%d\n", period, (int)retCode );
      return TA_TESTUTIL_TFRR_BAD_RETCODE;
   }

   optIn[0] = (double)period;
   cmpBefore = server_verify_value_comparisons();
   e = server_verify( "ZSCORE", 0, nb-1, nb, retCode, begIdx, nbElement,
                      (const TA_Real*[]){ in, NULL }, optIn, 1,
                      (const TA_Real*[]){ out, NULL }, NULL );
   if( e != TA_TEST_PASS ) return e;
   if( server_verify_value_comparisons() == cmpBefore )
   {
      printf( "ZSCORE route [N=%d]: compared no server despite live pipes\n", period );
      return TA_SV_ROUTED_VACUOUS;
   }
   return TA_TEST_PASS;
}

static ErrorNumber test_zs_route( void )
{
   static double flat[ZS_FLAT_NB];
   ErrorNumber e;
   int i;

   if( !server_verify_active() )
      return TA_TEST_PASS;

   e = zs_route_one( zsHand, ZS_HAND_NB, 5 );
   if( e != TA_TEST_PASS ) return e;
   e = zs_route_one( zsHand, ZS_HAND_NB, 2 );
   if( e != TA_TEST_PASS ) return e;

   for( i = 0; i < ZS_FLAT_NB; i++ )
      flat[i] = 3.15e10;
   e = zs_route_one( flat, ZS_FLAT_NB, 2 );
   if( e != TA_TEST_PASS ) return e;
   return zs_route_one( flat, ZS_FLAT_NB, 20 );
}

/* (I) x * 2^k must keep every output's bits. At 2^-400 the smallest corpus
 * variance falls near 1e-244, so a guard written as an absolute band instead
 * of variance == 0.0 zeroes it. Keep k inside +-400: beyond it an
 * intermediate of the rebuild goes subnormal on this corpus. */
static ErrorNumber test_zs_scale( const TA_History *history )
{
   static const int periods[] = { 2, 5, 20, 50 };
   static const int pow2[] = { -400, 400 };
   static double base[ZS_CAP], scaled[ZS_CAP], in[ZS_CAP];
   TA_Integer begIdx, nbElement, begIdx2, nbElement2;
   TA_RetCode retCode;
   int nbBars = (int)history->nbBars;
   unsigned int p, k;
   int i;

   if( nbBars > ZS_CAP )
      nbBars = ZS_CAP;

   for( p = 0; p < sizeof(periods)/sizeof(periods[0]); p++ )
   {
      int n = periods[p];

      retCode = TA_ZSCORE( 0, nbBars-1, history->close, n, &begIdx, &nbElement, base );
      if( retCode != TA_SUCCESS )
      {
         printf( "ZSCORE scale Fail [N=%d]: rc=%d\n", n, (int)retCode );
         return TA_TESTUTIL_TFRR_BAD_RETCODE;
      }
      for( k = 0; k < sizeof(pow2)/sizeof(pow2[0]); k++ )
      {
         for( i = 0; i < nbBars; i++ )
            in[i] = ldexp( history->close[i], pow2[k] );
         retCode = TA_ZSCORE( 0, nbBars-1, in, n, &begIdx2, &nbElement2, scaled );
         if( retCode != TA_SUCCESS || begIdx2 != begIdx || nbElement2 != nbElement )
         {
            printf( "ZSCORE scale Fail [N=%d x 2^%d]: rc=%d (%d,%d) vs (%d,%d)\n",
                    n, pow2[k], (int)retCode, begIdx2, nbElement2, begIdx, nbElement );
            return TA_TESTUTIL_TFRR_BAD_BEGIDX;
         }
         for( i = 0; i < nbElement; i++ )
         {
            if( memcmp( &scaled[i], &base[i], sizeof(double) ) != 0 )
            {
               printf( "ZSCORE scale Fail [N=%d x 2^%d] bar %d: %.17g, unscaled "
                       "%.17g\n", n, pow2[k], begIdx+i, scaled[i], base[i] );
               return TA_TESTUTIL_TFRR_BAD_CALCULATION;
            }
            g_zsScaleCmp++;
         }
      }
   }

   return TA_TEST_PASS;
}
