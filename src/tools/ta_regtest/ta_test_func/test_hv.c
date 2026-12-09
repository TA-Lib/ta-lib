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
 * (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR
 * SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION)
 * HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT,
 * STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE)
 * ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF
 * ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
 */

/* List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  KM       Kartik Maheshwari
 *  MF       Mario Fortier
 *  CC       Claude Code (AI assistant)
 *
 * Change history:
 *
 *  MMDDYY BY     Description
 *  -------------------------------------------------------------------
 *  120826 KM     First version (issue #687).
 *  120826 MF,CC  Legs on SHARPE's plan; frozen oracle rows.
 *  120926 MF,CC  Hull's Example 12.5.
 *
 */

/* Description:
 *     Test TA_HV, the annualised sample standard deviation of guarded one-bar
 *     log returns.
 *
 *     Legs:
 *       hull         the worked example of the formula's textbook source
 *       oracle       frozen pandas-ta-classic and R TTR rows, and the exact
 *                    value, on the 252-bar close series
 *       shapes       every window of hand-built series against a two-pass
 *                    recomputation from the guarded returns; every window
 *                    whose returns are all the same double is exactly 0.0
 *       identity     annualization is a post-scale by sqrt(A), bit for bit
 *       composition  STDDEV(LN(ROCR(x, 1))) scaled by sqrt(A*n/(n-1))
 *       alias        outReal == inReal, bitwise
 *       contract     lookback, the parameter ranges
 *       range        doRangeTestEx
 *
 *     WHAT EACH LEG CAN SEE, measured by mutating the generator input and
 *     regenerating; every leg named goes red first.
 *
 *       population divisor                         hull, shapes
 *       A for sqrt(A)                              hull, shapes
 *       sqrt(A) inside the root                    identity
 *       simple returns for log returns             hull, shapes
 *       guard x != 0 for x > 0                     shapes (negative price)
 *       no guard                                   shapes (zero price)
 *       no spread trigger, no re-anchor            shapes (equal returns)
 *       lookback n-1                               contract; test_abstract.c first
 *
 *     No leg sees the periodic rebuild or the floor on the sum dropped: the
 *     rebuild bounds rounding carried over windows that never trip the
 *     trigger, below the tolerance on these series, and the triggers re-anchor
 *     every window whose sum could round below zero before its output.
 */

/**** Headers ****/
#include <stdio.h>
#include <math.h>
#include <string.h>

#include "ta_test_priv.h"
#include "ta_test_func.h"
#include "ta_utility.h"
#include "server_verify.h"

/**** Local declarations. ****/
#define HV_CAP 3200

#define HV_SERVER_VERIFY(sIdx, eIdx, nbBars, rc, beg, nb, inArr, period, ann, outArr) \
   do {                                                                          \
      if( server_verify_active() )                                               \
      {                                                                          \
         int svCmp_ = server_verify_value_comparisons();                         \
         ErrorNumber svErr_ = server_verify(                                     \
            "HV", (sIdx), (eIdx), (nbBars), (rc), (beg), (nb),                   \
            (const TA_Real*[]){ (inArr), NULL },                                 \
            (double[]){ (double)(period), (ann) }, 2,                            \
            (const TA_Real*[]){ (outArr), NULL }, NULL );                        \
         if( svErr_ != TA_TEST_PASS )                                            \
            return svErr_;                                                       \
         if( server_verify_value_comparisons() == svCmp_ )                       \
         {                                                                       \
            printf( "HV [period %d]: server_verify compared no server "          \
                    "despite live pipes\n", (int)(period) );                     \
            return TA_HV_VACUOUS;                                                \
         }                                                                       \
      }                                                                          \
   } while(0)

#define HV_DIST(got, want) (fabs( (got) - (want) ) / fmax( 1.0, fabs( want ) ))

/* Against the two-pass recomputation below: the running sums carry the
 * rounding of every return that passed through the window since the last
 * rebuild. Measured worst 1.2e-14, on the hand-built series. */
#define HV_REF_TOL 4e-14

/* Against the composition, whose STDDEV kernel is the looser side. Measured
 * worst 7.0e-14 on the 252-bar close, at n = 2. */
#define HV_COMP_TOL 2e-13

/* Comparisons each leg makes, pinned exactly so a leg that stops comparing
 * fails. Every count is decided from the inputs alone. */
#define HV_COV_REF    39491
#define HV_COV_EQUAL  2975
#define HV_COV_ZERO   289
#define HV_COV_NEG    284
#define HV_COV_ANN0   6003
#define HV_COV_ANN    3960
#define HV_COV_COMP   1573
#define HV_COV_ALIAS  9568
#define HV_COV_ORACLE 59
#define HV_COV_HULL   2

static int g_hvRefCmp;
static int g_hvEqualCmp;
static int g_hvZeroCmp;
static int g_hvNegCmp;
static int g_hvAnn0Cmp;
static int g_hvAnnCmp;
static int g_hvCompCmp;
static int g_hvAliasCmp;
static int g_hvOracleCmp;
static int g_hvHullCmp;

