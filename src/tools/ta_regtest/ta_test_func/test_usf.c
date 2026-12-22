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
 *   Test TA_USF, Ehlers' Ultimate Smoother (2024, Code Listing 5): the input
 *   minus a two-pole high-pass on the poles of TA_SSF.
 *
 *   The golden rows are a 60-digit evaluation of the listing. The function was
 *   also compared (ta-lib-oracles, compare_110_usf.py) with the eSignal
 *   SuperSmoother of the January 2014 Traders' Tips through the identity that
 *   test_usf_identity checks against TA_SSF. The takers of an MA type are
 *   covered with TA_MAType_USF in test_ssf.c.
 */

#include <stdio.h>
#include <string.h>
#include <math.h>

#include "ta_test_priv.h"
#include "ta_test_func.h"
#include "ta_utility.h"
#include "server_verify.h"

#define USF_PI   3.14159265358979323846
#define USF_N    20000
#define NB_OF(a) ((int)(sizeof(a)/sizeof((a)[0])))

static TA_Real usfIn[USF_N], usfOut[USF_N], usfOut2[USF_N], usfPer[USF_N];

static int usfLookback( int period )
{
   if( period == 1 )
      return 0;
   return period - 1 > 3 ? period - 1 : 3;
}

static ErrorNumber usfRun( const TA_Real *in, int n, int period, TA_Real *out )
{
   TA_Integer begIdx, nbElement;
   int lookback = usfLookback( period );
   TA_RetCode rc = TA_USF( 0, n-1, in, period, &begIdx, &nbElement, out );

   if( rc != TA_SUCCESS || begIdx != lookback || nbElement != n-lookback )
   {
      printf( "USF Fail [%d]: rc=%d (%d,%d)\n", period, (int)rc, (int)begIdx, (int)nbElement );
      return TA_TESTUTIL_TFRR_BAD_BEGIDX;
   }
   return TA_TEST_PASS;
}

/* Replay the call usfRun() just made on every live language server. */
static ErrorNumber usfRoute( const TA_Real *in, int n, int period, const TA_Real *out )
{
   double optIn[1];

   if( !server_verify_active() )
      return TA_TEST_PASS;
   optIn[0] = period;
   return server_verify( "USF", 0, n-1, n, TA_SUCCESS, usfLookback( period ), n-usfLookback( period ),
                         (const TA_Real*[]){ in, NULL }, optIn, 1,
                         (const TA_Real*[]){ out, NULL }, NULL );
}

static ErrorNumber usfExpect( const char *leg, int period, int bar, double got, double want, double tol )
{
   if( fabs( got - want ) <= tol )
      return TA_TEST_PASS;
   printf( "USF %s Fail [%d] at bar %d: %.17g, expected %.17g\n", leg, period, bar, got, want );
   return TA_TESTUTIL_TFRR_BAD_CALCULATION;
}

static void usfWalk( void )
{
   unsigned int s = 20261222u;
   int i, cents = 20000;

   for( i = 0; i < USF_N; i++ )
   {
      usfIn[i] = (double)cents / 100.0;
      s = ( s * 1103515245u + 12345u ) & 0x7fffffffu;
      cents += (int)( (s >> 16) % 201u ) - 100;
      if( cents < 1000 )
         cents = 1000;
   }
}

/* Keep the rows up to 50, 100 at period 20 and 200 at period 40: a seed of two
 * or four bars has faded by the later ones, and only they tell it apart. */
