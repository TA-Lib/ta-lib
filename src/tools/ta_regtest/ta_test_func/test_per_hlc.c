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
 *
 * Change history:
 *
 *  MMDDYY BY     Description
 *  -------------------------------------------------------------------
 *  112400 MF     First version.
 *  061904 MF     Add test to detect cumulative errors in CCI algorithm
 *                when some values were close to zero (epsilon).
 *  021106 MF     Add tests for ULTOSC.
 *  042206 MF     Add tests for NATR
 *  120507 MF     Add tests for ACCBANDS
 *  070626 MF,CC  Add uniform-input CCI regression test (issue #7 / SF bug #107):
 *                identical prices over the period must yield exactly 0.0, not a
 *                spurious value from dividing sub-epsilon floating-point residue.
 *
 */

/* Description:
 *
 *     Test functions which have the following characteristic:
 *      - the input arrays are high, low and close.
 *      - the only parameter is a period, if any
 *        (WAD, TYPPRICE and WCLPRICE take none).
 *
 */

/**** Headers ****/
#include <stdio.h>
#include <string.h>
#include <math.h>

#include "ta_test_priv.h"
#include "ta_test_func.h"
#include "ta_utility.h"
#include "ta_memory.h"
#include "server_verify.h"

/**** External functions declarations. ****/
/* None */

/**** External variables declarations. ****/
/* None */

/**** Global variables definitions.    ****/
/* None */

/**** Local declarations.              ****/
typedef enum {
TA_CCI_TEST,
TA_WILLR_TEST,
TA_ULTOSC_TEST,
TA_NATR_TEST,
TA_ACCBANDS_TEST,
TA_WAD_TEST,
TA_TYPPRICE_TEST,
TA_WCLPRICE_TEST
} TA_TestId;

typedef struct
{
   TA_Integer doRangeTestFlag;

   TA_TestId  theFunction;

   TA_Integer startIdx;
   TA_Integer endIdx;

   TA_Integer optInTimePeriod1;
   TA_Integer optInTimePeriod2;
   TA_Integer optInTimePeriod3;

   TA_RetCode expectedRetCode;

   TA_Integer oneOfTheExpectedOutRealIndex0;
   TA_Real    oneOfTheExpectedOutReal0;

   TA_Integer expectedBegIdx;
   TA_Integer expectedNbElement;
} TA_Test;

typedef struct
{
   const TA_Test *test;
   const TA_Real *high;
   const TA_Real *low;
   const TA_Real *close;
} TA_RangeTestParam;

/**** Local functions declarations.    ****/
static ErrorNumber do_test( const TA_History *history,
                            const TA_Test *test );

/**** Local variables definitions.     ****/

static TA_Test tableTest[] =
{
   /*****************/
   /* ACCBANDS TEST */
   /*****************/
   { 1, TA_ACCBANDS_TEST, 0, 251, 14, 0, 0, TA_SUCCESS,       0,  93.8575, 13,  252-13 },

   /****************/
   /* NATR TEST    */
   /****************/
   /* TODO Analyze further why NATR requires a very large unstable period.
    * for now, just disable range testing.
    */
   { 0, TA_NATR_TEST, 0, 251, 14, 0, 0, TA_SUCCESS,       0,  3.9321, 14,  252-14 },
   { 0, TA_NATR_TEST, 0, 251, 14, 0, 0, TA_SUCCESS,       1,  3.7576, 14,  252-14 },
   { 0, TA_NATR_TEST, 0, 251, 14, 0, 0, TA_SUCCESS,  252-15,  3.0229, 14,  252-14 },

   /****************/
   /* ULTOSC TEST  */
   /****************/
   { 0, TA_ULTOSC_TEST, 0, 251, 7, 14, 28, TA_SUCCESS,       0,   47.1713, 28,  252-28 },
   { 0, TA_ULTOSC_TEST, 0, 251, 7, 14, 28, TA_SUCCESS,       1,   46.2802, 28,  252-28 },
   { 1, TA_ULTOSC_TEST, 0, 251, 7, 14, 28, TA_SUCCESS,  252-29,   40.0854, 28,  252-28 },


   /****************/
   /* WILLR TEST   */
   /****************/
   { 0, TA_WILLR_TEST, 13, 251, 14, 0, 0, TA_SUCCESS,   1,   -66.9903,  13,  252-13 }, /* First Value */
   { 1, TA_WILLR_TEST,  0, 251, 14, 0, 0, TA_SUCCESS,   0,   -90.1943,  13,  252-13 },
   { 0, TA_WILLR_TEST,  0, 251, 14, 0, 0, TA_SUCCESS, 112,        0.0,  13,  252-13 },

   { 0, TA_WILLR_TEST,  24, 24, 14, 0, 0, TA_SUCCESS, 0,    -89.2857,  24,  1 },
   { 0, TA_WILLR_TEST,  25, 25, 14, 0, 0, TA_SUCCESS, 0,    -97.2602,  25,  1 },
   { 0, TA_WILLR_TEST,  26, 26, 14, 0, 0, TA_SUCCESS, 0,    -71.5482,  26,  1 },

   { 0, TA_WILLR_TEST, 251, 251, 14, 0, 0, TA_SUCCESS,      0,    -59.1515, 251,  1 },
   { 0, TA_WILLR_TEST,  14,  251, 14, 0, 0, TA_SUCCESS, 252-15,   -59.1515, 14,  252-14 },

   /****************/
   /*   CCI TEST  */
   /****************/

   /* KNOWN AND DELIBERATELY UNCOVERED: none of the CCI rows below can see which
    * KIND of zero guard cci.c uses. Degrading both TA_IS_ZERO_SCALED calls
    * there to the fixed-band TA_IS_ZERO leaves `ta_regtest --function=CCI`
    * entirely green -- measured, and the green was sabotage-proved (perturbing
    * cci.c's own 0.015 to 0.0151 turns this same invocation red at index 0,
    * 66.666 -> 66.225166, so the group does run CCI).
    *
    * No choice of test DATA closes it, for the reason test_kdj.c:211 records
    * about its small-magnitude leg: TA_IS_ZERO_SCALED is a RELATIVE dead-zone,
    * so the fired/not-fired ratio is invariant under rescaling and a fixed band
    * is indistinguishable from it at every magnitude. Separating the two
    * requires mutating the guard, which is a mutation test rather than a test
    * case -- costed and declined on issue #381. Do not "fix" this by adding a
    * differently-scaled series.
    */

   /* The following two should always be identical. */
   { 0, TA_CCI_TEST, 186,187,  2, 0, 0, TA_SUCCESS,   1, 0.0, 186,  2 },
   { 0, TA_CCI_TEST, 187,187,  2, 0, 0, TA_SUCCESS,   0, 0.0, 187,  1 },

   /* Test period 2, 5 and 11 */
   { 0, TA_CCI_TEST, 0, 251,  2, 0, 0, TA_SUCCESS,  0, 66.666, 1,  252-1 },
   { 1, TA_CCI_TEST, 0, 251,  5, 0, 0, TA_SUCCESS,  0, 18.857, 4,  252-4 },

   { 0, TA_CCI_TEST, 0, 251, 11, 0, 0, TA_SUCCESS,  0,   87.927,  10,  252-10 }, /* First Value */
   { 0, TA_CCI_TEST, 0, 251, 11, 0, 0, TA_SUCCESS,  1,   180.005, 10,  252-10 },
   { 0, TA_CCI_TEST, 0, 251, 11, 0, 0, TA_SUCCESS,  2,  143.5190963, 10,  252-10 },
   { 0, TA_CCI_TEST, 0, 251, 11, 0, 0, TA_SUCCESS,  3,  -113.8669783, 10,  252-10 },
   { 0, TA_CCI_TEST, 0, 251, 11, 0, 0, TA_SUCCESS,  4,  -111.064497, 10,  252-10 },
   { 0, TA_CCI_TEST, 0, 251, 11, 0, 0, TA_SUCCESS,  5,  -26.77393309, 10,  252-10 },
   { 0, TA_CCI_TEST, 0, 251, 11, 0, 0, TA_SUCCESS,  6,  -70.77933765, 10,  252-10 },
   { 0, TA_CCI_TEST, 0, 251, 11, 0, 0, TA_SUCCESS,  7,  -83.15662884, 10,  252-10 },
   { 0, TA_CCI_TEST, 0, 251, 11, 0, 0, TA_SUCCESS,  8,  -41.14421073, 10,  252-10 },
   { 0, TA_CCI_TEST, 0, 251, 11, 0, 0, TA_SUCCESS,  9,  -49.63059589, 10,  252-10 },
   { 0, TA_CCI_TEST, 0, 251, 11, 0, 0, TA_SUCCESS, 10,  -86.45142995, 10,  252-10 },
   { 0, TA_CCI_TEST, 0, 251, 11, 0, 0, TA_SUCCESS, 11,  -105.6275799, 10,  252-10 },
   { 0, TA_CCI_TEST, 0, 251, 11, 0, 0, TA_SUCCESS, 12,  -157.698269, 10,  252-10 },
   { 0, TA_CCI_TEST, 0, 251, 11, 0, 0, TA_SUCCESS, 13,  -190.5251436, 10,  252-10 },
   { 0, TA_CCI_TEST, 0, 251, 11, 0, 0, TA_SUCCESS, 14,  -142.8364298, 10,  252-10 },
   { 0, TA_CCI_TEST, 0, 251, 11, 0, 0, TA_SUCCESS, 15,  -122.4448056, 10,  252-10 },
   { 0, TA_CCI_TEST, 0, 251, 11, 0, 0, TA_SUCCESS, 16,  -79.95100041, 10,  252-10 },
   { 0, TA_CCI_TEST, 0, 251, 11, 0, 0, TA_SUCCESS, 17,  22.03829204, 10,  252-10 },
   { 0, TA_CCI_TEST, 0, 251, 11, 0, 0, TA_SUCCESS, 18,  7.765575065, 10,  252-10 },
   { 0, TA_CCI_TEST, 0, 251, 11, 0, 0, TA_SUCCESS, 19,  32.38905945, 10,  252-10 },
   { 0, TA_CCI_TEST, 0, 251, 11, 0, 0, TA_SUCCESS, 20,  -0.005587727, 10,  252-10 },
   { 0, TA_CCI_TEST, 0, 251, 11, 0, 0, TA_SUCCESS, 21,  43.84607294, 10,  252-10 },
   { 0, TA_CCI_TEST, 0, 251, 11, 0, 0, TA_SUCCESS, 22,  40.35152301, 10,  252-10 },
   { 0, TA_CCI_TEST, 0, 251, 11, 0, 0, TA_SUCCESS, 23,  92.89237535, 10,  252-10 },
   { 0, TA_CCI_TEST, 0, 251, 11, 0, 0, TA_SUCCESS, 24,  113.4778681, 10,  252-10 },
   { 1, TA_CCI_TEST, 0, 251, 11, 0, 0, TA_SUCCESS, 252-11,  -169.65514, 10,  252-10 }, /* Last Value */

   /************/
   /* WAD TEST */
   /************/
   /* No parameter; lookback 0, so the whole requested range comes back and
    * out[k] is the line at bar startIdx+k. Values recomputed independently
    * from the corpus arrays in test_data.c, not read back out of the
    * implementation.
    *
    * CHECK_EXPECTED_VALUE is adequate here, unlike for MARKETFI: its band is
    * an ABSOLUTE 0.01 and WAD spans [-20.73, 45.77] on this corpus. The
    * discriminating question is WHERE to pin, not how tightly.
    *
    * The flat arm of the three-way branch -- close exactly equal to the
    * previous close -- has two occurrences worth pinning, and random fuzz
    * doubles produce neither:
    *   - the seed bar, at every startIdx, since it is measured against
    *     itself. Turning `>` into `>=` makes it accumulate 0.75 instead of
    *     nothing, so out[0] stops being exactly 0.0 -- that golden is the
    *     cheapest guard in the table and is not decoration;
    *   - bar 101, the corpus's only pair of equal consecutive closes
    *     (close[101] == close[100] == 116.0). The same mutation shifts
    *     everything from there onward again, which is why goldens sit on
    *     both sides of it. */
   { 0, TA_WAD_TEST, 0, 251, 0, 0, 0, TA_SUCCESS,       0,    0.0,    0,  252 }, /* seed bar accumulates nothing */
   { 0, TA_WAD_TEST, 0, 251, 0, 0, 0, TA_SUCCESS,       1,    3.410,  0,  252 },
   { 0, TA_WAD_TEST, 0, 251, 0, 0, 0, TA_SUCCESS,      51,   -7.050,  0,  252 },
   { 0, TA_WAD_TEST, 0, 251, 0, 0, 0, TA_SUCCESS,     100,   23.675,  0,  252 }, /* just before the equal-close bar */
   { 0, TA_WAD_TEST, 0, 251, 0, 0, 0, TA_SUCCESS,     101,   23.675,  0,  252 }, /* the flat arm: unchanged */
   { 0, TA_WAD_TEST, 0, 251, 0, 0, 0, TA_SUCCESS,     125,   36.535,  0,  252 }, /* past it */
   { 1, TA_WAD_TEST, 0, 251, 0, 0, 0, TA_SUCCESS,     251,   -3.375,  0,  252 }, /* Last Value */

   /* Start-dependent: the accumulator restarts at startIdx, so a later start
    * is the same shape offset by a constant, never the same values. */
   { 0, TA_WAD_TEST, 100, 251, 0, 0, 0, TA_SUCCESS,      0,    0.0,  100, 152 },
   { 0, TA_WAD_TEST, 100, 251, 0, 0, 0, TA_SUCCESS,      1,    0.0,  100, 152 }, /* bar 101 again, now at the range head */
   { 0, TA_WAD_TEST, 251, 251, 0, 0, 0, TA_SUCCESS,      0,    0.0,  251, 1   },

   /******************/
   /* TYPPRICE TEST  */
   /******************/
   /* (H + L + C) / 3. No lookback, so outBegIdx is startIdx and out[k] is
    * the bar at startIdx + k. Hand arithmetic on the daily reference bars
    * in test_data.c (TA_SREF_{high,low,close}_daily_ref_0_PRIV), not read
    * back from the implementation. The checker allows 0.01, so a repeating
    * third is written to 4 decimals.
    *   bar 0:   (93.25 + 90.75 + 91.5) / 3 = 275.5 / 3 = 91.8333...
    *   bar 1:   (94.94 + 91.405 + 94.815) / 3 = 281.16 / 3 = 93.72
    *   bar 100: (116.87 + 112.62 + 116) / 3 = 345.49 / 3 = 115.1633...
    *   bar 251: (109.5 + 106.62 + 107.87) / 3 = 323.99 / 3 = 107.9966... */
   { 1, TA_TYPPRICE_TEST,   0, 251, 0, 0, 0, TA_SUCCESS,   0,  91.8333,   0, 252 },
   { 0, TA_TYPPRICE_TEST,   0, 251, 0, 0, 0, TA_SUCCESS,   1,  93.72,     0, 252 },
   { 0, TA_TYPPRICE_TEST,   0, 251, 0, 0, 0, TA_SUCCESS, 100, 115.1633,   0, 252 },
   { 0, TA_TYPPRICE_TEST,   0, 251, 0, 0, 0, TA_SUCCESS, 251, 107.9966,   0, 252 },
   { 0, TA_TYPPRICE_TEST, 251, 251, 0, 0, 0, TA_SUCCESS,   0, 107.9966, 251,   1 },

   /******************/
   /* WCLPRICE TEST  */
   /******************/
   /* (H + L + 2*C) / 4, same range shape as TYPPRICE. Same bars:
    *   bar 0:   (93.25 + 90.75 + 2*91.5) / 4 = 367 / 4 = 91.75
    *   bar 1:   (94.94 + 91.405 + 2*94.815) / 4 = 375.975 / 4 = 93.99375
    *   bar 100: (116.87 + 112.62 + 2*116) / 4 = 461.49 / 4 = 115.3725
    *   bar 251: (109.5 + 106.62 + 2*107.87) / 4 = 431.86 / 4 = 107.965 */
   { 1, TA_WCLPRICE_TEST,   0, 251, 0, 0, 0, TA_SUCCESS,   0,  91.75,     0, 252 },
   { 0, TA_WCLPRICE_TEST,   0, 251, 0, 0, 0, TA_SUCCESS,   1,  93.99375,  0, 252 },
   { 0, TA_WCLPRICE_TEST,   0, 251, 0, 0, 0, TA_SUCCESS, 100, 115.3725,   0, 252 },
   { 0, TA_WCLPRICE_TEST,   0, 251, 0, 0, 0, TA_SUCCESS, 251, 107.965,    0, 252 },
   { 0, TA_WCLPRICE_TEST, 251, 251, 0, 0, 0, TA_SUCCESS,   0, 107.965,  251,   1 }
};

#define NB_TEST (sizeof(tableTest)/sizeof(TA_Test))

/* Issue #7 / SF bug 107: with identical prices over the period, CCI is 0/0.
 * Sub-epsilon FP residue used to slip past the exact "!= 0.0" guard and divide
 * into a spurious ~66.67; TA_IS_ZERO now returns 0.0. Cross-checks all backends
 * under --codegen.
 *
 * The window average is a running sum (#560): a flat window must still answer
 * 0.0 after a bar orders of magnitude larger has left it, through a spike or a
 * level drop, in batch and through Update. */
static ErrorNumber test_cci_uniform_zero( void )
{
   static const int periods[] = { 5, 8, 14, 30 };
   enum { NB_BARS = 100, NB_SHAPES = 3 };
   TA_Real high[NB_BARS], low[NB_BARS], close[NB_BARS], out[NB_BARS];
   TA_Integer outBegIdx, outNbElement;
   TA_RetCode retCode;
   int k, i, shape, flatFrom;

   for( shape = 0; shape < NB_SHAPES; shape++ )
   for( k = 0; k < (int)(sizeof(periods)/sizeof(periods[0])); k++ )
   {
      int period = periods[k];

      /* 0: flat throughout. 1: one tick 1e5x the level. 2: a choppy stretch
       * near 1000, then flat at 1.01. flatFrom is the first bar whose whole
       * window is flat. */
      for( i = 0; i < NB_BARS; i++ )
      {
         if( shape == 0 )      close[i] = 1.1;
         else if( shape == 1 ) close[i] = (i == 14) ? 101.37*1e5 : 101.37;
         else                  close[i] = (i < 42) ? 1000.0 + (double)((i*37)%101) : 1.01;
         high[i] = low[i] = close[i];
      }
      flatFrom = (shape == 0) ? period-1 : (shape == 1) ? 14+period : 42+period-1;

      retCode = TA_CCI( 0, NB_BARS-1, high, low, close, period,
                        &outBegIdx, &outNbElement, out );
      if( retCode != TA_SUCCESS )
      {
         printf( "Fail: CCI uniform input returned retCode=%d (period %d)\n",
                 (int)retCode, period );
         return TA_TESTUTIL_TFRR_BAD_RETCODE;
      }

      for( i = flatFrom-outBegIdx; i < outNbElement; i++ )
      {
         if( out[i] != 0.0 )
         {
            printf( "Fail: CCI flat window shape %d period %d out[%d]=%.17g, expected 0.0 "
                    "(issue #7 / SF bug #107)\n", shape, period, i, out[i] );
            return TA_TESTUTIL_TFRR_BAD_CALCULATION;
         }
      }

      {
         TA_CCI_Stream *stream;
         TA_Real v;
         retCode = TA_CCI_Open( &stream, high, low, close, period, period, &v );
         if( retCode != TA_SUCCESS )
         {
            printf( "Fail: CCI_Open returned retCode=%d (period %d)\n", (int)retCode, period );
            return TA_TESTUTIL_TFRR_BAD_RETCODE;
         }
         for( i = period; i < NB_BARS; i++ )
         {
            retCode = TA_CCI_Update( stream, high[i], low[i], close[i], &v );
            if( retCode != TA_SUCCESS )
            {
               printf( "Fail: CCI_Update returned retCode=%d (period %d bar %d)\n",
                       (int)retCode, period, i );
               TA_CCI_Close( stream );
               return TA_TESTUTIL_TFRR_BAD_RETCODE;
            }
            if( i >= flatFrom && v != 0.0 )
            {
               printf( "Fail: CCI_Update flat window shape %d period %d bar %d = %.17g, "
                       "expected 0.0\n", shape, period, i, v );
               TA_CCI_Close( stream );
               return TA_TESTUTIL_TFRR_BAD_CALCULATION;
            }
         }
         TA_CCI_Close( stream );
      }

      if( server_verify_active() )
      {
         ErrorNumber errNb = server_verify( "CCI", 0, NB_BARS-1, NB_BARS,
                                retCode, outBegIdx, outNbElement,
                                (const TA_Real*[]){ high, low, close, NULL },
                                (double[]){ (double)period }, 1,
                                (const TA_Real*[]){ out, NULL }, NULL );
         if( errNb != TA_TEST_PASS )
            return errNb;
      }
   }

   return TA_TEST_PASS;
}


/* The running sum's two safeguards, each by a shape only it handles (#560).
 * A drop too shallow to rebuild on the sum's peak, over a long period, leaves
 * enough rounding that an identical-price window reads as a spread unless the
 * sum is rebuilt once the window is flat. A spike far above the level leaves
 * rounding that skews the ordinary windows after it unless the sum is rebuilt
 * once it falls from its peak: there, a call started after the spike must
 * agree. */
static ErrorNumber test_cci_running_sum( void )
{
   enum { P_LONG = 1000, PRE = 1865, NB_LONG = PRE+P_LONG+20, NB_SPIKE = 200 };
   static const int periods[] = { 5, 14, 30 };
   static TA_Real price[NB_LONG], out[NB_LONG], out2[NB_LONG];
   TA_Integer outBegIdx, outNbElement, outBegIdx2, outNbElement2;
   TA_RetCode retCode;
   int i, k;

   for( i = 0; i < NB_LONG; i++ )
      price[i] = (i < PRE) ? 1.25 + (double)((i*7)%17)*0.01 : 1.0;

   retCode = TA_CCI( 0, NB_LONG-1, price, price, price, P_LONG,
                     &outBegIdx, &outNbElement, out );
   if( retCode != TA_SUCCESS )
   {
      printf( "Fail: CCI long period returned retCode=%d\n", (int)retCode );
      return TA_TESTUTIL_TFRR_BAD_RETCODE;
   }
   for( i = PRE+P_LONG-1-outBegIdx; i < outNbElement; i++ )
   {
      if( out[i] != 0.0 )
      {
         printf( "Fail: CCI period %d flat window out[%d]=%.17g, expected 0.0\n",
                 P_LONG, i, out[i] );
         return TA_TESTUTIL_TFRR_BAD_CALCULATION;
      }
   }

   for( k = 0; k < (int)(sizeof(periods)/sizeof(periods[0])); k++ )
   {
      int period = periods[k];
      int start = 20+period;

      for( i = 0; i < NB_SPIKE; i++ )
         price[i] = 100.0 + (double)((i*37)%101)*0.01;
      price[20] *= 1e7;

      retCode = TA_CCI( 0, NB_SPIKE-1, price, price, price, period,
                        &outBegIdx, &outNbElement, out );
      if( retCode == TA_SUCCESS )
         retCode = TA_CCI( start, NB_SPIKE-1, price, price, price, period,
                           &outBegIdx2, &outNbElement2, out2 );
      if( retCode != TA_SUCCESS )
      {
         printf( "Fail: CCI spike returned retCode=%d (period %d)\n", (int)retCode, period );
         return TA_TESTUTIL_TFRR_BAD_RETCODE;
      }
      for( i = 0; i < outNbElement2; i++ )
      {
         double a = out[outBegIdx2-outBegIdx+i];
         if( fabs(a-out2[i]) > 1e-9 )
         {
            printf( "Fail: CCI period %d bar %d after a spike: %.17g from bar 0, "
                    "%.17g from bar %d\n", period, outBegIdx2+i, a, out2[i], start );
            return TA_TESTUTIL_TFRR_BAD_CALCULATION;
         }
      }
   }

   return TA_TEST_PASS;
}


/* A flat window at a long period is 0, in batch and through Update (#747).
 * The price must sum inexactly: 100.0 passes at any period. */
static ErrorNumber test_cci_long_flat( void )
{
   enum { MOVING = 30, NB_MAX = MOVING+1000+100 };
   static const struct { double price; int period; } cases[] = {
      { 1.506, 365 }, { 0.994, 500 }, { 10.1, 1000 }
   };
   static TA_Real high[NB_MAX], low[NB_MAX], close[NB_MAX], out[NB_MAX], out2[NB_MAX];
   TA_Integer outBegIdx, outNbElement, outBegIdx2, outNbElement2;
   TA_RetCode retCode;
   TA_CCI_Stream *stream;
   TA_Real v;
   int k, i, nbBars, flatFrom;

   for( k = 0; k < (int)(sizeof(cases)/sizeof(cases[0])); k++ )
   {
      int period = cases[k].period;
      nbBars = MOVING+period+100;
      flatFrom = MOVING+period-1;
      for( i = 0; i < nbBars; i++ )
      {
         close[i] = (i < MOVING) ? cases[k].price + (double)((i*37)%101)*0.01 : cases[k].price;
         high[i] = low[i] = close[i];
      }

      retCode = TA_CCI( 0, nbBars-1, high, low, close, period,
                        &outBegIdx, &outNbElement, out );
      if( retCode != TA_SUCCESS )
      {
         printf( "Fail: CCI long flat returned retCode=%d (period %d)\n", (int)retCode, period );
         return TA_TESTUTIL_TFRR_BAD_RETCODE;
      }
      for( i = flatFrom-outBegIdx; i < outNbElement; i++ )
      {
         if( out[i] != 0.0 )
         {
            printf( "Fail: CCI price %g period %d flat window out[%d]=%.17g, expected 0.0 (#747)\n",
                    cases[k].price, period, i, out[i] );
            return TA_TESTUTIL_TFRR_BAD_CALCULATION;
         }
      }

      /* A first window already flat: the run is counted back from startIdx. */
      retCode = TA_CCI( flatFrom+10, nbBars-1, high, low, close, period,
                        &outBegIdx2, &outNbElement2, out2 );
      if( retCode != TA_SUCCESS || outNbElement2 < 1 || out2[0] != 0.0 )
      {
         printf( "Fail: CCI price %g period %d from a flat first window retCode=%d out[0]=%.17g, "
                 "expected 0.0 (#747)\n", cases[k].price, period, (int)retCode,
                 outNbElement2 > 0 ? out2[0] : 0.0 );
         return TA_TESTUTIL_TFRR_BAD_CALCULATION;
      }

      retCode = TA_CCI_Open( &stream, high, low, close, period, period, &v );
      if( retCode != TA_SUCCESS )
      {
         printf( "Fail: CCI_Open returned retCode=%d (period %d)\n", (int)retCode, period );
         return TA_TESTUTIL_TFRR_BAD_RETCODE;
      }
      for( i = period; i < nbBars; i++ )
      {
         TA_Real peeked = 1.0;
         retCode = TA_CCI_Peek( stream, high[i], low[i], close[i], &peeked );
         if( retCode == TA_SUCCESS )
            retCode = TA_CCI_Update( stream, high[i], low[i], close[i], &v );
         if( retCode != TA_SUCCESS || (i >= flatFrom && (v != 0.0 || peeked != 0.0)) )
         {
            printf( "Fail: CCI_Peek/Update price %g period %d bar %d retCode=%d peek %.17g "
                    "update %.17g, expected 0.0 (#747)\n", cases[k].price, period, i,
                    (int)retCode, peeked, v );
            TA_CCI_Close( stream );
            return TA_TESTUTIL_TFRR_BAD_CALCULATION;
         }
      }
      TA_CCI_Close( stream );

      if( server_verify_active() )
      {
         ErrorNumber errNb = server_verify( "CCI", 0, nbBars-1, nbBars,
                                TA_SUCCESS, outBegIdx, outNbElement,
                                (const TA_Real*[]){ high, low, close, NULL },
                                (double[]){ (double)period }, 1,
                                (const TA_Real*[]){ out, NULL }, NULL );
         if( errNb != TA_TEST_PASS )
            return errNb;
      }
   }

   return TA_TEST_PASS;
}

/* Issue #762: on a window of one price the three ACCBANDS are that price,
 * after any realistic move before it. One flat bar in a moving window changes
 * nothing. */
static ErrorNumber test_accbands_flat_price( void )
{
   enum { NB = 400, FLAT = 130, ONE = 60 };
   static const double prices[] = { 0.0001, 0.07, 1.1, 10.1, 4321.07 };
   static const int periods[] = { 5, 14, 20, 50 };
   static TA_Real h[NB], l[NB], c[NB], up[NB], mid[NB], lo[NB], sma[NB];
   TA_ACCBANDS_Stream *stream;
   TA_Integer b, nb, sb, snb;
   TA_Real u, m, d, pu, pm, pd;
   TA_RetCode rc;
   ErrorNumber e;
   int p, q, i, moved, nbRounded[2] = { 0, 0 };

   for( p = 0; p < (int)( sizeof(prices)/sizeof(prices[0]) ); p++ )
   for( q = 0; q < (int)( sizeof(periods)/sizeof(periods[0]) ); q++ )
   for( moved = 0; moved < 2; moved++ )
   {
      const double x = prices[p];
      const int period = periods[q], first = moved ? FLAT : 0;
      for( i = 0; i < NB; i++ )
      {
         c[i] = i < first ? x*( 1.0 + 0.01*( (i*37)%11 - 4 ) ) : x;
         h[i] = i < first && i != ONE ? c[i]*1.01 : c[i];
         l[i] = i < first && i != ONE ? c[i]*0.99 : c[i];
      }
      rc = TA_ACCBANDS( 0, NB-1, h, l, c, period, &b, &nb, up, mid, lo );
      if( rc == TA_SUCCESS )
         rc = TA_SMA( 0, NB-1, c, period, &sb, &snb, sma );
      if( rc != TA_SUCCESS || sb != b || snb != nb )
         return TA_TESTUTIL_TFRR_BAD_RETCODE;
      for( i = 0; i < nb; i++ )
      {
         if( b+i < first+period-1 )
         {
            if( mid[i] != sma[i] || up[i] <= mid[i] || lo[i] >= mid[i] )
               break;
            continue;
         }
         if( sma[i] != x )
            nbRounded[moved]++;
         if( up[i] != x || mid[i] != x || lo[i] != x )
            break;
      }
      if( i < nb )
      {
         printf( "Fail: ACCBANDS flat price %g period %d moved %d bar %d: bands %.17g %.17g %.17g\n",
                 x, period, moved, b+i, up[i], mid[i], lo[i] );
         return TA_TESTUTIL_TFRR_BAD_CALCULATION;
      }

      rc = TA_ACCBANDS_Open( &stream, h, l, c, b+1, period, &u, &m, &d );
      if( rc != TA_SUCCESS )
         return TA_TESTUTIL_TFRR_BAD_RETCODE;
      for( i = 0; i < nb; i++ )
      {
         if( i > 0 )
         {
            rc = TA_ACCBANDS_Peek( stream, h[b+i], l[b+i], c[b+i], &pu, &pm, &pd );
            if( rc == TA_SUCCESS )
               rc = TA_ACCBANDS_Update( stream, h[b+i], l[b+i], c[b+i], &u, &m, &d );
            if( rc != TA_SUCCESS || pu != u || pm != m || pd != d )
               break;
         }
         if( u != up[i] || m != mid[i] || d != lo[i] )
            break;
      }
      TA_ACCBANDS_Close( stream );
      if( i < nb )
      {
         printf( "Fail: ACCBANDS flat price %g period %d bar %d: stream %.17g batch %.17g\n",
                 x, period, b+i, m, mid[i] );
         return TA_TESTUTIL_TFRR_BAD_CALCULATION;
      }

      if( server_verify_active() )
      {
         e = server_verify( "ACCBANDS", 0, NB-1, NB, TA_SUCCESS, b, nb,
                            (const TA_Real*[]){ h, l, c, NULL },
                            (double[]){ (double)period }, 1,
                            (const TA_Real*[]){ up, mid, lo, NULL }, NULL );
         if( e != TA_TEST_PASS )
            return e;
      }
   }
   if( nbRounded[0] == 0 || nbRounded[1] == 0 )
   {
      printf( "Fail: ACCBANDS flat price: the average never left the price\n" );
      return TA_TESTUTIL_TFRR_BAD_CALCULATION;
   }
   return TA_TEST_PASS;
}

/* Issue #762 on flat runs that start and end at every distance from the bars the
 * batch search samples: the fill, the stream, TA_S_ and a call into its own
 * inputs all answer batch's bits. */
static ErrorNumber test_accbands_flat_runs( void )
{
   enum { NB = 6000 };
   static float fh[NB], fl[NB], fc[NB];
   static TA_Real in[3][NB], o[3][NB], f[3][NB], a[3][NB];
   static const int sets[] = { 2, 3, 7, 20 };
   unsigned int seed = 762;
   int s, i, k, t, left = 0, flat = 0, nbFlat = 0;
   float x = 10.1f, w = 0.0f;
   TA_ACCBANDS_Stream *stream;
   TA_Integer b, nb, b2, nb2;
   TA_Real u, m, d;
   TA_RetCode rc;

   for( s = 0; s < (int)( sizeof(sets)/sizeof(sets[0]) ); s++ )
   {
      for( i = 0; i < NB; i++ )
      {
         seed = seed*1103515245u + 12345u;
         if( left-- <= 0 )
         {
            flat = !flat;
            left = flat ? sets[s] + (int)( (seed>>16)%5 ) : (int)( (seed>>16)%7 );
         }
         if( !flat || i == 0 )
         {
            x = 10.1f + 0.01f*(float)( (seed>>16)%100 );
            w = 0.01f*(float)( 1 + (seed>>8)%5 );
         }
         fc[i] = x;
         fh[i] = flat ? x : x+w;
         fl[i] = flat ? x : x-w;
         in[0][i] = fh[i];
         in[1][i] = fl[i];
         in[2][i] = fc[i];
      }
      rc = TA_ACCBANDS( 0, NB-1, in[0], in[1], in[2], sets[s], &b, &nb, o[0], o[1], o[2] );
      if( rc != TA_SUCCESS || nb < NB/2 )
         return TA_TESTUTIL_TFRR_BAD_RETCODE;
      for( i = 0; i < nb; i++ )
         nbFlat += o[0][i] == in[2][b+i] && o[1][i] == in[2][b+i] && o[2][i] == in[2][b+i];

      rc = TA_S_ACCBANDS( 0, NB-1, fh, fl, fc, sets[s], &b2, &nb2, f[0], f[1], f[2] );
      for( k = 0; k < 3; k++ )
         if( rc != TA_SUCCESS || nb2 != nb || memcmp( f[k], o[k], nb*sizeof(TA_Real) ) != 0 )
         {
            printf( "Fail: ACCBANDS flat runs period %d: TA_S_ differs from batch\n", sets[s] );
            return TA_TESTUTIL_TFRR_BAD_CALCULATION;
         }

      stream = NULL;
      rc = TA_ACCBANDS_OpenAndFill( &stream, in[0], in[1], in[2], NB, sets[s], &b2, &nb2, f[0], f[1], f[2] );
      TA_ACCBANDS_Close( stream );
      for( k = 0; k < 3; k++ )
         if( rc != TA_SUCCESS || nb2 != nb || memcmp( f[k], o[k], nb*sizeof(TA_Real) ) != 0 )
         {
            printf( "Fail: ACCBANDS flat runs period %d: OpenAndFill differs from batch\n", sets[s] );
            return TA_TESTUTIL_TFRR_BAD_CALCULATION;
         }

      stream = NULL;
      rc = TA_ACCBANDS_Open( &stream, in[0], in[1], in[2], b+1, sets[s], &u, &m, &d );
      for( i = 0; rc == TA_SUCCESS && i < nb; i++ )
      {
         if( i > 0 )
            rc = TA_ACCBANDS_Update( stream, in[0][b+i], in[1][b+i], in[2][b+i], &u, &m, &d );
         if( u != o[0][i] || m != o[1][i] || d != o[2][i] )
            break;
      }
      TA_ACCBANDS_Close( stream );
      if( i < nb )
      {
         printf( "Fail: ACCBANDS flat runs period %d bar %d: stream %.17g batch %.17g rc=%d\n", sets[s], (int)b+i, m, o[1][i], (int)rc );
         return TA_TESTUTIL_TFRR_BAD_CALCULATION;
      }

      /* Output k lands on input (k+t)%3. */
      for( t = 0; t < 3; t++ )
      {
         memcpy( a, in, sizeof(a) );
         rc = TA_ACCBANDS( 0, NB-1, a[0], a[1], a[2], sets[s], &b2, &nb2, a[t], a[(1+t)%3], a[(2+t)%3] );
         for( k = 0; k < 3; k++ )
            if( rc != TA_SUCCESS || nb2 != nb || memcmp( a[(k+t)%3], o[k], nb*sizeof(TA_Real) ) != 0 )
            {
               printf( "Fail: ACCBANDS flat runs period %d: output %d on input %d differs\n", sets[s], k, (k+t)%3 );
               return TA_TESTUTIL_TFRR_BAD_CALCULATION;
            }
      }
   }
   /* One flat window alone, at every distance from the sampled bars. */
   for( s = 40; s < 60; s++ )
   {
      enum { SHORT = 100, PERIOD = 7 };
      for( i = 0; i < SHORT; i++ )
      {
         flat = i >= s && i < s+PERIOD;
         in[2][i] = flat ? 10.1 : 10.0 + 0.01*(double)( (i*37)%23 );
         in[0][i] = in[2][i] + ( flat ? 0.0 : 0.02 );
         in[1][i] = in[2][i] - ( flat ? 0.0 : 0.03 );
      }
      rc = TA_ACCBANDS( 0, SHORT-1, in[0], in[1], in[2], PERIOD, &b, &nb, o[0], o[1], o[2] );
      i = s+PERIOD-1-b;
      if( rc != TA_SUCCESS || o[0][i] != 10.1 || o[1][i] != 10.1 || o[2][i] != 10.1 )
      {
         printf( "Fail: ACCBANDS flat runs: a lone flat window at bar %d has bands %.17g %.17g %.17g\n",
                 s, o[0][i], o[1][i], o[2][i] );
         return TA_TESTUTIL_TFRR_BAD_CALCULATION;
      }
   }
   if( nbFlat < NB/20 )
   {
      printf( "Fail: ACCBANDS flat runs: only %d bars on their price\n", nbFlat );
      return TA_TESTUTIL_TFRR_BAD_CALCULATION;
   }
   return TA_TEST_PASS;
}


/* Typical prices equal on paper but an ulp apart, at a long period: a bar of
 * one price alternating with a bar whose high and low straddle it. Keep the
 * highs and lows literal: computed as price+d, they no longer test the scan. */
static ErrorNumber test_cci_near_flat( void )
{
   enum { NB_MAX = 2000+100 };
   static const struct { double price, high, low; int period; } cases[] = {
      { 10.1, 10.13, 10.07, 1000 }, { 3.07, 3.1, 3.04, 1000 }, { 3.07, 3.1, 3.04, 2000 }
   };
   static TA_Real high[NB_MAX], low[NB_MAX], close[NB_MAX], out[NB_MAX];
   TA_Integer outBegIdx, outNbElement;
   TA_RetCode retCode;
   TA_CCI_Stream *stream;
   TA_Real v;
   int k, i, nbBars;

   for( k = 0; k < (int)(sizeof(cases)/sizeof(cases[0])); k++ )
   {
      int period = cases[k].period;
      nbBars = period+100;
      for( i = 0; i < nbBars; i++ )
      {
         close[i] = cases[k].price;
         high[i] = (i%2) ? cases[k].high : cases[k].price;
         low[i] = (i%2) ? cases[k].low : cases[k].price;
      }

      retCode = TA_CCI( 0, nbBars-1, high, low, close, period,
                        &outBegIdx, &outNbElement, out );
      if( retCode != TA_SUCCESS )
      {
         printf( "Fail: CCI near flat returned retCode=%d (period %d)\n", (int)retCode, period );
         return TA_TESTUTIL_TFRR_BAD_RETCODE;
      }
      for( i = 0; i < outNbElement; i++ )
      {
         if( out[i] != 0.0 )
         {
            printf( "Fail: CCI price %g period %d near-flat window out[%d]=%.17g, expected 0.0\n",
                    cases[k].price, period, i, out[i] );
            return TA_TESTUTIL_TFRR_BAD_CALCULATION;
         }
      }

      retCode = TA_CCI_Open( &stream, high, low, close, period, period, &v );
      if( retCode != TA_SUCCESS || v != 0.0 )
      {
         printf( "Fail: CCI_Open near flat returned retCode=%d value %.17g (period %d)\n",
                 (int)retCode, v, period );
         if( retCode == TA_SUCCESS )
            TA_CCI_Close( stream );
         return TA_TESTUTIL_TFRR_BAD_RETCODE;
      }
      for( i = period; i < nbBars; i++ )
      {
         TA_Real peeked = 1.0;
         retCode = TA_CCI_Peek( stream, high[i], low[i], close[i], &peeked );
         if( retCode == TA_SUCCESS )
            retCode = TA_CCI_Update( stream, high[i], low[i], close[i], &v );
         if( retCode != TA_SUCCESS || v != 0.0 || peeked != 0.0 )
         {
            printf( "Fail: CCI_Peek/Update near flat price %g period %d bar %d retCode=%d "
                    "peek %.17g update %.17g, expected 0.0\n", cases[k].price, period, i,
                    (int)retCode, peeked, v );
            TA_CCI_Close( stream );
            return TA_TESTUTIL_TFRR_BAD_CALCULATION;
         }
      }
      TA_CCI_Close( stream );

      if( server_verify_active() )
      {
         ErrorNumber errNb = server_verify( "CCI", 0, nbBars-1, nbBars,
                                TA_SUCCESS, outBegIdx, outNbElement,
                                (const TA_Real*[]){ high, low, close, NULL },
                                (double[]){ (double)period }, 1,
                                (const TA_Real*[]){ out, NULL }, NULL );
         if( errNb != TA_TEST_PASS )
            return errNb;
      }
   }

   /* A ramp whose every step is inside the band, at an odd period: the slot
    * Peek's bar replaces is many steps from it, so a Peek that reads that slot
    * instead of its own bar answers otherwise than Update.
    */
   {
      enum { RAMP_PERIOD = 31, RAMP_BARS = 400 };
      high[0] = 10.1;
      for( i = 1; i < RAMP_BARS; i++ )
         high[i] = high[i-1]*(1+0.9e-14);
      retCode = TA_CCI_Open( &stream, high, high, high, RAMP_PERIOD, RAMP_PERIOD, &v );
      if( retCode != TA_SUCCESS )
      {
         printf( "Fail: CCI_Open ramp returned retCode=%d\n", (int)retCode );
         return TA_TESTUTIL_TFRR_BAD_RETCODE;
      }
      for( i = RAMP_PERIOD; i < RAMP_BARS; i++ )
      {
         TA_Real peeked;
         retCode = TA_CCI_Peek( stream, high[i], high[i], high[i], &peeked );
         if( retCode == TA_SUCCESS )
            retCode = TA_CCI_Update( stream, high[i], high[i], high[i], &v );
         if( retCode != TA_SUCCESS || memcmp(&peeked, &v, sizeof(v)) != 0 )
         {
            printf( "Fail: CCI_Peek/Update ramp bar %d retCode=%d peek %.17g update %.17g\n",
                    i, (int)retCode, peeked, v );
            TA_CCI_Close( stream );
            return TA_TESTUTIL_TFRR_BAD_CALCULATION;
         }
      }
      TA_CCI_Close( stream );

      if( server_verify_active() )
      {
         retCode = TA_CCI( 0, RAMP_BARS-1, high, high, high, RAMP_PERIOD,
                           &outBegIdx, &outNbElement, out );
         if( retCode != TA_SUCCESS )
            return TA_TESTUTIL_TFRR_BAD_RETCODE;
         {
            ErrorNumber errNb = server_verify( "CCI", 0, RAMP_BARS-1, RAMP_BARS,
                                   TA_SUCCESS, outBegIdx, outNbElement,
                                   (const TA_Real*[]){ high, high, high, NULL },
                                   (double[]){ (double)RAMP_PERIOD }, 1,
                                   (const TA_Real*[]){ out, NULL }, NULL );
            if( errNb != TA_TEST_PASS )
               return errNb;
         }
      }
   }

   return TA_TEST_PASS;
}


/* A one-cent move at the longest period is not flat: a band wide enough for
 * the average's residue there zeroes it, in batch and through Update. */
static ErrorNumber test_cci_long_tick( void )
{
   enum { PERIOD = 100000, NB = PERIOD+20, MOVED = PERIOD+5 };
   static TA_Real high[NB], low[NB], close[NB], out[NB];
   TA_Integer outBegIdx, outNbElement;
   TA_RetCode retCode;
   TA_CCI_Stream *stream;
   TA_Real v;
   int i;

   for( i = 0; i < NB; i++ )
      high[i] = low[i] = close[i] = 6000.13;
   close[MOVED] = 6000.14;

   retCode = TA_CCI( 0, NB-1, high, low, close, PERIOD, &outBegIdx, &outNbElement, out );
   if( retCode != TA_SUCCESS || outBegIdx != PERIOD-1 || outNbElement != NB-PERIOD+1 )
   {
      printf( "Fail: CCI long tick retCode=%d outBegIdx=%d outNbElement=%d\n",
              (int)retCode, (int)outBegIdx, (int)outNbElement );
      return TA_TESTUTIL_TFRR_BAD_RETCODE;
   }
   /* Exact on every bar after the move, whatever its size: -N/(0.03*(N-1)). */
   for( i = MOVED+1-outBegIdx; i < outNbElement; i++ )
   {
      if( fabs(out[i] + PERIOD/(0.03*(PERIOD-1))) > 1e-3 )
      {
         printf( "Fail: CCI long tick out[%d]=%.17g, expected about %.6g\n", i, out[i],
                 -PERIOD/(0.03*(PERIOD-1)) );
         return TA_TESTUTIL_TFRR_BAD_CALCULATION;
      }
   }

   retCode = TA_CCI_Open( &stream, high, low, close, PERIOD, PERIOD, &v );
   if( retCode != TA_SUCCESS )
   {
      printf( "Fail: CCI_Open long tick returned retCode=%d\n", (int)retCode );
      return TA_TESTUTIL_TFRR_BAD_RETCODE;
   }
   for( i = PERIOD; i < NB; i++ )
   {
      retCode = TA_CCI_Update( stream, high[i], low[i], close[i], &v );
      if( retCode != TA_SUCCESS || v != out[i-outBegIdx] )
      {
         printf( "Fail: CCI_Update long tick bar %d retCode=%d update %.17g batch %.17g\n",
                 i, (int)retCode, v, out[i-outBegIdx] );
         TA_CCI_Close( stream );
         return TA_TESTUTIL_TFRR_BAD_CALCULATION;
      }
   }
   TA_CCI_Close( stream );

   return TA_TEST_PASS;
}


/* Issue #395: CCI divided by `0.015*meanDeviation` while its guard tested only
 * the deviation. The guard's band is RELATIVE (TA_EPSILON*|average|) and the
 * product's underflow is ABSOLUTE, so below |average| ~ 1.6e-308 the band admits
 * a deviation whose scaled copy is exactly 0.0, and the division returned
 * +/-Inf under TA_SUCCESS -- which `cci.yaml` does not declare and
 * `checkExpectedValue` rejects outright.
 *
 * Testing the divisor makes such a window degenerate, so it takes the same 0.0
 * arm an identical-price window does. That is the whole contract here: finite,
 * and the documented flat answer.
 *
 * Keep all four fixture conditions -- period 2, H==L==C, even multiples of
 * 2^-1074, consecutive bars distinct -- or the product stops underflowing and
 * the leg silently stops discriminating. Pre-fix every bar came back +/-Inf. */
static ErrorNumber test_cci_subnormal_finite( void )
{
   const int nbBars = 40;
   TA_Real high[40], low[40], close[40], out[40];
   TA_Integer outBegIdx, outNbElement;
   TA_RetCode retCode;
   double ulp, base;
   int i;

   ulp = ldexp( 1.0, -1074 );
   if( !( ulp > 0.0 ) || !( ulp * 2.0 > 0.0 ) )
   {
      /* A host flushing subnormals to zero cannot construct the case at all.
       * Say so rather than passing silently. */
      printf( "Skipped: CCI subnormal test (this host flushes subnormals)\n" );
      return TA_TEST_PASS;
   }

   base = 1000.0 * ulp;
   for( i = 0; i < nbBars; i++ )
      high[i] = low[i] = close[i] = (i & 1) ? base + 2.0*ulp : base;

   retCode = TA_CCI( 0, nbBars-1, high, low, close, 2,
                     &outBegIdx, &outNbElement, out );
   if( retCode != TA_SUCCESS || outNbElement != nbBars-1 )
   {
      printf( "Fail: CCI subnormal input retCode=%d nbElement=%d\n",
              (int)retCode, (int)outNbElement );
      return TA_TESTUTIL_TFRR_BAD_RETCODE;
   }

   for( i = 0; i < outNbElement; i++ )
   {
      if( !isfinite( out[i] ) || out[i] != 0.0 )
      {
         printf( "Fail: CCI subnormal out[%d]=%.17g, expected 0 (#395)\n",
                 i, out[i] );
         return TA_TESTUTIL_TFRR_BAD_CALCULATION;
      }
   }

   return TA_TEST_PASS;
}


/* Issue #395: WILLR hoisted `(highest-lowest)/-100.0` and guarded that, so the
 * guard tested a scaled copy of the divisor rather than the divisor, and the
 * pre-scaling cost the endpoint exactness that keeps %R inside its documented
 * range. Three independent consequences, one per group of legs below.
 *
 * Each leg names what reintroducing the defect does to it, because none of them
 * is reachable from the reference corpus alone: legs 1-2 fail on the hoist,
 * leg 3 on the hoist's underflow, leg 4 on removing the clamp, leg 5 on going
 * back to an exact `!= 0.0` band. */
static ErrorNumber test_willr_bound( const TA_History *history )
{
   TA_Real out[300], high[8], low[8], close[8];
   TA_Integer outBegIdx, outNbElement;
   TA_RetCode retCode;
   double tiny;
   int period, i;

   /* 1: a close sitting on the window low is exactly -100, not one ulp past it.
    * Bar 47 closes on its own low under bar 46's high, so period 2 puts it
    * there. Pre-fix: -100.00000000000001. */
   retCode = TA_WILLR( 0, 251, history->high, history->low, history->close, 2,
                       &outBegIdx, &outNbElement, out );
   if( retCode != TA_SUCCESS || outNbElement != 251 )
   {
      printf( "Fail: WILLR(2) retCode=%d nbElement=%d\n",
              (int)retCode, (int)outNbElement );
      return TA_TESTUTIL_TFRR_BAD_RETCODE;
   }
   if( out[46] != -100.0 )
   {
      printf( "Fail: WILLR close on the window low is %.17g, expected exactly "
              "-100 (#395)\n", out[46] );
      return TA_TESTUTIL_TFRR_BAD_CALCULATION;
   }

   /* 2: and the whole output stays inside the documented range. */
   for( period = 2; period <= 30; period++ )
   {
      retCode = TA_WILLR( 0, 251, history->high, history->low, history->close,
                          period, &outBegIdx, &outNbElement, out );
      if( retCode != TA_SUCCESS )
      {
         printf( "Fail: WILLR(%d) retCode=%d\n", period, (int)retCode );
         return TA_TESTUTIL_TFRR_BAD_RETCODE;
      }
      for( i = 0; i < outNbElement; i++ )
      {
         if( !( out[i] >= -100.0 && out[i] <= 0.0 ) )
         {
            printf( "Fail: WILLR(%d) out[%d]=%.17g outside [-100,0] (#395)\n",
                    period, i, out[i] );
            return TA_TESTUTIL_TFRR_BAD_CALCULATION;
         }
      }
   }

   /* 3: a denormal range. The pre-scaled divisor underflowed to -0.0, so the
    * window read as flat and a close on the period LOW came back 0 -- the value
    * that means the period HIGH, the opposite end of the scale. */
   tiny = 1e-322;
   if( tiny > 0.0 )
   {
      for( i = 0; i < 8; i++ ) { high[i] = tiny; low[i] = 0.0; close[i] = 0.0; }
      retCode = TA_WILLR( 0, 7, high, low, close, 3,
                          &outBegIdx, &outNbElement, out );
      if( retCode != TA_SUCCESS )
         return TA_TESTUTIL_TFRR_BAD_RETCODE;
      for( i = 0; i < outNbElement; i++ )
      {
         if( out[i] != -100.0 )
         {
            printf( "Fail: WILLR denormal range out[%d]=%.17g, expected -100 "
                    "(#395)\n", i, out[i] );
            return TA_TESTUTIL_TFRR_BAD_CALCULATION;
         }
      }
   }
   else
      printf( "Skipped: WILLR denormal leg (this host flushes subnormals)\n" );

   /* 4: the clamp's only reachable domain. A close outside its own bar is the
    * one input the arithmetic cannot bound, and TA-Lib does not validate
    * low <= close <= high -- so the clamp is what makes [-100,0] a guarantee
    * rather than a property of well-formed input. Pre-fix: +/-10000. */
   for( i = 0; i < 8; i++ ) { high[i] = 100.0; low[i] = 99.0; close[i] = 200.0; }
   retCode = TA_WILLR( 0, 7, high, low, close, 3, &outBegIdx, &outNbElement, out );
   if( retCode != TA_SUCCESS )
      return TA_TESTUTIL_TFRR_BAD_RETCODE;
   for( i = 0; i < outNbElement; i++ )
   {
      if( out[i] != 0.0 )
      {
         printf( "Fail: WILLR close above the window high out[%d]=%.17g, "
                 "expected 0 (#395)\n", i, out[i] );
         return TA_TESTUTIL_TFRR_BAD_CALCULATION;
      }
   }
   if( server_verify_active() )
   {
      ErrorNumber errNb = server_verify( "WILLR", 0, 7, 8,
                             retCode, outBegIdx, outNbElement,
                             (const TA_Real*[]){ high, low, close, NULL },
                             (double[]){ 3.0 }, 1,
                             (const TA_Real*[]){ out, NULL }, NULL );
      if( errNb != TA_TEST_PASS )
         return errNb;
   }

   for( i = 0; i < 8; i++ ) close[i] = 0.0;
   retCode = TA_WILLR( 0, 7, high, low, close, 3, &outBegIdx, &outNbElement, out );
   if( retCode != TA_SUCCESS )
      return TA_TESTUTIL_TFRR_BAD_RETCODE;
   for( i = 0; i < outNbElement; i++ )
   {
      if( out[i] != -100.0 )
      {
         printf( "Fail: WILLR close below the window low out[%d]=%.17g, "
                 "expected -100 (#395)\n", i, out[i] );
         return TA_TESTUTIL_TFRR_BAD_CALCULATION;
      }
   }
   if( server_verify_active() )
   {
      ErrorNumber errNb = server_verify( "WILLR", 0, 7, 8,
                             retCode, outBegIdx, outNbElement,
                             (const TA_Real*[]){ high, low, close, NULL },
                             (double[]){ 3.0 }, 1,
                             (const TA_Real*[]){ out, NULL }, NULL );
      if( errNb != TA_TEST_PASS )
         return errNb;
   }

   /* 5: one ulp of 100.0 is a flat window. 1.4210854715202004e-14 is 2^-46, so
    * both operands and their difference are exact -- this is the relative band
    * doing work an exact `!= 0.0` cannot, and the only leg that sees it
    * (issue #107, and what STOCH/STOCHF have answered since #390). */
   for( i = 0; i < 8; i++ )
   {
      high[i]  = 100.0;
      low[i]   = 100.0 - 1.4210854715202004e-14;
      close[i] = low[i];
   }
   retCode = TA_WILLR( 0, 7, high, low, close, 3, &outBegIdx, &outNbElement, out );
   if( retCode != TA_SUCCESS )
      return TA_TESTUTIL_TFRR_BAD_RETCODE;
   for( i = 0; i < outNbElement; i++ )
   {
      if( out[i] != -50.0 )
      {
         printf( "Fail: WILLR machine-flat window out[%d]=%.17g, expected -50 "
                 "(#395)\n", i, out[i] );
         return TA_TESTUTIL_TFRR_BAD_CALCULATION;
      }
   }

   return TA_TEST_PASS;
}


/* WAD external vectors. The pinned corpus values above were recomputed from
 * test_data.c, so they anchor the implementation to arithmetic but not to any
 * published source. These two do.
 *
 * Both were transcribed by Tulip Indicators 0.9.2 and both reproduce here
 * exactly. Tulip's ti_wad_start() returns 1 where this implementation returns
 * 0, so its series is this one WITHOUT the leading zero -- the offset below is
 * deliberate and is the whole reason the vectors are checked by hand rather
 * than fed through a generic harness, where a silent misalignment would be
 * indistinguishable from agreement.
 *
 * Tolerance is absolute: the published values carry three or four decimals,
 * and WAD is a running sum of price differences, so an absolute band is the
 * meaningful one. 5e-4 is half the last printed digit of the coarser vector. */
#define WAD_VECTOR_TOL 5e-4

/* Achelis, Technical Analysis from A to Z, 2nd ed., p.368
 * (Tulip tests/atoz.txt:270). 12 bars in, 11 published values. */
static const TA_Real wadBookHigh[]  =
   { 21.5, 21.625, 21.125, 22.438, 23.5, 23.25, 25, 25.625, 27.125, 28.75, 28, 30.375 };
static const TA_Real wadBookLow[]   =
   { 20.75, 21, 20.5, 20.875, 22.438, 22.438, 22.875, 23.75, 24.938, 26.875, 26.25, 27.625 };
static const TA_Real wadBookClose[] =
   { 21.25, 21.031, 20.875, 22, 22.5, 23, 24.563, 25.375, 26.875, 27.375, 27.75, 29.5 };
static const TA_Real wadBookExp[]   =
   { -0.594, -0.844, 0.281, 0.781, 1.343, 3.031, 4.656, 6.593, 7.093, 8.593, 10.468 };

/* Tulip tests/untest.txt:471. 15 bars in, 14 published values. */
static const TA_Real wadTulipHigh[]  =
   { 82.15, 81.89, 83.03, 83.30, 83.85, 83.90, 83.33, 84.30,
     84.84, 85.00, 85.90, 86.58, 86.98, 88.00, 87.87 };
static const TA_Real wadTulipLow[]   =
   { 81.29, 80.64, 81.31, 82.65, 83.07, 83.11, 82.49, 82.30,
     84.15, 84.11, 84.03, 85.39, 85.76, 87.17, 87.01 };
static const TA_Real wadTulipClose[] =
   { 81.59, 81.06, 82.87, 83.00, 83.61, 83.15, 82.84, 83.99,
     84.55, 84.36, 85.53, 86.54, 86.89, 87.77, 87.29 };
static const TA_Real wadTulipExp[]   =
   { -0.830, 0.980, 1.330, 1.940, 1.190, 0.700, 2.390, 2.950,
     2.310, 3.810, 4.960, 6.090, 6.970, 6.390 };

static ErrorNumber wad_check_vector( const char *tag,
                                     const TA_Real *high, const TA_Real *low,
                                     const TA_Real *close, int nbIn,
                                     const TA_Real *expected, int nbExpected )
{
   TA_Real out[32];
   TA_Integer beg, nb;
   TA_RetCode retCode;
   int i;

   retCode = TA_WAD( 0, nbIn - 1, high, low, close, &beg, &nb, out );
   if( retCode != TA_SUCCESS )
   {
      printf( "Fail: WAD %s returned retCode=%d\n", tag, (int)retCode );
      return TA_TESTUTIL_TFRR_BAD_RETCODE;
   }
   /* Lookback 0: one MORE value than the published vector, the leading zero. */
   if( beg != 0 || nb != nbExpected + 1 )
   {
      printf( "Fail: WAD %s beg=%d nb=%d, expected 0/%d\n",
              tag, (int)beg, (int)nb, nbExpected + 1 );
      return TA_TESTUTIL_TFRR_BAD_BEGIDX;
   }
   if( out[0] != 0.0 )
   {
      printf( "Fail: WAD %s out[0]=%.17g, the seed bar must contribute exactly 0\n",
              tag, out[0] );
      return TA_TESTUTIL_TFRR_BAD_CALCULATION;
   }

   for( i = 0; i < nbExpected; i++ )
   {
      double diff = out[i+1] - expected[i];
      if( diff < 0.0 ) diff = -diff;
      if( diff > WAD_VECTOR_TOL )
      {
         printf( "Fail: WAD %s at published value %d: got %.17g expected %.17g "
                 "(|diff|=%.3e > %.3e)\n",
                 tag, i, out[i+1], expected[i], diff, WAD_VECTOR_TOL );
         return TA_TESTUTIL_TFRR_BAD_CALCULATION;
      }
   }

   return TA_TEST_PASS;
}

static ErrorNumber test_wad_published_vectors( void )
{
   ErrorNumber retValue;

   retValue = wad_check_vector( "book vector (Achelis p.368)",
                                wadBookHigh, wadBookLow, wadBookClose,
                                (int)(sizeof(wadBookHigh)/sizeof(TA_Real)),
                                wadBookExp,
                                (int)(sizeof(wadBookExp)/sizeof(TA_Real)) );
   if( retValue != TA_TEST_PASS )
      return retValue;

   retValue = wad_check_vector( "tulip vector (untest.txt wad)",
                                wadTulipHigh, wadTulipLow, wadTulipClose,
                                (int)(sizeof(wadTulipHigh)/sizeof(TA_Real)),
                                wadTulipExp,
                                (int)(sizeof(wadTulipExp)/sizeof(TA_Real)) );
   if( retValue != TA_TEST_PASS )
      return retValue;

   return TA_TEST_PASS;
}

/**** Global functions definitions.   ****/

/* A 2e17 bar among ordinary ones leaves the running totals below zero once it
 * retires, and a total that comes out negative must be rebuilt from the
 * window: no output may be negative, every bar the spike has left must match
 * fresh window totals, and the stream must agree with the batch bit for bit
 * (#588). */
static void cancel_bars( double spike, double closeFrac, TA_Real h[], TA_Real l[], TA_Real c[], int n )
{
   int i;
   for( i = 0; i < n; i++ )
   {
      double b = 100.0 + (i % 5) * 1.37 + (i % 3) * 0.61;
      h[i] = b + 1.1;
      l[i] = b - 0.9;
      c[i] = b + 0.3;
   }
   h[5] = spike;
   l[5] = -spike;
   c[5] = spike * closeFrac;
}

/* Every language server must reproduce the batch bit for bit on these bars,
 * which the codegen sweep never sends, and so must the stream opened past the
 * longest window. */
static ErrorNumber ultosc_cross_check( const char *tag, const TA_Real h[],
                                       const TA_Real l[], const TA_Real c[],
                                       int n, const int periods[3],
                                       const TA_Real out[], TA_Integer beg,
                                       TA_Integer nb )
{
   TA_ULTOSC_Stream *stream;
   TA_RetCode rc;
   TA_Real v;
   int i;

   if( server_verify_active() )
   {
      int cmpBefore = server_verify_comparisons();
      ErrorNumber e = server_verify( "ULTOSC", 0, n - 1, n, TA_SUCCESS, beg, nb,
                                     (const TA_Real*[]){ h, l, c, NULL },
                                     (double[]){ periods[0], periods[1], periods[2] }, 3,
                                     (const TA_Real*[]){ out, NULL }, NULL );
      if( e != TA_TEST_PASS )
         return e;
      if( server_verify_comparisons() == cmpBefore )
      {
         printf( "ULTOSC %s: compared no server despite live pipes\n", tag );
         return TA_SV_ROUTED_VACUOUS;
      }
   }

   rc = TA_ULTOSC_Open( &stream, h, l, c, periods[2] + 1,
                        periods[0], periods[1], periods[2], &v );
   for( i = periods[2] + 1; rc == TA_SUCCESS && i < n; i++ )
   {
      rc = TA_ULTOSC_Update( stream, h[i], l[i], c[i], &v );
      if( rc == TA_SUCCESS && memcmp( &v, &out[i-periods[2]], sizeof(TA_Real) ) != 0 )
      {
         printf( "ULTOSC Fail: %s bar %d: stream %.17g, batch %.17g\n",
                 tag, i, v, out[i-periods[2]] );
         TA_ULTOSC_Close( stream );
         return TA_ULTOSC_CANCEL;
      }
   }
   if( rc != TA_SUCCESS )
   {
      printf( "ULTOSC Fail: the %s stream returned %d\n", tag, (int)rc );
      return TA_ULTOSC_CANCEL;
   }
   TA_ULTOSC_Close( stream );
   return TA_TEST_PASS;
}

static ErrorNumber test_ultosc_cancel( void )
{
   static const int periods[3] = { 2, 3, 4 };
   TA_Real h[24], l[24], c[24], out[24];
   TA_Integer beg, nb;
   int i, j, w;

   cancel_bars( 2e17, -0.25, h, l, c, 24 );
   if( TA_ULTOSC( 0, 23, h, l, c, periods[0], periods[1], periods[2],
                  &beg, &nb, out ) != TA_SUCCESS )
   {
      printf( "ULTOSC Fail: the spike call failed\n" );
      return TA_ULTOSC_CANCEL;
   }
   for( i = 0; i < nb; i++ )
   {
      int bar = beg + i;
      double want = 0.0;
      if( out[i] < 0.0 )
      {
         printf( "ULTOSC Fail: bar %d is %.17g after the 2e17 spike\n", bar, out[i] );
         return TA_ULTOSC_CANCEL;
      }
      /* Bar 6's terms are the last to read the spike. */
      if( bar - periods[2] + 1 <= 6 )
         continue;
      for( w = 0; w < 3; w++ )
      {
         double a = 0.0, b = 0.0;
         for( j = bar - periods[w] + 1; j <= bar; j++ )
         {
            double trueLow  = l[j] < c[j-1] ? l[j] : c[j-1];
            double trueHigh = h[j] > c[j-1] ? h[j] : c[j-1];
            a += c[j] - trueLow;
            b += trueHigh - trueLow;
         }
         want += (w == 0 ? 4.0 : w == 1 ? 2.0 : 1.0) * (b > 0.0 ? a / b : 0.5);
      }
      want = 100.0 * (want / 7.0);
      if( fabs( out[i] - want ) > 1e-9 )
      {
         printf( "ULTOSC Fail: bar %d is %.17g after the 2e17 spike, fresh totals "
                 "give %.17g\n", bar, out[i], want );
         return TA_ULTOSC_CANCEL;
      }
   }

   return ultosc_cross_check( "spike", h, l, c, 24, periods, out, beg, nb );
}

/* A spike closing at its high, then bars held at that close: once a whole
 * window is held, every total is exactly zero and the output is 50, though
 * the spike left residue in the totals when it retired. */
static ErrorNumber test_ultosc_held_after_spike( void )
{
   static const int periods[3] = { 2, 3, 4 };
   TA_Real h[24], l[24], c[24], out[24];
   TA_Integer beg, nb;
   int i, compared = 0;

   cancel_bars( 0.0, 0.0, h, l, c, 24 );
   h[5] = 5e9;
   l[5] = l[4];
   c[5] = 5e9;
   for( i = 6; i < 24; i++ )
      h[i] = l[i] = c[i] = 5e9;
   if( TA_ULTOSC( 0, 23, h, l, c, periods[0], periods[1], periods[2],
                  &beg, &nb, out ) != TA_SUCCESS )
   {
      printf( "ULTOSC Fail: the held-after-spike call failed\n" );
      return TA_ULTOSC_CANCEL;
   }
   for( i = 0; i < nb; i++ )
   {
      int bar = beg + i;
      if( bar - periods[2] + 1 <= 5 )
         continue;
      compared++;
      if( out[i] != 50.0 )
      {
         printf( "ULTOSC Fail: bar %d is %.17g on a held window after a spike, "
                 "expected 50\n", bar, out[i] );
         return TA_ULTOSC_CANCEL;
      }
   }
   if( compared == 0 )
   {
      printf( "ULTOSC Fail: the held-after-spike test compared no bar\n" );
      return TA_ULTOSC_CANCEL;
   }
   return ultosc_cross_check( "held-after-spike", h, l, c, 24, periods, out, beg, nb );
}

/* A one-way move, then a held price: each window that empties counts as its
 * midpoint (#763). A rise that closes on its highs has every other ratio at 1,
 * a fall that closes on its lows has them at 0, so the two mirror around 50. */
static ErrorNumber test_ultosc_windows_empty_in_turn( void )
{
   static const int periods[3] = { 2, 4, 8 };
   TA_Real h[24], l[24], c[24], out[24], want;
   TA_Integer beg, nb;
   ErrorNumber e;
   int i, w, held, up;

   for( up = 0; up < 2; up++ )
   {
      for( i = 0; i < 24; i++ )
      {
         int step = i < 12 ? i : 12;
         c[i] = up ? 100.0 + step : 100.0 - step;
         h[i] = i <= 12 && !up ? c[i] + 1.0 : c[i];
         l[i] = i <= 12 && up ? c[i] - 1.0 : c[i];
      }
      if( TA_ULTOSC( 0, 23, h, l, c, periods[0], periods[1], periods[2],
                     &beg, &nb, out ) != TA_SUCCESS || nb != 24 - periods[2] )
      {
         printf( "ULTOSC Fail: the emptying-windows call failed\n" );
         return TA_ULTOSC_CANCEL;
      }
      for( i = 0; i < nb; i++ )
      {
         held = beg + i - 12;
         want = 0.0;
         for( w = 0; w < 3; w++ )
            want += (w == 0 ? 4.0 : w == 1 ? 2.0 : 1.0)
                    * (held >= periods[w] ? 0.5 : up ? 1.0 : 0.0);
         want = 100.0 * (want / 7.0);
         if( out[i] != want )
         {
            printf( "ULTOSC Fail: %d bars into the hold after a %s: %.17g, expected %.17g\n",
                    held, up ? "rise" : "fall", out[i], want );
            return TA_ULTOSC_CANCEL;
         }
      }
      e = ultosc_cross_check( "emptying-windows", h, l, c, 24, periods, out, beg, nb );
      if( e != TA_TEST_PASS )
         return e;
   }
   return TA_TEST_PASS;
}

/* A close far below its low cancels against the next bar's a-term, which reads
 * it as its true low, and the cancellation leaves the shorter totals negative
 * while the bad bar is still in the longest window, so no rebuild runs. Once
 * that bar retires, no output may be negative. */
static ErrorNumber test_ultosc_malformed_retires( void )
{
   static const int periods[3] = { 2, 3, 4 };
   TA_Real h[24], l[24], c[24], out[24];
   TA_Integer beg, nb;
   int i, compared = 0;

   for( i = 0; i < 24; i++ )
   {
      double b = 100.0 + ((i * 112) % 7) * 0.71 + ((i * 115) % 5) * 0.37;
      h[i] = round( (b + 0.1 + ((i * 112) % 3) * 0.4) * 100.0 ) / 100.0;
      l[i] = round( (b - 0.2 - ((i + 112) % 4) * 0.3) * 100.0 ) / 100.0;
      c[i] = round( (l[i] + (h[i] - l[i]) * ((i * 112) % 5) / 4.0) * 100.0 ) / 100.0;
   }
   c[5] = l[5] - 2e16;
   if( TA_ULTOSC( 0, 23, h, l, c, periods[0], periods[1], periods[2],
                  &beg, &nb, out ) != TA_SUCCESS )
   {
      printf( "ULTOSC Fail: the malformed-close call failed\n" );
      return TA_ULTOSC_CANCEL;
   }
   for( i = 0; i < nb; i++ )
   {
      int bar = beg + i;
      if( bar - periods[2] + 1 <= 5 )
         continue;
      compared++;
      if( out[i] < 0.0 )
      {
         printf( "ULTOSC Fail: bar %d is %.17g, its window holds no close "
                 "below its low\n", bar, out[i] );
         return TA_ULTOSC_CANCEL;
      }
   }
   if( compared == 0 )
   {
      printf( "ULTOSC Fail: the malformed-close test compared no bar\n" );
      return TA_ULTOSC_CANCEL;
   }
   return ultosc_cross_check( "malformed-close", h, l, c, 24, periods, out, beg, nb );
}

ErrorNumber test_func_per_hlc( TA_History *history )
{
   unsigned int i;
   ErrorNumber retValue;

   /* Re-initialize all the unstable period to zero. */
   TA_SetUnstablePeriod( TA_FUNC_UNST_ALL, 0 );

   /* Degenerate uniform-input CCI regression (issue #7 / SF bug #107). */
   retValue = test_cci_uniform_zero();
   if( retValue != TA_TEST_PASS )
   {
      printf( "Failed CCI uniform-input test (Code=%d)\n", retValue );
      return retValue;
   }

   retValue = test_ultosc_cancel();
   if( retValue != TA_TEST_PASS )
   {
      printf( "Failed ULTOSC spike test (Code=%d)\n", retValue );
      return retValue;
   }

   retValue = test_ultosc_held_after_spike();
   if( retValue != TA_TEST_PASS )
   {
      printf( "Failed ULTOSC held-after-spike test (Code=%d)\n", retValue );
      return retValue;
   }

   retValue = test_ultosc_windows_empty_in_turn();
   if( retValue != TA_TEST_PASS )
   {
      printf( "Failed ULTOSC emptying-windows test (Code=%d)\n", retValue );
      return retValue;
   }

   retValue = test_ultosc_malformed_retires();
   if( retValue != TA_TEST_PASS )
   {
      printf( "Failed ULTOSC malformed-close test (Code=%d)\n", retValue );
      return retValue;
   }

   retValue = test_cci_running_sum();
   if( retValue != TA_TEST_PASS )
   {
      printf( "Failed CCI running-sum test (Code=%d)\n", retValue );
      return retValue;
   }

   retValue = test_cci_long_flat();
   if( retValue != TA_TEST_PASS )
   {
      printf( "Failed CCI long flat-window test (Code=%d)\n", retValue );
      return retValue;
   }

   retValue = test_accbands_flat_price();
   if( retValue != TA_TEST_PASS )
      return retValue;

   retValue = test_accbands_flat_runs();
   if( retValue != TA_TEST_PASS )
      return retValue;

   retValue = test_cci_near_flat();
   if( retValue != TA_TEST_PASS )
   {
      printf( "Failed CCI near-flat window test (Code=%d)\n", retValue );
      return retValue;
   }

   retValue = test_cci_long_tick();
   if( retValue != TA_TEST_PASS )
   {
      printf( "Failed CCI long-period tick test (Code=%d)\n", retValue );
      return retValue;
   }

   /* CCI on subnormal prices: finite, and exact (#395). */
   retValue = test_cci_subnormal_finite();
   if( retValue != TA_TEST_PASS )
   {
      printf( "Failed CCI subnormal test (Code=%d)\n", retValue );
      return retValue;
   }

   /* WILLR's [-100,0] bound and its degenerate windows (#395). */
   retValue = test_willr_bound( history );
   if( retValue != TA_TEST_PASS )
   {
      printf( "Failed WILLR bound test (Code=%d)\n", retValue );
      return retValue;
   }

   /* WAD against the two published vectors (Achelis p.368 and Tulip). */
   retValue = test_wad_published_vectors();
   if( retValue != TA_TEST_PASS )
   {
      printf( "Failed WAD published-vector test (Code=%d)\n", retValue );
      return retValue;
   }

   for( i=0; i < NB_TEST; i++ )
   {
      if( (int)tableTest[i].expectedNbElement > (int)history->nbBars )
      {
         printf( "Failed Bad Parameter for Test #%d (%d,%d)\n",
                 i, tableTest[i].expectedNbElement, history->nbBars );
         return TA_TESTUTIL_TFRR_BAD_PARAM;
      }

      retValue = do_test( history, &tableTest[i] );
      if( retValue != 0 )
      {
         printf( "Failed Test #%d (Code=%d)\n", i, retValue );
         return retValue;
      }
   }

   /* Re-initialize all the unstable period to zero. */
   TA_SetUnstablePeriod( TA_FUNC_UNST_ALL, 0 );

   /* All test succeed. */
   return TA_TEST_PASS;
}

/**** Local functions definitions.     ****/
static TA_RetCode rangeTestFunction( TA_Integer    startIdx,
                                     TA_Integer    endIdx,
                                     TA_Real      *outputBuffer,
                                     TA_Integer   *outputBufferInt,
                                     TA_Integer   *outBegIdx,
                                     TA_Integer   *outNbElement,
                                     TA_Integer   *lookback,
                                     void         *opaqueData,
                                     unsigned int  outputNb,
                                     unsigned int *isOutputInteger )
{
   TA_RetCode retCode;
   TA_RangeTestParam *testParam;
   TA_Real *dummyBuffer1, *dummyBuffer2;
   TA_Real *out1, *out2, *out3;

   (void)outputBufferInt;

   *isOutputInteger = 0;

   testParam = (TA_RangeTestParam *)opaqueData;

   if( testParam->test->theFunction != TA_ACCBANDS_TEST )
   {
	   out1 = out2 = out3 = NULL;
	   dummyBuffer1 = NULL;
	   dummyBuffer2 = NULL;
   }
   else
   {
	   dummyBuffer1 = TA_Malloc( ((endIdx-startIdx)+1)*sizeof(TA_Real));
	   if( !dummyBuffer1 )
		 return TA_ALLOC_ERR;

	   dummyBuffer2 = TA_Malloc( ((endIdx-startIdx)+1)*sizeof(TA_Real));
	   if( !dummyBuffer2 )
	   {
		  TA_Free( dummyBuffer1 );
		  return TA_ALLOC_ERR;
	   }

	   switch( outputNb )
	   {
	   case 0:
		  out1 = outputBuffer;
		  out2 = dummyBuffer1;
		  out3 = dummyBuffer2;
		  break;
	   case 1:
		  out2 = outputBuffer;
		  out1 = dummyBuffer1;
		  out3 = dummyBuffer2;
		  break;
	   case 2:
		  out3 = outputBuffer;
		  out2 = dummyBuffer1;
		  out1 = dummyBuffer2;
		  break;
	   default:
		  TA_Free( dummyBuffer1 );
		  TA_Free( dummyBuffer2 );
		  return TA_BAD_PARAM;
	   }
   }

   switch( testParam->test->theFunction )
   {
   case TA_NATR_TEST:
      retCode = TA_NATR( startIdx,
                         endIdx,
                         testParam->high,
                         testParam->low,
                         testParam->close,
                         testParam->test->optInTimePeriod1,
                         outBegIdx,
                         outNbElement,
                         outputBuffer );
      *lookback = TA_NATR_Lookback( testParam->test->optInTimePeriod1 );
      break;

   case TA_CCI_TEST:
      retCode = TA_CCI( startIdx,
                        endIdx,
                        testParam->high,
                        testParam->low,
                        testParam->close,
                        testParam->test->optInTimePeriod1,
                        outBegIdx,
                        outNbElement,
                        outputBuffer );
      *lookback = TA_CCI_Lookback( testParam->test->optInTimePeriod1 );
      break;
   case TA_WILLR_TEST:
      retCode = TA_WILLR( startIdx,
                          endIdx,
                          testParam->high,
                          testParam->low,
                          testParam->close,
                          testParam->test->optInTimePeriod1,
                          outBegIdx,
                          outNbElement,
                          outputBuffer );
      *lookback = TA_WILLR_Lookback( testParam->test->optInTimePeriod1 );
      break;

   case TA_ULTOSC_TEST:
      retCode = TA_ULTOSC( startIdx,
                           endIdx,
                           testParam->high,
                           testParam->low,
                           testParam->close,
                           testParam->test->optInTimePeriod1,
                           testParam->test->optInTimePeriod2,
                           testParam->test->optInTimePeriod3,
                           outBegIdx,
                           outNbElement,
                           outputBuffer );
      *lookback = TA_ULTOSC_Lookback( testParam->test->optInTimePeriod1,
                                      testParam->test->optInTimePeriod2,
                                      testParam->test->optInTimePeriod3 );
      break;
   case TA_ACCBANDS_TEST:
      retCode = TA_ACCBANDS( startIdx,
                          endIdx,
                          testParam->high,
                          testParam->low,
                          testParam->close,
                          testParam->test->optInTimePeriod1,
                          outBegIdx,
                          outNbElement,
                          out1, out2, out3 );
      *lookback = TA_ACCBANDS_Lookback( testParam->test->optInTimePeriod1 );
	  break;

   case TA_WAD_TEST:
      retCode = TA_WAD( startIdx,
                        endIdx,
                        testParam->high,
                        testParam->low,
                        testParam->close,
                        outBegIdx,
                        outNbElement,
                        outputBuffer );
      *lookback = TA_WAD_Lookback();
      break;

   case TA_TYPPRICE_TEST:
      retCode = TA_TYPPRICE( startIdx,
                             endIdx,
                             testParam->high,
                             testParam->low,
                             testParam->close,
                             outBegIdx,
                             outNbElement,
                             outputBuffer );
      *lookback = TA_TYPPRICE_Lookback();
      break;

   case TA_WCLPRICE_TEST:
      retCode = TA_WCLPRICE( startIdx,
                             endIdx,
                             testParam->high,
                             testParam->low,
                             testParam->close,
                             outBegIdx,
                             outNbElement,
                             outputBuffer );
      *lookback = TA_WCLPRICE_Lookback();
      break;

   default:
      retCode = TA_INTERNAL_ERROR(132);
   }

   FREE_IF_NOT_NULL( dummyBuffer1 );
   FREE_IF_NOT_NULL( dummyBuffer2 );
   return retCode;
}

static TA_RetCode do_call( const TA_Test *test,
                            const double high[],
                            const double low[],
                            const double close[],
                            int *outBegIdx,
                            int *outNbElement,
                            double output[] )
{
   TA_RetCode retCode;
   TA_Real *dummyBuffer1, *dummyBuffer2;

   if( test->theFunction != TA_ACCBANDS_TEST )
   {
	   dummyBuffer1 = NULL;
	   dummyBuffer2 = NULL;
   }
   else
   {
	   dummyBuffer1 = TA_Malloc( ((test->endIdx-test->startIdx)+1)*sizeof(TA_Real));
	   if( !dummyBuffer1 )
		 return TA_ALLOC_ERR;

	   dummyBuffer2 = TA_Malloc( ((test->endIdx-test->startIdx)+1)*sizeof(TA_Real));
	   if( !dummyBuffer2 )
	   {
		  TA_Free( dummyBuffer1 );
		  return TA_ALLOC_ERR;
	   }
   }

   switch( test->theFunction )
   {
   case TA_NATR_TEST:
      retCode = TA_NATR( test->startIdx,
                         test->endIdx,
                         high, low, close,
                         test->optInTimePeriod1,
                         outBegIdx,
                         outNbElement,
                         output );
      break;

   case TA_CCI_TEST:
      retCode = TA_CCI( test->startIdx,
                        test->endIdx,
                        high, low, close,
                        test->optInTimePeriod1,
                        outBegIdx,
                        outNbElement,
                        output );
      break;

   case TA_WILLR_TEST:
      retCode = TA_WILLR( test->startIdx,
                          test->endIdx,
                          high, low, close,
                          test->optInTimePeriod1,
                          outBegIdx,
                          outNbElement,
                          output );
      break;

   case TA_ULTOSC_TEST:
      retCode = TA_ULTOSC( test->startIdx,
                           test->endIdx,
                           high, low, close,
                           test->optInTimePeriod1,
                           test->optInTimePeriod2,
                           test->optInTimePeriod3,
                           outBegIdx,
                           outNbElement,
                           output );
      break;

   case TA_ACCBANDS_TEST:
	   /* TODO: replace dummy with real for more complete tests. */
      retCode = TA_ACCBANDS( test->startIdx,
                          test->endIdx,
                          high, low, close,
                          test->optInTimePeriod1,
                          outBegIdx,
                          outNbElement,
                          dummyBuffer1, output, dummyBuffer2 );
      break;

   case TA_WAD_TEST:
      retCode = TA_WAD( test->startIdx,
                        test->endIdx,
                        high, low, close,
                        outBegIdx,
                        outNbElement,
                        output );
      break;

   case TA_TYPPRICE_TEST:
      retCode = TA_TYPPRICE( test->startIdx,
                             test->endIdx,
                             high, low, close,
                             outBegIdx,
                             outNbElement,
                             output );
      break;

   case TA_WCLPRICE_TEST:
      retCode = TA_WCLPRICE( test->startIdx,
                             test->endIdx,
                             high, low, close,
                             outBegIdx,
                             outNbElement,
                             output );
      break;

   default:
      retCode = TA_INTERNAL_ERROR(133);
   }

   FREE_IF_NOT_NULL( dummyBuffer1 );
   FREE_IF_NOT_NULL( dummyBuffer2 );

   return retCode;
}

static ErrorNumber do_test( const TA_History *history,
                            const TA_Test *test )
{
   TA_RetCode retCode;
   ErrorNumber errNb;
   TA_Integer outBegIdx;
   TA_Integer outNbElement;
   TA_RangeTestParam testParam;

   /* Set to NAN all the elements of the gBuffers.  */
   clearAllBuffers();

   /* Build the input. */
   setInputBuffer( 0, history->high,  history->nbBars );
   setInputBuffer( 1, history->low,   history->nbBars );
   setInputBuffer( 2, history->close, history->nbBars );

   /* Make a simple first call. */
   retCode = do_call( test,
                      gBuffer[0].in,
                      gBuffer[1].in,
                      gBuffer[2].in,
                      &outBegIdx,
                      &outNbElement,
                      gBuffer[0].out0 );

   /* Check that the input were preserved. */
   errNb = checkDataSame( gBuffer[0].in, history->high,history->nbBars );
   if( errNb != TA_TEST_PASS )
      return errNb;
   errNb = checkDataSame( gBuffer[1].in, history->low, history->nbBars );
   if( errNb != TA_TEST_PASS )
      return errNb;
   errNb = checkDataSame( gBuffer[2].in, history->close,history->nbBars );
   if( errNb != TA_TEST_PASS )
      return errNb;

   CHECK_EXPECTED_VALUE( gBuffer[0].out0, 0 );

   if( server_verify_active() )
   {
      const char *funcName;
      switch( test->theFunction )
      {
      case TA_CCI_TEST:
         funcName = "CCI";
         errNb = server_verify(funcName, test->startIdx, test->endIdx, history->nbBars,
                               retCode, outBegIdx, outNbElement,
                               (const TA_Real*[]){ gBuffer[0].in, gBuffer[1].in,
                                                   gBuffer[2].in, NULL },
                               (double[]){ (double)test->optInTimePeriod1 }, 1,
                               (const TA_Real*[]){ gBuffer[0].out0, NULL }, NULL);
         break;
      case TA_WILLR_TEST:
         funcName = "WILLR";
         errNb = server_verify(funcName, test->startIdx, test->endIdx, history->nbBars,
                               retCode, outBegIdx, outNbElement,
                               (const TA_Real*[]){ gBuffer[0].in, gBuffer[1].in,
                                                   gBuffer[2].in, NULL },
                               (double[]){ (double)test->optInTimePeriod1 }, 1,
                               (const TA_Real*[]){ gBuffer[0].out0, NULL }, NULL);
         break;
      case TA_ULTOSC_TEST:
         funcName = "ULTOSC";
         errNb = server_verify(funcName, test->startIdx, test->endIdx, history->nbBars,
                               retCode, outBegIdx, outNbElement,
                               (const TA_Real*[]){ gBuffer[0].in, gBuffer[1].in,
                                                   gBuffer[2].in, NULL },
                               (double[]){ (double)test->optInTimePeriod1,
                                           (double)test->optInTimePeriod2,
                                           (double)test->optInTimePeriod3 }, 3,
                               (const TA_Real*[]){ gBuffer[0].out0, NULL }, NULL);
         break;
      case TA_WAD_TEST:
         funcName = "WAD";
         errNb = server_verify(funcName, test->startIdx, test->endIdx, history->nbBars,
                               retCode, outBegIdx, outNbElement,
                               (const TA_Real*[]){ gBuffer[0].in, gBuffer[1].in,
                                                   gBuffer[2].in, NULL },
                               NULL, 0,
                               (const TA_Real*[]){ gBuffer[0].out0, NULL }, NULL);
         break;
      case TA_TYPPRICE_TEST:
         funcName = "TYPPRICE";
         errNb = server_verify(funcName, test->startIdx, test->endIdx, history->nbBars,
                               retCode, outBegIdx, outNbElement,
                               (const TA_Real*[]){ gBuffer[0].in, gBuffer[1].in,
                                                   gBuffer[2].in, NULL },
                               NULL, 0,
                               (const TA_Real*[]){ gBuffer[0].out0, NULL }, NULL);
         break;
      case TA_WCLPRICE_TEST:
         funcName = "WCLPRICE";
         errNb = server_verify(funcName, test->startIdx, test->endIdx, history->nbBars,
                               retCode, outBegIdx, outNbElement,
                               (const TA_Real*[]){ gBuffer[0].in, gBuffer[1].in,
                                                   gBuffer[2].in, NULL },
                               NULL, 0,
                               (const TA_Real*[]){ gBuffer[0].out0, NULL }, NULL);
         break;
      case TA_NATR_TEST:
         funcName = "NATR";
         errNb = server_verify(funcName, test->startIdx, test->endIdx, history->nbBars,
                               retCode, outBegIdx, outNbElement,
                               (const TA_Real*[]){ gBuffer[0].in, gBuffer[1].in,
                                                   gBuffer[2].in, NULL },
                               (double[]){ (double)test->optInTimePeriod1 }, 1,
                               (const TA_Real*[]){ gBuffer[0].out0, NULL }, NULL);
         break;
      case TA_ACCBANDS_TEST:
         {
            /* ACCBANDS has 3 outputs; do_call only captured the middle band.
             * Make a separate call to get all 3 outputs for server verification. */
            TA_Integer svBeg, svNb;
            funcName = "ACCBANDS";
            retCode = TA_ACCBANDS( test->startIdx, test->endIdx,
                                   gBuffer[0].in, gBuffer[1].in, gBuffer[2].in,
                                   test->optInTimePeriod1,
                                   &svBeg, &svNb,
                                   gBuffer[0].out1, gBuffer[0].out0, gBuffer[0].out2 );
            errNb = server_verify(funcName, test->startIdx, test->endIdx, history->nbBars,
                                  retCode, svBeg, svNb,
                                  (const TA_Real*[]){ gBuffer[0].in, gBuffer[1].in,
                                                      gBuffer[2].in, NULL },
                                  (double[]){ (double)test->optInTimePeriod1 }, 1,
                                  (const TA_Real*[]){ gBuffer[0].out1, gBuffer[0].out0,
                                                      gBuffer[0].out2, NULL }, NULL);
         }
         break;
      default:
         errNb = TA_TEST_PASS;
         break;
      }
      if( errNb != TA_TEST_PASS ) return errNb;
   }

   outBegIdx = outNbElement = 0;

   /* Make another call where the input and the output are the
    * same buffer.
    */
   retCode = do_call( test,
                      gBuffer[0].in,
                      gBuffer[1].in,
                      gBuffer[2].in,
                      &outBegIdx,
                      &outNbElement,
                      gBuffer[0].in );

   /* Check that the input were preserved. */
   errNb = checkDataSame( gBuffer[1].in, history->low, history->nbBars );
   if( errNb != TA_TEST_PASS )
      return errNb;
   errNb = checkDataSame( gBuffer[2].in, history->close,history->nbBars );
   if( errNb != TA_TEST_PASS )
      return errNb;

   /* The previous call should have the same output as this call.
    */
   errNb = checkSameContent( gBuffer[0].out0, gBuffer[0].in );
   if( errNb != TA_TEST_PASS )
      return errNb;

   CHECK_EXPECTED_VALUE( gBuffer[0].in, 0 );
   setInputBuffer( 0, history->high,  history->nbBars );

   /* Make another call where the input and the output are the
    * same buffer.
    */
   retCode = do_call( test,
                      gBuffer[0].in,
                      gBuffer[1].in,
                      gBuffer[2].in,
                      &outBegIdx,
                      &outNbElement,
                      gBuffer[1].in );

   /* Check that the input were preserved. */
   errNb = checkDataSame( gBuffer[0].in, history->high,history->nbBars );
   if( errNb != TA_TEST_PASS )
      return errNb;
   errNb = checkDataSame( gBuffer[2].in, history->close,history->nbBars );
   if( errNb != TA_TEST_PASS )
      return errNb;

   /* The previous call should have the same output as this call.
    */
   errNb = checkSameContent( gBuffer[0].out0, gBuffer[1].in );
   if( errNb != TA_TEST_PASS )
      return errNb;

   CHECK_EXPECTED_VALUE( gBuffer[1].in, 0 );
   setInputBuffer( 1, history->low,   history->nbBars );

   /* Make another call where the input and the output are the
    * same buffer.
    */
   retCode = do_call( test,
                      gBuffer[0].in,
                      gBuffer[1].in,
                      gBuffer[2].in,
                      &outBegIdx,
                      &outNbElement,
                      gBuffer[2].in );

   /* Check that the input were preserved. */
   errNb = checkDataSame( gBuffer[0].in, history->high,history->nbBars );
   if( errNb != TA_TEST_PASS )
      return errNb;
   errNb = checkDataSame( gBuffer[1].in, history->low, history->nbBars );
   if( errNb != TA_TEST_PASS )
      return errNb;

   /* The previous call should have the same output as this call.
    */
   errNb = checkSameContent( gBuffer[0].out0, gBuffer[2].in );
   if( errNb != TA_TEST_PASS )
      return errNb;

   CHECK_EXPECTED_VALUE( gBuffer[2].in, 0 );
   setInputBuffer( 2, history->close, history->nbBars );

   /* Do a systematic test of most of the
    * possible startIdx/endIdx range.
    */
   testParam.test  = test;
   testParam.high  = history->high;
   testParam.low   = history->low;
   testParam.close = history->close;

   if( test->doRangeTestFlag )
   {
      switch( test->theFunction )
      {
      case TA_NATR_TEST:
		  /* Special case: Unstable period to test */
         errNb = doRangeTest( rangeTestFunction,
                              TA_FUNC_UNST_NATR,
                              (void *)&testParam, 1, 0 );
         break;

	  case TA_ACCBANDS_TEST:
		  /* Special case: 3 outputs to test */
         errNb = doRangeTest( rangeTestFunction,
                              TA_TEST_UNST_NONE,
                              (void *)&testParam, 3, 0 );
         break;

      case TA_WAD_TEST:
         /* Special case: start-dependent (#127). The accumulator restarts at
          * startIdx, so a sub-range is a constant offset from the full-range
          * line and the sweep must check the shape, not the values -- the
          * same treatment AD and OBV get in test_per_hlcv.c. */
         errNb = doRangeTest( rangeTestFunction,
                              TA_TEST_UNST_NONE,
                              (void *)&testParam, 1,
                              TA_DO_NOT_COMPARE );
         break;

      default:
         errNb = doRangeTest( rangeTestFunction,
                              TA_TEST_UNST_NONE,
                              (void *)&testParam, 1, 0 );
         break;
      }

      if( errNb != TA_TEST_PASS )
         return errNb;
   }

   return TA_TEST_PASS;
}

