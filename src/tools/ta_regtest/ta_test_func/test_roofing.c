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
 *   Test TA_ROOFING, Ehlers' 2013 Roofing Filter (Cycle Analytics for Traders,
 *   Code Listing 7-3): a two-pole high-pass, then the SuperSmoother.
 *
 *   The golden rows are a 60-digit evaluation of the formula as Ehlers prints
 *   it. The function was also compared (ta-lib-oracles, compare_112_roofing.py)
 *   with the eSignal script of the January 2014 Traders' Tips at (10, 48),
 *   within 1.2e-14 of the output's scale on every bar once that script is fed
 *   the first bar three times, and with a TradeStation run of Listing 7-3 at
 *   (40, 80): equal at its 2 decimals on all 67,762 bars from bar 300.
 */

#include <stdio.h>
#include <string.h>
#include <math.h>

#include "ta_test_priv.h"
#include "ta_test_func.h"
#include "ta_utility.h"
#include "server_verify.h"

#define ROOF_PI  3.14159265358979323846
#define ROOF_N   20000
#define NB_OF(a) ((int)(sizeof(a)/sizeof((a)[0])))

static TA_Real roofIn[ROOF_N], roofOut[ROOF_N], roofOut2[ROOF_N];

static int roofLookback( int lp )
{
   return lp - 1 > 3 ? lp - 1 : 3;
}

static ErrorNumber roofRun( const TA_Real *in, int n, int lp, int hp, TA_Real *out )
{
   TA_Integer begIdx, nbElement;
   int lookback = roofLookback( lp );
   TA_RetCode rc = TA_ROOFING( 0, n-1, in, lp, hp, &begIdx, &nbElement, out );

   if( rc != TA_SUCCESS || begIdx != lookback || nbElement != n-lookback )
   {
      printf( "ROOFING Fail [%d,%d]: rc=%d (%d,%d)\n", lp, hp, (int)rc, (int)begIdx, (int)nbElement );
      return TA_TESTUTIL_TFRR_BAD_BEGIDX;
   }
   return TA_TEST_PASS;
}

/* Replay the call roofRun() just made on every live language server, over
 * its first bars: a transcendental call returns at most 4096 values. */
static ErrorNumber roofRoute( const TA_Real *in, int n, int lp, int hp, const TA_Real *out )
{
   double optIn[2];

   if( !server_verify_active() )
      return TA_TEST_PASS;
   if( n > roofLookback( lp ) + 4000 )
      n = roofLookback( lp ) + 4000;
   optIn[0] = lp;
   optIn[1] = hp;
   return server_verify( "ROOFING", 0, n-1, n, TA_SUCCESS, roofLookback( lp ), n-roofLookback( lp ),
                         (const TA_Real*[]){ in, NULL }, optIn, 2,
                         (const TA_Real*[]){ out, NULL }, NULL );
}

static ErrorNumber roofExpect( const char *leg, int lp, int hp, int bar, double got, double want, double tol )
{
   if( fabs( got - want ) <= tol )
      return TA_TEST_PASS;
   printf( "ROOFING %s Fail [%d,%d] at bar %d: %.17g, expected %.17g\n", leg, lp, hp, bar, got, want );
   return TA_TESTUTIL_TFRR_BAD_CALCULATION;
}

/* The first rows tell the start apart: SSF's own three-bar seed over the same
 * high-pass is 4.7e-2 away on the first and 1.1e-9 on bar 50. */