static ErrorNumber test_usf_golden( const TA_Real *close )
{
   static const struct { int period, nb; int bar[8]; double want[8]; } golden[] =
   {
      { 10, 8, { 10, 20, 40, 50, 100, 150, 200, 251 },
        { 92.908267549406, 89.2307065227063, 83.0502082252056, 90.0376306421113,
          115.101811464164, 122.504510506397, 106.167559339448, 108.520179257232 } },
      { 20, 7, { 20, 40, 50, 100, 150, 200, 251 },
        { 89.2329099151752, 84.3998783026414, 91.225517194901, 115.090852018987,
          120.822472847655, 104.746297141875, 108.541087479451 } },
      { 40, 6, { 40, 50, 100, 150, 200, 251 },
        { 84.7018519276127, 90.3834236542079, 119.324268847801, 120.958637757946,
          105.984496067187, 109.896769502943 } }
   };
   /* The ends of the period range, over a cent walk. At 10000 the
    * arithmetic itself is off by up to 6e-11, relative. */
   static const struct { int period; double tol; int bar[4]; double want[4]; } edge[] =
   {
      { 2,     1e-13, { 3, 10500, 15000, 19999 },
        { 199.856372704392, 142.323060839267, 143.640863685653, 186.223895389009 } },
      { 3,     1e-13, { 3, 10500, 15000, 19999 },
        { 199.947111635284, 142.314530753083, 143.575046421386, 186.239051251966 } },
      { 10000, 5e-11, { 9999, 10500, 15000, 19999 },
        { 126.754403932117, 129.220111066107, 143.241229338607, 195.387241223574 } }
   };
   ErrorNumber e;
   int g, k;

   for( g = 0; g < NB_OF(golden); g++ )
   {
      int period = golden[g].period;
      e = usfRun( close, 252, period, usfOut );
      for( k = 0; e == TA_TEST_PASS && k < golden[g].nb; k++ )
         e = usfExpect( "golden", period, golden[g].bar[k], usfOut[golden[g].bar[k]-usfLookback(period)],
                        golden[g].want[k], 1e-13 * golden[g].want[k] );
      if( e != TA_TEST_PASS )
         return e;
   }

   usfWalk();
   for( g = 0; g < NB_OF(edge); g++ )
   {
      int period = edge[g].period;
      e = usfRun( usfIn, USF_N, period, usfOut );
      for( k = 0; e == TA_TEST_PASS && k < 4; k++ )
         e = usfExpect( "range edge", period, edge[g].bar[k], usfOut[edge[g].bar[k]-usfLookback(period)],
                        edge[g].want[k], edge[g].tol * edge[g].want[k] );
      if( e == TA_TEST_PASS && period == 10000 )
         e = usfRoute( usfIn, 14000, period, usfOut );
      if( e != TA_TEST_PASS )
         return e;
   }

   /* Period 1 is a copy, which the listing itself is not. */
   e = usfRun( usfIn, USF_N, 1, usfOut );
   if( e == TA_TEST_PASS && memcmp( usfOut, usfIn, sizeof(usfIn) ) != 0 )
   {
      printf( "USF period 1 Fail: not a copy of the input\n" );
      return TA_TESTUTIL_TFRR_BAD_CALCULATION;
   }
   return e;
}

/* |H| at the given wavelength, from the listing's taps and its cosine as printed. */
static double usfGain( int period, double wave )
{
   double w = 2.0 * USF_PI / wave;
   double a1 = exp( -1.414 * 3.14159 / period ), c2 = 2.0 * a1 * cos( 1.414 * USF_PI / period ), c3 = -a1 * a1;
   double c1 = ( 1.0 + c2 - c3 ) / 4.0, b0 = 1.0 - c1, b1 = 2.0 * c1 - c2, b2 = -( c1 + c3 );
   double nr = b0 + b1 * cos(w) + b2 * cos(2.0*w), ni = b1 * sin(w) + b2 * sin(2.0*w);
   double dr = 1.0 - c2 * cos(w) - c3 * cos(2.0*w), di = -c2 * sin(w) - c3 * sin(2.0*w);

   return sqrt( ( nr*nr + ni*ni ) / ( dr*dr + di*di ) );
}

static ErrorNumber test_usf_response( void )
{
   static const double level[] = { 0.00777, 100.0, 30000.7 };
   static const int constant[] = { 1, 2, 20, 10000 };
   static const struct { int period, wave; } tone[] = { { 20, 20 }, { 10, 20 }, { 20, 8 }, { 20, 100 } };
   ErrorNumber e;
   int g, k, i, n = 12000;

   /* Exact: the listing's own closed form is not. */
   for( g = 0; g < NB_OF(constant); g++ )
   for( k = 0; k < NB_OF(level); k++ )
   {
      for( i = 0; i < n; i++ )
         usfIn[i] = level[k];
      e = usfRun( usfIn, n, constant[g], usfOut );
      for( i = 0; e == TA_TEST_PASS && i < n-usfLookback(constant[g]); i++ )
         e = usfExpect( "constant", constant[g], i, usfOut[i], level[k], 0.0 );
      if( e != TA_TEST_PASS )
         return e;
   }

   for( g = 10; g <= 20; g += 10 )
   {
      for( i = 0; i < n; i++ )
         usfIn[i] = i % 2 ? 101.0 : 99.0;
      e = usfRun( usfIn, n, g, usfOut );
      for( i = 40*g; e == TA_TEST_PASS && i < n; i++ )
         e = usfExpect( "alternation", g, i, usfOut[i-usfLookback(g)], 100.0, 1e-12 );
      if( e != TA_TEST_PASS )
         return e;
   }

   for( k = 0; k < NB_OF(tone); k++ )
   {
      /* Two bars a quarter wave apart give the amplitude whatever the phase. */
      int quarter = tone[k].wave / 4;
      for( i = 0; i < n; i++ )
         usfIn[i] = cos( 2.0 * USF_PI * (double)i / tone[k].wave );
      e = usfRun( usfIn, n, tone[k].period, usfOut );
      for( i = 4000; e == TA_TEST_PASS && i < 5000; i++ )
         e = usfExpect( "tone", tone[k].period, i,
                        sqrt( usfOut[i]*usfOut[i] + usfOut[i+quarter]*usfOut[i+quarter] ),
                        usfGain( tone[k].period, tone[k].wave ), 1e-11 );
      if( e != TA_TEST_PASS )
         return e;
   }
   return TA_TEST_PASS;
}

