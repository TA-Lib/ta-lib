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
 *  MMDDYY BY    Description
 *  -------------------------------------------------------------------
 *  122026 MF,CC Created. Issue #742.
 */

/* Description:
 *
 *   Holds spec rule rW8 for every function: after a spike of 1e6 times the
 *   previous bars, an output computed over the whole series stays within 2e-6
 *   of the median |output| of a call that starts after the spike.
 *
 *   rW8's figure was measured on the series below: its LCG, seed, order of
 *   draws and arithmetic must not change unless the figure is re-measured
 *   with --spike-report and the spec updated to match.
 *
 *   Skipped by metadata: a TA_FUNC_FLG_PATH_DEP function never forgets its
 *   first bar, so a fresh start never agrees with it; a TA_OUT_BAR_INDEX value
 *   is an index into the input, which the fresh call offsets.
 *
 *   SERVER_VERIFY: none. It measures the C library's arithmetic on one
 *   synthetic series; the servers' parity on any series is --xlang-hash's.
 */

#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <ctype.h>
#include <math.h>

#include "ta_test_priv.h"

#define SP_N        6000
#define SP_S        300
#define SP_K0       (SP_S + 1)
#define SP_MAX_OUT  16

#define SP_EXP           6
#define SP_CONTROL_EXP   12
#define SP_BOUND         2e-6
#define SP_CLEAN         1e-9
#define SP_MAX_FLIPS     3
#define SP_TRANSIENT_FLOOR 167
#define SP_MEMORY_FLOOR    1

enum { SP_SHAPE_BAR, SP_SHAPE_HIGH, SP_SHAPE_VOL_UP, SP_SHAPE_VOL_DOWN, SP_SHAPE_CONTROL,
       SP_NB_SHAPE };
static const char *const spShapeName[SP_NB_SHAPE] =
   { "whole bar", "high only", "volume*1e6", "volume/1e6", "control 1e12 whole bar" };

enum { SP_PARAM_DEFAULT, SP_PARAM_P2, SP_PARAM_P5, SP_PARAM_P100, SP_PARAM_MA_SMA,
       SP_NB_PARAM };
static const char *const spParamName[SP_NB_PARAM] =
   { "defaults", "periods=2", "periods=5", "periods=100", "MAType=SMA" };
static const int spParamPeriod[SP_NB_PARAM] = { -1, 2, 5, 100, -1 };
static const int spTailFloor[SP_NB_PARAM] = { 227, 121, 119, 113, 3 };

enum { SP_WIN_TAIL, SP_WIN_TRANSIENT, SP_NB_WIN };
static const char *const spWinName[SP_NB_WIN] = { "tail", "transient" };

typedef struct
{
   int    counted;
   long   nonFiniteMismatch;
   long   diffBars;
   double err;
   double scale;
   double half[2];
} SpWin;

typedef struct
{
   char   func[64];
   char   out[64];
   int    shape, param, win;
   double err;
   long   bars;
   double half[2];
   int    absolute;
} SpRow;

typedef struct
{
   SpRow *rows;
   int    nb, cap;
} SpRows;

typedef struct
{
   int    report;
   const char *filter;
   long   failures;
   int    setupError;
   int    funcsTail[SP_NB_PARAM], funcsTransient;
   int    controlOver;
   long   controlFlips;
   SpRows worst, flips, dirty, memory;
} SpCtx;

static double spBase[7][SP_N];
static double spWork[7][SP_N];
enum { SP_OPEN, SP_HIGH, SP_LOW, SP_CLOSE, SP_VOLUME, SP_OI, SP_REAL2 };

static double  *spFullReal[SP_MAX_OUT], *spFreshReal[SP_MAX_OUT];
static int     *spFullInt[SP_MAX_OUT],  *spFreshInt[SP_MAX_OUT];
static double  *spAbs;

static unsigned long long spLcgState;
static unsigned int spLcg( void )
{
   spLcgState = spLcgState * 6364136223846793005ULL + 1442695040888963407ULL;
   return (unsigned int)(spLcgState >> 33);
}
static int spRndInt( int lo, int hi )
{
   return lo + (int)(spLcg() % (unsigned int)(hi - lo + 1));
}

