/* TA-LIB Copyright (c) 1999-2027, Mario Fortier
 * SPDX-License-Identifier: BSD-3-Clause
 */

#include <stdio.h>
#include <string.h>
#include <float.h>
#include <math.h>

#include "ta_libc.h"
#include "ta_frame_priv.h"
#include "meta_ride.h"

#define TA_META_FRAME_IMPL
#include "ta_meta_frame.h"

#define MAX_OUT 10
#define MAX_IN  12
#define MAX_PRINTED 20

/* Value classes of one output: a sign or non-finite for a real or a plain
 * integer output, 0 or a level or C_OTHER for a pattern output. */
#define C_ZERO      0x001u
#define C_POS       0x002u
#define C_NEG       0x004u
#define C_NONFINITE 0x008u
#define C_P100      0x010u
#define C_N100      0x020u
#define C_P80       0x040u
#define C_N80       0x080u
#define C_P200      0x100u
#define C_N200      0x200u
#define C_OTHER     0x400u
#define C_NONE      0x800u /* declared by a pattern output with no value flag */
/* What a flag permits and a call did: TA_OUT_DISPLAY_SHIFT. */
#define C_SHIFTED   0x1000u

#define PATTERN_FLAGS (TA_OUT_PATTERN_BOOL | TA_OUT_PATTERN_BULL_BEAR | TA_OUT_PATTERN_COLOR)

/* A product of four inputs this large is still finite. Past it a non-finite
 * output is overflow, which TA_FUNC_FLG_NAN_INF_OUT does not describe. */
#define ORDINARY_MAX 1e75

/* A nonzero real value of an undeclared sign within this many units in the last
 * place of its output's largest magnitude in the call is running-sum drift, which
 * the sign flags do not count. An exact 0 is never excused. */
#define SIGN_SLACK (64.0 * DBL_EPSILON)

/* What each in[] slot of a call holds, in the order the call passes them. */
#define IN_OPEN   0
#define IN_HIGH   1
#define IN_LOW    2
#define IN_CLOSE  3
#define IN_VOLUME 4
#define IN_OTHER  5

typedef struct
{
   const TA_FuncInfo *info;
   const TA_OutputParameterInfo *out[MAX_OUT];
   int pattern[MAX_OUT];           /* a pattern output of rule rW7 */
   unsigned int declared[MAX_OUT]; /* 0: the output declares no value or sign */
   unsigned int required[MAX_OUT]; /* what some call of the run must show */
   unsigned int seen[MAX_OUT];     /* real outputs: inside the flags' domain only */
   unsigned int sweepSeen[MAX_OUT];
   unsigned long long calls, sweepCalls, sweepOutside;
   int nbIn;
   int inKind[MAX_IN];
   int inSigns[MAX_IN];            /* TA_IN_POSITIVE | TA_IN_NEGATIVE | TA_IN_ZERO */
   const char *inName[MAX_IN];
   unsigned int sweepIn[MAX_IN];
} Site;

/* What one input array of a call held over the bars it could read. */
#define I_ALLPOS  0x01u
#define I_ALLNEG  0x02u
#define I_ALLZERO 0x04u
#define I_CROSS   0x08u /* both signs */
#define I_VOLUME  0x10u /* a volume array with a positive bar */
#define I_POSZERO 0x20u /* positive and zero bars, no negative */

static Site sites[TA_META_FRAME_SIZE];
static int  resolved;
static long mismatches;
static int  sweeping;
static int  probing, lastDomain;

static unsigned long long finiteJudged, nonFiniteExcused;
static unsigned long long shiftJudged, patternJudged, pointerJudged;
static unsigned long long rangeJudged, rangeEmpty;
static unsigned long long signJudged, signOutOfDomain, signRounding;

static int report( const Site *s )
{
   if( mismatches++ >= MAX_PRINTED )
      return 0;
   printf( "\nMETA RIDE [TA_%s]: ", s->info->name );
   return 1;
}

static int is_pattern( const TA_OutputParameterInfo *o )
{
   return o->type == TA_Output_Integer && (o->flags & PATTERN_FLAGS);
}