static ErrorNumber test_hv_hull( void );
static ErrorNumber test_hv_shapes( const TA_History *history );
static ErrorNumber test_hv_identity( const TA_History *history );
static ErrorNumber test_hv_composition( const TA_History *history );
static ErrorNumber test_hv_aliasing( const TA_History *history );
static ErrorNumber test_hv_contract( const TA_History *history );
static ErrorNumber test_hv_range( const TA_History *history );
static ErrorNumber test_hv_oracle( const TA_History *history );

ErrorNumber test_func_hv( TA_History *history )
{
   ErrorNumber err;

   g_hvRefCmp = g_hvEqualCmp = g_hvZeroCmp = g_hvNegCmp = g_hvAnn0Cmp = 0;
   g_hvAnnCmp = g_hvCompCmp = g_hvAliasCmp = g_hvOracleCmp = g_hvHullCmp = 0;

#define HV_RUN(call) do { err = (call); if( err != TA_TEST_PASS ) return err; } while(0)
   HV_RUN( test_hv_hull() );
   HV_RUN( test_hv_shapes( history ) );
   HV_RUN( test_hv_identity( history ) );
   HV_RUN( test_hv_composition( history ) );
   HV_RUN( test_hv_aliasing( history ) );
   HV_RUN( test_hv_contract( history ) );
   HV_RUN( test_hv_range( history ) );
   HV_RUN( test_hv_oracle( history ) );
#undef HV_RUN

   if( history->nbBars == 252 )
   {
      static const struct { const char *leg; int want; const int *got; } cov[] = {
         { "two-pass",            HV_COV_REF,    &g_hvRefCmp    },
         { "equal returns",       HV_COV_EQUAL,  &g_hvEqualCmp  },
         { "zero price",          HV_COV_ZERO,   &g_hvZeroCmp   },
         { "negative price",      HV_COV_NEG,    &g_hvNegCmp    },
         { "annualization 0",     HV_COV_ANN0,   &g_hvAnn0Cmp   },
         { "annualization",       HV_COV_ANN,    &g_hvAnnCmp    },
         { "composition",         HV_COV_COMP,   &g_hvCompCmp   },
         { "alias",               HV_COV_ALIAS,  &g_hvAliasCmp  },
         { "oracle",              HV_COV_ORACLE, &g_hvOracleCmp },
         { "Hull",                HV_COV_HULL,   &g_hvHullCmp   },
      };
      unsigned int c;
      int bad = 0;

      for( c = 0; c < sizeof(cov)/sizeof(cov[0]); c++ )
      {
         if( *cov[c].got != cov[c].want )
         {
            printf( "HV Fail: the %s leg compared %d times, not the %d this "
                    "file was written with\n", cov[c].leg, *cov[c].got,
                    cov[c].want );
            bad = 1;
         }
      }
      if( bad )
         return TA_HV_VACUOUS;
   }

   return TA_TEST_PASS;
}

/**** Local functions definitions. ****/

static int hv_guarded( const double *in, int bar )
{
   return !(in[bar] > 0.0 && in[bar-1] > 0.0);
}

static double hv_return( const double *in, int bar )
{
   return hv_guarded( in, bar ) ? 0.0 : log( in[bar] / in[bar-1] );
}

/* The ratio a return is the log of; a guarded return is ln(1). Equal keys give
 * equal returns on any libm. */
static double hv_key( const double *in, int bar )
{
   return hv_guarded( in, bar ) ? 1.0 : in[bar] / in[bar-1];
}

static int hv_equal_window( const double *in, int bar, int period )
{
   double first = hv_key( in, bar-period+1 );
   int j;

   for( j = bar-period+2; j <= bar; j++ )
      if( hv_key( in, j ) != first )
         return 0;
   return 1;
}

/* Two fresh passes over each window, deviations measured from the window's
 * first return, so nothing carries over from one window to the next. */
static double hv_two_pass( const double *in, int bar, int period, double ann )
{
   double base = hv_return( in, bar-period+1 ), mean = 0.0, m2 = 0.0, d;
   int j;

   for( j = bar-period+1; j <= bar; j++ )
      mean += hv_return( in, j ) - base;
   mean /= (double)period;
   for( j = bar-period+1; j <= bar; j++ )
   {
      d = (hv_return( in, j ) - base) - mean;
      m2 += d * d;
   }
   return m2 > 0.0 ? sqrt( ann ) * sqrt( m2 / (double)(period-1) ) : 0.0;
}

/* Prices as whole cents, so every price is the 2-decimal value a feed sends. */
static double hv_cents( long c )
{
   return (double)c / 100.0;
}

static unsigned int hv_lcg( unsigned int *s )
{
   *s = *s * 1664525u + 1013904223u;
   return *s >> 8;
}

enum { SHAPE_STEPS, SHAPE_EQUAL, SHAPE_SPIKE_FLAT, SHAPE_SPIKE_TINY, SHAPE_GUARD,
       SHAPE_WALK, SHAPE_COUNT };
static const char *const hvShapeName[SHAPE_COUNT] =
   { "doubling/halving", "equal returns", "spike then flat", "spike then tiny",
     "zero and negative prices", "long walk" };