/* USF(x) = SSF(x + g*(x - x[1])), once the two seeds have faded: it holds the
 * poles of the two functions together. */
static ErrorNumber test_usf_identity( const TA_Real *close )
{
   TA_Integer b, nb;
   ErrorNumber e;
   int period, i;

   for( period = 10; period <= 20; period += 10 )
   {
      double a1 = exp( -1.414 * 3.14159 / period ), c2 = 2.0 * a1 * cos( 1.414 * USF_PI / period ), c3 = -a1 * a1;
      double g = 2.0 * ( ( 1.0 + c2 - c3 ) / 4.0 + c3 ) / ( 1.0 - c2 - c3 );

      for( i = 1; i < 252; i++ )
         usfIn[i-1] = close[i] + g * ( close[i] - close[i-1] );
      if( TA_SSF( 0, 250, usfIn, period, &b, &nb, usfOut2 ) != TA_SUCCESS )
         return TA_TESTUTIL_TFRR_BAD_CALCULATION;
      e = usfRun( close, 252, period, usfOut );
      for( i = 6*period+10; e == TA_TEST_PASS && i < 252; i++ )
         e = usfExpect( "identity", period, i, usfOut[i-usfLookback(period)], usfOut2[i-1-b], 1e-12 * close[i] );
      if( e != TA_TEST_PASS )
         return e;
   }
   return TA_TEST_PASS;
}

/* The lookback and where the seed sits. */
static ErrorNumber test_usf_lookback( const TA_Real *close )
{
   static const int period[] = { 1, 2, 4, 5, 20 };
   static const unsigned int unst[] = { 0, 40 };
   static const int bad[] = { 0, 10001 };
   TA_Integer b1, n1, b2, n2;
   TA_RetCode rc1, rc2;
   int g, u;

   for( u = 0; u < NB_OF(unst); u++ )
   for( g = 0; g < NB_OF(period); g++ )
   {
      int want = usfLookback( period[g] ) + (int)unst[u], start = 100, cut = start - want;

      TA_SetUnstablePeriod( TA_FUNC_UNST_USF, unst[u] );
      /* Nothing before startIdx - lookback is read. */
      rc1 = TA_USF( start, 251, close, period[g], &b1, &n1, usfOut );
      rc2 = TA_USF( want, 251-cut, close + cut, period[g], &b2, &n2, usfOut2 );
      if( TA_USF_Lookback( period[g] ) != want || rc1 != TA_SUCCESS || rc2 != TA_SUCCESS
          || b1 != start || b2 != want || n1 != 152 || n2 != n1
          || memcmp( usfOut, usfOut2, (size_t)n1 * sizeof(double) ) != 0 )
      {
         printf( "USF lookback Fail [%d unst %u]: %d, expected %d, rc=%d/%d (%d,%d) (%d,%d)\n", period[g],
                 unst[u], TA_USF_Lookback( period[g] ), want, (int)rc1, (int)rc2,
                 (int)b1, (int)n1, (int)b2, (int)n2 );
         return TA_TESTUTIL_TFRR_BAD_CALCULATION;
      }
   }
   TA_SetUnstablePeriod( TA_FUNC_UNST_USF, 0 );

   for( g = 0; g < NB_OF(bad); g++ )
   {
      if( TA_USF( 0, 251, close, bad[g], &b1, &n1, usfOut ) != TA_BAD_PARAM || TA_USF_Lookback( bad[g] ) != -1 )
      {
         printf( "USF range Fail: period %d accepted\n", bad[g] );
         return TA_TESTUTIL_TFRR_BAD_PARAM;
      }
   }
   return TA_TEST_PASS;
}