static void spMakeSeries( void )
{
   long c = 10000, c2 = 5000;
   int i;
   spLcgState = 0x2545F4914F6CDD1DULL;
   for( i = 0; i < SP_N; i++ )
   {
      long o = c;
      long nc = c + spRndInt( -50, 50 );
      long h, l;
      int vc, vf;
      if( nc < 500 ) nc = 500;
      h = (o > nc ? o : nc) + spRndInt( 0, 30 );
      l = (o < nc ? o : nc) - spRndInt( 0, 30 );
      if( l < 1 ) l = 1;
      spBase[SP_OPEN][i]  = o / 100.0;
      spBase[SP_HIGH][i]  = h / 100.0;
      spBase[SP_LOW][i]   = l / 100.0;
      spBase[SP_CLOSE][i] = nc / 100.0;
      c = nc;
      vc = spRndInt( 100000, 999999 );
      vf = spRndInt( 1, 99 );
      spBase[SP_VOLUME][i] = vc / 100.0 + vf / 10000.0;
      spBase[SP_OI][i] = (double)spRndInt( 20000, 30000 );
      c2 += spRndInt( -50, 50 );
      if( c2 < 500 ) c2 = 500;
      spBase[SP_REAL2][i] = c2 / 100.0;
   }
   memcpy( spWork, spBase, sizeof(spWork) );
}

static double spPow10( int e )
{
   double r = 1.0;
   while( e-- > 0 )
      r *= 10.0;
   return r;
}

static void spApplyShape( int shape )
{
   int a;
   double r = spPow10( shape == SP_SHAPE_CONTROL ? SP_CONTROL_EXP : SP_EXP );
   for( a = 0; a < 7; a++ )
      spWork[a][SP_S] = spBase[a][SP_S];
   switch( shape )
   {
   case SP_SHAPE_VOL_UP:   spWork[SP_VOLUME][SP_S] *= r; break;
   case SP_SHAPE_VOL_DOWN: spWork[SP_VOLUME][SP_S] /= r; break;
   case SP_SHAPE_HIGH:     spWork[SP_HIGH][SP_S] *= r; break;
   case SP_SHAPE_BAR:
   case SP_SHAPE_CONTROL:
      spWork[SP_OPEN][SP_S] *= r;  spWork[SP_HIGH][SP_S] *= r;
      spWork[SP_LOW][SP_S] *= r;   spWork[SP_CLOSE][SP_S] *= r;
      spWork[SP_REAL2][SP_S] *= r;
      break;
   default: break;
   }
}

static void spClearShape( void )
{
   int a;
   for( a = 0; a < 7; a++ )
      spWork[a][SP_S] = spBase[a][SP_S];
}

static int spShapeReads( int shape )
{
   switch( shape )
   {
   case SP_SHAPE_VOL_UP:
   case SP_SHAPE_VOL_DOWN: return 1 << SP_VOLUME;
   case SP_SHAPE_HIGH:     return 1 << SP_HIGH;
   default: return (1 << SP_OPEN) | (1 << SP_HIGH) | (1 << SP_LOW) | (1 << SP_CLOSE) |
                   (1 << SP_REAL2);
   }
}

static int spContainsCi( const char *s, const char *sub )
{
   size_t n = strlen( sub ), k;
   for( ; *s; s++ )
   {
      for( k = 0; k < n && s[k]; k++ )
         if( tolower((unsigned char)s[k]) != tolower((unsigned char)sub[k]) )
            break;
      if( k == n )
         return 1;
   }
   return 0;
}

static int spCmpDbl( const void *a, const void *b )
{
   double x = *(const double *)a, y = *(const double *)b;
   return (x > y) - (x < y);
}

static int spRowAdd( SpRows *r, const SpRow *row )
{
   if( r->nb == r->cap )
   {
      int cap = r->cap ? 2 * r->cap : 256;
      SpRow *p = (SpRow *)realloc( r->rows, sizeof(SpRow) * (size_t)cap );
      if( p == NULL )
         return 0;
      r->rows = p;
      r->cap = cap;
   }
   r->rows[r->nb++] = *row;
   return 1;
}

