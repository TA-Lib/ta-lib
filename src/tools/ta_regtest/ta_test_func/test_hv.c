/* TA-LIB Copyright (c) 1999-2026, Mario Fortier
 * All rights reserved.
 */

#include <math.h>
#include <stdio.h>

#include "ta_test_priv.h"
#include "ta_test_func.h"
#include "server_verify.h"

#define HV_GUARD_NB 840

/* pandas-ta-classic 0.9.0 hvol(close, length=N), divided by 100, on the
 * 252-bar TA-Lib reference close corpus. Tolerances are absolute: period 2
 * allows more rounding room, while periods 20 and 50 use the ~1e-14 bound
 * expected for these pinned first-window values. */
static const struct { int period; double value; double tolerance; } hvOracle[] = {
   {  2, 0.45169365800445588, 1e-12 },
   { 20, 0.47466223365543037, 1e-14 },
   { 50, 0.40786295391486876, 1e-14 },
};

static double hv_ref( const double *in, int bar, int period, double annualization )
{
   double mean = 0.0, sum = 0.0, previous, current, r;
   int j;

   for( j = bar - period + 1; j <= bar; j++ )
   {
      previous = in[j-1];
      current = in[j];
      r = ( current > 0.0 && previous > 0.0 ) ? log( current / previous ) : 0.0;
      mean += r;
   }
   mean /= (double)period;
   for( j = bar - period + 1; j <= bar; j++ )
   {
      previous = in[j-1];
      current = in[j];
      r = ( current > 0.0 && previous > 0.0 ) ? log( current / previous ) : 0.0;
      r -= mean;
      sum += r * r;
   }
   return ( sum > 0.0 )
      ? sqrt( annualization ) * sqrt( sum / (double)(period - 1) )
      : 0.0;
}

