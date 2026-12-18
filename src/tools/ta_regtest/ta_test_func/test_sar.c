/* TA-LIB Copyright (c) 1999-2027, Mario Fortier
 * SPDX-License-Identifier: BSD-3-Clause
 */

/* List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  MF       Mario Fortier
 *
 *
 * Change history:
 *
 *  MMDDYY BY   Description
 *  -------------------------------------------------------------------
 *  112400 MF   First version.
 *
 */

/* Description:
 *     Test Parabolic SAR function using the example given
 *     in Wilder's book.
 */

/**** Headers ****/
#include <stdio.h>
#include <string.h>
#include <math.h>

#include "ta_test_priv.h"
#include "ta_test_func.h"
#include "ta_utility.h"
#include "server_verify.h"

/**** External functions declarations. ****/
/* None */

/**** External variables declarations. ****/
/* None */

/**** Global variables definitions.    ****/
/* None */

/**** Local declarations.              ****/
typedef struct
{
   TA_Integer useWilderData;
   TA_Integer startIdx;
   TA_Integer endIdx;

   TA_Real optInAcceleration;
   TA_Real optInMaximum;

   TA_RetCode expectedRetCode;

   TA_Integer oneOfTheExpectedOutRealIndex0;
   TA_Real    oneOfTheExpectedOutReal0;

   TA_Integer expectedBegIdx;
   TA_Integer expectedNbElement;
} TA_Test;

typedef struct
{
   const TA_Test *test;
   const TA_Real *close;
} TA_RangeTestParam;

/**** Local functions declarations.    ****/
static ErrorNumber do_test( const TA_History *history,
                            const TA_Test *test );
static ErrorNumber do_test_sarext( const TA_Test *test );
static ErrorNumber test_sarext_params( void );

/**** Local variables definitions.     ****/

static TA_Real wilderHigh[] =
{
51.12,
52.35,52.1,51.8,52.1,52.5,52.8,52.5,53.5,53.5,53.8,54.2,53.4,53.5,
54.4,55.2,55.7,57,57.5,58,57.7,58,57.5,57,56.7,57.5,
56.70,56.00,56.20,54.80,55.50,54.70,54.00,52.50,51.00,51.50,51.70,53.00
};

static TA_Real wilderLow[] =
{
50.0,
51.5,51,50.5,51.25,51.7,51.85,51.5,52.3,52.5,53,53.5,52.5,52.1,53,
54,55,56,56.5,57,56.5,57.3,56.7,56.3,56.2,56,
55.50,55.00,54.90,54.00,54.50,53.80,53.00,51.50,50.00,50.50,50.20,51.50
};

#define WILDER_NB_BAR (sizeof(wilderLow)/sizeof(TA_Real))

static TA_Test tableTest[] =
{
   /**************************************/
   /*      SAR TEST WITH WILDER DATA     */
   /**************************************/
   { 1, 0, (WILDER_NB_BAR-1), 0.02, 0.20, TA_SUCCESS,  0, 50.00,   1, (WILDER_NB_BAR-1) }, /* First Value */
   { 1, 0, (WILDER_NB_BAR-1), 0.02, 0.20, TA_SUCCESS,  1, 50.047,  1, (WILDER_NB_BAR-1) },
   { 1, 0, (WILDER_NB_BAR-1), 0.02, 0.20, TA_SUCCESS,  4, 50.182,  1, (WILDER_NB_BAR-1) },
   { 1, 0, (WILDER_NB_BAR-1), 0.02, 0.20, TA_SUCCESS, 35, 52.93,   1, (WILDER_NB_BAR-1) },
   { 1, 0, (WILDER_NB_BAR-1), 0.02, 0.20, TA_SUCCESS, 36, 50.00,   1, (WILDER_NB_BAR-1) } /* Last value */
};

#define NB_TEST (sizeof(tableTest)/sizeof(TA_Test))

