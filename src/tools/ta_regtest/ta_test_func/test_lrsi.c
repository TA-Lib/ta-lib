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
 *   Test TA_LRSI, Ehlers' Laguerre RSI ("Time Warp - Without Space Travel",
 *   Figure 9), with the taps started at the first price.
 *
 *   The golden rows are a 60-digit evaluation of the formula. The function was
 *   also compared, bar by bar from its first output, with pandas-ta-classic
 *   0.9.0 (same seed, 0 to 100) and trading-signals 8.3.0 (taps started at 0,
 *   fed the first price until they settle): within 2e-13 on three series at
 *   gamma 0.2, 0.5, 0.8 and 0.95 (ta-lib-oracles, compare_111_lrsi.py). Both
 *   answer 0 on a flat market, where TA_LRSI answers 0.5.
 */

#include <stdio.h>
#include <string.h>
#include <math.h>

#include "ta_test_priv.h"
#include "ta_test_func.h"
#include "ta_utility.h"
#include "server_verify.h"

#define LRSI_TOL 1e-12
#define LRSI_N   6000
#define NB_OF(a) ((int)(sizeof(a)/sizeof((a)[0])))

static TA_Real lrsiIn[LRSI_N], lrsiOut[LRSI_N], lrsiOut2[LRSI_N];

static ErrorNumber lrsiRun( const TA_Real *in, int n, double gamma, TA_Real *out )
{
   TA_Integer begIdx, nbElement;
   TA_RetCode rc = TA_LRSI( 0, n-1, in, gamma, &begIdx, &nbElement, out );

   if( rc != TA_SUCCESS || begIdx != 3 || nbElement != n-3 )
   {
      printf( "LRSI Fail [gamma %g]: rc=%d (%d,%d)\n", gamma, (int)rc, (int)begIdx, (int)nbElement );
      return TA_TESTUTIL_TFRR_BAD_BEGIDX;
   }
   return TA_TEST_PASS;
}

/* Replay the call lrsiRun() just made on every live language server. */
static ErrorNumber lrsiRoute( const TA_Real *in, int n, double gamma, const TA_Real *out )
{
   double optIn[1];

   if( !server_verify_active() )
      return TA_TEST_PASS;
   optIn[0] = gamma;
   return server_verify( "LRSI", 0, n-1, n, TA_SUCCESS, 3, n-3,
                         (const TA_Real*[]){ in, NULL }, optIn, 1,
                         (const TA_Real*[]){ out, NULL }, NULL );
}

static ErrorNumber lrsiExpect( const char *leg, double gamma, int bar, double got, double want, double tol )
{
   if( fabs( got - want ) <= tol )
      return TA_TEST_PASS;
   printf( "LRSI %s Fail [gamma %g] at bar %d: %.17g, expected %.17g\n", leg, gamma, bar, got, want );
   return TA_TESTUTIL_TFRR_BAD_CALCULATION;
}