static int spRealSrc( const TA_InputParameterInfo *pi, int realSeen )
{
   if( realSeen == 0 ) return SP_CLOSE;
   if( spContainsCi( pi->paramName, "olume" ) ) return SP_VOLUME;
   return SP_REAL2;
}

static int spWire( const TA_FuncInfo *fi, TA_ParamHolder *ph, double (*src)[SP_N], int off,
                   int *reads )
{
   unsigned int i;
   int realSeen = 0;
   *reads = 0;
   for( i = 0; i < fi->nbInput; i++ )
   {
      const TA_InputParameterInfo *pi;
      TA_RetCode rc;
      TA_GetInputParameterInfo( fi->handle, i, &pi );
      if( pi->type == TA_Input_Price )
      {
         rc = TA_SetInputParamPricePtr( ph, i, src[SP_OPEN] + off, src[SP_HIGH] + off,
                                        src[SP_LOW] + off, src[SP_CLOSE] + off,
                                        src[SP_VOLUME] + off, src[SP_OI] + off );
         if( pi->flags & TA_IN_PRICE_OPEN )         *reads |= 1 << SP_OPEN;
         if( pi->flags & TA_IN_PRICE_HIGH )         *reads |= 1 << SP_HIGH;
         if( pi->flags & TA_IN_PRICE_LOW )          *reads |= 1 << SP_LOW;
         if( pi->flags & TA_IN_PRICE_CLOSE )        *reads |= 1 << SP_CLOSE;
         if( pi->flags & TA_IN_PRICE_VOLUME )       *reads |= 1 << SP_VOLUME;
         if( pi->flags & TA_IN_PRICE_OPENINTEREST ) *reads |= 1 << SP_OI;
      }
      else if( pi->type == TA_Input_Real )
      {
         int a = spRealSrc( pi, realSeen++ );
         *reads |= 1 << a;
         rc = TA_SetInputParamRealPtr( ph, i, src[a] + off );
      }
      else
         return 0;
      if( rc != TA_SUCCESS )
         return 0;
   }
   return 1;
}

static int spSetOpts( const TA_FuncInfo *fi, TA_ParamHolder *ph, int param )
{
   unsigned int i;
   int moved = 0;
   for( i = 0; i < fi->nbOptInput; i++ )
   {
      const TA_OptInputParameterInfo *pi;
      TA_GetOptInputParameterInfo( fi->handle, i, &pi );
      if( param == SP_PARAM_MA_SMA && pi->type == TA_OptInput_IntegerList &&
          strstr( pi->paramName, "MAType" ) )
      {
         if( ph ) TA_SetOptInputParamInteger( ph, i, 0 );
         if( (int)pi->defaultValue != 0 ) moved++;
      }
      if( spParamPeriod[param] >= 0 && pi->type == TA_OptInput_IntegerRange &&
          strstr( pi->paramName, "Period" ) )
      {
         const TA_IntegerRange *r = (const TA_IntegerRange *)pi->dataSet;
         int p = spParamPeriod[param];
         if( r && p >= r->min && p <= r->max )
         {
            if( ph ) TA_SetOptInputParamInteger( ph, i, p );
            if( (int)pi->defaultValue != p ) moved++;
         }
      }
   }
   return moved;
}

static int spWindow( int win, int lb, int begF, int nbF, int begR, int nbR,
                     long *t0, long *t1 )
{
   long firstFresh = (long)SP_K0 + begR;
   long endF, endR, T0, T1;
   if( nbR <= 0 || nbF <= 0 )
      return 0;
   T0 = (firstFresh > SP_K0 ? firstFresh : SP_K0) + 3L * (lb > 0 ? lb : 0) + 50;
   if( T0 < (long)SP_N - 1000 ) T0 = (long)SP_N - 1000;
   if( win == SP_WIN_TRANSIENT ) T0 = firstFresh;
   endF = (long)begF + nbF - 1;
   endR = (long)SP_K0 + begR + nbR - 1;
   T1 = SP_N - 1;
   if( endF < T1 ) T1 = endF;
   if( endR < T1 ) T1 = endR;
   if( win == SP_WIN_TRANSIENT )
   {
      long c = firstFresh + 33L * (lb + 1) + 10;
      if( T1 > c ) T1 = c;
   }
   if( T0 > SP_N - 1 || T0 > T1 || T0 < begF )
      return 0;
   *t0 = T0;
   *t1 = T1;
   return 1;
}