static unsigned int declared_classes( const TA_OutputParameterInfo *o, int pattern )
{
   unsigned int c = 0;
   int f = o->flags;

   if( f & TA_OUT_ZERO )
      c |= C_ZERO;
   if( pattern )
   {
      if( f & TA_OUT_POSITIVE )
         c |= C_P100 | ((f & TA_OUT_PATTERN_WEAK) ? C_P80 : 0)
                     | ((f & TA_OUT_PATTERN_CONFIRM) ? C_P200 : 0);
      if( f & TA_OUT_NEGATIVE )
         c |= C_N100 | ((f & TA_OUT_PATTERN_WEAK) ? C_N80 : 0)
                     | ((f & TA_OUT_PATTERN_CONFIRM) ? C_N200 : 0);
      return c ? c : C_NONE;
   }
   if( f & TA_OUT_POSITIVE ) c |= C_POS;
   if( f & TA_OUT_NEGATIVE ) c |= C_NEG;
   return c;
}

static void resolve( void )
{
   int i;
   unsigned int o;

   for( i = 0; i < TA_META_FRAME_SIZE; i++ )
   {
      const TA_FuncHandle *handle;
      Site *s = &sites[i];

      if( TA_GetFuncHandle( TA_MetaFrameName[i], &handle ) != TA_SUCCESS ||
          TA_GetFuncInfo( handle, &s->info ) != TA_SUCCESS ||
          s->info->nbOutput > MAX_OUT )
      {
         printf( "\nMETA RIDE: no usable metadata for TA_%s\n", TA_MetaFrameName[i] );
         s->info = NULL;
         mismatches++;
         continue;
      }
      s->nbIn = 0;
      for( o = 0; o < s->info->nbInput; o++ )
      {
         const TA_InputParameterInfo *in;
         static const int priceBit[] = { TA_IN_PRICE_OPEN, TA_IN_PRICE_HIGH, TA_IN_PRICE_LOW,
                                         TA_IN_PRICE_CLOSE, TA_IN_PRICE_VOLUME,
                                         TA_IN_PRICE_OPENINTEREST };
         static const char *const priceName[] = { "open", "high", "low", "close", "volume",
                                                  "open interest" };
         unsigned int k;

         TA_GetInputParameterInfo( handle, o, &in );
         if( in->type == TA_Input_Price )
         {
            for( k = 0; k < sizeof(priceBit) / sizeof(priceBit[0]); k++ )
               if( (in->flags & priceBit[k]) && s->nbIn < MAX_IN )
               {
                  s->inKind[s->nbIn] = k < IN_OTHER ? (int)k : IN_OTHER;
                  s->inName[s->nbIn] = priceName[k];
                  s->inSigns[s->nbIn++] = in->flags & (TA_IN_POSITIVE | TA_IN_NEGATIVE | TA_IN_ZERO);
               }
         }
         else if( in->type == TA_Input_Real && s->nbIn < MAX_IN )
         {
            s->inKind[s->nbIn] = IN_OTHER;
            s->inName[s->nbIn] = in->paramName;
            s->inSigns[s->nbIn++] = in->flags & (TA_IN_POSITIVE | TA_IN_NEGATIVE | TA_IN_ZERO);
         }
      }
      for( o = 0; o < s->info->nbOutput; o++ )
      {
         TA_GetOutputParameterInfo( handle, o, &s->out[o] );
         s->pattern[o] = is_pattern( s->out[o] );
         s->declared[o] = declared_classes( s->out[o], s->pattern[o] );
         s->required[o] = s->declared[o] & (C_OTHER - 1);
         if( s->out[o]->flags & TA_OUT_DISPLAY_SHIFT ) s->required[o] |= C_SHIFTED;
      }
   }
   resolved = 1;
}

static unsigned int real_classes( const double *v, int nb )
{
   unsigned int c = 0;
   int i;

   for( i = 0; i < nb; i++ )
   {
      double x = v[i];
      if( x > 0.0 )       c |= C_POS;
      else if( x < 0.0 )  c |= C_NEG;
      else if( x == 0.0 ) c |= C_ZERO;
      if( x - x != 0.0 )  c |= C_NONFINITE;
   }
   return c;
}