/* A price within 8 units in the last place of x*c whose ratio to x is
 * exactly c; 0 when none is. */
static double hv_next_equal( double x, double c )
{
   double up = x * c, down = up;
   int k;

   for( k = 0; k <= 8; k++ )
   {
      if( up / x == c )
         return up;
      if( down / x == c )
         return down;
      up = nextafter( up, INFINITY );
      down = nextafter( down, -INFINITY );
   }
   return 0.0;
}

/* Builds a series of HV_CAP bars or fewer; returns its length. */
static int hv_build( int shape, double *x )
{
   unsigned int s = 12345u;
   long c = 10000;
   int i, n = 0;

   switch( shape )
   {
   case SHAPE_STEPS:
      /* Doubling, halving, flat, then alternating: every ratio is exactly 2,
       * 0.5 or 1. */
      x[n++] = 1.0;
      for( i = 0; i < 60; i++, n++ ) x[n] = x[n-1] * 2.0;
      for( i = 0; i < 60; i++, n++ ) x[n] = x[n-1] * 0.5;
      for( i = 0; i < 40; i++, n++ ) x[n] = x[n-1];
      for( i = 0; i < 40; i++, n++ ) x[n] = (i & 1) ? x[n-1] * 2.0 : x[n-1] * 0.5;
      break;
   case SHAPE_EQUAL:
      /* Ratios of exactly 1.07 from 273.15, then of exactly 1.0213 from
       * 100.02: equal returns that are not dyadic. A ratio below 1 has a
       * coarser grid than its price, so no long chain of one exists. */
      x[n++] = 273.15;
      for( i = 0; i < 60; i++, n++ )
         if( (x[n] = hv_next_equal( x[n-1], 1.07 )) == 0.0 )
            return 0;
      x[n++] = 100.02;
      for( i = 0; i < 60; i++, n++ )
         if( (x[n] = hv_next_equal( x[n-1], 1.0213 )) == 0.0 )
            return 0;
      break;
   case SHAPE_SPIKE_FLAT:
   case SHAPE_SPIKE_TINY:
      for( i = 0; i < 400; i++ )
      {
         if( i == 60 )
            c = c * 40;
         else if( i == 61 )
            c = c / 40;
         else if( i < 60 || i > 300 )
            c += (long)(hv_lcg( &s ) % 41) - 20;
         if( shape == SHAPE_SPIKE_TINY && i > 61 && i <= 300 )
            x[n++] = hv_cents( c ) + (double)(i % 7) * 1e-9;
         else
            x[n++] = hv_cents( c );
      }
      break;
   case SHAPE_GUARD:
      /* Long enough that a non-finite return left in the sums would outlive
       * the forced rebuild at every period the shapes leg runs. */
      for( i = 0; i < 1800; i++ )
      {
         c += (long)(hv_lcg( &s ) % 41) - 20;
         if( i == 50 || i == 120 || i == 121 )
            x[n++] = 0.0;
         else if( i == 400 || i == 900 )
            x[n++] = -hv_cents( c );
         else
            x[n++] = hv_cents( c );
      }
      break;
   case SHAPE_WALK:
      for( i = 0; i < HV_CAP; i++ )
      {
         c += (long)(hv_lcg( &s ) % 201) - 100;
         if( c < 100 )
            c = 100;
         x[n++] = hv_cents( c );
      }
      break;
   }
   return n;
}

/* Every window of one call: an all-equal window and A = 0 are exactly 0.0,
 * every other window the two-pass value. */
static ErrorNumber hv_check_series( const char *tag, const double *in, int nbBars,
                                    int period, double ann, int route )
{
   static TA_Real out[HV_CAP];
   TA_Integer begIdx, nbElement;
   TA_RetCode retCode;
   double want;
   int i, bar, j, zero, neg;

   retCode = TA_HV( 0, nbBars-1, in, period, ann, &begIdx, &nbElement, out );
   if( retCode != TA_SUCCESS || begIdx != period || nbElement != nbBars-period )
   {
      printf( "HV %s Fail [N=%d]: rc=%d (%d,%d)\n", tag, period,
              (int)retCode, begIdx, nbElement );
      return TA_TESTUTIL_TFRR_BAD_BEGIDX;
   }
   if( route )
      HV_SERVER_VERIFY( 0, nbBars-1, nbBars, retCode, begIdx, nbElement,
                        in, period, ann, out );

   for( i = 0; i < nbElement; i++ )
   {
      bar = begIdx + i;

      zero = neg = 0;
      for( j = bar-period; j <= bar; j++ )
      {
         zero |= (in[j] == 0.0);
         neg  |= (in[j] < 0.0);
      }

      if( ann == 0.0 || hv_equal_window( in, bar, period ) )
      {
         if( ann == 0.0 )
            g_hvAnn0Cmp++;
         else
            g_hvEqualCmp++;
         if( out[i] != 0.0 )
         {
            printf( "HV %s Fail [N=%d A=%g] bar %d: %.17g, expected exactly 0 "
                    "(%s)\n", tag, period, ann, bar, out[i],
                    ann == 0.0 ? "A = 0" : "every return the same double" );
            return TA_TESTUTIL_TFRR_BAD_CALCULATION;
         }
         continue;
      }

      g_hvZeroCmp += zero;
      g_hvNegCmp += neg;
      want = hv_two_pass( in, bar, period, ann );
      g_hvRefCmp++;
      if( !(HV_DIST( out[i], want ) <= HV_REF_TOL) )
      {
         printf( "HV %s Fail [N=%d A=%g] bar %d: %.17g, two-pass %.17g, "
                 "distance %.3e over %.0e\n", tag, period, ann, bar, out[i],
                 want, HV_DIST( out[i], want ), HV_REF_TOL );
         return TA_TESTUTIL_TFRR_BAD_CALCULATION;
      }
   }
   return TA_TEST_PASS;
}