static void spMeasure( const TA_OutputParameterInfo *oi, unsigned int o, long t0, long t1,
                       int begF, int begR, double tol, SpWin *w )
{
   long t, cnt = 0;
   double maxAbs = 0.0, scale = 0.0;
   memset( w, 0, sizeof(*w) );
   if( oi->type == TA_Output_Integer )
   {
      w->counted = 1;
      for( t = t0; t <= t1; t++ )
         if( spFullInt[o][t - begF] != spFreshInt[o][t - SP_K0 - begR] )
            w->diffBars++;
      return;
   }
   for( t = t0; t <= t1; t++ )
   {
      double a = spFullReal[o][t - begF], b = spFreshReal[o][t - SP_K0 - begR];
      int fa = isfinite( a ) != 0, fb = isfinite( b ) != 0;
      int h = t >= t0 + (t1 - t0 + 1) / 2;
      if( fa != fb ) { w->nonFiniteMismatch++; continue; }
      if( !fa ) continue;
      spAbs[cnt++] = fabs( b );
      if( fabs( a - b ) > maxAbs ) maxAbs = fabs( a - b );
      if( fabs( a - b ) > w->half[h] ) w->half[h] = fabs( a - b );
   }
   if( cnt > 0 )
   {
      qsort( spAbs, (size_t)cnt, sizeof(double), spCmpDbl );
      scale = (cnt % 2) ? spAbs[cnt / 2] : 0.5 * (spAbs[cnt / 2 - 1] + spAbs[cnt / 2]);
   }
   w->scale = scale;
   if( scale > 0.0 )
   {
      w->err = maxAbs / scale;
      return;
   }
   w->counted = 1;
   for( t = t0; t <= t1; t++ )
   {
      double a = spFullReal[o][t - begF], b = spFreshReal[o][t - SP_K0 - begR];
      double m = fabs( a ) > fabs( b ) ? fabs( a ) : fabs( b );
      if( isfinite( a ) && isfinite( b ) && fabs( a - b ) > tol * m )
         w->diffBars++;
   }
}

static void spFail( SpCtx *ctx, const char *func, const char *out, int shape, int param,
                    int win, const char *what )
{
   ctx->failures++;
   printf( "%sSPIKE FAIL: %s %s, spike %s, %s, %s window: %s",
           ctx->failures == 1 ? "\n" : "", func, out,
           shape >= 0 ? spShapeName[shape] : "none", spParamName[param], spWinName[win], what );
}

static const char *const spFixHint =
   "Fix the function; if the error is legitimate, spec rule rW8 must change.";

static TA_RetCode spCallFull( TA_ParamHolder *pf, int *beg, int *nb )
{
   return TA_CallFunc( pf, 0, SP_N - 1, beg, nb );
}

static void spRowInit( SpRow *row, const TA_FuncInfo *fi, const TA_OutputParameterInfo *oi,
                       int shape, int param, int win )
{
   memset( row, 0, sizeof(*row) );
   strncpy( row->func, fi->name, sizeof(row->func) - 1 );
   strncpy( row->out, oi->paramName, sizeof(row->out) - 1 );
   row->shape = shape;
   row->param = param;
   row->win = win;
}

