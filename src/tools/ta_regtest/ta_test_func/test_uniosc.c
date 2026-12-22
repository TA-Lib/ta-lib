/* TA-LIB Copyright (c) 1999-2027, Mario Fortier
 * SPDX-License-Identifier: BSD-3-Clause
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
 *  122226 MF,CC  First version.
 */

/* Description:
 *
 *   Test TA_UNIOSC, Ehlers' Universal Oscillator (Stocks & Commodities, January
 *   2015): the SuperSmoother of a two-bar difference over its decaying peak.
 *
 *   The golden rows are a 60-digit evaluation of the formula with the constants
 *   Ehlers prints. The function was also compared (ta-lib-oracles,
 *   compare_113_uniosc.py) with the NinjaTrader entry of that month's Traders'
 *   Tips, once its other start has faded, and with the SuperSmoother of the
 *   January 2014 eSignal entry under the same peak.
 */

#include <stdio.h>
#include <string.h>
#include <math.h>

#include "ta_test_priv.h"
#include "ta_test_func.h"
#include "ta_utility.h"
#include "server_verify.h"

#define UNI_N    12000
#define NB_OF(a) ((int)(sizeof(a)/sizeof((a)[0])))

static TA_Real uniIn[UNI_N], uniOut[UNI_N], uniMom[UNI_N], uniOut2[UNI_N];

static int uniLookback( int period )
{
   return ( period - 1 > 3 ? period - 1 : 3 ) + 2;
}

static ErrorNumber uniRun( const TA_Real *in, int n, int period, TA_Real *out )
{
   TA_Integer begIdx, nbElement;
   int i, lookback = uniLookback( period );
   TA_RetCode rc = TA_UNIOSC( 0, n-1, in, period, &begIdx, &nbElement, out );

   if( rc != TA_SUCCESS || begIdx != lookback || nbElement != n-lookback )
   {
      printf( "UNIOSC Fail [%d]: rc=%d (%d,%d)\n", period, (int)rc, (int)begIdx, (int)nbElement );
      return TA_TESTUTIL_TFRR_BAD_BEGIDX;
   }
   for( i = 0; i < nbElement; i++ )
   {
      if( !(fabs( out[i] ) <= 1.0) )
      {
         printf( "UNIOSC range Fail [%d] at bar %d: %.17g\n", period, i+lookback, out[i] );
         return TA_TESTUTIL_TFRR_BAD_CALCULATION;
      }
   }
   return TA_TEST_PASS;
}

/* Replay the call uniRun() just made on every live language server, over
 * its first bars: a transcendental call returns at most 4096 values. */
static ErrorNumber uniRoute( const TA_Real *in, int n, int period, const TA_Real *out )
{
   double optIn[1];

   if( !server_verify_active() )
      return TA_TEST_PASS;
   if( n > uniLookback( period ) + 4000 )
      n = uniLookback( period ) + 4000;
   optIn[0] = period;
   return server_verify( "UNIOSC", 0, n-1, n, TA_SUCCESS, uniLookback( period ), n-uniLookback( period ),
                         (const TA_Real*[]){ in, NULL }, optIn, 1,
                         (const TA_Real*[]){ out, NULL }, NULL );
}

static ErrorNumber uniExpect( const char *leg, int period, int bar, double got, double want, double tol )
{
   if( fabs( got - want ) <= tol )
      return TA_TEST_PASS;
   printf( "UNIOSC %s Fail [%d] at bar %d: %.17g, expected %.17g\n", leg, period, bar, got, want );
   return TA_TESTUTIL_TFRR_BAD_CALCULATION;
}

/* Keep the rows up to bar 100: a recursion that starts elsewhere has faded in
 * by then, and only they tell it apart. */
static ErrorNumber test_uniosc_golden( const TA_Real *close )
{
   static const struct { int period, nb; int bar[8]; double want[8]; } golden[] =
   {
      { 10, 8, { 11, 20, 21, 50, 100, 150, 200, 251 },
        { 0.961911124582461, -0.217094653370779, -0.396741563015367, -0.0820792884385034,
          -0.0465184030477504, 0.113316992756344, -0.228645396842344, -0.0582985323422848 } },
      { 20, 7, { 21, 41, 50, 100, 150, 200, 251 },
        { -1.0, -0.419621848853516, 0.484991893736202, -0.212702916517832,
          -0.309496304283309, -0.813332408993575, -0.0638301945362937 } },
      { 40, 6, { 41, 50, 100, 150, 200, 251 },
        { -0.263580439627365, 0.612372169756981, 0.453634725371898, -0.776339295671596,
          -1.0, -0.0329228204623089 } }
   };
   ErrorNumber e;
   int g, k;

   for( g = 0; g < NB_OF(golden); g++ )
   {
      int period = golden[g].period;
      e = uniRun( close, 252, period, uniOut );
      for( k = 0; e == TA_TEST_PASS && k < golden[g].nb; k++ )
      {
         double want = golden[g].want[k];
         e = uniExpect( "golden", period, golden[g].bar[k], uniOut[golden[g].bar[k]-uniLookback(period)], want,
                        fabs( want ) == 1.0 ? 0.0 : 1e-12 );
      }
      if( e != TA_TEST_PASS )
         return e;
   }
   return TA_TEST_PASS;
}