/* The exponent field is all ones exactly when adding one to it carries into
 * the sign bit, so the loop is three integer operations and vectorizes. */
static int any_non_finite( const double *v, int nb )
{
   unsigned long long acc = 0, bits;
   int i;

   for( i = 0; i < nb; i++ )
   {
      memcpy( &bits, &v[i], sizeof(bits) );
      acc |= (bits & 0x7FF0000000000000ULL) + 0x0010000000000000ULL;
   }
   return (int)(acc >> 63);
}

static unsigned int int_class( int x, int pattern )
{
   if( x == 0 )
      return C_ZERO;
   if( pattern )
      switch( x )
      {
      case  100: return C_P100;
      case -100: return C_N100;
      case   80: return C_P80;
      case  -80: return C_N80;
      case  200: return C_P200;
      case -200: return C_N200;
      default:   return C_OTHER;
      }
   return x > 0 ? C_POS : C_NEG;
}

/* 1 when every input bar the call could read is finite and of ordinary size. */
static int inputs_ordinary( int single, const void *const in[], int nbIn,
                            int first, int last )
{
   int k, i;

   for( k = 0; k < nbIn; k++ )
   {
      if( !in[k] )
         continue;
      for( i = first; i <= last; i++ )
      {
         double x = single ? (double)((const float *)in[k])[i]
                           : ((const double *)in[k])[i];
         if( !(fabs( x ) <= ORDINARY_MAX) )
            return 0;
      }
   }
   return 1;
}

static int sign_of( double x )
{
   return x > 0.0 ? TA_IN_POSITIVE : x < 0.0 ? TA_IN_NEGATIVE : x == 0.0 ? TA_IN_ZERO : 0;
}

/* 1 when every bar the call could read is one the sign flags of a real output
 * speak for: well-formed bars, each in a sign its input admits. A NaN is in none. */
static int inputs_in_sign_domain( const Site *s, int single, const void *const in[], int nbIn,
                                  int first, int last )
{
   int k, i;

   for( i = first; i <= last; i++ )
   {
      double bar[IN_OTHER] = { 0 };
      int has[IN_OTHER] = { 0 };

      for( k = 0; k < nbIn; k++ )
      {
         double x;
         if( !in[k] )
            continue;
         x = single ? (double)((const float *)in[k])[i] : ((const double *)in[k])[i];
         if( s->inKind[k] != IN_VOLUME && !(sign_of( x ) & s->inSigns[k]) )
            return 0;
         if( s->inKind[k] < IN_OTHER )
         {
            bar[s->inKind[k]] = x;
            has[s->inKind[k]] = 1;
         }
      }
      if( has[IN_VOLUME] && !(bar[IN_VOLUME] >= 0.0) )
         return 0;
      if( has[IN_HIGH] && has[IN_LOW] && !(bar[IN_LOW] <= bar[IN_HIGH]) )
         return 0;
      for( k = 0; k < 2; k++ )
      {
         int c = k ? IN_CLOSE : IN_OPEN;
         if( has[c] && ((has[IN_LOW] && bar[c] < bar[IN_LOW]) ||
                        (has[IN_HIGH] && bar[c] > bar[IN_HIGH])) )
            return 0;
      }
   }
   return 1;
}

static unsigned int input_class( const Site *s, int k, int single, const void *in,
                                 int first, int last )
{
   int seen = 0, i;

   for( i = first; i <= last; i++ )
      seen |= sign_of( single ? (double)((const float *)in)[i] : ((const double *)in)[i] );
   if( s->inKind[k] == IN_VOLUME )
      return (seen & TA_IN_POSITIVE) ? I_VOLUME : 0;
   switch( seen )
   {
   case TA_IN_POSITIVE:                return I_ALLPOS;
   case TA_IN_NEGATIVE:                return I_ALLNEG;
   case TA_IN_ZERO:                    return I_ALLZERO;
   case TA_IN_POSITIVE | TA_IN_ZERO:   return I_POSZERO;
   default: return (seen & TA_IN_POSITIVE) && (seen & TA_IN_NEGATIVE) ? I_CROSS : 0;
   }
}