static void spRunParam( SpCtx *ctx, const TA_FuncInfo *fi, int param,
                        int *measTail, int *measTransient )
{
   TA_ParamHolder *pf = NULL, *pr = NULL;
   const TA_OutputParameterInfo *oinfo[SP_MAX_OUT];
   int clean[SP_MAX_OUT][SP_NB_WIN];
   int lb = -1, begF = 0, nbF = 0, begR = 0, nbR = 0;
   int dirtyRecorded = 0, reads = 0;
   unsigned int o;
   int w, shape;
   char what[256];
   SpRow row;

   if( TA_ParamHolderAlloc( fi->handle, &pf ) != TA_SUCCESS ||
       TA_ParamHolderAlloc( fi->handle, &pr ) != TA_SUCCESS )
   {
      printf( "\nSPIKE: TA_ParamHolderAlloc failed for %s\n", fi->name );
      ctx->setupError = 1;
      goto done;
   }
   if( !spWire( fi, pf, spWork, 0, &reads ) || !spWire( fi, pr, spBase, SP_K0, &reads ) )
   {
      if( param == SP_PARAM_DEFAULT )
         spFail( ctx, fi->name, "(inputs)", -1, param, SP_WIN_TAIL,
                 "cannot be measured: an input this gate cannot wire. Teach the gate "
                 "the input.\n" );
      goto done;
   }
   spSetOpts( fi, pf, param );
   spSetOpts( fi, pr, param );
   for( o = 0; o < fi->nbOutput; o++ )
   {
      TA_GetOutputParameterInfo( fi->handle, o, &oinfo[o] );
      if( oinfo[o]->type == TA_Output_Real )
      {
         TA_SetOutputParamRealPtr( pf, o, spFullReal[o] );
         TA_SetOutputParamRealPtr( pr, o, spFreshReal[o] );
      }
      else
      {
         TA_SetOutputParamIntegerPtr( pf, o, spFullInt[o] );
         TA_SetOutputParamIntegerPtr( pr, o, spFreshInt[o] );
      }
   }
   TA_GetLookback( pf, &lb );

   spClearShape();
   if( TA_CallFunc( pr, 0, SP_N - SP_K0 - 1, &begR, &nbR ) != TA_SUCCESS ||
       spCallFull( pf, &begF, &nbF ) != TA_SUCCESS )
   {
      if( param == SP_PARAM_DEFAULT )
         spFail( ctx, fi->name, "(call)", -1, param, SP_WIN_TAIL,
                 "cannot be measured: the call failed on the no-spike series.\n" );
      goto done;
   }

   for( o = 0; o < fi->nbOutput; o++ )
   {
      for( w = 0; w < SP_NB_WIN; w++ )
      {
         SpWin r;
         long t0, t1;
         clean[o][w] = 0;
         if( oinfo[o]->flags & TA_OUT_BAR_INDEX )
            continue;
         if( !spWindow( w, lb, begF, nbF, begR, nbR, &t0, &t1 ) )
         {
            if( param == SP_PARAM_DEFAULT && w == SP_WIN_TAIL )
               spFail( ctx, fi->name, oinfo[o]->paramName, -1, param, w,
                       "cannot be measured: no tail window on the no-spike series. "
                       "The gate needs a look.\n" );
            continue;
         }
         spMeasure( oinfo[o], o, t0, t1, begF, begR, SP_CLEAN, &r );
         if( r.nonFiniteMismatch == 0 &&
             (r.counted ? r.diffBars == 0 : r.err <= SP_CLEAN) )
         {
            clean[o][w] = 1;
            continue;
         }
         if( param == SP_PARAM_DEFAULT && w == SP_WIN_TAIL )
         {
            if( r.counted )
               sprintf( what, "cannot be measured: with no spike, %ld bar(s) differ. ",
                        r.diffBars + r.nonFiniteMismatch );
            else
               sprintf( what, "cannot be measured: with no spike, error %.3g > %.0e%s. ",
                        r.err, SP_CLEAN, r.nonFiniteMismatch ? " or non-finite on one side" : "" );
            strcat( what, "If the function is path dependent its flags must carry "
                          "TA_FUNC_FLG_PATH_DEP; otherwise it needs a look.\n" );
            spFail( ctx, fi->name, oinfo[o]->paramName, -1, param, w, what );
         }
         else if( !dirtyRecorded )
         {
            spRowInit( &row, fi, oinfo[o], 0, param, w );
            row.err = r.counted ? (double)r.diffBars : r.err;
            row.bars = r.counted;
            if( !spRowAdd( &ctx->dirty, &row ) ) ctx->setupError = 1;
            dirtyRecorded = 1;
         }
      }
   }

   for( shape = 0; shape < SP_NB_SHAPE; shape++ )
   {
      if( shape == SP_SHAPE_CONTROL && param != SP_PARAM_DEFAULT )
         continue;
      if( !(spShapeReads( shape ) & reads) )
         continue;
      spApplyShape( shape );
      if( spCallFull( pf, &begF, &nbF ) != TA_SUCCESS )
      {
         spFail( ctx, fi->name, "(call)", shape, param, SP_WIN_TAIL,
                 "the call failed on the spiked series.\n" );
         continue;
      }
      for( o = 0; o < fi->nbOutput; o++ )
      {
         if( oinfo[o]->flags & TA_OUT_BAR_INDEX )
            continue;
         for( w = 0; w < SP_NB_WIN; w++ )
         {
            SpWin r;
            long t0, t1;
            int memory;
            if( !spWindow( w, lb, begF, nbF, begR, nbR, &t0, &t1 ) )
               continue;
            spMeasure( oinfo[o], o, t0, t1, begF, begR, SP_BOUND, &r );
            /* A rounding residue left in a running sum does not shrink with
             * distance from the spike; a recursive filter's memory of it does.
             * Keep the flag test: an unflagged residue can also fall to a
             * quarter across a window by chance, as ER's does in the transient. */
            memory = (fi->flags & TA_FUNC_FLG_UNST_PER) && oinfo[o]->type == TA_Output_Real &&
                     r.half[0] > 0.0 && r.half[1] < 0.25 * r.half[0];
            if( shape == SP_SHAPE_CONTROL )
            {
               if( !clean[o][w] || memory )
                  continue;
               if( r.counted )
                  ctx->controlFlips += r.diffBars;
               else if( r.err > SP_BOUND )
                  ctx->controlOver = 1;
               continue;
            }
            if( r.nonFiniteMismatch > 0 )
            {
               sprintf( what, "%ld bar(s) non-finite on one side only. %s\n",
                        r.nonFiniteMismatch, spFixHint );
               spFail( ctx, fi->name, oinfo[o]->paramName, shape, param, w, what );
               continue;
            }
            if( !clean[o][w] )
               continue;
            spRowInit( &row, fi, oinfo[o], shape, param, w );
            if( memory )
            {
               double s = r.scale > 0.0 ? r.scale : 1.0;
               row.half[0] = r.half[0] / s;
               row.half[1] = r.half[1] / s;
               row.absolute = r.scale <= 0.0;
               if( !spRowAdd( &ctx->memory, &row ) ) ctx->setupError = 1;
               continue;
            }
            if( w == SP_WIN_TAIL ) *measTail = 1; else *measTransient = 1;
            if( r.counted )
            {
               row.bars = r.diffBars;
               if( r.diffBars > 0 && !spRowAdd( &ctx->flips, &row ) )
                  ctx->setupError = 1;
               if( r.diffBars > SP_MAX_FLIPS )
               {
                  sprintf( what, "%ld bars differ > bound %d. %s\n",
                           r.diffBars, SP_MAX_FLIPS, spFixHint );
                  spFail( ctx, fi->name, oinfo[o]->paramName, shape, param, w, what );
               }
               continue;
            }
            row.err = r.err;
            if( ctx->worst.nb == 0 || strcmp( ctx->worst.rows[ctx->worst.nb - 1].func,
                                              fi->name ) != 0 )
            {
               if( !spRowAdd( &ctx->worst, &row ) ) ctx->setupError = 1;
            }
            else if( r.err > ctx->worst.rows[ctx->worst.nb - 1].err )
               ctx->worst.rows[ctx->worst.nb - 1] = row;
            if( r.err > SP_BOUND )
            {
               sprintf( what, "error %.3g of the median > bound %.0e. %s\n",
                        r.err, SP_BOUND, spFixHint );
               spFail( ctx, fi->name, oinfo[o]->paramName, shape, param, w, what );
            }
         }
      }
   }
   spClearShape();

done:
   if( pf ) TA_ParamHolderFree( pf );
   if( pr ) TA_ParamHolderFree( pr );
}