/**** Global functions definitions.   ****/
ErrorNumber test_func_sar( TA_History *history )
{
   unsigned int i;
   ErrorNumber retValue;

   /* Set all the unstable period to a weird value. This is to make sure
    * that no unstable period affects the SAR.
    */
   TA_SetUnstablePeriod( TA_FUNC_UNST_ALL, 124 );

   for( i=0; i < NB_TEST; i++ )
   {
      if( (int)tableTest[i].expectedNbElement > (int)history->nbBars )
      {
         printf( "%s Failed Bad Parameter for Test #%d (%d,%d)\n", __FILE__,
                 i, tableTest[i].expectedNbElement, history->nbBars );
         return TA_TESTUTIL_TFRR_BAD_PARAM;
      }

      retValue = do_test( history, &tableTest[i] );
      if( retValue != 0 )
      {
         printf( "%s Failed Test #%d (Code=%d)\n", __FILE__,
                 i, retValue );
         return retValue;
      }

      retValue = do_test_sarext( &tableTest[i] );
      if( retValue != 0 )
      {
         printf( "%s Failed SAREXT Test #%d (Code=%d)\n", __FILE__,
                 i, retValue );
         return retValue;
      }
   }

   retValue = test_sarext_params();

   /* Re-initialize all the unstable period to zero. */
   TA_SetUnstablePeriod( TA_FUNC_UNST_ALL, 0 );

   return retValue;
}

/**** Local functions definitions.     ****/

static ErrorNumber do_test( const TA_History *history,
                            const TA_Test *test )
{
   TA_RetCode retCode;
   ErrorNumber errNb;
   TA_Integer outBegIdx;
   TA_Integer outNbElement;

   const TA_Real *highPtr;
   const TA_Real *lowPtr;
   TA_Integer nbPriceBar;

   /* Set to NAN all the elements of the gBuffers.  */
   clearAllBuffers();

   /* Build the input. */
   if( test->useWilderData )
   {
      highPtr = wilderHigh;
      lowPtr  = wilderLow;
      nbPriceBar = WILDER_NB_BAR;
   }
   else
   {
      highPtr = history->high;
      lowPtr  = history->low;
      nbPriceBar = history->nbBars;
   }

   setInputBuffer( 0, highPtr,  nbPriceBar );
   setInputBuffer( 1, lowPtr,   nbPriceBar );

   /* Make a simple first call. */
   retCode = TA_SAR( test->startIdx,
                     test->endIdx,
                     gBuffer[0].in,
                     gBuffer[1].in,
                     test->optInAcceleration,
                     test->optInMaximum,
                     &outBegIdx,
                     &outNbElement,
                     gBuffer[0].out0 );

   errNb = checkDataSame( gBuffer[0].in, highPtr, nbPriceBar );
   if( errNb != TA_TEST_PASS )
      return errNb;
   errNb = checkDataSame( gBuffer[1].in, lowPtr, nbPriceBar );
   if( errNb != TA_TEST_PASS )
      return errNb;

   CHECK_EXPECTED_VALUE( gBuffer[0].out0, 0 );

   if( server_verify_active() )
   {
      errNb = server_verify("SAR", test->startIdx, test->endIdx, nbPriceBar,
                            retCode, outBegIdx, outNbElement,
                            (const TA_Real*[]){ gBuffer[0].in, gBuffer[1].in, NULL },
                            (double[]){ test->optInAcceleration, test->optInMaximum }, 2,
                            (const TA_Real*[]){ gBuffer[0].out0, NULL }, NULL);
      if( errNb != TA_TEST_PASS ) return errNb;
   }

   outBegIdx = outNbElement = 0;

   /* Make another call where the input and the output are the
    * same buffer.
    */
   retCode = TA_SAR( test->startIdx,
                     test->endIdx,
                     gBuffer[0].in,
                     gBuffer[1].in,
                     test->optInAcceleration,
                     test->optInMaximum,
                     &outBegIdx,
                     &outNbElement,
                     gBuffer[1].in );

   /* The previous call should have the same output as this call.
    */
   errNb = checkSameContent( gBuffer[0].out0, gBuffer[1].in );
   if( errNb != TA_TEST_PASS )
      return errNb;

   CHECK_EXPECTED_VALUE( gBuffer[1].in, 0 );

   if( errNb != TA_TEST_PASS )
      return errNb;

   /* Make sure the other input is untouched. */
   errNb = checkDataSame( gBuffer[0].in, highPtr, nbPriceBar );
   if( errNb != TA_TEST_PASS )
      return errNb;

   /* Repeat that last test but with the first parameter this time. */

   /* Set to NAN all the elements of the gBuffers.  */
   clearAllBuffers();

   /* Build the input. */
   setInputBuffer( 0, highPtr,  nbPriceBar );
   setInputBuffer( 1, lowPtr,   nbPriceBar );

   /* Make another call where the input and the output are the
    * same buffer.
    */
   retCode = TA_SAR( test->startIdx,
                     test->endIdx,
                     gBuffer[0].in,
                     gBuffer[1].in,
                     test->optInAcceleration,
                     test->optInMaximum,
                     &outBegIdx,
                     &outNbElement,
                     gBuffer[0].in );

   /* The previous call should have the same output as this call.
    */
   errNb = checkSameContent( gBuffer[0].out0, gBuffer[0].in );
   if( errNb != TA_TEST_PASS )
      return errNb;

   CHECK_EXPECTED_VALUE( gBuffer[0].in, 0 );

   if( errNb != TA_TEST_PASS )
      return errNb;

   /* Make sure the other input is untouched. */
   errNb = checkDataSame( gBuffer[1].in, lowPtr, nbPriceBar);
   if( errNb != TA_TEST_PASS )
      return errNb;

   return TA_TEST_PASS;
}

