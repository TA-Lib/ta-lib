/* TA-LIB Copyright (c) 1999-2027, Mario Fortier
 * SPDX-License-Identifier: BSD-3-Clause
 */

/* List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  TJ       Tejaa11
 *  CX       OpenAI Codex (AI assistant)
 *
 * Change history:
 *
 *  MMDDYY BY     Description
 *  -------------------------------------------------------------------
 *  122526 TJ,CX  First version (issue #743).
 *  122626 MF,CC  A flat window answers its price, bit for bit (#743).
 */

#include <math.h>
#include <stdio.h>
#include <string.h>

#include "ta_test_priv.h"
#include "ta_test_func.h"
#include "ta_utility.h"
#include "server_verify.h"

static TA_RetCode sinwmaRange( TA_Integer startIdx, TA_Integer endIdx,
                                TA_Real *out, TA_Integer *outInt,
                                TA_Integer *beg, TA_Integer *nb,
                                TA_Integer *lookback, void *data,
                                unsigned int outputNb, unsigned int *isInteger )
{
   (void)outInt;
   (void)outputNb;
   *isInteger = 0;
   *lookback = TA_SINWMA_Lookback( 14 );
   return TA_SINWMA( startIdx, endIdx, (const TA_Real *)data, 14, beg, nb, out );
}

/* Prices with a run of one price every few bars, most of them within two bars
 * of the window's length, some with one bar off: only a run that fills a window
 * makes it flat. */
#define RUN_BARS 4000
static ErrorNumber sinwmaRuns( const double *x, int n )
{
   static double input[RUN_BARS], out[RUN_BARS], inPlace[RUN_BARS];
   double sum, norm, w;
   int i, j, k, len, run, beg, nb, b, count, before, flat = 0, broken = 0;
   TA_RetCode rc;
   ErrorNumber err;

   for( i = 0, k = 0; i < RUN_BARS; k++ )
   {
      for( j = 0; j < 1 + (k*7) % (n+3) && i < RUN_BARS; j++, i++ )
         input[i] = x[i % 252] + 0.001 * i;
      len = k % 9 == 8 ? 3*n : n - 2 + k % 5;
      for( j = 0; j < len && i < RUN_BARS; j++, i++ )
         input[i] = x[k % 252] / 3.0;
      if( k % 4 == 1 && len > 2 )
         input[i - 1 - len/2] += 0.5;
   }
   memcpy( inPlace, input, sizeof(input) );
   rc = TA_SINWMA( 0, RUN_BARS-1, input, n, &beg, &nb, out );
   if( rc != TA_SUCCESS || beg != n-1 || nb != RUN_BARS-beg ||
       TA_SINWMA( 0, RUN_BARS-1, inPlace, n, &b, &count, inPlace ) != TA_SUCCESS ||
       b != beg || count != nb || memcmp( out, inPlace, nb * sizeof(double) ) != 0 )
      return TA_TESTUTIL_TFRR_BAD_CALCULATION;

   for( i = 0; i < nb; i++ )
   {
      sum = norm = 0.0;
      run = 1;
      for( j = 0; j < n; j++ )
      {
         w = sin( (j+1) * 3.14159265358979323846 / (n+1) );
         sum += w * input[i+j];
         norm += w;
         if( input[i+j] != input[i] )
            run = 0;
      }
      if( run ? out[i] != input[i] : !(fabs(out[i] - sum/norm) <= 1e-13 * sum/norm) )
      {
         printf( "SINWMA(%d) bar %d, %s window: %.17g, expected %.17g\n",
                 n, i+beg, run ? "flat" : "moving", out[i], run ? input[i] : sum/norm );
         return TA_TESTUTIL_TFRR_BAD_CALCULATION;
      }
      if( run )
         flat++;
      else if( input[i] == input[i+n-1] )
         broken++;
   }
   if( flat < 50 || (n > 3 && !broken) )
      return TA_TESTUTIL_TFRR_BAD_CALCULATION;

   if( server_verify_active() )
   {
      before = server_verify_comparisons();
      err = server_verify( "SINWMA", 0, RUN_BARS-1, RUN_BARS, rc, beg, nb,
                           (const TA_Real*[]){ input, NULL }, (double[]){ (double)n }, 1,
                           (const TA_Real*[]){ out, NULL }, NULL );
      if( err != TA_TEST_PASS )
         return err;
      if( server_verify_comparisons() == before )
         return TA_SV_ROUTED_VACUOUS;
   }
   return TA_TEST_PASS;
}