static ErrorNumber test_hv_shapes( const TA_History *history )
{
   static double x[HV_CAP];
   static const struct { int period; double ann; } vec[] = {
      {  2, 252.0    },
      {  3, 365.25   },
      {  5,   1.0    },
      { 20,  52.0    },
      { 20, 252.0    },
      { 37,  12.0    },
      { 20,   0.0    },
      { 49,   1.0    },
   };
   ErrorNumber err;
   int shape, v, nbBars;

   for( shape = 0; shape < SHAPE_COUNT; shape++ )
   {
      nbBars = hv_build( shape, x );
      if( nbBars == 0 )
      {
         printf( "HV Fail: no series of equal returns could be built\n" );
         return TA_HV_VACUOUS;
      }
      for( v = 0; v < (int)(sizeof(vec)/sizeof(vec[0])); v++ )
      {
         err = hv_check_series( hvShapeName[shape], x, nbBars, vec[v].period,
                                vec[v].ann, 1 );
         if( err != TA_TEST_PASS )
            return err;
      }
   }

   err = hv_check_series( "close", history->close, (int)history->nbBars,
                          20, 252.0, 0 );
   if( err != TA_TEST_PASS )
      return err;
   return hv_check_series( "close", history->close, (int)history->nbBars,
                           63, 12.0, 0 );
}

/* sqrt(A) multiplies the per-bar figure last, so every annualization is the
 * A = 1 output times sqrt(A) bit for bit. */
static ErrorNumber test_hv_identity( const TA_History *history )
{
   static TA_Real raw[HV_CAP], out[HV_CAP];
   static const double anns[] = { 2.0, 12.0, 52.0, 252.0, 365.25, 1638.0 };
   TA_Integer begIdx, nbElement, begIdx2, nbElement2;
   TA_RetCode retCode;
   int nbBars = (int)history->nbBars;
   int n, a, i;
   double scaled;

   for( n = 2; n <= 62; n += 30 )
   {
      retCode = TA_HV( 0, nbBars-1, history->close, n, 1.0, &begIdx, &nbElement, raw );
      if( retCode != TA_SUCCESS )
         return TA_TESTUTIL_TFRR_BAD_RETCODE;

      for( a = 0; a < (int)(sizeof(anns)/sizeof(anns[0])); a++ )
      {
         retCode = TA_HV( 0, nbBars-1, history->close, n, anns[a],
                          &begIdx2, &nbElement2, out );
         if( retCode != TA_SUCCESS || begIdx2 != begIdx || nbElement2 != nbElement )
            return TA_TESTUTIL_TFRR_BAD_BEGIDX;
         for( i = 0; i < nbElement; i++ )
         {
            scaled = sqrt( anns[a] ) * raw[i];
            g_hvAnnCmp++;
            if( memcmp( &scaled, &out[i], sizeof(double) ) != 0
                || (raw[i] != 0.0 && out[i] == raw[i]) )
            {
               printf( "HV annualization Fail [N=%d A=%g] bar %d: %.17g, "
                       "sqrt(A) times the A=1 value %.17g is %.17g\n", n, anns[a],
                       begIdx+i, out[i], raw[i], scaled );
               return TA_TESTUTIL_TFRR_BAD_CALCULATION;
            }
         }
      }
   }

   return TA_TEST_PASS;
}

/* The composition a caller can write on positive prices. The two keep their
 * running sums on their own schedules, so they agree to rounding only. */