static void uniWalk( int n )
{
   unsigned int s = 20261222u;
   int i, cents = 20000;

   for( i = 0; i < n; i++ )
   {
      uniIn[i] = (double)cents / 100.0;
      s = ( s * 1103515245u + 12345u ) & 0x7fffffffu;
      cents += (int)( (s >> 16) % 201u ) - 100;
      if( cents < 1000 )
         cents = 1000;
   }
}

static ErrorNumber test_uniosc_shape( const TA_Real *close )
{
   static const double level[] = { 0.00777, 100.0, 30000.7 };
   static const int period[] = { 2, 20, 2000 };
   static const int shift[] = { -40, 40 };
   TA_Integer b, nb;
   ErrorNumber e;
   int g, k, i, n;

   /* A price that never moves has no swing to divide by. */
   for( g = 0; g < NB_OF(period); g++ )
   for( k = 0; k < NB_OF(level); k++ )
   {
      n = 3000;
      for( i = 0; i < n; i++ )
         uniIn[i] = level[k];
      e = uniRun( uniIn, n, period[g], uniOut );
      for( i = 0; e == TA_TEST_PASS && i < n-uniLookback(period[g]); i++ )
         e = uniExpect( "constant", period[g], i, uniOut[i], 0.0, 0.0 );
      if( e == TA_TEST_PASS && k == 0 )
         e = uniRoute( uniIn, n, period[g], uniOut );
      if( e != TA_TEST_PASS )
         return e;
   }

   /* No level in price units anywhere. 2^-40 is what it takes to show a peak
    * seeded at Ehlers' 0.0000001. */
   if( ( e = uniRun( close, 252, 20, uniOut ) ) != TA_TEST_PASS )
      return e;
   for( k = 0; k < NB_OF(shift); k++ )
   {
      for( i = 0; i < 252; i++ )
         uniIn[i] = ldexp( close[i], shift[k] );
      if( ( e = uniRun( uniIn, 252, 20, uniOut2 ) ) != TA_TEST_PASS )
         return e;
      if( memcmp( uniOut, uniOut2, (size_t)(252-uniLookback(20)) * sizeof(double) ) != 0 )
      {
         printf( "UNIOSC scale Fail: 2^%d moves the output\n", shift[k] );
         return TA_TESTUTIL_TFRR_BAD_CALCULATION;
      }
   }

   /* The market stops. At period 20 the filter fades faster than the peak. At
    * 600 the peak follows the filter down, the output keeps swinging to full
    * scale, and only the floor on the peak ends it. The tiny prices put that
    * floor within reach of the run. */
   for( g = 0; g < 2; g++ )
   {
      int p = g ? 600 : 20;
      uniWalk( UNI_N );
      for( i = 0; i < UNI_N; i++ )
         uniIn[i] = i < 1000 ? ldexp( uniIn[i], -1000 ) : uniIn[999];
      e = uniRun( uniIn, UNI_N, p, uniOut );
      if( e == TA_TEST_PASS && g == 1 && !( fabs( uniOut[1100] ) > 0.0 ) )
      {
         printf( "UNIOSC flat tail Fail [600]: 0 before the peak has faded\n" );
         return TA_TESTUTIL_TFRR_BAD_CALCULATION;
      }
      for( i = UNI_N-5000; e == TA_TEST_PASS && i < UNI_N; i++ )
         e = uniExpect( "flat tail", p, i, uniOut[i-uniLookback(p)], 0.0, 0.0 );
      /* Whole: a default replay stops before the peak crosses the floor. */
      if( e == TA_TEST_PASS )
      {
         int honored;
         server_verify_set_ride_whole( 1 );
         server_verify_set_ride_peek( 1 );
         e = uniRoute( uniIn, UNI_N, p, uniOut );
         honored = server_verify_ride_honored_min();
         server_verify_set_ride_whole( 0 );
         server_verify_set_ride_peek( 0 );
         if( e == TA_TEST_PASS && server_verify_active() && honored < 1 )
         {
            printf( "UNIOSC flat tail [%d]: a server did not Peek before each Update\n", p );
            e = TA_RIDE_PEEK_VACUOUS;
         }
      }
      if( e != TA_TEST_PASS )
         return e;
   }

   /* The largest period, which the generic sweep never sends. */
   uniWalk( UNI_N );
   e = uniRun( uniIn, UNI_N, 2000, uniOut );
   if( e == TA_TEST_PASS )
      e = uniExpect( "golden", 2000, 2001, uniOut[2001-uniLookback(2000)], 0.431856954368286, 1e-9 );
   if( e == TA_TEST_PASS )
      e = uniExpect( "golden", 2000, 5000, uniOut[5000-uniLookback(2000)], 0.929456461154641, 1e-9 );
   if( e == TA_TEST_PASS )
      e = uniRoute( uniIn, UNI_N, 2000, uniOut );
   if( e != TA_TEST_PASS )
      return e;

   /* The same chain from shipped functions, once SSF's other seed has faded. */
   for( k = 10; k <= 20; k += 10 )
   {
      double peak = 0.0;
      n = UNI_N;
      if( TA_MOM( 0, n-1, uniIn, 2, &b, &nb, uniMom ) != TA_SUCCESS
          || TA_SSF( 0, nb-1, uniMom, k, &b, &nb, uniOut2 ) != TA_SUCCESS
          || b + 2 != uniLookback( k ) )
      {
         printf( "UNIOSC composition Fail [%d]: begIdx %d\n", k, (int)b );
         return TA_TESTUTIL_TFRR_BAD_CALCULATION;
      }
      e = uniRun( uniIn, n, k, uniOut );
      for( i = 0; e == TA_TEST_PASS && i < nb; i++ )
      {
         peak = 0.991 * peak;
         if( fabs( uniOut2[i] ) > peak )
            peak = fabs( uniOut2[i] );
         if( i > 1000 )
            e = uniExpect( "composition", k, i+uniLookback(k), uniOut[i], uniOut2[i] / peak, 1e-12 );
      }
      if( e != TA_TEST_PASS )
         return e;
   }
   return TA_TEST_PASS;
}