static ErrorNumber test_lrsi_golden( const TA_Real *close )
{
   static const int bar[] = { 3, 4, 5, 6, 8, 10, 15, 20, 30, 50, 75, 100, 125, 150, 200, 225, 251 };
   static const struct { double gamma; double want[NB_OF(bar)]; } golden[] =
   {
      { 0.5, { 0.850127763581824, 0.974264705882353, 1, 0.762162162162162, 0.420672795599652,
               0.517416383769966, 0.569244724684338, 0, 0.530058140154033, 0.798459580717265,
               0.464419840415299, 0.210643071188148, 0.93064279353985, 0.0556556295658746, 0,
               0.795417781516091, 0.247705450439087 } },
      { 0.8, { 0.732381356121288, 0.71678947665982, 0.730105172292118, 0.645783613902653,
               0.608283109548935, 1, 0.832643256636771, 0.474414772655756, 0, 0.558934815014064,
               0.760362410397844, 1, 1, 0.295219206722927, 0, 0.314445809354185, 0.922104547797904 } },
      { 0.2, { 1, 0.749623040892607, 0.745038081485886, 0.208894356765407, 0, 0.574978437097871,
               0.134754802427819, 0.367331447201395, 0.557458262910905, 0.317646001742174,
               0.815152139672609, 0.480223980206944, 1, 0.844591722655022, 0, 1, 0 } }
   };
   /* Gamma at its maximum, over a cent walk that is still settling at the end. */
   static const int    longBar[]  = { 3, 50, 400, 1000, 2400, 3000, 3600, 3999 };
   static const double longWant[] = { 0.333238375766378, 0.31322749531989, 0.450044218857749, 0, 1,
                                      0.0606661697365061, 0, 0.343458483073141 };
   ErrorNumber e;
   unsigned int s = 20261222u;
   int g, k, i, cents = 20000;

   for( g = 0; g < NB_OF(golden); g++ )
   {
      e = lrsiRun( close, 252, golden[g].gamma, lrsiOut );
      for( k = 0; e == TA_TEST_PASS && k < NB_OF(bar); k++ )
      {
         double want = golden[g].want[k];
         e = lrsiExpect( "golden", golden[g].gamma, bar[k], lrsiOut[bar[k]-3], want,
                         want == 0.0 || want == 1.0 ? 0.0 : LRSI_TOL );
      }
      if( e != TA_TEST_PASS )
         return e;
   }

   for( i = 0; i < 4000; i++ )
   {
      lrsiIn[i] = (double)cents / 100.0;
      s = ( s * 1103515245u + 12345u ) & 0x7fffffffu;
      cents += (int)( (s >> 16) % 201u ) - 100;
      if( cents < 1000 )
         cents = 1000;
   }
   e = lrsiRun( lrsiIn, 4000, 0.99, lrsiOut );
   for( k = 0; e == TA_TEST_PASS && k < NB_OF(longBar); k++ )
      e = lrsiExpect( "long", 0.99, longBar[k], lrsiOut[longBar[k]-3], longWant[k],
                     longWant[k] == 0.0 || longWant[k] == 1.0 ? 0.0 : LRSI_TOL );
   if( e == TA_TEST_PASS )
      e = lrsiRoute( lrsiIn, 4000, 0.99, lrsiOut );
   return e;
}

/* A constant input answers exactly 0.5 on every bar, and so does the end of a
 * flat stretch after a move. There the taps come to rest a rounding residue
 * apart, over a band that ignores gamma on most of these tails at 0.99: the
 * reading the stretch settled on would be held for good.
 */
static ErrorNumber test_lrsi_flat( void )
{
   static const double level[] = { 0.38, 0.75, 1.86, 93.17, 358.91, 41203.7, -0.38, -93.17 };
   static const double tail[]  = { 0.0, 0.2, 0.5, 0.8, 0.95, 0.99 };
   ErrorNumber e;
   int g, k, i, n;

   for( k = 0; k < NB_OF(level); k++ )
   for( g = 0; g < 100; g++ )
   {
      double gamma = (double)g / 100.0;
      n = 400;
      for( i = 0; i < n; i++ )
         lrsiIn[i] = level[k];
      e = lrsiRun( lrsiIn, n, gamma, lrsiOut );
      for( i = 0; e == TA_TEST_PASS && i < n-3; i++ )
         e = lrsiExpect( "constant", gamma, i+3, lrsiOut[i], 0.5, 0.0 );
      if( e == TA_TEST_PASS && g == 20 )
         e = lrsiRoute( lrsiIn, n, gamma, lrsiOut );
      if( e != TA_TEST_PASS )
         return e;
   }

   for( k = 0; k < 40; k++ )
   for( g = 0; g < NB_OF(tail); g++ )
   {
      double rest = 87.13 + 13.37 * (double)k;
      n = LRSI_N;
      for( i = 0; i < 60; i++ )
         lrsiIn[i] = rest + 0.01 * (double)( (i*i*7) % 311 ) + 0.05 * (double)i;
      for( ; i < n; i++ )
         lrsiIn[i] = rest;
      e = lrsiRun( lrsiIn, n, tail[g], lrsiOut );
      /* The move is still in the taps when the stretch begins. */
      if( e == TA_TEST_PASS && lrsiOut[60-3] == 0.5 )
      {
         printf( "LRSI flat tail Fail [gamma %g]: 0.5 on the bar of the drop\n", tail[g] );
         return TA_TESTUTIL_TFRR_BAD_CALCULATION;
      }
      for( i = n-1000; e == TA_TEST_PASS && i < n; i++ )
         e = lrsiExpect( "flat tail", tail[g], i, lrsiOut[i-3], 0.5, 0.0 );
      /* The width of the band: a wider one lets go of the reading sooner. */
      if( e == TA_TEST_PASS && k == 0 && tail[g] == 0.8 )
      {
         e = lrsiExpect( "band", 0.8, 229, lrsiOut[229-3], 0.0, 0.0 );
         if( e == TA_TEST_PASS )
            e = lrsiExpect( "band", 0.8, 230, lrsiOut[230-3], 0.5, 0.0 );
      }
      /* Whole: a default replay stops before the tail. */
      if( e == TA_TEST_PASS && k == 0 && tail[g] >= 0.5 )
      {
         int honored;
         server_verify_set_ride_whole( 1 );
         server_verify_set_ride_peek( 1 );
         e = lrsiRoute( lrsiIn, n, tail[g], lrsiOut );
         honored = server_verify_ride_honored_min();
         server_verify_set_ride_whole( 0 );
         server_verify_set_ride_peek( 0 );
         if( e == TA_TEST_PASS && server_verify_active() && honored < 1 )
         {
            printf( "LRSI flat tail [gamma %g]: a server did not Peek before each Update\n", tail[g] );
            e = TA_RIDE_PEEK_VACUOUS;
         }
      }
      if( e != TA_TEST_PASS )
         return e;
   }
   return TA_TEST_PASS;
}