/* The kinds of array the sign sweep must feed an input inside its signs. */
static unsigned int input_kinds_wanted( const Site *s, int k )
{
   int f = s->inSigns[k];
   unsigned int want = 0;

   if( s->inKind[k] == IN_VOLUME )
      return I_VOLUME;
   if( f & TA_IN_POSITIVE ) want |= I_ALLPOS;
   if( f & TA_IN_NEGATIVE ) want |= I_ALLNEG;
   if( f & TA_IN_ZERO )     want |= I_ALLZERO;
   if( (f & TA_IN_POSITIVE) && (f & TA_IN_ZERO) )     want |= I_POSZERO;
   if( (f & TA_IN_POSITIVE) && (f & TA_IN_NEGATIVE) ) want |= I_CROSS;
   return want;
}

/* The first finite value of an undeclared sign past the drift slack, or -1. */
static int first_undeclared_real( const double *v, int nb, unsigned int declared )
{
   double slack = 0.0;
   int i, drift = 0;

   for( i = 0; i < nb; i++ )
      if( v[i] - v[i] == 0.0 && fabs( v[i] ) > slack )
         slack = fabs( v[i] );
   slack *= SIGN_SLACK;
   for( i = 0; i < nb; i++ )
   {
      unsigned int c = real_classes( &v[i], 1 ) & ~C_NONFINITE;
      if( !c || (c & declared) )
         continue;
      if( v[i] == 0.0 || fabs( v[i] ) > slack )
         return i;
      drift = 1;
   }
   signRounding += drift;
   return -1;
}