static void spOneFunc( const TA_FuncInfo *fi, void *opaque )
{
   SpCtx *ctx = (SpCtx *)opaque;
   int param;

   if( ctx->report && !filterMatchesName( ctx->filter, fi->name ) )
      return;
   if( fi->flags & TA_FUNC_FLG_PATH_DEP )
      return;
   if( fi->nbOutput > SP_MAX_OUT )
   {
      printf( "\nSPIKE: %s has %u outputs, more than the gate's %d\n",
              fi->name, fi->nbOutput, SP_MAX_OUT );
      ctx->setupError = 1;
      return;
   }
   for( param = 0; param < SP_NB_PARAM; param++ )
   {
      int t = 0, tr = 0;
      if( param != SP_PARAM_DEFAULT && spSetOpts( fi, NULL, param ) == 0 )
         continue;
      spRunParam( ctx, fi, param, &t, &tr );
      ctx->funcsTail[param] += t;
      if( param == SP_PARAM_DEFAULT )
         ctx->funcsTransient += tr;
   }
}

static int spCmpRowErr( const void *a, const void *b )
{
   double x = ((const SpRow *)a)->err, y = ((const SpRow *)b)->err;
   return (x < y) - (x > y);
}

static void spFreeCtx( SpCtx *ctx )
{
   free( ctx->worst.rows );
   free( ctx->flips.rows );
   free( ctx->dirty.rows );
   free( ctx->memory.rows );
}