static ErrorNumber test_roofing_golden( const TA_Real *close )
{
   static const struct { int lp, hp; int bar[8]; double want[8]; } golden[] =
   {
      { 10, 48,  { 9, 10, 20, 50, 100, 150, 200, 251 },
        { -0.985393346826905, -0.695982823126872, -2.41942950488015, 2.03879000198645,
          -4.42910823359186, -3.83860410322317, -4.85908714281274, -1.46775125629092 } },
      { 20, 125, { 19, 20, 25, 50, 100, 150, 200, 251 },
        { -1.03039879250104, -1.50232828912637, -4.99988894954837, 2.73350966321881,
          7.89278249178271, -10.0741642599721, -13.4677193194993, 3.88409642786958 } },
      { 5, 20,   { 4, 5, 20, 50, 100, 150, 200, 251 },
        { 0.752135228549053, 0.0270381377686609, -0.460139532856878, -0.821888787642694,
          0.0340179213116956, 2.44384575834147, 1.51747477278741, -0.628490331038389 } }
   };
   /* The ends of the period ranges, over a cent walk. The arithmetic itself is
    * off by 2.1e-9 at (10000, 10000), on a line of about 12. */
   static const struct { int lp, hp; double tol; int bar[4]; double want[4]; } edge[] =
   {
      { 2, 3,         1e-13, { 3, 10500, 15000, 19999 },
        { -0.0415984966169211, 0.0149322426829407, 0.162339569604161, 0.00637593575594609 } },
      { 10, 10000,    1e-8, { 9, 10500, 15000, 19999 },
        { -0.4872629838358, -3.5454308540688, 1.88197679084444, -3.65533336150067 } },
      { 10000, 10000, 1e-8, { 9999, 10500, 15000, 19999 },
        { 3.0649039676434, 2.98649120323047, -0.145586166675435, 12.293475841651 } }
   };
   ErrorNumber e;
   unsigned int s = 20261222u;
   int g, k, i, cents = 20000;

   for( g = 0; g < NB_OF(golden); g++ )
   {
      int lp = golden[g].lp, hp = golden[g].hp;
      e = roofRun( close, 252, lp, hp, roofOut );
      for( k = 0; e == TA_TEST_PASS && k < 8; k++ )
         e = roofExpect( "golden", lp, hp, golden[g].bar[k], roofOut[golden[g].bar[k]-roofLookback(lp)],
                         golden[g].want[k], 1e-11 );
      if( e == TA_TEST_PASS && g != 0 )
         e = roofRoute( close, 252, lp, hp, roofOut );
      if( e != TA_TEST_PASS )
         return e;
   }

   for( i = 0; i < ROOF_N; i++ )
   {
      roofIn[i] = (double)cents / 100.0;
      s = ( s * 1103515245u + 12345u ) & 0x7fffffffu;
      cents += (int)( (s >> 16) % 201u ) - 100;
      if( cents < 1000 )
         cents = 1000;
   }
   for( g = 0; g < NB_OF(edge); g++ )
   {
      int lp = edge[g].lp, hp = edge[g].hp;
      e = roofRun( roofIn, ROOF_N, lp, hp, roofOut );
      for( k = 0; e == TA_TEST_PASS && k < 4; k++ )
         e = roofExpect( "range edge", lp, hp, edge[g].bar[k], roofOut[edge[g].bar[k]-roofLookback(lp)],
                         edge[g].want[k], edge[g].tol );
      if( e == TA_TEST_PASS )
         e = roofRoute( roofIn, 12000, lp, hp, roofOut );
      if( e != TA_TEST_PASS )
         return e;
   }
   return TA_TEST_PASS;
}

/* What the transfer function says, no oracle: two zeros at DC, one at Nyquist,
 * and the gain in between, worked out here from Ehlers' printed cosine forms. */
static double roofGain( int lp, int hp, double period )
{
   double t = 0.707 * 2.0 * ROOF_PI / hp, w = 2.0 * ROOF_PI / period;
   double al = ( cos(t) + sin(t) - 1.0 ) / cos(t), q = 1.0 - al;
   double r = exp( -1.414 * 3.14159 / lp ), c2 = 2.0 * r * cos( 1.414 * ROOF_PI / lp ), c3 = -r * r;
   double hpGain = ( 1.0 - al / 2.0 ) * ( 1.0 - al / 2.0 ) * ( 2.0 - 2.0 * cos(w) )
                   / ( 1.0 - 2.0 * q * cos(w) + q * q );
   double re = 1.0 - c2 * cos(w) - c3 * cos(2.0*w), im = c2 * sin(w) + c3 * sin(2.0*w);

   return hpGain * ( 1.0 - c2 - c3 ) * cos( w / 2.0 ) / sqrt( re * re + im * im );
}

static ErrorNumber test_roofing_response( void )
{
   static const double level[] = { 0.00777, 100.0, 30000.7 };
   static const struct { int lp, hp; } p[] = { { 2, 3 }, { 10, 48 }, { 48, 10 }, { 10000, 10000 } };
   static const double tone[] = { 20.0, 48.0 };
   ErrorNumber e;
   int g, k, i, n = 12000;

   for( g = 0; g < NB_OF(p); g++ )
   for( k = 0; k < NB_OF(level); k++ )
   {
      for( i = 0; i < n; i++ )
         roofIn[i] = level[k];
      e = roofRun( roofIn, n, p[g].lp, p[g].hp, roofOut );
      for( i = 0; e == TA_TEST_PASS && i < n-roofLookback(p[g].lp); i++ )
         e = roofExpect( "constant", p[g].lp, p[g].hp, i, roofOut[i], 0.0, 0.0 );
      if( e == TA_TEST_PASS && k == 0 )
         e = roofRoute( roofIn, n, p[g].lp, p[g].hp, roofOut );
      if( e != TA_TEST_PASS )
         return e;
   }

   /* A one-pole high-pass settles at 2.82 on this ramp; a numerator without
    * the zero at Nyquist leaves 0.0985 of the alternation. */
   for( k = 0; k < 2; k++ )
   {
      n = 4000;
      for( i = 0; i < n; i++ )
         roofIn[i] = k ? 100.0 + ( i % 2 ? 1.0 : -1.0 ) : 100.0 + 0.37 * (double)i;
      e = roofRun( roofIn, n, 10, 48, roofOut );
      for( i = 2000; e == TA_TEST_PASS && i < n; i++ )
         e = roofExpect( k ? "alternation" : "ramp", 10, 48, i, roofOut[i-9], 0.0, 1e-11 );
      if( e != TA_TEST_PASS )
         return e;
   }

   for( k = 0; k < NB_OF(tone); k++ )
   {
      double peak = 0.0;
      /* Two bars a quarter period apart give the amplitude whatever the phase. */
      for( i = 0; i < 4000; i++ )
         roofIn[i] = cos( 2.0 * ROOF_PI * (double)i / tone[k] );
      e = roofRun( roofIn, 4000, 10, 48, roofOut );
      for( i = 3000; e == TA_TEST_PASS && i < 3900; i++ )
      {
         int q = (int)( tone[k] / 4.0 );
         peak = sqrt( roofOut[i] * roofOut[i] + roofOut[i+q] * roofOut[i+q] );
         e = roofExpect( "tone", 10, 48, i, peak, roofGain( 10, 48, tone[k] ), 1e-11 );
      }
      if( e != TA_TEST_PASS )
         return e;
   }
   return TA_TEST_PASS;
}

