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
 *  MF       Mario Fortier
 *  CC       Claude Code (AI assistant)
 *
 * Change history:
 *
 *  MMDDYY BY     Description
 *  -------------------------------------------------------------------
 *  120226 MF,CC  First version (#633).
 */

/* Description:
 *
 * A ratio of two recursive averages over a long flat run. Both terms only
 * decay, and once the denominator is subnormal the quotient is rounding noise:
 * without a guard the output wanders, then sticks at whatever ratio the two
 * floors make (PLUS_DI 100, SMI +/-200). Each function must instead move once,
 * to its 0/0 value, or hold where its 0/0 rule is to hold.
 *
 * Short periods put the subnormal floor about a thousand flat bars in. Each
 * row checks, from FD_SETTLE bars into the flat run to the end:
 *   - the end value, within 1e-9: the 0/0 value, or for a holding row the
 *     value at the start of the check;
 *   - at most one reversal among the moves above 1e-9 (relative above 1),
 *     which is what the noise breaks;
 *   - non-vacuity: a moving row was elsewhere at the start of the check. The
 *     others have no witness of their own: PLUS_DI, first, shares the true-
 *     range recursion of DX and ADX, and RSI the gain recursion DOSC copies.
 */

#include <stdio.h>
#include <string.h>
#include <math.h>

#include "ta_test_priv.h"
#include "ta_test_func.h"
#include "server_verify.h"

#define FD_LIVE    60
#define FD_N       2600
#define FD_SETTLE  100

static TA_Real fdHigh[FD_N], fdLow[FD_N], fdClose[FD_N];
static TA_Real fdOut[2][FD_N];

typedef enum { FD_HLC, FD_HL, FD_C } FdInputs;
typedef enum { FD_END_MOVE, FD_END_AT, FD_END_HOLD } FdEnd;

typedef struct
{
   const char *name;
   FdInputs    inputs;
   int         nbOpt;
   int         opt[4];
   int         nbOut;
   FdEnd       endKind;
   double      endValue;
} FlatDecayCase;

static const FlatDecayCase FD_CASES[] =
{
   { "PLUS_DI",  FD_HLC, 1, { 2 },          1, FD_END_MOVE, 0.0 },
   { "MINUS_DI", FD_HLC, 1, { 2 },          1, FD_END_MOVE, 0.0 },
   { "DX",       FD_HLC, 1, { 2 },          1, FD_END_HOLD, 0.0 },
   { "ADX",      FD_HLC, 1, { 2 },          1, FD_END_HOLD, 0.0 },
   { "TSI",      FD_C,   2, { 2, 2 },       1, FD_END_MOVE, 0.0 },
   { "SMI",      FD_HLC, 4, { 2, 2, 2, 2 }, 2, FD_END_MOVE, 0.0 },
   { "RSI",      FD_C,   1, { 2 },          1, FD_END_MOVE, 50.0 },
   { "CMO",      FD_C,   1, { 2 },          1, FD_END_MOVE, 0.0 },
   { "DOSC",     FD_C,   4, { 2, 2, 2, 2 }, 1, FD_END_AT,   0.0 },
   { "CVI",      FD_HL,  2, { 2, 1 },       1, FD_END_MOVE, 0.0 },
   { "MASSI",    FD_HL,  2, { 2, 25 },      1, FD_END_MOVE, 25.0 }
};
#define FD_NB_CASES ((int)(sizeof(FD_CASES)/sizeof(FD_CASES[0])))

static TA_RetCode fd_call( const FlatDecayCase *c, TA_Integer *beg, TA_Integer *nb )
{
   const int *o = c->opt;
   const int e = FD_N - 1;

   if( !strcmp( c->name, "PLUS_DI" ) )
      return TA_PLUS_DI( 0, e, fdHigh, fdLow, fdClose, o[0], beg, nb, fdOut[0] );
   if( !strcmp( c->name, "MINUS_DI" ) )
      return TA_MINUS_DI( 0, e, fdHigh, fdLow, fdClose, o[0], beg, nb, fdOut[0] );
   if( !strcmp( c->name, "DX" ) )
      return TA_DX( 0, e, fdHigh, fdLow, fdClose, o[0], beg, nb, fdOut[0] );
   if( !strcmp( c->name, "ADX" ) )
      return TA_ADX( 0, e, fdHigh, fdLow, fdClose, o[0], beg, nb, fdOut[0] );
   if( !strcmp( c->name, "TSI" ) )
      return TA_TSI( 0, e, fdClose, o[0], o[1], beg, nb, fdOut[0] );
   if( !strcmp( c->name, "SMI" ) )
      return TA_SMI( 0, e, fdHigh, fdLow, fdClose, o[0], o[1], o[2], o[3], beg, nb,
                     fdOut[0], fdOut[1] );
   if( !strcmp( c->name, "RSI" ) )
      return TA_RSI( 0, e, fdClose, o[0], beg, nb, fdOut[0] );
   if( !strcmp( c->name, "CMO" ) )
      return TA_CMO( 0, e, fdClose, o[0], beg, nb, fdOut[0] );
   if( !strcmp( c->name, "DOSC" ) )
      return TA_DOSC( 0, e, fdClose, o[0], o[1], o[2], o[3], beg, nb, fdOut[0] );
   if( !strcmp( c->name, "CVI" ) )
      return TA_CVI( 0, e, fdHigh, fdLow, o[0], o[1], beg, nb, fdOut[0] );
   if( !strcmp( c->name, "MASSI" ) )
      return TA_MASSI( 0, e, fdHigh, fdLow, o[0], o[1], beg, nb, fdOut[0] );
   return TA_BAD_PARAM;
}

static ErrorNumber fd_check( const FlatDecayCase *c )
{
   TA_Integer beg = 0, nb = 0;
   TA_RetCode rc;
   const TA_Real *v;
   int i, first, last, dir, prevDir, reversals;
   double d, scale;

   rc = fd_call( c, &beg, &nb );
   if( rc != TA_SUCCESS || beg + nb != FD_N )
   {
      printf( "Fail: flat decay %s: retCode %d (%d,%d)\n", c->name, (int)rc,
              (int)beg, (int)nb );
      return TA_TESTUTIL_TFRR_BAD_RETCODE;
   }

   v = fdOut[0];
   first = FD_LIVE + FD_SETTLE - beg;
   last = nb - 1;

   prevDir = 0;
   reversals = 0;
   for( i = first + 1; i <= last; i++ )
   {
      d = v[i] - v[i-1];
      scale = fabs( v[i-1] ) > 1.0 ? fabs( v[i-1] ) : 1.0;
      if( fabs( d ) <= 1e-9 * scale )
         continue;
      dir = d > 0.0 ? 1 : -1;
      if( prevDir != 0 && dir != prevDir )
         reversals++;
      prevDir = dir;
   }
   if( reversals > 1 )
   {
      printf( "Fail: flat decay %s: %d reversals in the flat run, end %.17g\n",
              c->name, reversals, v[last] );
      return TA_TESTUTIL_TFRR_BAD_CALCULATION;
   }

   scale = fabs( c->endValue ) > 1.0 ? fabs( c->endValue ) : 1.0;
   switch( c->endKind )
   {
   case FD_END_MOVE:
      if( fabs( v[last] - c->endValue ) > 1e-9 * scale
          || fabs( v[first] - c->endValue ) <= 1e-9 * scale )
      {
         printf( "Fail: flat decay %s: %.17g at the start of the check, %.17g at the "
                 "end, expected a move to %.17g\n", c->name, v[first], v[last],
                 c->endValue );
         return TA_TESTUTIL_TFRR_BAD_CALCULATION;
      }
      break;
   case FD_END_AT:
      if( fabs( v[last] - c->endValue ) > 1e-9 * scale
          || fabs( v[first] - c->endValue ) > 1e-9 * scale )
      {
         printf( "Fail: flat decay %s: %.17g at the start of the check, %.17g at the "
                 "end, expected both at %.17g\n", c->name, v[first], v[last],
                 c->endValue );
         return TA_TESTUTIL_TFRR_BAD_CALCULATION;
      }
      break;
   case FD_END_HOLD:
      if( v[first] == 0.0 || fabs( v[last] - v[first] ) > 1e-9 * fabs( v[first] ) )
      {
         printf( "Fail: flat decay %s: %.17g at the start of the check, %.17g at the "
                 "end, expected it held\n", c->name, v[first], v[last] );
         return TA_TESTUTIL_TFRR_BAD_CALCULATION;
      }
      break;
   }

   if( server_verify_active() )
   {
      double optIn[4];
      const TA_Real *in[4];

      for( i = 0; i < c->nbOpt; i++ )
         optIn[i] = (double)c->opt[i];
      switch( c->inputs )
      {
      case FD_HLC: in[0] = fdHigh; in[1] = fdLow; in[2] = fdClose; in[3] = NULL; break;
      case FD_HL:  in[0] = fdHigh; in[1] = fdLow; in[2] = NULL; break;
      case FD_C:   in[0] = fdClose; in[1] = NULL; break;
      }
      return server_verify( c->name, 0, FD_N-1, FD_N, rc, beg, nb, in, optIn, c->nbOpt,
                            c->nbOut == 2
                               ? (const TA_Real*[]){ fdOut[0], fdOut[1], NULL }
                               : (const TA_Real*[]){ fdOut[0], NULL },
                            NULL );
   }
   return TA_TEST_PASS;
}

ErrorNumber test_func_flat_decay( TA_History *history )
{
   ErrorNumber e;
   unsigned int seed;
   int i, k, cents;

   (void)history;

   /* Whole cents: a dyadic series would hide the rounding this is about. */
   seed = 633u;
   cents = 10000;
   for( i = 0; i < FD_N; i++ )
   {
      if( i < FD_LIVE )
      {
         seed = seed * 1103515245u + 12345u;
         cents += (int)( (seed >> 16) % 201u ) - 100;
         seed = seed * 1103515245u + 12345u;
         fdHigh[i] = (double)( cents + 1 + (int)( (seed >> 16) % 50u ) ) / 100.0;
         seed = seed * 1103515245u + 12345u;
         fdLow[i] = (double)( cents - 1 - (int)( (seed >> 16) % 50u ) ) / 100.0;
         fdClose[i] = (double)cents / 100.0;
      }
      else
      {
         fdHigh[i] = fdClose[FD_LIVE - 1];
         fdLow[i] = fdClose[FD_LIVE - 1];
         fdClose[i] = fdClose[FD_LIVE - 1];
      }
   }

   for( k = 0; k < FD_NB_CASES; k++ )
   {
      e = fd_check( &FD_CASES[k] );
      if( e != TA_TEST_PASS )
         return e;
   }
   return TA_TEST_PASS;
}