static ErrorNumber test_hv_composition( const TA_History *history )
{
   static TA_Real rocr[HV_CAP], logged[HV_CAP], comp[HV_CAP], out[HV_CAP];
   static const int periods[] = { 2, 3, 5, 12, 20, 50, 100, 251 };
   TA_Integer rBeg, rNb, lBeg, lNb, sBeg, sNb, begIdx, nbElement;
   TA_RetCode retCode;
   int nbBars = (int)history->nbBars;
   int p, i, n;
   double scale;

   retCode = TA_ROCR( 0, nbBars-1, history->close, 1, &rBeg, &rNb, rocr );
   if( retCode == TA_SUCCESS )
      retCode = TA_LN( 0, rNb-1, rocr, &lBeg, &lNb, logged );
   if( retCode != TA_SUCCESS )
      return TA_TESTUTIL_TFRR_BAD_RETCODE;

   for( p = 0; p < (int)(sizeof(periods)/sizeof(periods[0])); p++ )
   {
      n = periods[p];
      if( n >= nbBars )
         continue;
      scale = sqrt( 252.0 * (double)n / (double)(n-1) );
      retCode = TA_STDDEV( 0, lNb-1, logged, n, scale, &sBeg, &sNb, comp );
      if( retCode != TA_SUCCESS )
         return TA_TESTUTIL_TFRR_BAD_RETCODE;
      retCode = TA_HV( 0, nbBars-1, history->close, n, 252.0, &begIdx, &nbElement, out );
      if( retCode != TA_SUCCESS || begIdx != rBeg + lBeg + sBeg || nbElement != sNb )
      {
         printf( "HV composition Fail [N=%d]: (%d,%d) against the composition's "
                 "(%d,%d)\n", n, begIdx, nbElement, rBeg + lBeg + sBeg, sNb );
         return TA_TESTUTIL_TFRR_BAD_BEGIDX;
      }
      for( i = 0; i < nbElement; i++ )
      {
         g_hvCompCmp++;
         if( !(HV_DIST( out[i], comp[i] ) <= HV_COMP_TOL) )
         {
            printf( "HV composition Fail [N=%d] bar %d: %.17g, composition %.17g, "
                    "distance %.3e over %.0e\n", n, begIdx+i, out[i], comp[i],
                    HV_DIST( out[i], comp[i] ), HV_COMP_TOL );
            return TA_TESTUTIL_TFRR_BAD_CALCULATION;
         }
      }
   }

   return TA_TEST_PASS;
}

/* outReal == inReal, bitwise: the trailing price of a window sits in the slot
 * the output of its bar is written to. */
static ErrorNumber test_hv_aliasing( const TA_History *history )
{
   static double x[HV_CAP], clean[HV_CAP], alias[HV_CAP];
   TA_Integer begIdx, nbElement, begIdx2, nbElement2;
   TA_RetCode retCode;
   const double *src;
   int nbBars, n, i, pass;

   for( pass = 0; pass < 3; pass++ )
   {
      if( pass == 0 )
      {
         src = history->close;
         nbBars = (int)history->nbBars;
      }
      else
      {
         nbBars = hv_build( pass == 1 ? SHAPE_SPIKE_FLAT : SHAPE_GUARD, x );
         src = x;
      }

      for( n = 2; n <= 38; n += 12 )
      {
         retCode = TA_HV( 0, nbBars-1, src, n, 252.0, &begIdx, &nbElement, clean );
         if( retCode != TA_SUCCESS )
            return TA_TESTUTIL_TFRR_BAD_RETCODE;
         for( i = 0; i < nbBars; i++ )
            alias[i] = src[i];
         retCode = TA_HV( 0, nbBars-1, alias, n, 252.0, &begIdx2, &nbElement2, alias );
         if( retCode != TA_SUCCESS || begIdx2 != begIdx || nbElement2 != nbElement )
         {
            printf( "HV alias Fail [N=%d]: rc=%d shape (%d,%d) vs (%d,%d)\n",
                    n, (int)retCode, begIdx2, nbElement2, begIdx, nbElement );
            return TA_TESTUTIL_TFRR_BAD_CALCULATION;
         }
         for( i = 0; i < nbElement; i++ )
         {
            g_hvAliasCmp++;
            if( memcmp( &clean[i], &alias[i], sizeof(double) ) != 0 )
            {
               printf( "HV alias Fail [N=%d] bar %d: separate %.17g, in-place "
                       "%.17g\n", n, begIdx+i, clean[i], alias[i] );
               return TA_TESTUTIL_TFRR_BAD_CALCULATION;
            }
         }
      }
   }

   return TA_TEST_PASS;
}

static ErrorNumber test_hv_contract( const TA_History *history )
{
   static double out[HV_CAP];
   TA_Integer begIdx, nbElement;
   TA_RetCode retCode;
   int nbBars = (int)history->nbBars;
   int n;

   for( n = -1; n <= 1; n++ )
   {
      retCode = TA_HV( 0, nbBars-1, history->close, n, 252.0, &begIdx, &nbElement, out );
      if( retCode != TA_BAD_PARAM || TA_HV_Lookback( n, 252.0 ) != -1 )
      {
         printf( "HV contract Fail: period %d gave rc=%d, expected "
                 "TA_BAD_PARAM -- the sample spread needs two returns\n",
                 n, (int)retCode );
         return TA_TESTUTIL_TFRR_BAD_RETCODE;
      }
   }
   if( TA_HV_Lookback( 100001, 252.0 ) != -1 || TA_HV_Lookback( 100000, 252.0 ) != 100000 )
   {
      printf( "HV contract Fail: lookback at the period's upper bound\n" );
      return TA_TESTUTIL_TFRR_BAD_RETCODE;
   }
   retCode = TA_HV( 0, nbBars-1, history->close, 20, -1.0, &begIdx, &nbElement, out );
   if( retCode != TA_BAD_PARAM )
   {
      printf( "HV contract Fail: annualization -1 gave rc=%d\n", (int)retCode );
      return TA_TESTUTIL_TFRR_BAD_RETCODE;
   }

   for( n = 2; n <= 50; n += 16 )
   {
      if( TA_HV_Lookback( n, 1.0 ) != n )
      {
         printf( "HV contract Fail: lookback(%d) = %d\n", n, TA_HV_Lookback( n, 1.0 ) );
         return TA_TESTUTIL_TFRR_BAD_CALCULATION;
      }
      retCode = TA_HV( 0, nbBars-1, history->close, n, 1.0, &begIdx, &nbElement, out );
      if( retCode != TA_SUCCESS || begIdx != n || nbElement != nbBars-n )
      {
         printf( "HV contract Fail [N=%d]: rc=%d (%d,%d)\n", n, (int)retCode,
                 begIdx, nbElement );
         return TA_TESTUTIL_TFRR_BAD_BEGIDX;
      }
   }

   return TA_TEST_PASS;
}

