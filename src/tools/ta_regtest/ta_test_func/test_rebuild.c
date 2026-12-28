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
 *  121526 MF,CC  First version.
 *  121726 MF,CC  The copies of TA_SMA's running total, past two re-sums.
 *  121726 MF,CC  AC's streams opened on each total's re-sum count (#690).
 *  121926 MF,CC  The copies past two re-sums at the 4096-bar floor (#690).
 *  122026 MF,CC  The copies at a doubled interval and at period 1, opened
 *                mid-interval; DOSC, WAVETREND and ACCBANDS composed; the
 *                functions reaching TA_SMA through an MA type (#690).
 */

/* Description:
 *
 *   The functions that re-anchor their running sums every k*period bars, on
 *   one series long enough for the first two re-anchors, at the defaults and
 *   at one larger period:
 *     A. Every language bitwise against C, and every language's stream
 *        replaying the whole series against its own batch (ride_whole).
 *     B. In C, every bar against the same bar computed with no history, so a
 *        re-anchor that is wrong in every language alike still fails.
 *
 *   The functions carrying their own copy of TA_SMA's running total, and
 *   those reaching TA_SMA through an MA type or a composed call, at the
 *   defaults, at a larger period, at one whose interval doubles and at period
 *   1 where the range allows, every MA type set to SMA:
 *     A. As above, on a series reaching every total's second re-sum, every
 *        Update after a Peek of the same bar; then both stream legs opened
 *        mid-interval.
 *     C. For the copies, in C, against the same function composed from
 *        public calls, bit for bit but for WAVETREND's line. B cannot see a
 *        missing re-sum: its tolerance holds without one.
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

/* Sized by the 32*period re-anchor at period 55: 55 + 2*1760 bars reach the
 * second one. Each row asserts its own reach. */
#define RB_BARS 4000
/* Twice the 8192-output interval past a lookback of about 250. Each row
 * asserts its own reach. */
#define RS_BARS 17000
#define RB_MAX_OUT 4
#define RS_RUNS 3
#define RS_SETS 5

typedef struct
{
   const char *name;
   const char *param;  /* the one raised in the second run */
   int larger;
   double tol;         /* relative to the no-history value, floored at 1 */
   int mult;           /* re-anchor every mult*param outputs */
   int lead;           /* k-th re-anchor at output k*interval - lead */
   double fireTol;     /* at the re-anchor bars; 0 is bit for bit */
} RbCase;

/* A non-zero fireTol: BBANDS, BBW and PERCENTB carry an SMA total that
 * re-sums on TA_SMA's schedule, not this one; HV, SHARPE and SORTINO at
 * period 55 meet a data-triggered re-anchor first, which moves the counter.
 * HMA's larger period is even and a multiple of its square root, so its three
 * stages re-anchor on one bar. */
#define RB_TOL_SUMS 5e-9
#define RB_TOL_WMA  1e-12

static const RbCase RB_CASES[] = {
   { "VAR",                "optInTimePeriod",     55, RB_TOL_SUMS, 32, 1, 0.0 },
   { "STDDEV",             "optInTimePeriod",     55, RB_TOL_SUMS, 32, 1, 0.0 },
   { "BBANDS",             "optInTimePeriod",     55, RB_TOL_SUMS, 32, 1, 1.5e-15 },
   { "BBW",                "optInTimePeriod",     55, RB_TOL_SUMS, 32, 1, 1.5e-15 },
   { "PERCENTB",           "optInTimePeriod",     55, RB_TOL_SUMS, 32, 1, 7e-14 },
   { "CORREL",             "optInTimePeriod",     55, RB_TOL_SUMS, 32, 1, 0.0 },
   { "BETA",               "optInTimePeriod",     55, RB_TOL_SUMS, 32, 1, 0.0 },
   { "LINEARREG",          "optInTimePeriod",     55, RB_TOL_SUMS, 32, 1, 0.0 },
   { "LINEARREG_ANGLE",    "optInTimePeriod",     55, RB_TOL_SUMS, 32, 1, 0.0 },
   { "LINEARREG_INTERCEPT","optInTimePeriod",     55, RB_TOL_SUMS, 32, 1, 0.0 },
   { "LINEARREG_SLOPE",    "optInTimePeriod",     55, RB_TOL_SUMS, 32, 1, 0.0 },
   { "TSF",                "optInTimePeriod",     55, RB_TOL_SUMS, 32, 1, 0.0 },
   { "FOSC",               "optInTimePeriod",     55, RB_TOL_SUMS, 32, 1, 0.0 },
   { "CTI",                "optInTimePeriod",     55, RB_TOL_SUMS, 32, 1, 0.0 },
   { "HV",                 "optInTimePeriod",     55, RB_TOL_SUMS, 32, 1, 5e-17 },
   { "KURTOSIS",           "optInTimePeriod",     55, RB_TOL_SUMS, 32, 1, 0.0 },
   { "SKEW",               "optInTimePeriod",     55, RB_TOL_SUMS, 32, 1, 0.0 },
   { "ROGERSSATCHELL",     "optInTimePeriod",     55, RB_TOL_SUMS, 32, 1, 0.0 },
   { "SHARPE",             "optInTimePeriod",     55, RB_TOL_SUMS, 32, 1, 1.5e-14 },
   { "SORTINO",            "optInTimePeriod",     55, RB_TOL_SUMS, 32, 1, 3e-14 },
   { "ZSCORE",             "optInTimePeriod",     55, RB_TOL_SUMS, 32, 1, 0.0 },
   { "RVI",                "optInStdDevPeriod",   55, RB_TOL_SUMS, 32, 1, 0.0 },
   { "RVIR",               "optInStdDevPeriod",   55, RB_TOL_SUMS, 32, 1, 0.0 },
   { "WMA",                "optInTimePeriod",    250, RB_TOL_WMA,   6, 0, 0.0 },
   { "HMA",                "optInTimePeriod",    256, RB_TOL_WMA,   6, 0, 0.0 },
   { "COPPOCK",            "optInWMAPeriod",     250, RB_TOL_WMA,   6, 0, 0.0 },
};
#define RB_NB_CASES (int)(sizeof(RB_CASES)/sizeof(RB_CASES[0]))

typedef struct
{
   const TA_Real *open, *high, *low, *close, *volume, *oi, *other;
} RbSeries;

typedef struct
{
   const TA_FuncHandle *handle;
   const TA_FuncInfo *fi;
   TA_ParamHolder *ph;
   const TA_Real *svIn[16], *svOut[RB_MAX_OUT+1];
   const TA_Integer *svOutInt[RB_MAX_OUT+1];
   double opt[16];
   int paramIdx, nbInt;
   TA_Integer beg, nb, lookback;
   char what[160];
} RbCall;

typedef ErrorNumber (*RsIdentity)( const RbCall *call );

typedef struct
{
   const char *param;
   int value;
} RsSet;

typedef struct
{
   const char *name;
   const char *legs[RS_SETS];      /* the parameters that each set an SMA total's period */
   RsSet runs[RS_RUNS][RS_SETS];   /* after the defaults: each run's parameters */
   RsIdentity identity;            /* the copies' composition from public calls */
   RsIdentity opens;               /* every server's stream opened on re-sum counts */
} RsCase;

static TA_Real g_open[RB_BARS], g_high[RB_BARS], g_low[RB_BARS];
static TA_Real g_close[RB_BARS], g_volume[RB_BARS], g_oi[RB_BARS];
static TA_Real g_other[RB_BARS];
static const RbSeries RB_SERIES = { g_open, g_high, g_low, g_close, g_volume,
                                    g_oi, g_other };
static TA_Real s_open[RS_BARS], s_high[RS_BARS], s_low[RS_BARS];
static TA_Real s_close[RS_BARS], s_volume[RS_BARS], s_oi[RS_BARS];
static const RbSeries RS_SERIES = { s_open, s_high, s_low, s_close, s_volume,
                                    s_oi, NULL };
static TA_Real g_out[RB_MAX_OUT][RS_BARS];
static TA_Integer g_outInt[RB_MAX_OUT][RS_BARS];
static TA_Real g_aligned[RB_MAX_OUT][RB_BARS];
static TA_Real g_tmp[10][RS_BARS];

static int g_freshCmp, g_fireCmp, g_idCmp;

static unsigned int rb_lcg( unsigned int *seed )
{
   *seed = (*seed * 1103515245u + 12345u) & 0x7fffffffu;
   return *seed >> 8;
}

/* Uniform on [-1, 1] in steps of 1/1000. */
static double rb_unit( unsigned int *seed )
{
   return ((double)(rb_lcg( seed ) % 2001u) - 1000.0) / 1000.0;
}

static double rb_cents( double v )
{
   return floor( v * 100.0 + 0.5 ) / 100.0;
}

/* A random walk, a trend, a calm stretch, then a wider walk. */
static void rb_build_series( void )
{
   unsigned int seed = 90210u;
   double v = 100.0, w = 50.0, step, u;
   int i;

   for( i = 0; i < RB_BARS; i++ )
   {
      u = rb_unit( &seed );
      if( i < 1300 )      step = 0.6 * u;
      else if( i < 2300 ) step = 0.12 + 0.3 * u;
      else if( i < 3000 ) step = 0.03 * u;
      else                step = 0.8 * u;
      v += step;
      w += 0.5 * step + 0.4 * rb_unit( &seed );

      g_close[i]  = rb_cents( v );
      g_other[i]  = rb_cents( w );
      g_open[i]   = i == 0 ? g_close[0] : g_close[i-1];
      g_high[i]   = rb_cents( fmax( g_open[i], g_close[i] ) + 0.3 * fabs( rb_unit( &seed ) ) );
      g_low[i]    = rb_cents( fmin( g_open[i], g_close[i] ) - 0.3 * fabs( rb_unit( &seed ) ) );
      g_volume[i] = (double)(1000u + rb_lcg( &seed ) % 5000u);
      g_oi[i]     = 0.0;
   }
}

/* Every 500 bars a 98% fall over 30 bars, then the climb back. A running total
 * of ranges or of candle bodies rounds only when the price falls below the
 * window's total, and a whole-number volume never rounds: without the falls
 * and the hundredths, a missing re-sum gives the same bits. */
static void rs_build_series( void )
{
   unsigned int seed = 690u;
   double v = 100.0, u;
   int i;

   for( i = 0; i < RS_BARS; i++ )
   {
      u = rb_unit( &seed );
      v *= i % 500 < 30 ? 0.87 + 0.02 * u : 1.0089 + 0.01 * u;
      s_close[i]  = rb_cents( v );
      s_open[i]   = i == 0 ? s_close[0] : s_close[i-1];
      s_high[i]   = rb_cents( fmax( s_open[i], s_close[i] ) * (1.0 + 0.01 * fabs( rb_unit( &seed ) )) );
      s_low[i]    = rb_cents( fmin( s_open[i], s_close[i] ) * (1.0 - 0.01 * fabs( rb_unit( &seed ) )) );
      s_volume[i] = (double)(100000u + rb_lcg( &seed ) % 500000u) / 100.0;
      s_oi[i]     = 0.0;
   }
}

static int rb_same( double got, double want, double tol )
{
   if( !isfinite( got ) || !isfinite( want ) )
      return isnan( got ) ? isnan( want ) : got == want;
   return fabs( got - want ) <= tol * fmax( 1.0, fabs( want ) );
}

/* Calls name over bars 0..nbBars-1 into g_out, at the defaults but for sets,
 * which ends at a NULL parameter. The caller frees call->ph, even on a
 * failure. */
static ErrorNumber rb_call( const char *name, const char *param, const RsSet *sets,
                            int smaType, const RbSeries *s, int nbBars, RbCall *call )
{
   const TA_FuncHandle *handle;
   const TA_InputParameterInfo *inInfo;
   const TA_OptInputParameterInfo *optInfo;
   const TA_OutputParameterInfo *outInfo;
   const TA_Real *realSeries[2];
   const TA_FuncInfo *fi;
   TA_RetCode rc;
   unsigned int k;
   int nbIn = 0, nbReal = 0, nbSets = 0, raised = 0, i, o, n;

   call->ph = NULL;
   call->paramIdx = -1;
   call->nbInt = 0;
   n = snprintf( call->what, sizeof(call->what), "%s", name );
   for( ; sets && nbSets < RS_SETS && sets[nbSets].param; nbSets++ )
   {
      if( n < 0 || n >= (int)sizeof(call->what) )
         break;
      n += snprintf( call->what + n, sizeof(call->what) - (size_t)n, " %s=%d",
                     sets[nbSets].param, sets[nbSets].value );
   }
   if( n < 0 || n >= (int)sizeof(call->what) )
   {
      printf( "REBUILD [%s]: the label is longer than this test holds\n", name );
      return TA_TESTUTIL_TFRR_BAD_PARAM;
   }
   if( nbSets == 0 )
      snprintf( call->what + n, sizeof(call->what) - (size_t)n, " defaults" );
   realSeries[0] = s->close;
   realSeries[1] = s->other;

   if( TA_GetFuncHandle( name, &handle ) != TA_SUCCESS
       || TA_GetFuncInfo( handle, &fi ) != TA_SUCCESS )
   {
      printf( "REBUILD [%s]: not in the abstract table\n", name );
      return TA_ABS_TST_FAIL_GETFUNCHANDLE;
   }
   call->handle = handle;
   call->fi = fi;
   if( fi->nbOutput > RB_MAX_OUT || fi->nbOptInput > 16 )
   {
      printf( "REBUILD [%s]: more outputs or parameters than this test holds\n", name );
      return TA_TESTUTIL_TFRR_BAD_PARAM;
   }
   if( TA_ParamHolderAlloc( handle, &call->ph ) != TA_SUCCESS )
   {
      call->ph = NULL;
      return TA_ABS_TST_FAIL_PARAMHOLDERALLOC;
   }

   for( k = 0; k < fi->nbInput; k++ )
   {
      TA_GetInputParameterInfo( handle, k, &inInfo );
      if( inInfo->type == TA_Input_Real && nbReal < 2 && realSeries[nbReal] )
      {
         TA_SetInputParamRealPtr( call->ph, k, realSeries[nbReal] );
         call->svIn[nbIn++] = realSeries[nbReal++];
      }
      else if( inInfo->type == TA_Input_Price )
      {
         const TA_Real *comp[6] = { s->open, s->high, s->low, s->close, s->volume, s->oi };
         const int flag[6] = { TA_IN_PRICE_OPEN, TA_IN_PRICE_HIGH, TA_IN_PRICE_LOW,
                               TA_IN_PRICE_CLOSE, TA_IN_PRICE_VOLUME,
                               TA_IN_PRICE_OPENINTEREST };
         TA_SetInputParamPricePtr( call->ph, k, s->open, s->high, s->low, s->close,
                                   s->volume, s->oi );
         for( i = 0; i < 6; i++ )
            if( inInfo->flags & flag[i] )
               call->svIn[nbIn++] = comp[i];
      }
      else
      {
         printf( "REBUILD [%s]: input %u is of a kind this test does not build\n",
                 name, k );
         return TA_TESTUTIL_TFRR_BAD_PARAM;
      }
   }
   call->svIn[nbIn] = NULL;

   for( k = 0; k < fi->nbOptInput; k++ )
   {
      TA_GetOptInputParameterInfo( handle, k, &optInfo );
      call->opt[k] = optInfo->defaultValue;
      if( smaType && strstr( optInfo->paramName, "MAType" ) )
         call->opt[k] = (double)TA_MAType_SMA;
      if( param && strcmp( optInfo->paramName, param ) == 0 )
         call->paramIdx = (int)k;
      for( i = 0; i < nbSets; i++ )
         if( strcmp( optInfo->paramName, sets[i].param ) == 0 )
         {
            call->opt[k] = (double)sets[i].value;
            raised++;
         }
      if( optInfo->type == TA_OptInput_IntegerRange
          || optInfo->type == TA_OptInput_IntegerList )
         rc = TA_SetOptInputParamInteger( call->ph, k, (TA_Integer)call->opt[k] );
      else
         rc = TA_SetOptInputParamReal( call->ph, k, call->opt[k] );
      if( rc != TA_SUCCESS )
      {
         printf( "REBUILD [%s]: %s=%g refused (rc=%d)\n", name,
                 optInfo->paramName, call->opt[k], (int)rc );
         return TA_TESTUTIL_TFRR_BAD_PARAM;
      }
   }
   if( (param && call->paramIdx < 0) || raised != nbSets )
   {
      printf( "REBUILD [%s]: a parameter named here is not the function's\n", call->what );
      return TA_TESTUTIL_TFRR_BAD_PARAM;
   }
   if( TA_GetLookback( call->ph, &call->lookback ) != TA_SUCCESS )
   {
      printf( "REBUILD [%s]: no lookback\n", call->what );
      return TA_TESTUTIL_TFRR_BAD_PARAM;
   }

   for( o = 0, i = 0; o < (int)fi->nbOutput; o++ )
   {
      TA_GetOutputParameterInfo( handle, (unsigned int)o, &outInfo );
      if( outInfo->type == TA_Output_Integer )
      {
         TA_SetOutputParamIntegerPtr( call->ph, (unsigned int)o, g_outInt[o] );
         call->svOutInt[call->nbInt++] = g_outInt[o];
         continue;
      }
      TA_SetOutputParamRealPtr( call->ph, (unsigned int)o, g_out[o] );
      call->svOut[i++] = g_out[o];
   }
   call->svOut[i] = NULL;
   call->svOutInt[call->nbInt] = NULL;

   rc = TA_CallFunc( call->ph, 0, nbBars-1, &call->beg, &call->nb );
   if( rc != TA_SUCCESS || call->nb != nbBars - call->beg )
   {
      printf( "REBUILD [%s]: rc=%d (%d,%d)\n", call->what, (int)rc, call->beg, call->nb );
      return TA_TESTUTIL_TFRR_BAD_RETCODE;
   }
   return TA_TEST_PASS;
}

/* Every server's batch against C's and, when whole, each server's stream
 * replaying the whole series against its own batch. */
static ErrorNumber rb_servers( const char *name, int nbBars, RbCall *call,
                               int whole, int *rides, long long *rideBars )
{
   int cmpBefore = server_verify_comparisons();
   int valBefore = server_verify_value_comparisons();
   int rideBefore = server_verify_ride_cases();
   long long barsBefore = server_verify_ride_bars();
   ErrorNumber err;

   *rides = 0;
   *rideBars = 0;
   if( !server_verify_active() )
      return TA_TEST_PASS;

   server_verify_set_ride_whole( whole );
   err = server_verify( name, 0, nbBars-1, nbBars, TA_SUCCESS, call->beg, call->nb,
                        call->svIn, call->opt, (int)call->fi->nbOptInput,
                        call->svOut, call->nbInt ? call->svOutInt : NULL );
   server_verify_set_ride_whole( 0 );
   if( err != TA_TEST_PASS )
      return err;
   if( !whole )
   {
      if( server_verify_value_comparisons() != valBefore )
         return TA_TEST_PASS;
      printf( "REBUILD [%s]: no server compared\n", call->what );
      return TA_SV_ROUTED_VACUOUS;
   }

   /* Each server that compared the batch replayed every output bar twice:
    * once through Open/Update, once through OpenAndFill. */
   *rides = server_verify_ride_cases() - rideBefore;
   *rideBars = server_verify_ride_bars() - barsBefore;
   if( server_verify_value_comparisons() == valBefore
       || *rides != server_verify_comparisons() - cmpBefore
       || *rideBars != 2LL * call->nb * *rides )
   {
      printf( "REBUILD [%s]: %d server(s) compared, %d replayed, "
              "%lld bars replayed of %lld\n", call->what,
              server_verify_comparisons() - cmpBefore, *rides,
              *rideBars, 2LL * call->nb * *rides );
      return TA_SV_ROUTED_VACUOUS;
   }
   return TA_TEST_PASS;
}

static ErrorNumber rb_run( const RbCase *c, int raise )
{
   const RsSet sets[2] = { { c->param, c->larger }, { NULL, 0 } };
   RbCall call;
   double one[RB_MAX_OUT];
   TA_Integer begOne, nbOne;
   TA_RetCode rc;
   ErrorNumber err;
   long long rideBars;
   int i, o, bar, interval, kth, start, rides;

   err = rb_call( c->name, c->param, raise ? sets : NULL, 0, &RB_SERIES, RB_BARS, &call );
   if( err != TA_TEST_PASS )
      goto done;
   interval = c->mult * (int)call.opt[call.paramIdx];
   if( call.lookback + 2*interval - c->lead + 1 >= RB_BARS )
   {
      printf( "REBUILD [%s]: the second re-anchor (interval %d) does not fit "
              "in %d bars\n", call.what, interval, RB_BARS );
      err = TA_REBUILD_REACH;
      goto done;
   }

   err = rb_servers( c->name, RB_BARS, &call, 1, &rides, &rideBars );
   if( err != TA_TEST_PASS )
      goto done;

   for( o = 0; o < (int)call.fi->nbOutput; o++ )
      TA_SetOutputParamRealPtr( call.ph, (unsigned int)o, &one[o] );
   for( i = 0; i < call.nb; i++ )
   {
      bar = call.beg + i;
      rc = TA_CallFunc( call.ph, bar, bar, &begOne, &nbOne );
      if( rc != TA_SUCCESS || begOne != bar || nbOne != 1 )
      {
         printf( "REBUILD [%s]: one-bar call at %d rc=%d (%d,%d)\n",
                 call.what, bar, (int)rc, begOne, nbOne );
         err = TA_TESTUTIL_TFRR_BAD_BEGIDX;
         goto done;
      }
      for( o = 0; o < (int)call.fi->nbOutput; o++ )
      {
         if( !rb_same( g_out[o][i], one[o], c->tol ) )
         {
            printf( "REBUILD [%s] output %d bar %d: %.17g against %.17g "
                    "with no history (tolerance %.0e)\n", call.what, o, bar,
                    g_out[o][i], one[o], c->tol );
            err = TA_TESTUTIL_TFRR_BAD_CALCULATION;
            goto done;
         }
         g_freshCmp++;
      }
   }

   /* The k-th periodic re-anchor lands on output k*interval - lead. A call
    * whose own re-anchor lands on the same bar must agree with the long call
    * on it and on the bar after. With lead 1 that call starts interval-1 bars
    * earlier, which for k = 1 is the long call itself. RVI and RVIR count from
    * their first input bar instead, which that call also keeps in phase. */
   for( o = 0; o < (int)call.fi->nbOutput; o++ )
      TA_SetOutputParamRealPtr( call.ph, (unsigned int)o, g_aligned[o] );
   for( kth = 1 + c->lead; kth <= 2; kth++ )
   {
      bar = call.beg + kth*interval - c->lead;
      start = c->lead ? bar - interval + 1 : bar;
      rc = TA_CallFunc( call.ph, start, bar+1, &begOne, &nbOne );
      if( rc != TA_SUCCESS || begOne != start || nbOne != bar + 2 - start )
      {
         printf( "REBUILD [%s]: call %d..%d rc=%d (%d,%d)\n", call.what, start,
                 bar+1, (int)rc, begOne, nbOne );
         err = TA_TESTUTIL_TFRR_BAD_BEGIDX;
         goto done;
      }
      for( i = bar; i <= bar+1; i++ )
         for( o = 0; o < (int)call.fi->nbOutput; o++ )
         {
            double got = g_out[o][i-call.beg], want = g_aligned[o][i-start];
            if( c->fireTol == 0.0 ? memcmp( &got, &want, sizeof(got) ) != 0
                                  : !rb_same( got, want, c->fireTol ) )
            {
               printf( "REBUILD [%s] output %d bar %d, re-anchor %d: %.17g "
                       "against %.17g from a call started at %d\n", call.what, o,
                       i, kth, got, want, start );
               err = TA_REBUILD_FIRE;
               goto done;
            }
            g_fireCmp++;
         }
   }

done:
   if( call.ph )
      TA_ParamHolderFree( call.ph );
   return err;
}

/* TA_SMA over in[start..end]. Fails unless a total that never re-sums differs
 * from it on an output at or past its second re-sum, except at period 1, where
 * the total is one value. */
static ErrorNumber rs_sma( const RbCall *call, const TA_Real *in, int start, int end,
                           int period, TA_Real *out, TA_Integer *beg, TA_Integer *nb )
{
   double total = 0.0, v;
   int i, every = sma_resum_every( period );

   if( TA_SMA( start, end, in, period, beg, nb, out ) != TA_SUCCESS || *nb <= 0 )
   {
      printf( "REBUILD [%s]: TA_SMA over %d..%d at period %d failed\n",
              call->what, start, end, period );
      return TA_TESTUTIL_TFRR_BAD_RETCODE;
   }
   if( period == 1 )
      return TA_TEST_PASS;
   for( i = *beg - period + 1; i <= *beg; i++ )
      total += in[i];
   for( i = 1; i < *nb; i++ )
   {
      total += (in[*beg + i] - in[*beg + i - period]);
      v = total / (double)period;
      if( i >= 2*every && memcmp( &v, &out[i], sizeof(v) ) != 0 )
         return TA_TEST_PASS;
   }
   printf( "REBUILD [%s]: TA_SMA at period %d, %d outputs from bar %d: none from "
           "output %d on differs from a total never re-summed\n", call->what,
           period, (int)*nb, (int)*beg, 2*every );
   return TA_REBUILD_RESUM_MOVED;
}

static ErrorNumber rs_cmp( const RbCall *call, int o, const TA_Real *ref,
                           TA_Integer refBeg, TA_Integer refNb )
{
   int i;

   if( refBeg != call->beg || refNb != call->nb )
   {
      printf( "REBUILD [%s]: the TA_SMA composition has %d outputs from bar %d, "
              "the function %d from bar %d\n", call->what, (int)refNb, (int)refBeg,
              (int)call->nb, (int)call->beg );
      return TA_REBUILD_RESUM_IDENTITY;
   }
   for( i = 0; i < call->nb; i++ )
      if( memcmp( &g_out[o][i], &ref[i], sizeof(double) ) != 0 )
      {
         printf( "REBUILD [%s] output %d bar %d: %.17g, composed from TA_SMA %.17g\n",
                 call->what, o, call->beg + i, g_out[o][i], ref[i] );
         return TA_REBUILD_RESUM_IDENTITY;
      }
   g_idCmp += call->nb;
   return TA_TEST_PASS;
}

static ErrorNumber rs_dpo( const RbCall *c )
{
   int p = (int)c->opt[0], shift = p/2 + 1, i;
   TA_Integer b, n;
   ErrorNumber err = rs_sma( c, s_close, c->beg, RS_BARS-1, p, g_tmp[0], &b, &n );

   if( err != TA_TEST_PASS )
      return err;
   for( i = 0; i < n; i++ )
      g_tmp[1][i] = s_close[b + i - shift] - g_tmp[0][i];
   return rs_cmp( c, 0, g_tmp[1], b, n );
}

static ErrorNumber rs_bbands( const RbCall *c )
{
   TA_Integer b, n;
   ErrorNumber err = rs_sma( c, s_close, c->beg, RS_BARS-1, (int)c->opt[0],
                             g_tmp[0], &b, &n );

   return err != TA_TEST_PASS ? err : rs_cmp( c, 1, g_tmp[0], b, n );
}

/* BBW and PERCENTB from TA_BBANDS, whose middle band is TA_SMA. */
static ErrorNumber rs_bands( const RbCall *c, int percent )
{
   double *sma = g_tmp[0], *up = g_tmp[1], *mid = g_tmp[2], *lo = g_tmp[3];
   TA_Integer b, n, bb, nb;
   int i;
   ErrorNumber err = rs_sma( c, s_close, c->beg, RS_BARS-1, (int)c->opt[0],
                             sma, &b, &n );

   if( err != TA_TEST_PASS )
      return err;
   if( TA_BBANDS( 0, RS_BARS-1, s_close, (int)c->opt[0], c->opt[1], c->opt[2],
                  TA_MAType_SMA, &bb, &nb, up, mid, lo ) != TA_SUCCESS
       || bb != b || nb != n || memcmp( mid, sma, (size_t)n * sizeof(double) ) != 0 )
   {
      printf( "REBUILD [%s]: TA_BBANDS failed or its middle band is not TA_SMA\n",
              c->what );
      return TA_REBUILD_RESUM_IDENTITY;
   }
   for( i = 0; i < n; i++ )
   {
      if( percent )
         g_tmp[4][i] = up[i] - lo[i] == 0.0 ? 0.5
                     : (s_close[b + i] - lo[i]) / (up[i] - lo[i]);
      else
         g_tmp[4][i] = mid[i] == 0.0 ? 0.0 : ((up[i] - lo[i]) / mid[i]) * 100.0;
   }
   return rs_cmp( c, 0, g_tmp[4], b, n );
}

static ErrorNumber rs_bbw( const RbCall *c )      { return rs_bands( c, 0 ); }
static ErrorNumber rs_percentb( const RbCall *c ) { return rs_bands( c, 1 ); }

/* At period 1 VWMA is a copy of the price, as TA_MA is for every type. */
static ErrorNumber rs_vwma( const RbCall *c )
{
   int p = (int)c->opt[0], i;
   TA_Integer b, n, bv, nv;
   ErrorNumber err;

   if( p == 1 )
      return rs_cmp( c, 0, s_close + c->beg, c->beg, RS_BARS - c->beg );
   for( i = 0; i < RS_BARS; i++ )
      g_tmp[0][i] = s_close[i] * s_volume[i];
   err = rs_sma( c, g_tmp[0], c->beg, RS_BARS-1, p, g_tmp[1], &b, &n );
   if( err == TA_TEST_PASS )
      err = rs_sma( c, s_volume, c->beg, RS_BARS-1, p, g_tmp[2], &bv, &nv );
   if( err != TA_TEST_PASS )
      return err;
   for( i = 0; i < n; i++ )
      g_tmp[3][i] = g_tmp[1][i] / g_tmp[2][i];
   return rs_cmp( c, 0, g_tmp[3], b, n );
}

static ErrorNumber rs_adr( const RbCall *c )
{
   TA_Integer b, n;
   ErrorNumber err;
   int i;

   for( i = 0; i < RS_BARS; i++ )
      g_tmp[0][i] = s_high[i] - s_low[i];
   err = rs_sma( c, g_tmp[0], c->beg, RS_BARS-1, (int)c->opt[0], g_tmp[1], &b, &n );
   return err != TA_TEST_PASS ? err : rs_cmp( c, 0, g_tmp[1], b, n );
}

static ErrorNumber rs_qstick( const RbCall *c )
{
   TA_Integer b, n;
   ErrorNumber err;
   int i;

   for( i = 0; i < RS_BARS; i++ )
      g_tmp[0][i] = s_close[i] - s_open[i];
   err = rs_sma( c, g_tmp[0], c->beg, RS_BARS-1, (int)c->opt[0], g_tmp[1], &b, &n );
   return err != TA_TEST_PASS ? err : rs_cmp( c, 0, g_tmp[1], b, n );
}

static ErrorNumber rs_rvol( const RbCall *c )
{
   TA_Integer b, n;
   ErrorNumber err;
   int i;

   err = rs_sma( c, s_volume, c->beg - 1, RS_BARS-2, (int)c->opt[0], g_tmp[0], &b, &n );
   if( err != TA_TEST_PASS )
      return err;
   for( i = 0; i < n; i++ )
      g_tmp[1][i] = s_volume[b + 1 + i] / g_tmp[0][i];
   return rs_cmp( c, 0, g_tmp[1], b + 1, n );
}

/* APO, PPO and PVO at MA type SMA: each total starts at its own lookback. */
static ErrorNumber rs_po( const RbCall *c, const TA_Real *in, int percent )
{
   double *fast = g_tmp[0], *slow = g_tmp[1], *ref = g_tmp[2];
   TA_Integer bf, nf, bs, ns;
   ErrorNumber err;
   int i, off;

   err = rs_sma( c, in, 0, RS_BARS-1, (int)c->opt[0], fast, &bf, &nf );
   if( err == TA_TEST_PASS )
      err = rs_sma( c, in, 0, RS_BARS-1, (int)c->opt[1], slow, &bs, &ns );
   if( err != TA_TEST_PASS )
      return err;
   off = bs - bf;
   for( i = 0; i < ns; i++ )
   {
      if( !percent )
         ref[i] = fast[i + off] - slow[i];
      else
         ref[i] = !TA_IS_ZERO( slow[i] ) ? ((fast[i + off] - slow[i]) / slow[i]) * 100.0
                                         : 0.0;
   }
   return rs_cmp( c, 0, ref, bs, ns );
}

static ErrorNumber rs_apo( const RbCall *c ) { return rs_po( c, s_close, 0 ); }
static ErrorNumber rs_ppo( const RbCall *c ) { return rs_po( c, s_close, 1 ); }
static ErrorNumber rs_pvo( const RbCall *c ) { return rs_po( c, s_volume, 1 ); }

static void rs_median( double *med )
{
   int i;
   for( i = 0; i < RS_BARS; i++ )
      med[i] = (s_high[i] + s_low[i]) / 2.0;
}

static ErrorNumber rs_ao( const RbCall *c )
{
   double *med = g_tmp[0], *fast = g_tmp[1], *slow = g_tmp[2];
   TA_Integer b, n;
   ErrorNumber err;
   int i;

   rs_median( med );
   err = rs_sma( c, med, c->beg, RS_BARS-1, (int)c->opt[0], fast, &b, &n );
   if( err == TA_TEST_PASS )
      err = rs_sma( c, med, c->beg, RS_BARS-1, (int)c->opt[1], slow, &b, &n );
   if( err != TA_TEST_PASS )
      return err;
   for( i = 0; i < n; i++ )
      g_tmp[3][i] = fast[i] - slow[i];
   return rs_cmp( c, 0, g_tmp[3], b, n );
}

/* The oscillator's totals start the signal window before the first output. */
static ErrorNumber rs_ac( const RbCall *c )
{
   double *med = g_tmp[0], *fast = g_tmp[1], *slow = g_tmp[2], *osc = g_tmp[3];
   double *sig = g_tmp[4];
   int g = (int)c->opt[2], oscStart = c->beg - (g - 1), i;
   TA_Integer b, n, bs, ns;
   ErrorNumber err;

   rs_median( med );
   err = rs_sma( c, med, oscStart, RS_BARS-1, (int)c->opt[0], fast, &b, &n );
   if( err == TA_TEST_PASS )
      err = rs_sma( c, med, oscStart, RS_BARS-1, (int)c->opt[1], slow, &b, &n );
   if( err != TA_TEST_PASS )
      return err;
   for( i = 0; i < n; i++ )
      osc[i] = fast[i] - slow[i];
   err = rs_sma( c, osc, g - 1, (int)n - 1, g, sig, &bs, &ns );
   if( err != TA_TEST_PASS )
      return err;
   for( i = 0; i < ns; i++ )
      g_tmp[5][i] = osc[i + g - 1] - sig[i];
   return rs_cmp( c, 0, g_tmp[5], oscStart + bs, ns );
}

/* The four legs start the signal window before the first output. */
static ErrorNumber rs_kst( const RbCall *c )
{
   double *line = g_tmp[8], *sig = g_tmp[9];
   int sigPeriod = (int)c->opt[8], sigStart = c->beg - (sigPeriod - 1);
   int leg, i, lineNb = RS_BARS - sigStart;
   TA_Integer b, n;
   ErrorNumber err;

   for( leg = 0; leg < 4; leg++ )
   {
      int x = (int)c->opt[leg];
      if( TA_ROC( 0, RS_BARS-1, s_close, x, &b, &n, g_tmp[leg] ) != TA_SUCCESS || b != x )
      {
         printf( "REBUILD [%s]: TA_ROC at period %d failed\n", c->what, x );
         return TA_TESTUTIL_TFRR_BAD_RETCODE;
      }
      err = rs_sma( c, g_tmp[leg], sigStart - x, (int)n - 1, (int)c->opt[4 + leg],
                    g_tmp[4 + leg], &b, &n );
      if( err != TA_TEST_PASS )
         return err;
      if( b != sigStart - x )
      {
         printf( "REBUILD [%s]: leg %d starts at %d\n", c->what, leg, (int)b + x );
         return TA_REBUILD_RESUM_IDENTITY;
      }
   }
   for( i = 0; i < lineNb; i++ )
      line[i] = fma( 4.0, g_tmp[7][i], fma( 3.0, g_tmp[6][i],
                fma( 2.0, g_tmp[5][i], g_tmp[4][i] ) ) );
   err = rs_sma( c, line, sigPeriod - 1, lineNb - 1, sigPeriod, sig, &b, &n );
   if( err == TA_TEST_PASS )
      err = rs_cmp( c, 1, sig, sigStart + b, n );
   return err != TA_TEST_PASS ? err : rs_cmp( c, 0, line + sigPeriod - 1, sigStart + b, n );
}

/* AC's signal total re-sums at outputs k*every; its fast and slow totals
 * count from the oscillator's first value, signal-1 bars before AC's first
 * output. Each server opens both stream legs one output either side of each
 * count, and on it; then counts two bars by Advance before every re-sum, which
 * must move none. */
static ErrorNumber rs_ac_open( const RbCall *c )
{
   int g = (int)c->opt[2], at[6], k, d, n = 0, h, honored;
   ErrorNumber err;

   if( !server_verify_active() )
      return TA_TEST_PASS;
   at[n++] = sma_resum_every( g );
   at[n++] = 2*sma_resum_every( g );
   at[n++] = sma_resum_every( (int)c->opt[0] ) - (g - 1);
   at[n++] = 2*sma_resum_every( (int)c->opt[0] ) - (g - 1);
   at[n++] = sma_resum_every( (int)c->opt[1] ) - (g - 1);
   at[n++] = 2*sma_resum_every( (int)c->opt[1] ) - (g - 1);
   for( k = 0; k < n; k++ )
      for( d = -1; d <= 1; d++ )
      {
         h = c->lookback + at[k] + d;
         if( h + 1 >= RS_BARS )
         {
            printf( "REBUILD [%s]: no bar after an open on output %d\n", c->what, at[k] + d );
            return TA_REBUILD_RESUM_REACH;
         }
         server_verify_set_ride_whole( 1 );
         server_verify_set_ride_open_at( h );
         err = server_verify( "AC", 0, RS_BARS-1, RS_BARS, TA_SUCCESS, c->beg, c->nb,
                              c->svIn, c->opt, (int)c->fi->nbOptInput, c->svOut, NULL );
         honored = server_verify_ride_honored_min();
         server_verify_set_ride_open_at( 0 );
         server_verify_set_ride_whole( 0 );
         if( err != TA_TEST_PASS )
            return err;
         if( honored < 1 )
         {
            printf( "REBUILD [%s]: a server did not open on output %d\n", c->what, at[k] + d );
            return TA_AC_RESUM_OPEN_RIDE;
         }
      }
   h = c->lookback + 4;
   server_verify_set_ride_whole( 1 );
   server_verify_set_ride_advance_at( h );
   err = server_verify( "AC", 0, RS_BARS-1, RS_BARS, TA_SUCCESS, c->beg, c->nb,
                        c->svIn, c->opt, (int)c->fi->nbOptInput, c->svOut, NULL );
   honored = server_verify_ride_honored_min();
   server_verify_set_ride_advance_at( 0 );
   server_verify_set_ride_whole( 0 );
   if( err != TA_TEST_PASS )
      return err;
   if( honored < 1 )
   {
      printf( "REBUILD [%s]: a server did not advance before bar %d\n", c->what, h );
      return TA_AC_RESUM_ADVANCE_RIDE;
   }
   return TA_TEST_PASS;
}

/* TA_RSI, two refEmaOneBar and TA_SMA, each entered at its callee's lookback. */
static ErrorNumber rs_dosc( const RbCall *c )
{
   double *rsi = g_tmp[0], *e1 = g_tmp[1], *e2 = g_tmp[2], *sg = g_tmp[3], *ref = g_tmp[4];
   int t = (int)c->opt[0], f = (int)c->opt[1], sp = (int)c->opt[2], g = (int)c->opt[3];
   int lg = TA_SMA_Lookback( g ), i;
   TA_Integer bR, nR, b1, n1, b2, n2, bS, nS;
   ErrorNumber err;

   if( TA_RSI( TA_RSI_Lookback( t ), RS_BARS-1, s_close, t, &bR, &nR, rsi ) != TA_SUCCESS
       || refEmaOneBar( 0, (int)nR - 1, rsi, f, &b1, &n1, e1 ) != TA_SUCCESS
       || refEmaOneBar( 0, (int)n1 - 1, e1, sp, &b2, &n2, e2 ) != TA_SUCCESS
       || bR + b1 + b2 + lg != c->beg )
   {
      printf( "REBUILD [%s]: the TA_RSI, EMA chain failed or starts off its lookback\n",
              c->what );
      return TA_REBUILD_RESUM_IDENTITY;
   }
   err = rs_sma( c, e2, 0, (int)n2 - 1, g, sg, &bS, &nS );
   if( err != TA_TEST_PASS )
      return err;
   for( i = 0; i < nS; i++ )
      ref[i] = e2[i + lg] - sg[i];
   return rs_cmp( c, 0, ref, c->beg, nS );
}

/* Absolute. TA_WAVETREND smooths unscaled sums, TA_EMA the scaled average, and
 * the line crosses zero: worst 2.3e-13. */
#define RS_WT_ABS 1e-12

/* TA_TYPPRICE, TA_EMA, the absolute distance, TA_EMA, the quotient and TA_EMA,
 * with neither of WAVETREND's guards: on this series the fixpoint test holds
 * on no bar, which the composition asserts. Within RS_WT_ABS of the line at a
 * signal period of 1, whose TA_SMA is then the signal bit for bit: a tolerance
 * there would not see a missing re-sum. */
static ErrorNumber rs_wavetrend( const RbCall *c )
{
   double *ap = g_tmp[0], *esa = g_tmp[1], *dev = g_tmp[2], *d = g_tmp[3];
   double *ci = g_tmp[4], *w1 = g_tmp[5], *w2 = g_tmp[6], *line = g_tmp[7], num;
   int n1 = (int)c->opt[0], n2 = (int)c->opt[1], n3 = (int)c->opt[2];
   int lg = TA_SMA_Lookback( n3 ), k, fix = 0;
   TA_Integer bA, nA, bE, nE, bD, nD, b1, nW1, b2, nW2, bL, nL;
   ErrorNumber err;

   if( TA_TYPPRICE( 0, RS_BARS-1, s_high, s_low, s_close, &bA, &nA, ap ) != TA_SUCCESS
       || TA_EMA( 0, (int)nA - 1, ap, n1, &bE, &nE, esa ) != TA_SUCCESS )
   {
      printf( "REBUILD [%s]: TA_TYPPRICE or TA_EMA failed\n", c->what );
      return TA_REBUILD_RESUM_IDENTITY;
   }
   for( k = 0; k < nE; k++ )
   {
      num = ap[k + bE] - esa[k];
      if( k > 0 && ap[k + bE] == ap[k + bE - 1] && esa[k] == esa[k-1] )
         fix++;
      dev[k] = num < 0.0 ? -num : num;
   }
   if( TA_EMA( 0, (int)nE - 1, dev, n1, &bD, &nD, d ) != TA_SUCCESS )
      return TA_REBUILD_RESUM_IDENTITY;
   for( k = 0; k < nD; k++ )
      ci[k] = (ap[k + bD + bE] - esa[k + bD]) / (0.015 * d[k]);
   if( TA_EMA( 0, (int)nD - 1, ci, n2, &b1, &nW1, w1 ) != TA_SUCCESS
       || bA + bE + bD + b1 + lg != c->beg || fix != 0 )
   {
      printf( "REBUILD [%s]: the chain failed, starts off its lookback, or met the "
              "fixpoint on %d bar(s)\n", c->what, fix );
      return TA_REBUILD_RESUM_IDENTITY;
   }
   if( TA_WAVETREND( 0, RS_BARS-1, s_high, s_low, s_close, n1, n2, 1,
                     &bL, &nL, line, w2 ) != TA_SUCCESS
       || bL != bA + bE + bD + b1 || nL != nW1 )
   {
      printf( "REBUILD [%s]: the line at a signal period of 1 failed or starts "
              "off its lookback\n", c->what );
      return TA_REBUILD_RESUM_IDENTITY;
   }
   for( k = 0; k < nL; k++ )
      if( !checkOracleValue( line[k], w1[k], 0.0, RS_WT_ABS, NULL, NULL ) )
      {
         printf( "REBUILD [%s] line bar %d: %.17g, composed %.17g\n",
                 c->what, (int)bL + k, line[k], w1[k] );
         return TA_REBUILD_RESUM_IDENTITY;
      }
   err = rs_sma( c, line, 0, (int)nL - 1, n3, w2, &b2, &nW2 );
   if( err == TA_TEST_PASS )
      err = rs_cmp( c, 0, line + lg, c->beg, nW2 );
   return err != TA_TEST_PASS ? err : rs_cmp( c, 1, w2, c->beg, nW2 );
}

/* Each band TA_SMA over its own series: the close, and accbands.c's map of
 * High and Low, written out here. */
static ErrorNumber rs_accbands( const RbCall *c )
{
   double *up = g_tmp[0], *lo = g_tmp[1], *ref = g_tmp[2], h, l, f;
   int p = (int)c->opt[0], i, o;
   TA_Integer b, n;
   ErrorNumber err;

   for( i = 0; i < RS_BARS; i++ )
   {
      h = s_high[i];
      l = s_low[i];
      f = h + l;
      if( !TA_IS_ZERO_SCALED( f, fabs( h ) + fabs( l ) ) )
      {
         f = 4*(h-l)/f;
         up[i] = h*(1+f);
         lo[i] = l*(1-f);
      }
      else
      {
         up[i] = h;
         lo[i] = l;
      }
   }
   for( o = 0; o < 3; o++ )
   {
      err = rs_sma( c, o == 0 ? up : o == 1 ? s_close : lo, c->beg, RS_BARS-1, p,
                    ref, &b, &n );
      if( err == TA_TEST_PASS )
         err = rs_cmp( c, o, ref, b, n );
      if( err != TA_TEST_PASS )
         return err;
   }
   return TA_TEST_PASS;
}

/* Two runs after the defaults raise one period, the second past 128, where
 * the interval doubles; the third, where the range allows, sets the totals
 * to period 1. */
#define RS_P(p)      { { p, 50 } }, { { p, 200 } }
#define RS_P1(p)     { { p, 50 } }, { { p, 200 } }, { { p, 1 } }
static const RsCase RS_CASES[] = {
   { "DPO",       { "optInTimePeriod" },   { RS_P( "optInTimePeriod" ) }, rs_dpo },
   { "BBANDS",    { "optInTimePeriod" },   { RS_P( "optInTimePeriod" ) }, rs_bbands },
   { "BBW",       { "optInTimePeriod" },   { RS_P( "optInTimePeriod" ) }, rs_bbw },
   { "PERCENTB",  { "optInTimePeriod" },   { RS_P( "optInTimePeriod" ) }, rs_percentb },
   { "ACCBANDS",  { "optInTimePeriod" },   { RS_P( "optInTimePeriod" ) }, rs_accbands },
   { "VWMA",      { "optInTimePeriod" },   { RS_P1( "optInTimePeriod" ) }, rs_vwma },
   { "ADR",       { "optInTimePeriod" },   { RS_P1( "optInTimePeriod" ) }, rs_adr },
   { "QSTICK",    { "optInTimePeriod" },   { RS_P1( "optInTimePeriod" ) }, rs_qstick },
   { "RVOL",      { "optInTimePeriod" },   { RS_P1( "optInTimePeriod" ) }, rs_rvol },
   { "DOSC",      { "optInSignalPeriod" }, { RS_P( "optInSignalPeriod" ) }, rs_dosc },
   { "WAVETREND", { "optInSignalPeriod" }, { RS_P1( "optInSignalPeriod" ) }, rs_wavetrend },
   { "APO",       { "optInFastPeriod", "optInSlowPeriod" }, { RS_P( "optInSlowPeriod" ) }, rs_apo },
   { "PPO",       { "optInFastPeriod", "optInSlowPeriod" }, { RS_P( "optInSlowPeriod" ) }, rs_ppo },
   { "PVO",       { "optInFastPeriod", "optInSlowPeriod" }, { RS_P( "optInSlowPeriod" ) }, rs_pvo },
   { "AO",        { "optInFastPeriod", "optInSlowPeriod" },
                  { { { "optInFastPeriod", 33 } }, { { "optInSlowPeriod", 200 } } }, rs_ao },
   { "AC",        { "optInFastPeriod", "optInSlowPeriod", "optInSignalPeriod" },
                  { RS_P( "optInSignalPeriod" ) }, rs_ac, rs_ac_open },
   { "KST",       { "optInSMA1Period", "optInSMA2Period", "optInSMA3Period",
                    "optInSMA4Period", "optInSignalPeriod" },
                  { RS_P( "optInSMA4Period" ),
                    { { "optInSMA1Period", 1 }, { "optInSMA2Period", 1 }, { "optInSMA3Period", 1 },
                      { "optInSMA4Period", 1 }, { "optInSignalPeriod", 1 } } }, rs_kst },
   { "STOCH",     { "optInSlowK_Period", "optInSlowD_Period" },
                  { { { "optInSlowK_Period", 50 } } } },
   { "STOCHF",    { "optInFastD_Period" }, { { { "optInFastD_Period", 50 } } } },
   { "STOCHRSI",  { "optInFastD_Period" }, { { { "optInFastD_Period", 50 } } } },
   { "KDJ",       { "optInSlowK_Period", "optInSlowD_Period" },
                  { { { "optInSlowK_Period", 50 } } } },
   { "MACDEXT",   { "optInFastPeriod", "optInSlowPeriod", "optInSignalPeriod" },
                  { { { "optInSignalPeriod", 50 } } } },
   { "MAENV",     { "optInTimePeriod" },   { { { "optInTimePeriod", 50 } } } },
   { "DISPARITY", { "optInTimePeriod" },   { { { "optInTimePeriod", 50 } } } },
   { "KSTEXT",    { "optInMA1Period", "optInMA2Period", "optInMA3Period",
                    "optInMA4Period", "optInSignalPeriod" },
                  { { { "optInMA4Period", 50 } } } },
   { "SQZMOM",    { "optInBBPeriod", "optInKCPeriod" }, { { { "optInBBPeriod", 50 } } } },
   { "MA",        { "optInTimePeriod" },   { { { "optInTimePeriod", 1 } } } },
   { "SMA",       { "optInTimePeriod" },   { { { "optInTimePeriod", 1 } } } },
};
#define RS_NB_CASES (int)(sizeof(RS_CASES)/sizeof(RS_CASES[0]))

/* Each server opens both stream legs on a count of history outputs that is
 * neither 1 nor a multiple of any total's interval, then Peeks and Updates
 * every bar after. */
static ErrorNumber rs_open_mid( RbCall *c, int longest )
{
   int h = c->lookback + longest/2 + 37, honored;
   ErrorNumber err;

   if( !server_verify_active() )
      return TA_TEST_PASS;
   server_verify_set_ride_whole( 1 );
   server_verify_set_ride_open_at( h );
   server_verify_set_ride_peek( 1 );
   err = server_verify( c->fi->name, 0, RS_BARS-1, RS_BARS, TA_SUCCESS, c->beg, c->nb,
                        c->svIn, c->opt, (int)c->fi->nbOptInput, c->svOut,
                        c->nbInt ? c->svOutInt : NULL );
   honored = server_verify_ride_honored_min();
   server_verify_set_ride_peek( 0 );
   server_verify_set_ride_open_at( 0 );
   server_verify_set_ride_whole( 0 );
   if( err != TA_TEST_PASS )
      return err;
   if( honored < 1 )
   {
      printf( "REBUILD [%s]: a server did not open on %d bars and Peek before each"
              " Update\n", c->what, h );
      return TA_REBUILD_RESUM_MID_RIDE;
   }
   return TA_TEST_PASS;
}

/* run -1 is the defaults; a run naming no parameter does not exist. */
static ErrorNumber rs_run( const RsCase *c, int run )
{
   const TA_OptInputParameterInfo *optInfo;
   const RsSet *sets = run < 0 ? NULL : c->runs[run];
   RbCall call;
   ErrorNumber err;
   long long rideBars;
   int leg, k, found, longest = 0, rides;

   if( sets && !sets[0].param )
      return TA_TEST_PASS;
   err = rb_call( c->name, NULL, sets, 1, &RS_SERIES, RS_BARS, &call );
   if( err != TA_TEST_PASS )
      goto done;

   for( leg = 0; leg < RS_SETS && c->legs[leg]; leg++ )
   {
      found = 0;
      for( k = 0; k < (int)call.fi->nbOptInput; k++ )
      {
         TA_GetOptInputParameterInfo( call.handle, (unsigned int)k, &optInfo );
         if( strcmp( optInfo->paramName, c->legs[leg] ) == 0 )
         {
            if( sma_resum_every( (int)call.opt[k] ) > longest )
               longest = sma_resum_every( (int)call.opt[k] );
            found = 1;
         }
      }
      if( !found )
      {
         printf( "REBUILD [%s]: no parameter named %s\n", c->name, c->legs[leg] );
         err = TA_TESTUTIL_TFRR_BAD_PARAM;
         goto done;
      }
   }

   /* No total starts after the first output, so its k-th re-sum lands at or
    * before output k*longest. */
   if( longest == 0 || call.nb <= 2*longest )
   {
      printf( "REBUILD [%s]: %d outputs do not reach a second re-sum %d outputs "
              "in\n", call.what, (int)call.nb, 2*longest );
      err = TA_REBUILD_RESUM_REACH;
      goto done;
   }
   err = rb_servers( c->name, RS_BARS, &call, 1, &rides, &rideBars );
   if( err == TA_TEST_PASS && server_verify_active()
       && (rides == 0 || rideBars <= 2LL * rides * 2 * longest) )
   {
      printf( "REBUILD [%s]: %d stream(s) replayed %lld bars, short of the second "
              "re-sum %d outputs in\n", call.what, rides, rideBars, 2*longest );
      err = TA_REBUILD_RESUM_RIDE;
   }
   if( err == TA_TEST_PASS )
      err = rs_open_mid( &call, longest );
   if( err == TA_TEST_PASS && c->identity )
      err = c->identity( &call );
   if( err == TA_TEST_PASS && c->opens )
      err = c->opens( &call );

done:
   if( call.ph )
      TA_ParamHolderFree( call.ph );
   return err;
}

ErrorNumber test_func_rebuild( TA_History *history )
{
   unsigned int unst[TA_FUNC_UNST_COUNT];
   ErrorNumber err = TA_TEST_PASS;
   int c, raise, id;

   (void)history;
   rb_build_series();
   rs_build_series();
   g_freshCmp = 0;
   g_fireCmp = 0;
   g_idCmp = 0;

   /* RVI and RVIR end in a Wilder average: with this many bars of it before
    * every output, a one-bar call agrees with the long call to about 1e-13. */
   for( id = 0; id < TA_FUNC_UNST_COUNT; id++ )
      unst[id] = TA_GetUnstablePeriod( (TA_FuncUnstId)id );
   TA_SetUnstablePeriod( TA_FUNC_UNST_ALL, 400 );

   for( c = 0; c < RB_NB_CASES && err == TA_TEST_PASS; c++ )
      for( raise = 0; raise < 2 && err == TA_TEST_PASS; raise++ )
         err = rb_run( &RB_CASES[c], raise );

   /* DOSC's and WAVETREND's EMAs would otherwise eat the reach. */
   TA_SetUnstablePeriod( TA_FUNC_UNST_ALL, 0 );
   for( c = 0; c < RS_NB_CASES && err == TA_TEST_PASS; c++ )
      for( raise = -1; raise < RS_RUNS && err == TA_TEST_PASS; raise++ )
         err = rs_run( &RS_CASES[c], raise );

   for( id = 0; id < TA_FUNC_UNST_COUNT; id++ )
      TA_SetUnstablePeriod( (TA_FuncUnstId)id, unst[id] );
   if( err != TA_TEST_PASS )
      return err;

   if( g_freshCmp == 0 || g_fireCmp == 0 || g_idCmp == 0 )
   {
      printf( "REBUILD: compared no value against a no-history call, at a "
              "re-anchor or against a TA_SMA composition\n" );
      return TA_TESTUTIL_TFRR_BAD_CALCULATION;
   }
   return TA_TEST_PASS;
}