ErrorNumber test_func_sinwma( TA_History *history )
{
   /* Issue #743, 60-digit reference for the pandas-ta-classic 0.9.0
    * kernel on the 252 closes. Allow 1e-12 relative for libm and the sum. */
   static const struct { int n, bar; double value; } golden[] = {
      { 14,  13,  93.80841192527566 },
      { 14,  14,  93.80884404848379 },
      { 14, 130, 128.63611812732225 },
      { 14, 251, 109.09899444250914 },
      {  5,   4,  94.17928708791189 },
      {  5,   5,  94.52229565943567 },
      {  5, 130, 134.61671069151043 },
      {  5, 251, 109.07903810567666 }
   };
   static const double prices[] = { 0.0001, 0.1, 93.73, 1234.57 };
   static const double signs[] = { -3.0, -0.0, 0.0, 3.0, 6.0 };
   const double *x = history->close;
   double out[252], other[252], input[252], got;
   int i, n, beg, nb, b, count, before;
   int pins = 0, pairs = 0, reversed = 0, flat = 0;
   TA_RetCode rc;
   ErrorNumber err;

   if( history->nbBars != 252 || TA_SINWMA_Lookback( TA_INTEGER_DEFAULT ) != 13 )
      return TA_TESTUTIL_TFRR_BAD_BEGIDX;

   for( i = 0; i < (int)(sizeof(golden)/sizeof(golden[0])); i++ )
   {
      n = golden[i].n;
      rc = TA_SINWMA( 0, 251, x, n, &beg, &nb, out );
      if( rc != TA_SUCCESS || beg != n-1 || nb != 252-beg )
         return TA_TESTUTIL_TFRR_BAD_BEGIDX;
      got = out[golden[i].bar-beg];
      if( !(fabs(got-golden[i].value) <= 1e-12 * golden[i].value) )
      {
         printf( "SINWMA(%d) bar %d: %.17g, expected %.17g\n",
                 n, golden[i].bar, got, golden[i].value );
         return TA_TESTUTIL_TFRR_BAD_CALCULATION;
      }
      pins++;
   }

   if( TA_SINWMA( 0, 4, signs, 1, &beg, &nb, out ) != TA_SUCCESS ||
       beg != 0 || nb != 5 || memcmp( signs, out, sizeof(signs) ) != 0 )
      return TA_TESTUTIL_TFRR_BAD_CALCULATION;
   if( TA_SINWMA( 0, 4, signs, 6, &beg, &nb, out ) != TA_SUCCESS || beg || nb )
      return TA_TESTUTIL_TFRR_BAD_OUTNBELEMENT;

   if( TA_SINWMA( 0, 251, x, 2, &beg, &nb, out ) != TA_SUCCESS ||
       TA_SMA( 0, 251, x, 2, &b, &count, other ) != TA_SUCCESS ||
       beg != 1 || b != beg || nb != 251 || count != nb )
      return TA_TESTUTIL_TFRR_BAD_BEGIDX;
   for( i = 0; i < nb; i++ )
   {
      if( !(fabs(out[i]-other[i]) <= 1e-14 * fabs(other[i])) )
         return TA_TESTUTIL_TFRR_BAD_CALCULATION;
      pairs++;
   }

   /* Reverse the closes and compute in place, including the batch tail. */
   for( i = 0; i < 252; i++ )
      input[i] = x[251-i];
   if( TA_SINWMA( 0, 251, x, 14, &beg, &nb, out ) != TA_SUCCESS ||
       TA_SINWMA( 0, 251, input, 14, &b, &count, input ) != TA_SUCCESS ||
       beg != 13 || b != beg || nb != 239 || count != nb )
      return TA_TESTUTIL_TFRR_BAD_BEGIDX;
   for( i = 0; i < nb; i++ )
   {
      if( !(fabs(out[i]-input[nb-1-i]) <= 1e-13 * fabs(out[i])) )
         return TA_TESTUTIL_TFRR_BAD_CALCULATION;
      reversed++;
   }

   /* Exercise heap-backed weights and a transition through zero. */
   for( i = 0; i < 252; i++ )
      input[i] = i < 126 ? x[i] : -7.5;
   rc = TA_SINWMA( 0, 251, input, 32, &beg, &nb, out );
   if( rc != TA_SUCCESS || beg != 31 || nb != 221 )
      return TA_TESTUTIL_TFRR_BAD_BEGIDX;
   for( i = 126; i < nb; i++ )
   {
      if( out[i] != -7.5 )
         return TA_TESTUTIL_TFRR_BAD_CALCULATION;
      flat++;
   }
   if( server_verify_active() )
   {
      before = server_verify_comparisons();
      err = server_verify( "SINWMA", 0, 251, 252, rc, beg, nb,
                           (const TA_Real*[]){ input, NULL }, (double[]){ 32.0 }, 1,
                           (const TA_Real*[]){ out, NULL }, NULL );
      if( err != TA_TEST_PASS )
         return err;
      if( server_verify_comparisons() == before )
         return TA_SV_ROUTED_VACUOUS;
   }
   for( n = 2; n <= 40; n++ )
   {
      for( b = 0; b < (int)(sizeof(prices)/sizeof(prices[0])); b++ )
      {
         for( i = 0; i < 252; i++ )
            input[i] = i < 100 ? x[i] : prices[b];
         if( TA_SINWMA( 0, 251, input, n, &beg, &nb, out ) != TA_SUCCESS ||
             beg != n-1 || nb != 252-beg )
            return TA_TESTUTIL_TFRR_BAD_BEGIDX;
         for( i = 100; i < nb; i++ )
         {
            if( out[i] != prices[b] )
            {
               printf( "SINWMA(%d) on a flat %.17g: %.17g\n", n, prices[b], out[i] );
               return TA_TESTUTIL_TFRR_BAD_CALCULATION;
            }
         }
      }
   }
   /* 130 and 300: windows longer than a batch block. */
   for( n = 2; n <= 300; n = n < 40 ? n+1 : n == 40 ? 130 : n+170 )
   {
      err = sinwmaRuns( x, n );
      if( err != TA_TEST_PASS )
         return err;
   }
   if( pins != 8 || pairs != 251 || reversed != 239 || flat != 95 )
      return TA_TESTUTIL_TFRR_BAD_CALCULATION;
   return doRangeTestEx( sinwmaRange, TA_STABLE_EXACT, TA_TEST_UNST_NONE,
                         (void *)x, 1, 0 );
}