void meta_ride_check( int site, int single, int startIdx, int endIdx,
                      const void *const in[], int nbIn,
                      int outBegIdx, int outNBElement, int lookback,
                      const int shift[], const void *const out[] )
{
   Site *s = &sites[site];
   int first = startIdx > lookback ? startIdx : lookback;
   int nb = outNBElement;
   int from = outBegIdx - lookback > 0 ? outBegIdx - lookback : 0;
   int inDomain = -1, inPlace = 0, k;
   unsigned int o;
   int i;

   if( !resolved )
      resolve();
   if( !s->info )
      return;
   s->calls++;
   /* Computed in place, the inputs are gone: nothing that reads them is judged. */
   for( k = 0; k < nbIn; k++ )
      for( o = 0; o < s->info->nbOutput; o++ )
         inPlace |= in[k] && in[k] == out[o];
   if( inPlace )
      inDomain = 0;
   if( sweeping && !inPlace && nbIn == s->nbIn )
   {
      inDomain = inputs_in_sign_domain( s, single, in, nbIn, from, endIdx );
      s->sweepCalls++;
      if( !inDomain )
         s->sweepOutside++;
      else
         for( k = 0; k < nbIn; k++ )
            if( in[k] )
               s->sweepIn[k] |= input_class( s, k, single, in[k], from, endIdx );
   }

   if( probing )
      lastDomain = inPlace || nbIn != s->nbIn ? -1
                 : inputs_in_sign_domain( s, single, in, nbIn, from, endIdx );

   rangeJudged++;
   if( first > endIdx )
   {
      rangeEmpty++;
      if( (nb != 0 || outBegIdx != 0) && report( s ) )
         printf( "range (%d, %d) with lookback %d answered outBegIdx %d, "
                 "outNBElement %d; nothing fits\n",
                 startIdx, endIdx, lookback, outBegIdx, nb );
   }
   else if( outBegIdx != first || nb != endIdx - first + 1 )
   {
      if( report( s ) )
         printf( "range (%d, %d) with lookback %d answered outBegIdx %d, "
                 "outNBElement %d; expected %d, %d\n",
                 startIdx, endIdx, lookback, outBegIdx, nb, first, endIdx - first + 1 );
      return;
   }

   for( o = 0; o < s->info->nbOutput; o++ )
   {
      const TA_OutputParameterInfo *info = s->out[o];
      int isInt = info->type == TA_Output_Integer;
      int pattern = s->pattern[o];
      unsigned int declared = s->declared[o];
      unsigned int c = 0, bad;
      int realSigns = !isInt && declared;

      shiftJudged++;
      if( shift[o] != 0 )
      {
         if( info->flags & TA_OUT_DISPLAY_SHIFT )
            s->seen[o] |= C_SHIFTED;
         else if( report( s ) )
            printf( "%s has display shift %d without TA_OUT_DISPLAY_SHIFT\n",
                    info->paramName, shift[o] );
      }

      pointerJudged++;
      if( !out[o] )
      {
         if( report( s ) )
            printf( "%s was NULL in a successful call\n", info->paramName );
         continue;
      }
      if( nb <= 0 || (isInt && !declared) )
         continue;

      if( isInt )
         for( i = 0; i < nb; i++ )
            c |= int_class( ((const int *)out[o])[i], pattern );
      else if( declared )
         c = real_classes( (const double *)out[o], nb );
      else if( any_non_finite( (const double *)out[o], nb ) )
         c = C_NONFINITE;
      if( realSigns && inDomain < 0 )
      {
         if( nbIn != s->nbIn )
         {
            inDomain = 0;
            if( report( s ) )
               printf( "a call passed %d input arrays, its metadata names %d\n", nbIn, s->nbIn );
         }
         else
            inDomain = inputs_in_sign_domain( s, single, in, nbIn, from, endIdx );
      }
      if( realSigns && !inDomain )
         signOutOfDomain++;
      if( isInt || inDomain > 0 )
      {
         s->seen[o] |= c & ~C_NONFINITE;
         if( sweeping )
            s->sweepSeen[o] |= c & ~C_NONFINITE;
      }

      if( !isInt )
      {
         int flagged = (s->info->flags & TA_FUNC_FLG_NAN_INF_OUT) != 0;

         if( !flagged )
            finiteJudged += nb;
         if( c & C_NONFINITE )
         {
            if( inPlace ||
                !inputs_ordinary( single, in, nbIn, from, endIdx ) )
               nonFiniteExcused++;
            else if( flagged )
               s->seen[o] |= C_NONFINITE;
            else if( report( s ) )
            {
               const double *v = (const double *)out[o];
               for( i = 0; v[i] - v[i] == 0.0; i++ ) {}
               printf( "%s[%d] is %g, from ordinary inputs, without "
                       "TA_FUNC_FLG_NAN_INF_OUT (range %d, %d)\n",
                       info->paramName, i, v[i], startIdx, endIdx );
            }
         }
      }

      if( !declared )
         continue;
      if( pattern )
         patternJudged += nb;
      if( realSigns )
      {
         if( !inDomain )
            continue;
         signJudged += nb;
         i = first_undeclared_real( (const double *)out[o], nb, declared );
         if( i >= 0 && report( s ) )
            printf( "%s[%d] is %g, which its flags 0x%x do not declare (range %d, %d)\n",
                    info->paramName, i, ((const double *)out[o])[i],
                    (unsigned int)info->flags, startIdx, endIdx );
         continue;
      }

      bad = c & ~declared & ~C_NONFINITE;
      if( !bad )
         continue;
      for( i = 0; i < nb; i++ )
      {
         unsigned int ci = isInt ? int_class( ((const int *)out[o])[i], pattern )
                                 : real_classes( &((const double *)out[o])[i], 1 );
         if( ci & bad )
            break;
      }
      if( i < nb && report( s ) )
      {
         if( isInt )
            printf( "%s[%d] is %d, ", info->paramName, i, ((const int *)out[o])[i] );
         else
            printf( "%s[%d] is %g, ", info->paramName, i, ((const double *)out[o])[i] );
         printf( "which its flags 0x%x do not declare (range %d, %d)\n",
                 (unsigned int)info->flags, startIdx, endIdx );
      }
   }
}