/* TA_MAType_USF, through MA and MAVP. */
static ErrorNumber test_usf_ma( void )
{
   /* Not 1: MA answers period 1 itself, before it dispatches. */
   static const int period[] = { 2, 3, 10, 10000 };
   static const unsigned int unst[] = { 0, 7 };
   TA_Integer b1, n1, b2, n2;
   TA_RetCode rc1, rc2;
   int g, u, i, lb;

   usfWalk();
   for( u = 0; u < NB_OF(unst); u++ )
   for( g = 0; g < NB_OF(period); g++ )
   {
      TA_SetUnstablePeriod( TA_FUNC_UNST_USF, unst[u] );
      rc1 = TA_USF( 0, USF_N-1, usfIn, period[g], &b1, &n1, usfOut );
      rc2 = TA_MA( 0, USF_N-1, usfIn, period[g], TA_MAType_USF, &b2, &n2, usfOut2 );
      /* MA forwards to the callee, which clamps to its own lookback, so only
       * the lookback compare can see a wrong MA lookback arm. */
      if( TA_MA_Lookback( period[g], TA_MAType_USF ) != TA_USF_Lookback( period[g] )
          || rc1 != TA_SUCCESS || rc2 != TA_SUCCESS || b1 != b2 || n1 != n2 || n1 <= 0
          || memcmp( usfOut, usfOut2, (size_t)n1 * sizeof(double) ) != 0 )
      {
         printf( "USF MA Fail [%d unst %u]: lookback %d, TA_USF's %d, rc=%d/%d (%d,%d) (%d,%d)\n", period[g],
                 unst[u], TA_MA_Lookback( period[g], TA_MAType_USF ), TA_USF_Lookback( period[g] ),
                 (int)rc1, (int)rc2, (int)b1, (int)n1, (int)b2, (int)n2 );
         return TA_TESTUTIL_TFRR_BAD_CALCULATION;
      }
   }
   TA_SetUnstablePeriod( TA_FUNC_UNST_USF, 0 );

   /* A constant period array runs that one period, from the lookback of the
    * largest one. */
   for( i = 0; i < USF_N; i++ )
      usfPer[i] = 10.0;
   lb = TA_MAVP_Lookback( 2, 30, TA_MAType_USF );
   rc1 = TA_USF( lb, USF_N-1, usfIn, 10, &b1, &n1, usfOut );
   rc2 = TA_MAVP( 0, USF_N-1, usfIn, usfPer, 2, 30, TA_MAType_USF, &b2, &n2, usfOut2 );
   if( lb != TA_USF_Lookback( 30 ) || rc1 != TA_SUCCESS || rc2 != TA_SUCCESS || b1 != b2 || n1 != n2 || n1 <= 0
       || memcmp( usfOut, usfOut2, (size_t)n1 * sizeof(double) ) != 0 )
   {
      printf( "USF MAVP Fail: lookback %d, rc=%d/%d (%d,%d) (%d,%d)\n", lb, (int)rc1, (int)rc2,
              (int)b1, (int)n1, (int)b2, (int)n2 );
      return TA_TESTUTIL_TFRR_BAD_CALCULATION;
   }
   return TA_TEST_PASS;
}

static TA_RetCode usfRangeTestFunction( TA_Integer startIdx, TA_Integer endIdx,
                                        TA_Real *outputBuffer, TA_Integer *outputBufferInt,
                                        TA_Integer *outBegIdx, TA_Integer *outNbElement,
                                        TA_Integer *lookback, void *opaqueData,
                                        unsigned int outputNb, unsigned int *isOutputInteger )
{
   (void)outputNb;
   (void)outputBufferInt;
   *isOutputInteger = 0;
   *lookback = TA_USF_Lookback( 10 );
   return TA_USF( startIdx, endIdx, (const TA_Real *)opaqueData, 10, outBegIdx, outNbElement, outputBuffer );
}

ErrorNumber test_func_usf( TA_History *history )
{
   ErrorNumber e;

   TA_SetUnstablePeriod( TA_FUNC_UNST_ALL, 0 );

   e = test_usf_golden( history->close );
   if( e == TA_TEST_PASS )
      e = test_usf_response();
   if( e == TA_TEST_PASS )
      e = test_usf_identity( history->close );
   if( e == TA_TEST_PASS )
      e = test_usf_lookback( history->close );
   if( e == TA_TEST_PASS )
      e = test_usf_ma();
   if( e == TA_TEST_PASS )
      e = doRangeTestEx( usfRangeTestFunction, TA_STABLE_CONVERGING, TA_FUNC_UNST_USF,
                         (void *)history->close, 1, 0 );

   TA_SetUnstablePeriod( TA_FUNC_UNST_ALL, 0 );
   return e;
}
