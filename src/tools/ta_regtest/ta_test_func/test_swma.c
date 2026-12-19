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
 *  121926 MF,CC  First version (#740).
 */

#include <stdio.h>
#include <math.h>

#include "ta_test_priv.h"
#include "ta_test_func.h"
#include "ta_utility.h"
#include "server_verify.h"

typedef struct { int idx; double value; } SwmaPin;

/* (x[t-3] + 2x[t-2] + 2x[t-1] + x[t]) / 6 in Python decimal at 60 digits over
 * the decimal literals of the 252-bar close corpus; idx is the output index.
 * TradingView's ta.swma (PyneCore 6.17.1) and pandas-ta-classic 0.9.0
 * swma(length=4) agree with TA_SWMA on this corpus to 2.3e-16 relative. */
static const SwmaPin swmaFull[] = {
   {   0,  94.1625 },
   {   1,  94.589166666666666667 },
   {  97, 114.21916666666666667 },
   { 247, 109.35333333333333333 },
   { 248, 108.86333333333333333 }
};

/* The same source, for the call over bars 100..110. */
static const SwmaPin swmaSub[] = {
   {  0, 114.21916666666666667 },
   { 10, 115.905 }
};

/* The corpus literals are not all doubles, so the oracle and the input differ
 * by about 1e-16 relative before any arithmetic; a wrong weight moves a value
 * by whole percent. */
#define SWMA_TOL 1e-12

static ErrorNumber swmaCheckPins( const char *what, const TA_Real *out,
                                  const SwmaPin *pin, int nbPin )
{
   int k;
   double err;
   const char *mode;

   for( k = 0; k < nbPin; k++ )
   {
      if( !checkOracleValue( out[pin[k].idx], pin[k].value, SWMA_TOL, 0.0, &err, &mode ) )
      {
         printf( "Fail: TA_SWMA %s out[%d]=%.17g want %.17g (%s err %.3e)\n",
                 what, pin[k].idx, out[pin[k].idx], pin[k].value, mode, err );
         return TA_TESTUTIL_TFRR_BAD_CALCULATION;
      }
   }
   return TA_TEST_PASS;
}

static ErrorNumber test_swma_golden( const TA_History *history )
{
   static TA_Real out[252];
   TA_Integer begIdx, nbElement;
   TA_RetCode retCode;
   ErrorNumber e;
   int n = (int)history->nbBars;

   if( TA_SWMA_Lookback() != 3 )
   {
      printf( "Fail: TA_SWMA_Lookback() = %d, want 3\n", TA_SWMA_Lookback() );
      return TA_TESTUTIL_TFRR_BAD_PARAM;
   }

   retCode = TA_SWMA( 0, n - 1, history->close, &begIdx, &nbElement, out );
   if( retCode != TA_SUCCESS || begIdx != 3 || nbElement != n - 3 )
   {
      printf( "Fail: TA_SWMA full range retCode %d begIdx %d nbElement %d\n",
              retCode, (int)begIdx, (int)nbElement );
      return TA_TESTUTIL_TFRR_BAD_BEGIDX;
   }
   e = swmaCheckPins( "full", out, swmaFull,
                      (int)(sizeof(swmaFull)/sizeof(swmaFull[0])) );
   if( e != TA_TEST_PASS )
      return e;

   retCode = TA_SWMA( 100, 110, history->close, &begIdx, &nbElement, out );
   if( retCode != TA_SUCCESS || begIdx != 100 || nbElement != 11 )
   {
      printf( "Fail: TA_SWMA 100..110 retCode %d begIdx %d nbElement %d\n",
              retCode, (int)begIdx, (int)nbElement );
      return TA_TESTUTIL_TFRR_BAD_BEGIDX;
   }
   e = swmaCheckPins( "100..110", out, swmaSub,
                      (int)(sizeof(swmaSub)/sizeof(swmaSub[0])) );
   if( e != TA_TEST_PASS )
      return e;

   retCode = TA_SWMA( 0, 2, history->close, &begIdx, &nbElement, out );
   if( retCode != TA_SUCCESS || nbElement != 0 )
   {
      printf( "Fail: TA_SWMA 0..2 retCode %d nbElement %d, want no output\n",
              retCode, (int)nbElement );
      return TA_TESTUTIL_TFRR_BAD_OUTNBELEMENT;
   }

   return TA_TEST_PASS;
}

/* TRIMA at period 4 has the same weights but keeps running sums, so the two
 * agree to rounding, not bitwise. */
static ErrorNumber test_swma_trima4( const TA_History *history )
{
   static TA_Real swma[252], trima[252];
   TA_Integer sBeg = 0, sNb = 0, tBeg = 0, tNb = 0;
   int n = (int)history->nbBars;
   int i;
   double err;
   const char *mode;

   if( TA_SWMA( 0, n - 1, history->close, &sBeg, &sNb, swma ) != TA_SUCCESS ||
       TA_TRIMA( 0, n - 1, history->close, 4, &tBeg, &tNb, trima ) != TA_SUCCESS ||
       sBeg != tBeg || sNb != tNb )
   {
      printf( "Fail: TA_SWMA vs TA_TRIMA(4) range %d/%d vs %d/%d\n",
              (int)sBeg, (int)sNb, (int)tBeg, (int)tNb );
      return TA_TESTUTIL_TFRR_BAD_BEGIDX;
   }

   for( i = 0; i < sNb; i++ )
   {
      if( !checkOracleValue( swma[i], trima[i], SWMA_TOL, 0.0, &err, &mode ) )
      {
         printf( "Fail: TA_SWMA out[%d]=%.17g vs TA_TRIMA(4) %.17g (%s err %.3e)\n",
                 i, swma[i], trima[i], mode, err );
         return TA_TESTUTIL_TFRR_BAD_CALCULATION;
      }
   }
   return TA_TEST_PASS;
}

/* A flat window must return its value exactly. */
static ErrorNumber test_swma_flat( void )
{
   static const double level[2] = { 94.15, 3.3 };
   TA_Real in[20], out[20];
   TA_Integer begIdx, nbElement;
   TA_RetCode retCode;
   int k, i;

   for( k = 0; k < 2; k++ )
   {
      for( i = 0; i < 20; i++ )
         in[i] = level[k];

      retCode = TA_SWMA( 0, 19, in, &begIdx, &nbElement, out );
      if( retCode != TA_SUCCESS || begIdx != 3 || nbElement != 17 )
      {
         printf( "Fail: TA_SWMA flat %.17g retCode %d begIdx %d nbElement %d\n",
                 level[k], retCode, (int)begIdx, (int)nbElement );
         return TA_TESTUTIL_TFRR_BAD_BEGIDX;
      }
      for( i = 0; i < nbElement; i++ )
      {
         if( out[i] != level[k] )
         {
            printf( "Fail: TA_SWMA flat %.17g out[%d]=%.17g\n", level[k], i, out[i] );
            return TA_TESTUTIL_TFRR_BAD_CALCULATION;
         }
      }

      if( server_verify_active() )
      {
         ErrorNumber e = server_verify( "SWMA", 0, 19, 20,
                                        retCode, begIdx, nbElement,
                                        (const TA_Real*[]){ in, NULL },
                                        NULL, 0,
                                        (const TA_Real*[]){ out, NULL }, NULL );
         if( e != TA_TEST_PASS )
            return e;
      }
   }
   return TA_TEST_PASS;
}

ErrorNumber test_func_swma( TA_History *history )
{
   ErrorNumber e;

   e = test_swma_golden( history );
   if( e != TA_TEST_PASS )
      return e;

   e = test_swma_trima4( history );
   if( e != TA_TEST_PASS )
      return e;

   return test_swma_flat();
}