void meta_ride_call( const TA_ParamHolder *params, int startIdx, int endIdx,
                     int outBegIdx, int outNBElement )
{
   static int last;
   const TA_ParamHolderPriv *priv = (const TA_ParamHolderPriv *)params->hiddenData;
   const TA_FuncInfo *info = priv->funcInfo;
   const void *in[MAX_IN];
   const void *out[MAX_OUT];
   int shift[MAX_OUT];
   TA_Integer lookback, oneShift;
   int nbIn = 0;
   unsigned int i;

   if( !resolved )
      resolve();
   if( sites[last].info != info )
   {
      for( last = 0; last < TA_META_FRAME_SIZE && sites[last].info != info; last++ ) {}
      if( last == TA_META_FRAME_SIZE )
      {
         last = 0;
         if( mismatches++ < MAX_PRINTED )
            printf( "\nMETA RIDE [TA_%s]: no row in ta_meta_frame.h\n", info->name );
         return;
      }
   }

   for( i = 0; i < info->nbInput && nbIn + 6 <= MAX_IN; i++ )
   {
      const TA_ParamHolderInput *h = &priv->in[i];
      if( h->inputInfo->type == TA_Input_Price )
      {
         int f = h->inputInfo->flags;
         if( f & TA_IN_PRICE_OPEN )         in[nbIn++] = h->data.inPrice.open;
         if( f & TA_IN_PRICE_HIGH )         in[nbIn++] = h->data.inPrice.high;
         if( f & TA_IN_PRICE_LOW )          in[nbIn++] = h->data.inPrice.low;
         if( f & TA_IN_PRICE_CLOSE )        in[nbIn++] = h->data.inPrice.close;
         if( f & TA_IN_PRICE_VOLUME )       in[nbIn++] = h->data.inPrice.volume;
         if( f & TA_IN_PRICE_OPENINTEREST ) in[nbIn++] = h->data.inPrice.openInterest;
      }
      else if( h->inputInfo->type == TA_Input_Real )
         in[nbIn++] = h->data.inReal;
   }
   for( i = 0; i < info->nbOutput && i < MAX_OUT; i++ )
   {
      out[i] = priv->out[i].outputInfo->type == TA_Output_Integer
                  ? (const void *)priv->out[i].data.outInteger
                  : (const void *)priv->out[i].data.outReal;
      shift[i] = TA_GetDisplayShift( params, i, &oneShift ) == TA_SUCCESS ? (int)oneShift : 0;
   }
   if( TA_GetLookback( params, &lookback ) != TA_SUCCESS )
      lookback = -1;

   meta_ride_check( last, 0, startIdx, endIdx, in, nbIn, outBegIdx, outNBElement,
                    (int)lookback, shift, out );
}

long meta_ride_mismatches( void )
{
   return mismatches;
}

/* What an output declares that no call of the run showed. */
static const char *unreached( unsigned int c )
{
   switch( c )
   {
   case C_ZERO: return "0 and no call wrote it";
   case C_POS:  return "a positive value and no call wrote one";
   case C_NEG:  return "a negative value and no call wrote one";
   case C_P100: return "+100 and no call wrote it";
   case C_N100: return "-100 and no call wrote it";
   case C_P80:  return "+80 and no call wrote it";
   case C_N80:  return "-80 and no call wrote it";
   case C_P200: return "+200 and no call wrote it";
   case C_N200: return "-200 and no call wrote it";
   default:     return "TA_OUT_DISPLAY_SHIFT and no call had a non-zero shift";
   }
}

void meta_ride_sweep( int on )
{
   sweeping = on;
}

void meta_ride_probe( int on )
{
   probing = on;
   lastDomain = -1;
}

int meta_ride_last_domain( void )
{
   return lastDomain;
}

/* Exact zero is not asked of a two-sided output: a sweep lands on it only by accident. */
static unsigned int sweep_required( unsigned int declared )
{
   unsigned int signs = declared & (C_ZERO | C_POS | C_NEG);
   return (signs & C_POS) && (signs & C_NEG) ? C_POS | C_NEG : signs;
}

static const char *class_name( unsigned int c )
{
   return c == C_ZERO ? "0" : c == C_POS ? "a positive value" : "a negative value";
}

static const char *missing_input( unsigned int missing )
{
   if( missing & I_ALLPOS )  return "wholly positive";
   if( missing & I_ALLNEG )  return "wholly negative";
   if( missing & I_ALLZERO ) return "all zero";
   if( missing & I_POSZERO ) return "positive with zero bars";
   if( missing & I_CROSS )   return "crossing zero";
   return "with a positive bar";
}