/* TA_STABLE_EPSILON: the shift and the rebuild phase are seeded from each
 * call's own startIdx. */
typedef struct { int period; double ann; const TA_Real *in; } HvRangeParam;

static TA_RetCode hvRangeTestFunction( TA_Integer startIdx, TA_Integer endIdx,
                                       TA_Real *outputBuffer, TA_Integer *outputBufferInt,
                                       TA_Integer *outBegIdx, TA_Integer *outNbElement,
                                       TA_Integer *lookback, void *opaqueData,
                                       unsigned int outputNb, unsigned int *isOutputInteger )
{
   HvRangeParam *p = (HvRangeParam *)opaqueData;

   (void)outputNb;
   (void)outputBufferInt;
   *isOutputInteger = 0;

   *lookback = TA_HV_Lookback( p->period, p->ann );
   return TA_HV( startIdx, endIdx, p->in, p->period, p->ann,
                 outBegIdx, outNbElement, outputBuffer );
}

static ErrorNumber test_hv_range( const TA_History *history )
{
   HvRangeParam param;
   ErrorNumber err;

   param.in     = history->close;
   param.period = 20;
   param.ann    = 252.0;
   err = doRangeTestEx( hvRangeTestFunction, TA_STABLE_EPSILON,
                        TA_TEST_UNST_NONE, (void *)&param, 1, 0 );
   if( err != TA_TEST_PASS )
      return err;
   param.period = 2;
   param.ann    = 1.0;
   return doRangeTestEx( hvRangeTestFunction, TA_STABLE_EPSILON,
                         TA_TEST_UNST_NONE, (void *)&param, 1, 0 );
}

/* Frozen rows of ta-lib-oracles capture_687_hv.py (oracles 7ea0da7), on
 * the 252-bar close series. Sources: pandas-ta-classic 0.9.0
 * hvol(close, length=n, annualization=A) / 100, and R TTR 0.24.4
 * volatility(close, n = n + 1, calc = "close", N = A), whose n counts prices.
 * exact: the guarded log returns of the double ratios, moments and root in
 * 60-digit decimal. */
/* Measured worst distance of TA_HV from any arm over these rows 1.7e-14. */
#define HV_ORACLE_TOL 5e-14

typedef struct { int period; double ann; int bar;
                 double exact; double pandas; double ttr; } HvGolden;