/* The lookback, and where the seed sits. */
static ErrorNumber test_roofing_lookback( const TA_Real *close )
{
   static const struct { int lp, hp, lookback; } p[] =
      { { 2, 3, 3 }, { 4, 200, 3 }, { 5, 20, 4 }, { 10, 48, 9 }, { 48, 10, 47 } };
   static const unsigned int unst[] = { 0, 1, 40 };
   static const struct { int lp, hp; } bad[] = { { 1, 48 }, { 10001, 48 }, { 10, 2 }, { 10, 10001 } };
   TA_Integer b1, n1, b2, n2;
   TA_RetCode rc1, rc2;
   int g, u;

   for( u = 0; u < NB_OF(unst); u++ )
   for( g = 0; g < NB_OF(p); g++ )
   {
      int want = p[g].lookback + (int)unst[u], start = 100, cut = start - want;

      TA_SetUnstablePeriod( TA_FUNC_UNST_ROOFING, unst[u] );
      if( TA_ROOFING_Lookback( p[g].lp, p[g].hp ) != want )
      {
         printf( "ROOFING lookback Fail [%d,%d unst %u]: %d, expected %d\n", p[g].lp, p[g].hp, unst[u],
                 TA_ROOFING_Lookback( p[g].lp, p[g].hp ), want );
         return TA_TESTUTIL_TFRR_BAD_CALCULATION;
      }
      /* The seed is the bar at startIdx - lookback; nothing before it is read. */
      rc1 = TA_ROOFING( start, 251, close, p[g].lp, p[g].hp, &b1, &n1, roofOut );
      rc2 = TA_ROOFING( want, 251-cut, close + cut, p[g].lp, p[g].hp, &b2, &n2, roofOut2 );
      if( rc1 != TA_SUCCESS || rc2 != TA_SUCCESS || b1 != start || b2 != want || n1 != 152 || n2 != n1
          || memcmp( roofOut, roofOut2, (size_t)n1 * sizeof(double) ) != 0 )
      {
         printf( "ROOFING seed Fail [%d,%d unst %u]: rc=%d/%d (%d,%d) (%d,%d)\n", p[g].lp, p[g].hp, unst[u],
                 (int)rc1, (int)rc2, (int)b1, (int)n1, (int)b2, (int)n2 );
         return TA_TESTUTIL_TFRR_BAD_CALCULATION;
      }
   }
   TA_SetUnstablePeriod( TA_FUNC_UNST_ROOFING, 0 );

   for( g = 0; g < NB_OF(bad); g++ )
   {
      if( TA_ROOFING( 0, 251, close, bad[g].lp, bad[g].hp, &b1, &n1, roofOut ) != TA_BAD_PARAM
          || TA_ROOFING_Lookback( bad[g].lp, bad[g].hp ) != -1 )
      {
         printf( "ROOFING range Fail: [%d,%d] accepted\n", bad[g].lp, bad[g].hp );
         return TA_TESTUTIL_TFRR_BAD_PARAM;
      }
   }
   return TA_TEST_PASS;
}

static TA_RetCode roofRangeTestFunction( TA_Integer startIdx, TA_Integer endIdx,
                                         TA_Real *outputBuffer, TA_Integer *outputBufferInt,
                                         TA_Integer *outBegIdx, TA_Integer *outNbElement,
                                         TA_Integer *lookback, void *opaqueData,
                                         unsigned int outputNb, unsigned int *isOutputInteger )
{
   (void)outputNb;
   (void)outputBufferInt;
   *isOutputInteger = 0;
   *lookback = TA_ROOFING_Lookback( 5, 12 );
   return TA_ROOFING( startIdx, endIdx, (const TA_Real *)opaqueData, 5, 12, outBegIdx, outNbElement, outputBuffer );
}

ErrorNumber test_func_roofing( TA_History *history )
{
   ErrorNumber e;

   TA_SetUnstablePeriod( TA_FUNC_UNST_ALL, 0 );

   e = test_roofing_golden( history->close );
   if( e == TA_TEST_PASS )
      e = test_roofing_response();
   if( e == TA_TEST_PASS )
      e = test_roofing_lookback( history->close );
   if( e == TA_TEST_PASS )
      e = doRangeTestEx( roofRangeTestFunction, TA_STABLE_CONVERGING, TA_FUNC_UNST_ROOFING,
                         (void *)history->close, 1, 0 );

   TA_SetUnstablePeriod( TA_FUNC_UNST_ALL, 0 );
   return e;
}