ErrorNumber meta_ride_sweep_verdict( void )
{
   ErrorNumber retValue = TA_TEST_PASS;
   unsigned int o, bit;
   int i;

   if( !resolved )
      resolve();
   for( i = 0; i < TA_META_FRAME_SIZE; i++ )
   {
      const Site *s = &sites[i];
      int k;
      unsigned int want;

      if( !s->info )
         continue;
      if( s->sweepOutside )
      {
         printf( "\nMETA RIDE [TA_%s]: the sign sweep fed it %llu call(s) outside the "
                 "domain of its input sign flags\n", s->info->name, s->sweepOutside );
         retValue = TA_META_RIDE_SWEEP;
      }
      for( k = 0; k < s->nbIn; k++ )
      {
         want = input_kinds_wanted( s, k );
         if( (s->sweepIn[k] & want) != want )
         {
            printf( "\nMETA RIDE [TA_%s]: the sign sweep made %llu call(s), none inside the "
                    "flags' domain with %s %s\n", s->info->name, s->sweepCalls,
                    s->inName[k], missing_input( want & ~s->sweepIn[k] ) );
            retValue = TA_META_RIDE_SWEEP;
         }
      }
      for( o = 0; o < s->info->nbOutput; o++ )
      {
         if( s->pattern[o] )
            continue;
         want = sweep_required( s->declared[o] );
         for( bit = C_ZERO; bit <= C_NEG; bit <<= 1 )
            if( (want & bit) && !(s->sweepSeen[o] & bit) )
            {
               printf( "\nMETA RIDE [TA_%s]: %s declares %s and the sign sweep wrote none "
                       "inside the flags' domain\n", s->info->name, s->out[o]->paramName,
                       class_name( bit ) );
               retValue = TA_META_RIDE_SWEEP;
            }
      }
   }
   return retValue;
}

ErrorNumber meta_ride_whole_run( void )
{
   const struct { const char *what; unsigned long long count; } floors[] = {
      { "real output values held finite", finiteJudged },
      { "non-finite outputs excused by their inputs", nonFiniteExcused },
      { "display shifts", shiftJudged },
      { "pattern output values", patternJudged },
      { "output pointers", pointerJudged },
      { "output ranges", rangeJudged },
      { "ranges too short for the lookback", rangeEmpty },
      { "real output values judged for their sign", signJudged },
      { "real outputs whose call left the sign flags' domain", signOutOfDomain },
      { "real outputs excused a running-sum drift past zero", signRounding },
   };
   ErrorNumber retValue = TA_TEST_PASS;
   unsigned int k, o, bit;
   int i;

   if( !resolved )
      resolve();

   for( k = 0; k < sizeof(floors) / sizeof(floors[0]); k++ )
      if( floors[k].count == 0 )
      {
         printf( "\nMETA RIDE: the suite produced no %s\n", floors[k].what );
         retValue = TA_META_RIDE_VACUOUS;
      }

   for( i = 0; i < TA_META_FRAME_SIZE; i++ )
   {
      const Site *s = &sites[i];
      if( !s->info )
         continue;
      if( s->calls == 0 )
      {
         printf( "\nMETA RIDE [TA_%s]: never called\n", s->info->name );
         retValue = TA_META_RIDE_UNREACHED;
      }
      if( s->info->flags & TA_FUNC_FLG_NAN_INF_OUT )
      {
         unsigned int seen = 0;
         for( o = 0; o < s->info->nbOutput; o++ )
            seen |= s->seen[o];
         if( !(seen & C_NONFINITE) )
         {
            printf( "\nMETA RIDE [TA_%s]: declares TA_FUNC_FLG_NAN_INF_OUT and no call "
                    "wrote a non-finite value from ordinary inputs\n", s->info->name );
            retValue = TA_META_RIDE_UNREACHED;
         }
      }
      for( o = 0; o < s->info->nbOutput; o++ )
         for( bit = 1; bit <= C_SHIFTED; bit <<= 1 )
            if( (s->required[o] & bit) && !(s->seen[o] & bit) )
            {
               printf( "\nMETA RIDE [TA_%s]: %s declares %s\n",
                       s->info->name, s->out[o]->paramName, unreached( bit ) );
               retValue = TA_META_RIDE_UNREACHED;
            }
   }
   return retValue;
}