/* SAREXT set up as SAR: same magnitudes, negative while short. */
static ErrorNumber do_test_sarext( const TA_Test *test )
{
   TA_RetCode retCode;
   ErrorNumber errNb;
   TA_Integer outBegIdx;
   TA_Integer outNbElement;
   TA_RetCode sarRetCode;
   TA_Integer sarBegIdx;
   TA_Integer sarNbElement;
   TA_Integer i;
   const double optParams[8] = { 0.0, 0.0,
                                 test->optInAcceleration, test->optInAcceleration, test->optInMaximum,
                                 test->optInAcceleration, test->optInAcceleration, test->optInMaximum };

   clearAllBuffers();
   setInputBuffer( 0, wilderHigh, WILDER_NB_BAR );
   setInputBuffer( 1, wilderLow,  WILDER_NB_BAR );

   retCode = TA_SAREXT( test->startIdx,
                        test->endIdx,
                        gBuffer[0].in,
                        gBuffer[1].in,
                        optParams[0], optParams[1],
                        optParams[2], optParams[3], optParams[4],
                        optParams[5], optParams[6], optParams[7],
                        &outBegIdx,
                        &outNbElement,
                        gBuffer[0].out0 );

   if( server_verify_active() )
   {
      errNb = server_verify("SAREXT", test->startIdx, test->endIdx, WILDER_NB_BAR,
                            retCode, outBegIdx, outNbElement,
                            (const TA_Real*[]){ gBuffer[0].in, gBuffer[1].in, NULL },
                            optParams, 8,
                            (const TA_Real*[]){ gBuffer[0].out0, NULL }, NULL);
      if( errNb != TA_TEST_PASS ) return errNb;
   }

   /* Wilder's example is long at output 0, short at 35, long again at 36. */
   if( retCode == TA_SUCCESS && outNbElement == test->expectedNbElement )
   {
      if( !(gBuffer[0].out0[0] > 0.0) ||
          !(gBuffer[0].out0[35] < 0.0) ||
          !(gBuffer[0].out0[36] > 0.0) )
      {
         printf( "SAREXT sign: out[0]=%g out[35]=%g out[36]=%g\n",
                 gBuffer[0].out0[0], gBuffer[0].out0[35], gBuffer[0].out0[36] );
         return TA_TESTUTIL_TFRR_BAD_CALCULATION;
      }
   }

   for( i=0; i < outNbElement; i++ )
      gBuffer[0].out1[i] = fabs( gBuffer[0].out0[i] );

   CHECK_EXPECTED_VALUE( gBuffer[0].out1, 0 );

   sarRetCode = TA_SAR( test->startIdx,
                        test->endIdx,
                        gBuffer[0].in,
                        gBuffer[1].in,
                        test->optInAcceleration,
                        test->optInMaximum,
                        &sarBegIdx,
                        &sarNbElement,
                        gBuffer[0].out2 );

   if( sarRetCode != retCode ||
       sarBegIdx != outBegIdx ||
       sarNbElement != outNbElement )
   {
      printf( "SAREXT vs SAR range: retCode %d/%d begIdx %d/%d nbElement %d/%d\n",
              retCode, sarRetCode, outBegIdx, sarBegIdx, outNbElement, sarNbElement );
      return TA_TESTUTIL_TFRR_BAD_CALCULATION;
   }

   /* Exact on purpose: configured as SAR, SAREXT runs the same arithmetic,
    * so a tolerance would hide a divergence.
    */
   for( i=0; i < outNbElement; i++ )
   {
      if( gBuffer[0].out1[i] != gBuffer[0].out2[i] )
      {
         printf( "SAREXT vs SAR at %d: |SAREXT|=%.17g SAR=%.17g\n",
                 i, gBuffer[0].out1[i], gBuffer[0].out2[i] );
         return TA_TESTUTIL_TFRR_BAD_CALCULATION;
      }
   }

   return TA_TEST_PASS;
}