static int spRun( SpCtx *ctx )
{
   unsigned int o;
   int ok = 1;

   /* An earlier group may have left any of these set. */
   TA_SetUnstablePeriod( TA_FUNC_UNST_ALL, 0 );
   TA_RestoreCandleDefaultSettings( TA_AllCandleSettings );
   TA_SetEMAVariation( TA_EMAVariation_SMA_SEED );
   spAbs = (double *)malloc( sizeof(double) * SP_N );
   for( o = 0; o < SP_MAX_OUT; o++ )
   {
      spFullReal[o]  = (double *)malloc( sizeof(double) * SP_N );
      spFreshReal[o] = (double *)malloc( sizeof(double) * SP_N );
      spFullInt[o]   = (int *)malloc( sizeof(int) * SP_N );
      spFreshInt[o]  = (int *)malloc( sizeof(int) * SP_N );
      if( !spFullReal[o] || !spFreshReal[o] || !spFullInt[o] || !spFreshInt[o] )
         ok = 0;
   }
   if( ok && spAbs )
   {
      spMakeSeries();
      TA_ForEachFunc( spOneFunc, ctx );
   }
   else
   {
      printf( "\nSPIKE: out of memory\n" );
      ctx->setupError = 1;
   }
   for( o = 0; o < SP_MAX_OUT; o++ )
   {
      free( spFullReal[o] );  free( spFreshReal[o] );
      free( spFullInt[o] );   free( spFreshInt[o] );
      spFullReal[o] = spFreshReal[o] = NULL;
      spFullInt[o] = spFreshInt[o] = NULL;
   }
   free( spAbs );
   spAbs = NULL;
   return !ctx->setupError;
}

static void spVacuous( ErrorNumber *ret, const char *fmt, ... )
{
   va_list ap;
   printf( "%sSPIKE VACUOUS: ", *ret == TA_TEST_PASS ? "\n" : "" );
   va_start( ap, fmt );
   vprintf( fmt, ap );
   va_end( ap );
   *ret = TA_SPIKE_VACUOUS;
}

ErrorNumber test_spike( TA_History *history )
{
   SpCtx ctx;
   ErrorNumber ret = TA_TEST_PASS;
   int param;
   (void)history;

   memset( &ctx, 0, sizeof(ctx) );
   if( !spRun( &ctx ) )
      ret = TA_SPIKE_SETUP;
   else if( ctx.failures > 0 )
   {
      printf( "SPIKE: %ld failure(s) above.\n", ctx.failures );
      ret = TA_SPIKE_BOUND;
   }
   else
   {
      if( !ctx.controlOver )
         spVacuous( &ret, "a %g whole-bar spike pushed no measured output over %g\n",
                    spPow10( SP_CONTROL_EXP ), SP_BOUND );
      if( ctx.controlFlips == 0 )
         spVacuous( &ret, "a %g whole-bar spike changed no bar of an output judged by"
                    " differing bars\n", spPow10( SP_CONTROL_EXP ) );
      if( ctx.memory.nb < SP_MEMORY_FLOOR )
         spVacuous( &ret, "%d row(s) classed as a filter's memory of the spike (floor %d)\n",
                    ctx.memory.nb, SP_MEMORY_FLOOR );
      if( ctx.funcsTransient < SP_TRANSIENT_FLOOR )
         spVacuous( &ret, "%d function(s) measured at defaults in the transient window"
                    " (floor %d)\n", ctx.funcsTransient, SP_TRANSIENT_FLOOR );
      for( param = 0; param < SP_NB_PARAM; param++ )
         if( ctx.funcsTail[param] < spTailFloor[param] )
            spVacuous( &ret, "%d function(s) measured in the tail at %s (floor %d)\n",
                       ctx.funcsTail[param], spParamName[param], spTailFloor[param] );
   }
   spFreeCtx( &ctx );
   return ret;
}