ErrorNumber test_func_hv( TA_History *history )
{
   static const double sample[] = {
      100.0, 101.0, 99.0, 102.0, 105.0, 104.0, 108.0, 107.0, 110.0,
      109.0, 112.0, 111.0, 115.0, 113.0, 116.0, 118.0, 117.0, 120.0,
      119.0, 121.0, 123.0, 122.0, 125.0, 124.0, 128.0
   };
   static const double golden[] = {
      0.33619911378304435,
      0.35624337293271363,
      0.30957357122436996
   };
   static const int periods[] = { 2, 5, 20 };
   double out[HV_GUARD_NB], bad[HV_GUARD_NB], flat[HV_GUARD_NB], want, err;
   static TA_Real rocr[252], logged[252], composed[252];
   int i, p, beg, nb, rBeg, rNb, lBeg, lNb, sBeg, sNb;
   TA_RetCode rc;

   for( p = 0; p < (int)(sizeof(hvOracle)/sizeof(hvOracle[0])); p++ )
   {
      rc = TA_HV( 0, 251, history->close, hvOracle[p].period, 252.0,
                  &beg, &nb, out );
      if( rc != TA_SUCCESS || beg != hvOracle[p].period ||
          fabs( out[0] - hvOracle[p].value ) > hvOracle[p].tolerance )
      {
         printf( "HV oracle failed: period=%d got=%.17g want=%.17g\n",
                 hvOracle[p].period, out[0], hvOracle[p].value );
         return TA_TESTUTIL_TFRR_BAD_CALCULATION;
      }
   }

   rc = TA_ROCR( 0, 251, history->close, 1, &rBeg, &rNb, rocr );
   if( rc != TA_SUCCESS )
      return TA_TESTUTIL_TFRR_BAD_RETCODE;
   rc = TA_LN( 0, rNb-1, rocr, &lBeg, &lNb, logged );
   if( rc != TA_SUCCESS )
      return TA_TESTUTIL_TFRR_BAD_RETCODE;
   for( p = 0; p < (int)(sizeof(hvOracle)/sizeof(hvOracle[0])); p++ )
   {
      int period = hvOracle[p].period;
      double scale = sqrt( 252.0 * (double)period / (double)(period-1) );

      rc = TA_STDDEV( 0, lNb-1, logged, period, scale,
                      &sBeg, &sNb, composed );
      if( rc != TA_SUCCESS || sBeg != period-1 || sNb != 252-period )
         return TA_TESTUTIL_TFRR_BAD_RETCODE;
      rc = TA_HV( 0, 251, history->close, period, 252.0, &beg, &nb, out );
      if( rc != TA_SUCCESS )
         return TA_TESTUTIL_TFRR_BAD_RETCODE;
      for( i = 0; i < nb; i++ )
      {
         err = fabs( out[i] - composed[i] ) / fmax( 1.0, fabs( composed[i] ) );
         if( err > 1e-11 )
         {
            printf( "HV composition mismatch: period=%d bar=%d err=%.3g\n",
                    period, beg+i, err );
            return TA_TESTUTIL_TFRR_BAD_CALCULATION;
         }
      }
   }

   rc = TA_HV( 0, (int)(sizeof(sample)/sizeof(sample[0])) - 1,
               sample, 2, 252.0, &beg, &nb, out );
   if( rc != TA_SUCCESS || beg != 2 || nb != 23 )
   {
      printf( "HV sample range failed: rc=%d beg=%d nb=%d\n", (int)rc, beg, nb );
      return TA_TESTUTIL_TFRR_BAD_RETCODE;
   }
   for( p = 0; p < 3; p++ )
   {
      int period = periods[p];
      rc = TA_HV( 0, (int)(sizeof(sample)/sizeof(sample[0])) - 1,
                  sample, period, 252.0, &beg, &nb, out );
      want = golden[p];
      err = fabs( out[0] - want );
      if( rc != TA_SUCCESS || beg != period || err > 1e-13 )
      {
         printf( "HV golden failed: period=%d got=%.17g want=%.17g err=%.3g\n",
                 period, out[0], want, err );
         return TA_TESTUTIL_TFRR_BAD_CALCULATION;
      }
   }

   for( i = 0; i < HV_GUARD_NB; i++ )
   {
      bad[i] = ( i == 17 ) ? 0.0 : 100.0 + (double)((i * 37) % 23);
      flat[i] = 100.0;
   }

   rc = TA_HV( 0, HV_GUARD_NB-1, bad, 20, 252.0, &beg, &nb, out );
   if( rc != TA_SUCCESS || beg != 20 || nb != HV_GUARD_NB-20 )
      return TA_TESTUTIL_TFRR_BAD_RETCODE;
   for( i = 0; i < nb; i++ )
   {
      if( !isfinite( out[i] ) )
      {
         printf( "HV guard produced non-finite output at bar %d\n", beg+i );
         return TA_TESTUTIL_TFRR_BAD_CALCULATION;
      }
      want = hv_ref( bad, beg+i, 20, 252.0 );
      if( fabs( out[i] - want ) > 1e-12 )
      {
         printf( "HV guard mismatch at bar %d: got=%.17g want=%.17g\n",
                 beg+i, out[i], want );
         return TA_TESTUTIL_TFRR_BAD_CALCULATION;
      }
   }

   rc = TA_HV( 0, HV_GUARD_NB-1, bad, 20, 1.0, &beg, &nb, out );
   if( rc != TA_SUCCESS )
      return TA_TESTUTIL_TFRR_BAD_RETCODE;
   for( i = 0; i < nb; i++ )
   {
      want = hv_ref( bad, beg+i, 20, 1.0 );
      if( fabs( out[i] - want ) > 1e-13 )
         return TA_TESTUTIL_TFRR_BAD_CALCULATION;
   }

   rc = TA_HV( 0, HV_GUARD_NB-1, flat, 20, 252.0, &beg, &nb, out );
   if( rc != TA_SUCCESS )
      return TA_TESTUTIL_TFRR_BAD_RETCODE;
   for( i = 0; i < nb; i++ )
      if( out[i] != 0.0 )
         return TA_TESTUTIL_TFRR_BAD_CALCULATION;

   rc = TA_HV( 0, HV_GUARD_NB-1, bad, 20, 0.0, &beg, &nb, out );
   if( rc != TA_SUCCESS )
      return TA_TESTUTIL_TFRR_BAD_RETCODE;
   for( i = 0; i < nb; i++ )
      if( out[i] != 0.0 )
         return TA_TESTUTIL_TFRR_BAD_CALCULATION;

   if( server_verify_active() )
   {
      rc = TA_HV( 0, HV_GUARD_NB-1, bad, 20, 252.0, &beg, &nb, out );
      if( rc != TA_SUCCESS )
         return TA_TESTUTIL_TFRR_BAD_RETCODE;
      ErrorNumber e = server_verify( "HV", 0, HV_GUARD_NB-1, HV_GUARD_NB,
         rc, beg, nb,
         (const TA_Real*[]){ bad, NULL },
         (double[]){ 20.0, 252.0 }, 2,
         (const TA_Real*[]){ out, NULL }, NULL );
      if( e != TA_TEST_PASS )
         return e;
   }

   rc = TA_HV( 0, 10, bad, 1, 252.0, &beg, &nb, out );
   if( rc != TA_BAD_PARAM )
   {
      printf( "HV period=1 accepted: rc=%d\n", (int)rc );
      return TA_TESTUTIL_TFRR_BAD_RETCODE;
   }

   (void)history;
   return TA_TEST_PASS;
}
