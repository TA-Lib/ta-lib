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
 *  122626 MF,CC  First version (#748).
 *  010127 MF,CC  Several outputs, inherited unstable periods (#789).
 */

/* Description:
 *
 *   Where the CPU has the vectors, a long call of a recursive function computes
 *   four stretches of its range side by side, in C and in Rust, and must give
 *   the bits of the loop that goes bar by bar (ta_lanes.h).
 *     A. C: a call in place always takes that loop, so it is the reference for
 *        the same call into a buffer of its own.
 *     B. Every language bitwise against C, and every language's stream, which
 *        goes bar by bar, against its own batch over the whole series.
 *
 *   No list of functions: every one whose lookback has an unstable period, its
 *   own or one it inherits. One without stretches passes A trivially.
 *
 *   A stretch that takes over on a state it did not converge to must be thrown
 *   away. The spikes make some: a state remembers one long after its warm-up,
 *   and a stretch that starts past it never saw it.
 */

/**** Headers ****/
#include <stdio.h>
#include <string.h>
#include <math.h>

#include "ta_test_priv.h"
#include "ta_test_func.h"
#include "server_verify.h"

/**** Local declarations. ****/
#define LN_BARS   16000
#define LN_GUARD  8
#define LN_SERIES 2
#define LN_OUT    3

typedef struct
{
   ErrorNumber err;
   int nbFunc, nbSeveral, nbCompared;
} LnRun;

static TA_Real ln_price[LN_SERIES][3][LN_BARS];   /* high, low, close */
static TA_Real ln_apart[LN_OUT][LN_BARS + LN_GUARD], ln_same[LN_OUT][LN_BARS + LN_GUARD];

static unsigned int ln_lcg( unsigned int *seed )
{
   *seed = *seed * 1103515245u + 12345u;
   return (*seed >> 16) & 0x7fffu;
}

static double ln_unit( unsigned int *seed )
{
   return (double)ln_lcg( seed ) / 32768.0;
}

static double ln_cents( double x )
{
   return floor( x * 100.0 + 0.5 ) / 100.0;
}

/* A walk around 100. The second series also gaps, so that the true range needs the
 * close before, spikes to 1e14 every 1500 bars and stands still for 300 bars
 * before that. */
static void ln_build( int s )
{
   unsigned int seed = 748u + (unsigned int)s;
   double v = 100.0, last = 100.0, open, top, bottom;
   int i;

   for( i = 0; i < LN_BARS; i++ )
   {
      v += 2.0 * ln_unit( &seed ) - 1.0 + (100.0 - v) * 0.01;
      top = 0.3 * ln_unit( &seed );
      bottom = 0.3 * ln_unit( &seed );
      open = s == 1 ? v + ln_unit( &seed ) - 0.5 : last;
      if( s == 1 && i % 1500 >= 1200 )
         v = open = last, top = bottom = 0.0;
      ln_price[s][2][i] = s == 1 && i % 1500 == 1499 ? 1e14 : ln_cents( v );
      ln_price[s][0][i] = ln_cents( fmax( ln_price[s][2][i], open ) + top );
      ln_price[s][1][i] = ln_cents( fmin( ln_price[s][2][i], open ) - bottom );
      last = ln_cents( v );
   }
}

/* in[0..2] = high, low, close. Answers how many inputs the function reads, and
 * which. */
static int ln_inputs( const TA_FuncInfo *fi, TA_ParamHolder *ph, const TA_Real *const in[3], int used[3] )
{
   const TA_InputParameterInfo *info;
   unsigned int k;
   int nb = 0;

   for( k = 0; k < fi->nbInput; k++ )
   {
      TA_GetInputParameterInfo( fi->handle, k, &info );
      if( info->type == TA_Input_Real )
      {
         TA_SetInputParamRealPtr( ph, k, in[2] );
         used[nb++] = 2;
      }
      else if( info->type == TA_Input_Price &&
               !(info->flags & (TA_IN_PRICE_OPEN | TA_IN_PRICE_VOLUME | TA_IN_PRICE_OPENINTEREST)) )
      {
         TA_SetInputParamPricePtr( ph, k, NULL, in[0], in[1], in[2], NULL, NULL );
         if( info->flags & TA_IN_PRICE_HIGH )  used[nb++] = 0;
         if( info->flags & TA_IN_PRICE_LOW )   used[nb++] = 1;
         if( info->flags & TA_IN_PRICE_CLOSE ) used[nb++] = 2;
      }
      else
         return 0;
   }
   return nb;
}

/* One range into buffers of its own, then each output in place through each input. */
static ErrorNumber ln_compare( const TA_FuncInfo *fi, TA_ParamHolder *ph, int s, int from, int start,
                               int nbBar, int period, int unstable, int *nbCompared )
{
   const TA_Real *in[3], *own[3];
   const int nbOut = (int)fi->nbOutput;
   int used[3], nbUsed, j, k, o, i;
   TA_Integer beg, nb, begSame, nbSame;
   TA_RetCode rc, rcSame;

   for( k = 0; k < 3; k++ )
      in[k] = &ln_price[s][k][from];
   nbUsed = ln_inputs( fi, ph, in, used );
   for( o = 0; o < nbOut; o++ )
   {
      for( i = 0; i < nbBar + LN_GUARD; i++ )
         ln_apart[o][i] = -7.25;
      TA_SetOutputParamRealPtr( ph, (unsigned int)o, ln_apart[o] );
   }
   rc = TA_CallFunc( ph, start, nbBar-1, &beg, &nb );

   for( j = 0; j < nbOut; j++ )
   for( k = 0; k < nbUsed; k++ )
   {
      memcpy( own, in, sizeof(own) );
      memcpy( ln_same[j], in[used[k]], (size_t)nbBar * sizeof(TA_Real) );
      own[used[k]] = ln_same[j];
      ln_inputs( fi, ph, own, used );
      for( o = 0; o < nbOut; o++ )
         TA_SetOutputParamRealPtr( ph, (unsigned int)o, ln_same[o] );
      rcSame = TA_CallFunc( ph, start, nbBar-1, &begSame, &nbSame );
      if( rc != TA_SUCCESS || rcSame != rc || begSame != beg || nbSame != nb )
      {
         printf( "LANES [%s period %d]: rc=%d (%d,%d), in place rc=%d (%d,%d)\n", fi->name,
                 period, (int)rc, (int)beg, (int)nb, (int)rcSame, (int)begSame, (int)nbSame );
         return TA_LANES_RANGE;
      }
      for( o = 0; o < nbOut; o++ )
      {
         if( memcmp( ln_apart[o], ln_same[o], (size_t)nb * sizeof(TA_Real) ) != 0 )
         {
            for( i = 0; memcmp( &ln_apart[o][i], &ln_same[o][i], sizeof(TA_Real) ) == 0; i++ );
            printf( "LANES [%s period %d, unstable %d, series %d, bars %d..%d of the %d from %d]: "
                    "output %d at %d is %.17g, bar by bar %.17g\n", fi->name, period, unstable, s,
                    start, nbBar-1, nbBar, from, o, i, ln_apart[o][i], ln_same[o][i] );
            return TA_LANES_BITS;
         }
         *nbCompared += nb;
      }
   }
   for( o = 0; o < nbOut; o++ )
      for( i = nb; i < nbBar + LN_GUARD; i++ )
         if( ln_apart[o][i] != -7.25 )
         {
            printf( "LANES [%s period %d]: wrote output %d at %d of %d\n", fi->name, period, o, i, (int)nb );
            return TA_LANES_RANGE;
         }
   return TA_TEST_PASS;
}

/* The whole first series through every server and its streams. */
static ErrorNumber ln_servers( const TA_FuncInfo *fi, TA_ParamHolder *ph, const double *opt )
{
   const TA_Real *in[3], *svIn[4], *svOut[LN_OUT+1];
   int used[3], nbUsed, k, rides, valBefore = server_verify_value_comparisons();
   int cmpBefore = server_verify_comparisons(), rideBefore = server_verify_ride_cases();
   long long rideBars = server_verify_ride_bars();
   TA_Integer beg, nb;
   TA_RetCode rc;
   ErrorNumber err;

   if( !server_verify_active() )
      return TA_TEST_PASS;
   for( k = 0; k < 3; k++ )
      in[k] = ln_price[0][k];
   nbUsed = ln_inputs( fi, ph, in, used );
   for( k = 0; k < nbUsed; k++ )
      svIn[k] = in[used[k]];
   svIn[nbUsed] = NULL;
   for( k = 0; k < (int)fi->nbOutput; k++ )
   {
      svOut[k] = ln_apart[k];
      TA_SetOutputParamRealPtr( ph, (unsigned int)k, ln_apart[k] );
   }
   svOut[k] = NULL;
   rc = TA_CallFunc( ph, 0, LN_BARS-1, &beg, &nb );
   server_verify_set_ride_whole( 1 );
   err = server_verify( fi->name, 0, LN_BARS-1, LN_BARS, rc, beg, nb, svIn, opt,
                        (int)fi->nbOptInput, svOut, NULL );
   server_verify_set_ride_whole( 0 );
   if( err != TA_TEST_PASS )
      return err;

   /* Each server replays the outputs twice: Open and Update, OpenAndFill. */
   rides = server_verify_ride_cases() - rideBefore;
   rideBars = server_verify_ride_bars() - rideBars;
   if( server_verify_value_comparisons() == valBefore ||
       rides != server_verify_comparisons() - cmpBefore || rideBars != 2LL * nb * rides )
   {
      printf( "LANES [%s]: %d server(s) compared, %d replayed %lld bars\n", fi->name,
              server_verify_comparisons() - cmpBefore, rides, rideBars );
      return TA_SV_ROUTED_VACUOUS;
   }
   return TA_TEST_PASS;
}

/* Whether an unstable period moves the lookback at the parameters ph holds. */
static int ln_unstable( const TA_ParamHolder *ph )
{
   TA_Integer stable = 0, moved = 0;

   TA_GetLookback( ph, &stable );
   TA_SetUnstablePeriod( TA_FUNC_UNST_ALL, 30 );
   TA_GetLookback( ph, &moved );
   TA_SetUnstablePeriod( TA_FUNC_UNST_ALL, 0 );
   return moved != stable;
}

static void ln_func( const TA_FuncInfo *fi, void *opaque )
{
   static const int periods[] = { 2, 6, 14, 40 };   /* even: FRAMA takes no odd one */
   LnRun *run = (LnRun *)opaque;
   const TA_OptInputParameterInfo *info;
   const TA_OutputParameterInfo *out;
   const TA_Real *in[3] = { ln_price[0][0], ln_price[0][1], ln_price[0][2] };
   TA_ParamHolder *ph;
   double opt[8];
   unsigned int seed = 748u, k;
   int used[3], period = -1, least = 0, n, p, u, s, i;

   if( run->err != TA_TEST_PASS || fi->nbOutput > LN_OUT || fi->nbOptInput > 8 )
      return;
   for( k = 0; k < fi->nbOutput; k++ )
   {
      TA_GetOutputParameterInfo( fi->handle, k, &out );
      if( out->type != TA_Output_Real )
         return;
   }
   if( TA_ParamHolderAlloc( fi->handle, &ph ) != TA_SUCCESS )
      return;
   for( k = 0; k < fi->nbOptInput; k++ )
   {
      TA_GetOptInputParameterInfo( fi->handle, k, &info );
      opt[k] = info->defaultValue;
      if( strcmp( info->paramName, "optInTimePeriod" ) == 0 )
      {
         period = (int)k;
         least = (int)((const TA_IntegerRange *)info->dataSet)->min;
      }
   }
   if( period < 0 || !ln_unstable( ph ) || !ln_inputs( fi, ph, in, used ) )
   {
      TA_ParamHolderFree( ph );
      return;
   }

   run->nbFunc++;
   run->nbSeveral += fi->nbOutput > 1;
   for( p = 0; p < 4 && run->err == TA_TEST_PASS; p++ )
   {
      n = periods[p] < least ? least : periods[p];
      opt[period] = n;
      TA_SetOptInputParamInteger( ph, (unsigned int)period, n );
      for( u = 0; u <= 30 && run->err == TA_TEST_PASS; u += 30 )
      {
         TA_SetUnstablePeriod( TA_FUNC_UNST_ALL, (unsigned int)u );
         for( s = 0; s < LN_SERIES; s++ )
            for( i = 0; i < 24 && run->err == TA_TEST_PASS; i++ )
            {
               /* The whole series, then lengths from below any kernel's on. */
               const int nbBar = i == 0 ? LN_BARS : 200 + (int)(ln_lcg( &seed ) % (i < 12 ? 1500u : 15000u));
               const int from = (int)(ln_lcg( &seed ) % (unsigned int)(LN_BARS - nbBar + 1));
               const int start = i % 3 == 0 ? 0 : (int)(ln_lcg( &seed ) % 150u);
               run->err = ln_compare( fi, ph, s, from, start, nbBar, n, u, &run->nbCompared );
            }
      }
      TA_SetUnstablePeriod( TA_FUNC_UNST_ALL, 0 );
      if( run->err == TA_TEST_PASS && (periods[p] == 6 || periods[p] == 14) )
         run->err = ln_servers( fi, ph, opt );
   }
   TA_ParamHolderFree( ph );
}

/**** Global functions definitions. ****/
ErrorNumber test_func_lanes( TA_History *history )
{
   LnRun run = { TA_TEST_PASS, 0, 0, 0 };
   int s;

   (void)history;
   TA_SetUnstablePeriod( TA_FUNC_UNST_ALL, 0 );
   for( s = 0; s < LN_SERIES; s++ )
      ln_build( s );
   TA_ForEachFunc( ln_func, &run );
   if( run.err != TA_TEST_PASS )
      return run.err;
   if( run.nbFunc < 20 || run.nbSeveral == 0 || run.nbCompared == 0 )
   {
      printf( "LANES: %d functions, %d with several outputs, %d values compared\n", run.nbFunc,
              run.nbSeveral, run.nbCompared );
      return TA_LANES_VACUOUS;
   }
   return TA_TEST_PASS;
}