/* What the formula gives without an oracle: the bounds reached exactly on a
 * steady move, the three-change ratio at gamma 0, no dependence on the price
 * level, and LRSI(-x) = 1 - LRSI(x). */
static ErrorNumber test_lrsi_identities( const TA_Real *close )
{
   static const struct { double gamma; int from; } ramp[] = { { 0.5, 5 }, { 0.8, 16 } };
   static const double crash[] = { 871.06, 141.9, 14.89, 0.34 };
   ErrorNumber e;
   int k, i, n = 252;

   for( k = 0; k < NB_OF(ramp); k++ )
   {
      for( i = 0; i < n; i++ )
         lrsiIn[i] = 100.0 + 0.25 * (double)i;
      e = lrsiRun( lrsiIn, n, ramp[k].gamma, lrsiOut );
      for( i = ramp[k].from; e == TA_TEST_PASS && i < n; i++ )
         e = lrsiExpect( "rise", ramp[k].gamma, i, lrsiOut[i-3], 1.0, 0.0 );
      for( i = 0; i < n; i++ )
         lrsiIn[i] = 200.0 - 0.25 * (double)i;
      if( e == TA_TEST_PASS )
         e = lrsiRun( lrsiIn, n, ramp[k].gamma, lrsiOut );
      for( i = ramp[k].from; e == TA_TEST_PASS && i < n; i++ )
         e = lrsiExpect( "fall", ramp[k].gamma, i, lrsiOut[i-3], 0.0, 0.0 );
      if( e != TA_TEST_PASS )
         return e;
   }

   /* A crash: both sums must round in the same order, or this one is below 0. */
   for( k = 0; k < 4; k++ )
      lrsiIn[k] = crash[k];
   e = lrsiRun( lrsiIn, 4, 0.0, lrsiOut );
   if( e == TA_TEST_PASS )
      e = lrsiExpect( "crash", 0.0, 3, lrsiOut[0], 0.0, 0.0 );
   if( e != TA_TEST_PASS )
      return e;

   e = lrsiRun( close, n, 0.0, lrsiOut );
   for( i = 3; e == TA_TEST_PASS && i < n; i++ )
   {
      double up = 0.0, down = 0.0;
      for( k = 0; k < 3; k++ )
      {
         double d = close[i-k] - close[i-k-1];
         if( d >= 0.0 ) up += d; else down -= d;
      }
      e = lrsiExpect( "gamma 0", 0.0, i, lrsiOut[i-3], up + down == 0.0 ? 0.5 : up / (up + down), LRSI_TOL );
   }
   if( e != TA_TEST_PASS )
      return e;

   e = lrsiRun( close, n, 0.5, lrsiOut );
   if( e == TA_TEST_PASS )
      e = lrsiRun( close, n, TA_REAL_DEFAULT, lrsiOut2 );
   if( e == TA_TEST_PASS && memcmp( lrsiOut, lrsiOut2, (size_t)(n-3) * sizeof(double) ) != 0 )
   {
      printf( "LRSI default Fail: not gamma 0.5\n" );
      return TA_TESTUTIL_TFRR_BAD_CALCULATION;
   }
   for( k = 0; e == TA_TEST_PASS && k < 2; k++ )
   {
      for( i = 0; i < n; i++ )
         lrsiIn[i] = k ? -close[i] : close[i] + 1000.0;
      e = lrsiRun( lrsiIn, n, 0.5, lrsiOut2 );
      for( i = 3; e == TA_TEST_PASS && i < n; i++ )
         e = lrsiExpect( k ? "negated" : "shifted", 0.5, i, k ? 1.0 - lrsiOut2[i-3] : lrsiOut2[i-3],
                         lrsiOut[i-3], LRSI_TOL );
   }
   return e;
}