/* The lookback and where the start sits. */
static ErrorNumber test_uniosc_lookback( const TA_Real *close )
{
   static const struct { int period, lookback; } p[] = { { 2, 5 }, { 4, 5 }, { 5, 6 }, { 20, 21 }, { 40, 41 } };
   static const unsigned int unst[] = { 0, 40 };
   static const int bad[] = { 1, 2001 };
   TA_Integer b1, n1, b2, n2;
   TA_RetCode rc1, rc2;
   int g, u;

   for( u = 0; u < NB_OF(unst); u++ )
   for( g = 0; g < NB_OF(p); g++ )
   {
      int want = p[g].lookback + (int)unst[u], start = 100, cut = start - want;

      TA_SetUnstablePeriod( TA_FUNC_UNST_UNIOSC, unst[u] );
      /* Nothing before startIdx - lookback is read. */
      rc1 = TA_UNIOSC( start, 251, close, p[g].period, &b1, &n1, uniOut );
      rc2 = TA_UNIOSC( want, 251-cut, close + cut, p[g].period, &b2, &n2, uniOut2 );
      if( TA_UNIOSC_Lookback( p[g].period ) != want || rc1 != TA_SUCCESS || rc2 != TA_SUCCESS
          || b1 != start || b2 != want || n1 != 152 || n2 != n1
          || memcmp( uniOut, uniOut2, (size_t)n1 * sizeof(double) ) != 0 )
      {
         printf( "UNIOSC lookback Fail [%d unst %u]: %d, expected %d, rc=%d/%d (%d,%d) (%d,%d)\n", p[g].period,
                 unst[u], TA_UNIOSC_Lookback( p[g].period ), want, (int)rc1, (int)rc2,
                 (int)b1, (int)n1, (int)b2, (int)n2 );
         return TA_TESTUTIL_TFRR_BAD_CALCULATION;
      }
   }
   TA_SetUnstablePeriod( TA_FUNC_UNST_UNIOSC, 0 );

   for( g = 0; g < NB_OF(bad); g++ )
   {
      if( TA_UNIOSC( 0, 251, close, bad[g], &b1, &n1, uniOut ) != TA_BAD_PARAM || TA_UNIOSC_Lookback( bad[g] ) != -1 )
      {
         printf( "UNIOSC range Fail: period %d accepted\n", bad[g] );
         return TA_TESTUTIL_TFRR_BAD_PARAM;
      }
   }
   return TA_TEST_PASS;
}

static TA_RetCode uniRangeTestFunction( TA_Integer startIdx, TA_Integer endIdx,
                                        TA_Real *outputBuffer, TA_Integer *outputBufferInt,
                                        TA_Integer *outBegIdx, TA_Integer *outNbElement,
                                        TA_Integer *lookback, void *opaqueData,
                                        unsigned int outputNb, unsigned int *isOutputInteger )
{
   (void)outputNb;
   (void)outputBufferInt;
   *isOutputInteger = 0;
   *lookback = TA_UNIOSC_Lookback( 10 );
   return TA_UNIOSC( startIdx, endIdx, (const TA_Real *)opaqueData, 10, outBegIdx, outNbElement, outputBuffer );
}

ErrorNumber test_func_uniosc( TA_History *history )
{
   ErrorNumber e;

   TA_SetUnstablePeriod( TA_FUNC_UNST_ALL, 0 );

   e = test_uniosc_golden( history->close );
   if( e == TA_TEST_PASS )
      e = test_uniosc_shape( history->close );
   if( e == TA_TEST_PASS )
      e = test_uniosc_lookback( history->close );
   if( e == TA_TEST_PASS )
      e = doRangeTestEx( uniRangeTestFunction, TA_STABLE_CONVERGING, TA_FUNC_UNST_UNIOSC,
                         (void *)history->close, 1, 0 );

   TA_SetUnstablePeriod( TA_FUNC_UNST_ALL, 0 );
   return e;
}