static const HvGolden hvGoldens[] =
{
   /* n=20 A=252: outBegIdx 20, outNBElement 232 */
   {  20, 252.0,  20,      0.47466223365543037,      0.47466223365543037,      0.47466223365543037 },
   {  20, 252.0,  21,       0.4540327214107801,      0.45403272141078005,      0.45403272141078049 },
   {  20, 252.0, 100,      0.46798901944472432,      0.46798901944472432,      0.46798901944472399 },
   {  20, 252.0, 134,      0.21300869254039642,      0.21300869254039617,      0.21300869254039789 },
   {  20, 252.0, 151,       0.3375432521171961,      0.33754325211719605,      0.33754325211719649 },
   {  20, 252.0, 181,      0.30879510239968505,        0.308795102399685,      0.30879510239968211 },
   {  20, 252.0, 200,      0.33237886105037118,      0.33237886105037101,       0.3323788610503734 },
   {  20, 252.0, 214,      0.68466525794353994,      0.68466525794353994,      0.68466525794353894 },
   {  20, 252.0, 246,      0.37365486214431332,      0.37365486214431298,      0.37365486214431415 },
   {  20, 252.0, 251,      0.36919703160285749,      0.36919703160285722,      0.36919703160285827 },
   /* n=20 A=1: outBegIdx 20, outNBElement 232 */
   {  20,   1.0,  20,     0.029900910166826236,     0.029900910166826233,     0.029900910166826236 },
   {  20,   1.0,  21,     0.028601373046161796,     0.028601373046161793,      0.02860137304616182 },
   {  20,   1.0, 100,     0.029480537184755035,     0.029480537184755039,     0.029480537184755014 },
   {  20,   1.0, 134,     0.013418286370402575,     0.013418286370402559,     0.013418286370402667 },
   {  20,   1.0, 147,     0.019869839780995671,     0.019869839780995661,     0.019869839780995716 },
   {  20,   1.0, 181,     0.019452263024387885,     0.019452263024387881,     0.019452263024387701 },
   {  20,   1.0, 200,     0.020937900176051783,     0.020937900176051773,     0.020937900176051922 },
   {  20,   1.0, 214,     0.043129857234392784,     0.043129857234392784,     0.043129857234392721 },
   {  20,   1.0, 219,     0.042651631573174136,     0.042651631573174115,     0.042651631573174094 },
   {  20,   1.0, 251,      0.02325722691439084,     0.023257226914390822,     0.023257226914390888 },
   /* n=2 A=252: outBegIdx 2, outNBElement 250 */
   {   2, 252.0,   2,      0.45169365800445588,      0.45169365800445588,      0.45169365800445399 },
   {   2, 252.0,   3,      0.13752388449537664,      0.13752388449537664,      0.13752388449538158 },
   {   2, 252.0,  90,      0.75043338592158559,      0.75043338592158582,      0.75043338592158371 },
   {   2, 252.0, 100,      0.94314124798451793,      0.94314124798451815,      0.94314124798452348 },
   {   2, 252.0, 155,      0.15156054084884404,      0.15156054084884402,      0.15156054084883872 },
   {   2, 252.0, 190,    0.0025914734951610094,    0.0025914734951610267,    0.0025914734951519138 },
   {   2, 252.0, 200,      0.10348111960203298,      0.10348111960203299,      0.10348111960204791 },
   {   2, 252.0, 201,     0.025163399967546279,     0.025163399967546282,     0.025163399967562915 },
   {   2, 252.0, 203,       2.1750191008677731,       2.1750191008677731,       2.1750191008677748 },
   {   2, 252.0, 251,     0.065426538611409193,     0.065426538611409193,     0.065426538611408805 },
   /* n=5 A=52: outBegIdx 5, outNBElement 247 */
   {   5,  52.0,   5,      0.13465431645274847,      0.13465431645274847,      0.13465431645274728 },
   {   5,  52.0,   6,     0.097816047587582264,     0.097816047587582264,     0.097816047587583096 },
   {   5,  52.0,  38,     0.065471466421742397,     0.065471466421742355,     0.065471466421745783 },
   {   5,  52.0, 100,      0.27380659412636565,       0.2738065941263656,      0.27380659412636704 },
   {   5,  52.0, 134,      0.02901908195147998,     0.029019081951479758,     0.029019081951479862 },
   {   5,  52.0, 200,      0.17801753649967353,      0.17801753649967358,      0.17801753649967422 },
   {   5,  52.0, 205,      0.56901945017596001,       0.5690194501759599,      0.56901945017595934 },
   {   5,  52.0, 222,      0.17438718391981731,      0.17438718391981717,      0.17438718391982094 },
   {   5,  52.0, 250,     0.049788977704347495,     0.049788977704346565,     0.049788977704348446 },
   {   5,  52.0, 251,     0.053952166716492278,     0.053952166716491411,     0.053952166716493472 },
   /* n=63 A=252: outBegIdx 63, outNBElement 189 */
   {  63, 252.0,  63,      0.39617182984364652,      0.39617182984364652,      0.39617182984364668 },
   {  63, 252.0,  64,      0.39146538363323274,      0.39146538363323274,      0.39146538363323302 },
   {  63, 252.0, 100,      0.45055752436365987,      0.45055752436365987,      0.45055752436365937 },
   {  63, 252.0, 127,      0.44494805936369913,       0.4449480593636993,      0.44494805936369886 },
   {  63, 252.0, 170,      0.30455176111455184,       0.3045517611145519,      0.30455176111455207 },
   {  63, 252.0, 176,      0.30170932781093829,      0.30170932781093834,      0.30170932781093845 },
   {  63, 252.0, 200,      0.34023440887951301,      0.34023440887951301,      0.34023440887951306 },
   {  63, 252.0, 240,      0.51349289485964722,      0.51349289485964733,      0.51349289485964777 },
   {  63, 252.0, 244,      0.50327479391105368,      0.50327479391105368,      0.50327479391105456 },
   {  63, 252.0, 251,      0.49369516470093056,      0.49369516470093072,      0.49369516470093094 },
   /* n=126 A=12: outBegIdx 126, outNBElement 126 */
   { 126,  12.0, 126,     0.092151809628503348,     0.092151809628503306,     0.092151809628503292 },
   { 126,  12.0, 127,     0.091651714057519096,     0.091651714057519082,     0.091651714057519068 },
   { 126,  12.0, 182,     0.085477652660674891,     0.085477652660674877,     0.085477652660674835 },
   { 126,  12.0, 200,     0.087198779913820051,      0.08719877991382001,     0.087198779913820024 },
   { 126,  12.0, 201,     0.078526023778471205,     0.078526023778471149,     0.078526023778471191 },
   { 126,  12.0, 214,     0.093230574129758131,      0.09323057412975809,     0.093230574129758062 },
   { 126,  12.0, 249,     0.090994615156205036,     0.090994615156205008,     0.090994615156205147 },
   { 126,  12.0, 251,     0.090836829801338684,     0.090836829801338628,     0.090836829801338753 },
   /* n=251 A=252: outBegIdx 251, outNBElement 1 */
   { 251, 252.0, 251,       0.4206747018826279,      0.42067470188262795,      0.42067470188262795 },
};
#define NB_HV_GOLDEN ((int)(sizeof(hvGoldens)/sizeof(HvGolden)))