/* The lookback, where the seed sits, and the parameter range. */
static ErrorNumber test_lrsi_lookback( const TA_Real *close )
{
   static const double gammas[] = { 0.0, 0.99 };
   static const unsigned int unst[] = { 0, 40 };
   static const double bad[] = { -1e-9, 0.9901 };
   TA_Integer b1, n1, b2, n2;
   TA_RetCode rc1, rc2;
   int g, u, k;

   for( u = 0; u < NB_OF(unst); u++ )
   for( g = 0; g < NB_OF(gammas); g++ )
   {
      int want = 3 + (int)unst[u], start = 100, cut = start - want;

      TA_SetUnstablePeriod( TA_FUNC_UNST_LRSI, unst[u] );
      if( TA_LRSI_Lookback( gammas[g] ) != want )
      {
         printf( "LRSI lookback Fail [gamma %g unst %u]: %d, expected %d\n", gammas[g], unst[u],
                 TA_LRSI_Lookback( gammas[g] ), want );
         return TA_TESTUTIL_TFRR_BAD_CALCULATION;
      }
      /* The taps start at startIdx - lookback and read nothing before it. */
      rc1 = TA_LRSI( start, 251, close, gammas[g], &b1, &n1, lrsiOut );
      rc2 = TA_LRSI( want, 251-cut, close + cut, gammas[g], &b2, &n2, lrsiOut2 );
      if( rc1 != TA_SUCCESS || rc2 != TA_SUCCESS || b1 != start || b2 != want || n1 != 152 || n2 != n1
          || memcmp( lrsiOut, lrsiOut2, (size_t)n1 * sizeof(double) ) != 0 )
      {
         printf( "LRSI seed Fail [gamma %g unst %u]: rc=%d/%d (%d,%d) (%d,%d)\n", gammas[g], unst[u],
                 (int)rc1, (int)rc2, (int)b1, (int)n1, (int)b2, (int)n2 );
         return TA_TESTUTIL_TFRR_BAD_CALCULATION;
      }
   }
   TA_SetUnstablePeriod( TA_FUNC_UNST_LRSI, 0 );

   for( k = 0; k < NB_OF(bad); k++ )
   {
      if( TA_LRSI( 0, 251, close, bad[k], &b1, &n1, lrsiOut ) != TA_BAD_PARAM || TA_LRSI_Lookback( bad[k] ) != -1 )
      {
         printf( "LRSI range Fail: gamma %g accepted\n", bad[k] );
         return TA_TESTUTIL_TFRR_BAD_PARAM;
      }
   }
   return TA_TEST_PASS;
}

static TA_RetCode lrsiRangeTestFunction( TA_Integer startIdx, TA_Integer endIdx,
                                         TA_Real *outputBuffer, TA_Integer *outputBufferInt,
                                         TA_Integer *outBegIdx, TA_Integer *outNbElement,
                                         TA_Integer *lookback, void *opaqueData,
                                         unsigned int outputNb, unsigned int *isOutputInteger )
{
   (void)outputNb;
   (void)outputBufferInt;
   *isOutputInteger = 0;
   *lookback = TA_LRSI_Lookback( 0.5 );
   return TA_LRSI( startIdx, endIdx, (const TA_Real *)opaqueData, 0.5, outBegIdx, outNbElement, outputBuffer );
}

ErrorNumber test_func_lrsi( TA_History *history )
{
   ErrorNumber e;

   TA_SetUnstablePeriod( TA_FUNC_UNST_ALL, 0 );

   e = test_lrsi_golden( history->close );
   if( e == TA_TEST_PASS )
      e = test_lrsi_flat();
   if( e == TA_TEST_PASS )
      e = test_lrsi_identities( history->close );
   if( e == TA_TEST_PASS )
      e = test_lrsi_lookback( history->close );
   if( e == TA_TEST_PASS )
      e = doRangeTestEx( lrsiRangeTestFunction, TA_STABLE_CONVERGING, TA_FUNC_UNST_LRSI,
                         (void *)history->close, 1, 0 );

   TA_SetUnstablePeriod( TA_FUNC_UNST_ALL, 0 );
   return e;
}