static ErrorNumber test_sarext_params( void )
{
   static const struct
   {
      const char *name;
      double optParams[8];
      struct { unsigned int index; TA_Real value; } expected[3];
   } cases[] =
   {
      { "long start", { 49.5, 0.0, 0.02, 0.02, 0.20, 0.02, 0.02, 0.20 },
        { { 0, 49.5 }, { 1, 49.557 }, { 13, 52.018815 } } },
      { "short start", { -53.0, 0.0, 0.02, 0.02, 0.20, 0.02, 0.02, 0.20 },
        { { 0, -53.0 }, { 4, -52.612864 }, { 5, 50.5 } } },
      { "offset on reverse", { 0.0, 0.01, 0.02, 0.02, 0.20, 0.02, 0.02, 0.20 },
        { { 22, -58.58 }, { 23, -58.5344 }, { 36, 49.5 } } },
      { "asymmetric", { 0.0, 0.0, 0.02, 0.02, 0.20, 0.04, 0.04, 0.40 },
        { { 20, 55.848973 }, { 24, -57.79344 }, { 35, 50.0 } } },
      { "init above max", { 0.0, 0.0, 0.30, 0.02, 0.20, 0.30, 0.02, 0.20 },
        { { 1, 50.47 }, { 2, -52.35 }, { 23, -57.66 } } }
   };
   unsigned int i, j;

   for( i=0; i < sizeof(cases)/sizeof(cases[0]); i++ )
   {
      const double *opt = cases[i].optParams;
      TA_Integer outBegIdx = 0, outNbElement = 0;
      TA_RetCode retCode;

      clearAllBuffers();
      setInputBuffer( 0, wilderHigh, WILDER_NB_BAR );
      setInputBuffer( 1, wilderLow,  WILDER_NB_BAR );

      retCode = TA_SAREXT( 0, WILDER_NB_BAR-1, gBuffer[0].in, gBuffer[1].in,
                           opt[0], opt[1], opt[2], opt[3], opt[4], opt[5], opt[6], opt[7],
                           &outBegIdx, &outNbElement, gBuffer[0].out0 );

      if( retCode != TA_SUCCESS || outBegIdx != 1 || outNbElement != WILDER_NB_BAR-1 )
      {
         printf( "SAREXT %s: retCode=%d, outBegIdx=%d, outNbElement=%d\n",
                 cases[i].name, retCode, outBegIdx, outNbElement );
         return TA_TESTUTIL_TFRR_BAD_CALCULATION;
      }

      for( j=0; j < sizeof(cases[i].expected)/sizeof(cases[i].expected[0]); j++ )
      {
         unsigned int index = cases[i].expected[j].index;
         TA_Real expected = cases[i].expected[j].value;
         TA_Real actual = gBuffer[0].out0[index];
         if( !TA_REAL_EQ( actual, expected, 1e-6 ) )
         {
            printf( "SAREXT %s: out[%u] expected %.10g, got %.10g\n",
                    cases[i].name, index, expected, actual );
            return TA_TESTUTIL_TFRR_BAD_CALCULATION;
         }
      }

      if( server_verify_active() )
      {
         ErrorNumber errNb = server_verify(
            "SAREXT", 0, WILDER_NB_BAR-1, WILDER_NB_BAR, retCode, outBegIdx, outNbElement,
            (const TA_Real*[]){ gBuffer[0].in, gBuffer[1].in, NULL }, opt, 8,
            (const TA_Real*[]){ gBuffer[0].out0, NULL }, NULL );
         if( errNb != TA_TEST_PASS ) return errNb;
      }
   }
   return TA_TEST_PASS;
}

