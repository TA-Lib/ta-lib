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
 *  BK       Bharat Kaurav
 *  CC       Claude Code (AI assistant)
 *
 * Change history:
 *
 *  MMDDYY BY     Description
 *  -------------------------------------------------------------------
 *  121126 BK,CC  First version (issue #698).
 *  121126 MF,CC  The zero leg checks the bar before the first dead window.
 *  121126 MF,CC  EMA 25 golden: the exact value, not TA-Lib's (5.5e-15 apart).
 */

/* Description:
 *
 *   Test TA_DISPARITY (Disparity Index) on the 252-bar reference close.
 *
 *   Legs:
 *     A. GOLDENS: the exact-rational values of issue #698.
 *     B. EXTERNAL ORACLE: trading-signals' DisparityIndex, SMA, four periods.
 *     C. FORM, bitwise, no oracle: every MA type against
 *        TA_MULT( TA_DIV( TA_SUB( x, TA_MA ), TA_MA ), 100 ).
 *     D. ZERO WINDOWS: fractional bars then zeros give 0.0 on every bar whose
 *        moving-average window is all zero, for the windowed MA types.
 *     E. PARAMETERS: period 1 is rejected; the lookback is TA_MA_Lookback.
 *     F. RANGE: sub-ranges agree with the full run.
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
#define OUT_CAP 1024   /* > every series below */

typedef struct { int bar; double value; } DisparityRow;

typedef struct { const char *tag; TA_MAType maType; int period;
                 const DisparityRow *row; int nbRow; } DisparityBlock;

#define NB_ROWS(a) ((int)(sizeof(a)/sizeof(a[0])))

/* Issue #698's goldens: the regtest close, startIdx 0, evaluated in exact
 * rational arithmetic by the maintainers. Tolerance 1e-12 absolute, as the
 * issue rules.
 */
#define DISPARITY_GOLDEN_TOL 1e-12

static const DisparityRow golden_sma_20[] = { { 19, -3.246816160876726 },
                                              { 251, -2.441892014108707 } };
static const DisparityRow golden_sma_14[] = { { 251, -1.0535557506584694 } };
static const DisparityRow golden_sma_200[] = { { 251, -4.0680159278931525 } };
static const DisparityRow golden_wma_25[] = { { 24, -7.053743229607994 } };
static const DisparityRow golden_ema_25[] = { { 251, -0.2538738431356088 } };

static const DisparityBlock goldenBlock[] =
{
   { "SMA 20",  TA_MAType_SMA, 20,  golden_sma_20,  NB_ROWS(golden_sma_20) },
   { "SMA 14",  TA_MAType_SMA, 14,  golden_sma_14,  NB_ROWS(golden_sma_14) },
   { "SMA 200", TA_MAType_SMA, 200, golden_sma_200, NB_ROWS(golden_sma_200) },
   { "WMA 25",  TA_MAType_WMA, 25,  golden_wma_25,  NB_ROWS(golden_wma_25) },
   { "EMA 25",  TA_MAType_EMA, 25,  golden_ema_25,  NB_ROWS(golden_ema_25) },
};

/* Produced by trading-signals 8.4.1 (npm), `new DisparityIndex(N)` fed the
 * 252 ta_regtest close bars one by one, on Node 24.12.0. Its average is an
 * SMA. Rows: every 32nd output from the first, and the last bar. Tolerance
 * 1e-10 absolute, as issue #698 rules; the worst measured disagreement here is
 * under 5e-14.
 */
#define DISPARITY_ORACLE_TOL 1e-10

static const DisparityRow ts_sma_20[] =
{
   { 19, -3.246816160876717 },
   { 51, 0.9823651806119204 },
   { 83, 11.037784272440621 },
   { 115, 4.132755249217936 },
   { 147, -8.361527307878182 },
   { 179, 1.6200007028202619 },
   { 211, -7.5528996865203695 },
   { 243, 0.23636321912933786 },
   { 251, -2.441892014108687 },
};
static const DisparityRow ts_sma_14[] =
{
   { 13, -4.243134539061863 },
   { 45, 4.204685725065289 },
   { 77, 14.631700913286526 },
   { 109, 0.10267736662025373 },
   { 141, -4.288212964818108 },
   { 173, 6.30040832855263 },
   { 205, -9.01543403108583 },
   { 237, 0.09773632183453862 },
   { 251, -1.0535557506584474 },
};
static const DisparityRow ts_sma_9[] =
{
   { 8, -3.2091547241257987 },
   { 40, -2.959547888161802 },
   { 72, -7.218502513122034 },
   { 104, -0.975669159015065 },
   { 136, -5.370728667934664 },
   { 168, 1.4517024592072627 },
   { 200, -2.4378396429764195 },
   { 232, 5.843951053361937 },
   { 251, -1.0488013698630114 },
};
static const DisparityRow ts_sma_200[] =
{
   { 199, -1.7451936067341822 },
   { 231, -4.458381945928705 },
   { 251, -4.0680159278931125 },
};

static const DisparityBlock oracleBlock[] =
{
   { "trading-signals SMA 20",  TA_MAType_SMA, 20,  ts_sma_20,  NB_ROWS(ts_sma_20) },
   { "trading-signals SMA 14",  TA_MAType_SMA, 14,  ts_sma_14,  NB_ROWS(ts_sma_14) },
   { "trading-signals SMA 9",   TA_MAType_SMA, 9,   ts_sma_9,   NB_ROWS(ts_sma_9) },
   { "trading-signals SMA 200", TA_MAType_SMA, 200, ts_sma_200, NB_ROWS(ts_sma_200) },
};

/**** Local functions declarations. ****/
static ErrorNumber test_disparity_blocks( const TA_History *history, const DisparityBlock *block,
                                          int nbBlock, double tol );
static ErrorNumber test_disparity_form( const TA_History *history );
static ErrorNumber test_disparity_zero( void );
static ErrorNumber test_disparity_param( void );
static ErrorNumber test_disparity_range( const TA_History *history );

/**** Global functions definitions. ****/
ErrorNumber test_func_disparity( TA_History *history )
{
   ErrorNumber e;

   /* The goldens and the oracle start each average at its own lookback. */
   TA_SetUnstablePeriod( TA_FUNC_UNST_ALL, 0 );

   e = test_disparity_blocks( history, goldenBlock, NB_ROWS(goldenBlock), DISPARITY_GOLDEN_TOL );
   if( e != TA_TEST_PASS ) return e;

   e = test_disparity_blocks( history, oracleBlock, NB_ROWS(oracleBlock), DISPARITY_ORACLE_TOL );
   if( e != TA_TEST_PASS ) return e;

   e = test_disparity_form( history );
   if( e != TA_TEST_PASS ) return e;

   e = test_disparity_zero();
   if( e != TA_TEST_PASS ) return e;

   e = test_disparity_param();
   if( e != TA_TEST_PASS ) return e;

   return test_disparity_range( history );
}

/**** Local functions definitions. ****/

static ErrorNumber test_disparity_blocks( const TA_History *history, const DisparityBlock *block,
                                          int nbBlock, double tol )
{
   static TA_Real out[OUT_CAP];
   TA_Integer begIdx, nbElement;
   TA_RetCode retCode;
   int nbBars = (int)history->nbBars;
   int b, k;

   for( b = 0; b < nbBlock; b++ )
   {
      const DisparityBlock *g = &block[b];
      int lookback = TA_MA_Lookback( g->period, g->maType );

      retCode = TA_DISPARITY( 0, nbBars - 1, history->close, g->period, g->maType,
                              &begIdx, &nbElement, out );
      if( retCode != TA_SUCCESS )
      {
         printf( "DISPARITY Fail [%s]: retCode = %d\n", g->tag, (int)retCode );
         return TA_TESTUTIL_TFRR_BAD_RETCODE;
      }
      if( begIdx != lookback || nbElement != nbBars - lookback )
      {
         printf( "DISPARITY Fail [%s]: shape got (%d,%d) expected (%d,%d)\n",
                 g->tag, begIdx, nbElement, lookback, nbBars - lookback );
         return begIdx != lookback ? TA_TESTUTIL_TFRR_BAD_BEGIDX
                                   : TA_TESTUTIL_TFRR_BAD_OUTNBELEMENT;
      }

      for( k = 0; k < g->nbRow; k++ )
      {
         int idx = g->row[k].bar - begIdx;
         double err;
         const char *mode;

         if( idx < 0 || idx >= nbElement )
         {
            printf( "DISPARITY Fail [%s]: bar %d outside the output\n", g->tag, g->row[k].bar );
            return TA_TESTUTIL_TFRR_BAD_CALCULATION;
         }
         if( !checkOracleValue( out[idx], g->row[k].value, 0.0, tol, &err, &mode ) )
         {
            printf( "DISPARITY Fail [%s] bar %d: got %.17g expected %.17g (%s %.3e > %.0e)\n",
                    g->tag, g->row[k].bar, out[idx], g->row[k].value, mode, err, tol );
            return TA_TESTUTIL_TFRR_BAD_CALCULATION;
         }
      }
   }
   return TA_TEST_PASS;
}

static ErrorNumber disparity_form_cell( const TA_Real *in, int nbBars, TA_MAType maType,
                                        int period )
{
   static TA_Real out[OUT_CAP], ma[OUT_CAP], diff[OUT_CAP], quot[OUT_CAP], want[OUT_CAP];
   static TA_Real hundred[OUT_CAP];
   TA_Integer begIdx, nbElement, maBeg, maNb, b2, n2;
   TA_RetCode retCode;
   int lookback = TA_MA_Lookback( period, maType );
   int i, compared = 0;

   if( TA_DISPARITY_Lookback( period, maType ) != lookback )
   {
      printf( "DISPARITY form Fail [type %d, %d]: lookback %d, TA_MA_Lookback %d\n",
              (int)maType, period, TA_DISPARITY_Lookback( period, maType ), lookback );
      return TA_TESTUTIL_TFRR_BAD_BEGIDX;
   }

   retCode = TA_DISPARITY( 0, nbBars - 1, in, period, maType, &begIdx, &nbElement, out );
   if( retCode != TA_SUCCESS ||
       TA_MA( 0, nbBars - 1, in, period, maType, &maBeg, &maNb, ma ) != TA_SUCCESS ||
       begIdx != lookback || maBeg != begIdx || maNb != nbElement )
   {
      printf( "DISPARITY form Fail [type %d, %d]: rc=%d begIdx=%d/%d nb=%d/%d\n",
              (int)maType, period, (int)retCode, begIdx, maBeg, nbElement, maNb );
      return retCode != TA_SUCCESS ? TA_TESTUTIL_TFRR_BAD_RETCODE : TA_TESTUTIL_TFRR_BAD_BEGIDX;
   }

   for( i = 0; i < nbElement; i++ )
      hundred[i] = 100.0;
   if( TA_SUB( 0, nbElement - 1, &in[begIdx], ma, &b2, &n2, diff ) != TA_SUCCESS ||
       TA_DIV( 0, nbElement - 1, diff, ma, &b2, &n2, quot ) != TA_SUCCESS ||
       TA_MULT( 0, nbElement - 1, quot, hundred, &b2, &n2, want ) != TA_SUCCESS )
   {
      printf( "DISPARITY form Fail [type %d, %d]: composition failed\n", (int)maType, period );
      return TA_TESTUTIL_TFRR_BAD_RETCODE;
   }

   for( i = 0; i < nbElement; i++ )
   {
      if( ma[i] == 0.0 )
         continue;
      compared++;
      if( memcmp( &out[i], &want[i], sizeof(double) ) != 0 )
      {
         printf( "DISPARITY form Fail [type %d, %d] bar %d: %.17g != composition %.17g\n",
                 (int)maType, period, begIdx + i, out[i], want[i] );
         return TA_TESTUTIL_TFRR_BAD_CALCULATION;
      }
   }
   if( compared == 0 )
   {
      printf( "DISPARITY form Fail [type %d, %d]: compared nothing\n", (int)maType, period );
      return TA_TESTUTIL_TFRR_BAD_CALCULATION;
   }
   return TA_TEST_PASS;
}

/* C: the function is the four-call composition, bit for bit. */
static ErrorNumber test_disparity_form( const TA_History *history )
{
   static const int period[] = { 2, 9, 20 };
   int nbBars = (int)history->nbBars;
   unsigned int c;
   int t;
   ErrorNumber e;

   for( t = TA_MATYPE_MIN; t <= TA_MATYPE_MAX; t++ )
   {
      for( c = 0; c < sizeof(period)/sizeof(period[0]); c++ )
      {
         e = disparity_form_cell( history->close, nbBars, (TA_MAType)t, period[c] );
         if( e != TA_TEST_PASS ) return e;
      }
   }
   return TA_TEST_PASS;
}

/* D: 200 fractional bars, then 200 zeros, period 20. A windowed average
 * leaves a rounding residue over a zero window that would answer -100; the
 * output there must be exactly 0.
 */
static ErrorNumber test_disparity_zero( void )
{
   static const TA_MAType windowed[] = { TA_MAType_SMA, TA_MAType_WMA,
                                         TA_MAType_TRIMA, TA_MAType_HMA };
   static TA_Real in[400], out[400];
   TA_Integer begIdx, nbElement;
   TA_RetCode retCode;
   unsigned int w;
   int i, nbZero;

   for( i = 0; i < 200; i++ )
      in[i] = 100.0 + 0.1 * (double)( ( i * 37 ) % 101 ) + 0.013 * (double)i;
   for( i = 200; i < 400; i++ )
      in[i] = 0.0;

   for( w = 0; w < sizeof(windowed)/sizeof(windowed[0]); w++ )
   {
      int lookback = TA_MA_Lookback( 20, windowed[w] );

      retCode = TA_DISPARITY( 0, 399, in, 20, windowed[w], &begIdx, &nbElement, out );
      if( retCode != TA_SUCCESS || begIdx != lookback || nbElement != 400 - lookback )
      {
         printf( "DISPARITY zero Fail [type %d]: rc=%d begIdx=%d nb=%d\n",
                 (int)windowed[w], (int)retCode, begIdx, nbElement );
         return TA_TESTUTIL_TFRR_BAD_RETCODE;
      }

      /* One bar short of a dead window: the average is not 0, so -100 exactly. */
      if( out[200 + lookback - 1 - begIdx] != -100.0 )
      {
         printf( "DISPARITY zero Fail [type %d] bar %d: got %.17g, expected -100\n",
                 (int)windowed[w], 200 + lookback - 1, out[200 + lookback - 1 - begIdx] );
         return TA_TESTUTIL_TFRR_BAD_CALCULATION;
      }

      nbZero = 0;
      for( i = 200 + lookback; i < 400; i++ )
      {
         nbZero++;
         if( out[i - begIdx] != 0.0 || signbit( out[i - begIdx] ) )
         {
            printf( "DISPARITY zero Fail [type %d] bar %d: got %.17g, expected 0\n",
                    (int)windowed[w], i, out[i - begIdx] );
            return TA_TESTUTIL_TFRR_BAD_CALCULATION;
         }
      }
      if( nbZero == 0 )
         return TA_TESTUTIL_TFRR_BAD_CALCULATION;

      if( server_verify_active() )
      {
         double optIn[2];
         optIn[0] = 20.0;
         optIn[1] = (double)windowed[w];
         {
            ErrorNumber e = server_verify( "DISPARITY", 0, 399, 400, retCode, begIdx, nbElement,
                                           (const TA_Real*[]){ in, NULL }, optIn, 2,
                                           (const TA_Real*[]){ out, NULL }, NULL );
            if( e != TA_TEST_PASS ) return e;
         }
      }
   }
   return TA_TEST_PASS;
}

/* E: period 1 is identically 0 and rejected; the lookback is the average's. */
static ErrorNumber test_disparity_param( void )
{
   static TA_Real in[50], out[50];
   TA_Integer begIdx, nbElement;
   TA_RetCode retCode;
   int i;

   for( i = 0; i < 50; i++ )
      in[i] = 10.0 + (double)i;

   retCode = TA_DISPARITY( 0, 49, in, 1, TA_MAType_SMA, &begIdx, &nbElement, out );
   if( retCode != TA_BAD_PARAM )
   {
      printf( "DISPARITY param Fail: period 1 returned %d, expected TA_BAD_PARAM\n", (int)retCode );
      return TA_TESTUTIL_TFRR_BAD_RETCODE;
   }
   if( TA_DISPARITY_Lookback( 20, TA_MAType_SMA ) != 19 ||
       TA_DISPARITY_Lookback( 25, TA_MAType_EMA ) != TA_MA_Lookback( 25, TA_MAType_EMA ) )
   {
      printf( "DISPARITY param Fail: lookback differs from TA_MA_Lookback\n" );
      return TA_TESTUTIL_TFRR_BAD_BEGIDX;
   }
   return TA_TEST_PASS;
}

typedef struct
{
   int period;
   TA_MAType maType;
   const TA_Real *close;
} DisparityRangeParam;

static TA_RetCode disparityRangeTestFunction( TA_Integer startIdx, TA_Integer endIdx,
                                              TA_Real *outputBuffer, TA_Integer *outputBufferInt,
                                              TA_Integer *outBegIdx, TA_Integer *outNbElement,
                                              TA_Integer *lookback, void *opaqueData,
                                              unsigned int outputNb, unsigned int *isOutputInteger )
{
   DisparityRangeParam *p = (DisparityRangeParam *)opaqueData;

   (void)outputNb;
   (void)outputBufferInt;
   *isOutputInteger = 0;

   *lookback = TA_DISPARITY_Lookback( p->period, p->maType );
   return TA_DISPARITY( startIdx, endIdx, p->close, p->period, p->maType,
                        outBegIdx, outNbElement, outputBuffer );
}

/* F: the last bits depend on startIdx through the running sum, hence a
 * tolerance and not bits.
 */
static ErrorNumber test_disparity_range( const TA_History *history )
{
   DisparityRangeParam param;
   ErrorNumber e;

   param.period = 20;
   param.maType = TA_MAType_SMA;
   param.close  = history->close;
   e = doRangeTestEx( disparityRangeTestFunction, TA_STABLE_EPSILON, TA_TEST_UNST_NONE,
                      (void *)&param, 1, 0 );
   if( e != TA_TEST_PASS ) return e;

   param.maType = TA_MAType_EMA;
   return doRangeTest( disparityRangeTestFunction, TA_FUNC_UNST_EMA,
                       (void *)&param, 1, 0 );
}