static ErrorNumber test_hv_oracle( const TA_History *history )
{
   static TA_Real out[HV_CAP];
   TA_Integer begIdx = 0, nbElement = 0;
   TA_RetCode retCode;
   int k, haveCall = 0;
   const HvGolden *prev = NULL;
   double got;

   if( history->nbBars != 252 )
      return TA_TEST_PASS;

   for( k = 0; k < NB_HV_GOLDEN; k++ )
   {
      const HvGolden *g = &hvGoldens[k];

      if( !haveCall || g->period != prev->period || g->ann != prev->ann )
      {
         retCode = TA_HV( 0, 251, history->close, g->period, g->ann,
                          &begIdx, &nbElement, out );
         if( retCode != TA_SUCCESS || begIdx != g->period || nbElement != 252-begIdx )
         {
            printf( "HV oracle Fail [N=%d]: rc=%d (%d,%d)\n", g->period,
                    (int)retCode, begIdx, nbElement );
            return TA_TESTUTIL_TFRR_BAD_BEGIDX;
         }
         haveCall = 1;
         prev = g;
      }

      if( g->bar < begIdx || g->bar - begIdx >= nbElement )
      {
         printf( "HV oracle Fail [N=%d]: golden bar %d is outside the output "
                 "[%d..%d]\n", g->period, g->bar, begIdx, begIdx + nbElement - 1 );
         return TA_HV_VACUOUS;
      }

      got = out[g->bar - begIdx];
      g_hvOracleCmp++;
      if( !(HV_DIST( got, g->exact ) <= HV_ORACLE_TOL)
          || !(HV_DIST( got, g->pandas ) <= HV_ORACLE_TOL)
          || !(HV_DIST( got, g->ttr ) <= HV_ORACLE_TOL) )
      {
         printf( "HV oracle Fail [N=%d A=%g] at bar %d: got %.17g, pandas %.17g, "
                 "TTR %.17g, exact %.17g (over %.0e)\n", g->period, g->ann, g->bar,
                 got, g->pandas, g->ttr, g->exact, HV_ORACLE_TOL );
         return TA_TESTUTIL_TFRR_BAD_CALCULATION;
      }
   }

   return TA_TEST_PASS;
}

/* J. C. Hull, Options, Futures, and Other Derivatives, 5th ed., Prentice
 * Hall, 2003, section 12.4, Table 12.1 and Example 12.5, pp. 239-240: 21
 * daily closes, so 20 returns. The book prints the daily standard deviation
 * 0.01216 and, at 252 trading days, the annual 0.193; the bound is half a
 * unit of the last printed digit. Log returns with the n divisor give 0.1881,
 * simple returns with n-1 give 0.1947, so each misses it. */
static ErrorNumber test_hv_hull( void )
{
   static const TA_Real hull[21] = {
      20.00, 20.10, 19.90, 20.00, 20.50, 20.25, 20.90, 20.90, 20.90, 20.75, 20.75,
      21.00, 21.10, 20.90, 20.90, 21.25, 21.40, 21.40, 21.25, 21.75, 22.00 };
   static const struct { double ann; double printed; double tol; } cases[] = {
      {   1.0, 0.01216, 5e-6 },
      { 252.0, 0.193,   5e-4 },
   };
   TA_Real out[21];
   TA_Integer begIdx, nbElement;
   TA_RetCode retCode;
   unsigned int c;

   for( c = 0; c < sizeof(cases)/sizeof(cases[0]); c++ )
   {
      retCode = TA_HV( 0, 20, hull, 20, cases[c].ann, &begIdx, &nbElement, out );
      HV_SERVER_VERIFY( 0, 20, 21, retCode, begIdx, nbElement, hull, 20, cases[c].ann, out );
      if( retCode != TA_SUCCESS || begIdx != 20 || nbElement != 1 )
      {
         printf( "HV Hull Fail [A=%g]: rc=%d (%d,%d)\n", cases[c].ann,
                 (int)retCode, begIdx, nbElement );
         return TA_TESTUTIL_TFRR_BAD_BEGIDX;
      }
      g_hvHullCmp++;
      if( !(fabs( out[0] - cases[c].printed ) <= cases[c].tol) )
      {
         printf( "HV Hull Fail [A=%g]: got %.17g, the book prints %g (over %g)\n",
                 cases[c].ann, out[0], cases[c].printed, cases[c].tol );
         return TA_TESTUTIL_TFRR_BAD_CALCULATION;
      }
   }

   return TA_TEST_PASS;
}