static void spPrintRowHead( const char *last )
{
   printf( "%-22s %-20s %-12s %-12s %-10s %s\n",
           "function", "output", "spike", "parameters", "window", last );
}

ErrorNumber test_spike_report( const char *functionFilter )
{
   SpCtx ctx;
   int i;

   memset( &ctx, 0, sizeof(ctx) );
   ctx.report = 1;
   ctx.filter = functionFilter;
   if( !spRun( &ctx ) )
   {
      spFreeCtx( &ctx );
      return TA_SPIKE_SETUP;
   }
   qsort( ctx.worst.rows, (size_t)ctx.worst.nb, sizeof(SpRow), spCmpRowErr );
   printf( "Worst error after a 1e%d spike, as a fraction of the median |output|"
           " (bound %.0e):\n", SP_EXP, SP_BOUND );
   spPrintRowHead( "error" );
   for( i = 0; i < ctx.worst.nb; i++ )
   {
      const SpRow *r = &ctx.worst.rows[i];
      printf( "%-22s %-20s %-12s %-12s %-10s %.3e\n", r->func, r->out,
              spShapeName[r->shape], spParamName[r->param], spWinName[r->win], r->err );
   }
   printf( "\nOutputs judged by differing bars (bound %d per window):\n", SP_MAX_FLIPS );
   spPrintRowHead( "bars" );
   for( i = 0; i < ctx.flips.nb; i++ )
   {
      const SpRow *r = &ctx.flips.rows[i];
      printf( "%-22s %-20s %-12s %-12s %-10s %ld\n", r->func, r->out,
              spShapeName[r->shape], spParamName[r->param], spWinName[r->win], r->bars );
   }
   printf( "\nNot judged: the difference shrinks across the window, the filter's memory of"
           " the spike\n(largest difference in each half, as a fraction of the median"
           " |output|, absolute when the median is 0):\n" );
   spPrintRowHead( "first half  second half" );
   for( i = 0; i < ctx.memory.nb; i++ )
   {
      const SpRow *r = &ctx.memory.rows[i];
      printf( "%-22s %-20s %-12s %-12s %-10s %.3e   %.3e%s\n", r->func, r->out,
              spShapeName[r->shape], spParamName[r->param], spWinName[r->win],
              r->half[0], r->half[1], r->absolute ? " absolute" : "" );
   }
   printf( "\nNot measured: no-spike error over %.0e (first output per function and"
           " parameter set):\n", SP_CLEAN );
   printf( "%-22s %-20s %-12s %-10s %s\n",
           "function", "output", "parameters", "window", "no-spike error or bars" );
   for( i = 0; i < ctx.dirty.nb; i++ )
   {
      const SpRow *r = &ctx.dirty.rows[i];
      printf( r->bars ? "%-22s %-20s %-12s %-10s %.0f bars\n" : "%-22s %-20s %-12s %-10s %.3e\n",
              r->func, r->out, spParamName[r->param], spWinName[r->win], r->err );
   }
   printf( "\nFunctions measured in the tail:" );
   for( i = 0; i < SP_NB_PARAM; i++ )
      printf( "%s %d at %s", i ? "," : "", ctx.funcsTail[i], spParamName[i] );
   printf( ".\nFunctions measured at defaults in the transient window: %d.\n",
           ctx.funcsTransient );
   if( ctx.failures > 0 )
   {
      printf( "SPIKE: %ld failure(s) above.\n", ctx.failures );
      spFreeCtx( &ctx );
      return TA_SPIKE_BOUND;
   }
   spFreeCtx( &ctx );
   return TA_TEST_PASS;
}
