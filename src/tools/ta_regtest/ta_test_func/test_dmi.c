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
 *  010127 MF,CC  First version (#789).
 */

/* Description:
 *     1. Golden values from two libraries that are not TA-Lib.
 *     2. With equal periods, the bits of TA_PLUS_DI, TA_MINUS_DI and TA_ADX
 *        whenever all four seed on the same bar.
 *     3. The start, and a flat run long enough to underflow the sums.
 */

#include <math.h>
#include <stdio.h>
#include <string.h>

#include "ta_test_priv.h"
#include "ta_test_func.h"
#include "ta_utility.h"
#include "server_verify.h"

extern double gDataHigh[];
extern double gDataLow[];
extern double gDataClose[];

#define DMI_N    10000   /* the gData corpus */
#define DMI_LIVE 60      /* bars that move before the flat run */

typedef struct { const TA_Real *high, *low, *close; int n; } DmiBars;

static TA_Real dmiPlus[DMI_N], dmiMinus[DMI_N], dmiAdx[DMI_N], dmiOne[DMI_N];
static TA_Real fullPlus[DMI_N], fullMinus[DMI_N], fullAdx[DMI_N];
static TA_Real flatHigh[DMI_N], flatLow[DMI_N], flatClose[DMI_N];

/* Captured by compare_789_dmi.py of the private ta-lib-oracles repo, which also
 * held TTR on every bar of both corpora (worst relative difference 6.4e-15) and
 * talipp from bar 500 of the long one (9.3e-13). The bound here is 1e-12.
 *
 * TTR 0.24.4 (R 4.5.3): ADX(HLC, n); for another ADX period, EMA(DX, n = m,
 * wilder = TRUE) over its DX column, the call ADX() makes itself. Same seed as
 * TA-Lib, so its first bars count.
 * talipp 2.7.0 (Python 3.11.18): ADX(n, m). It sums one more bar in its seed and only
 * converges: never pin it early.
 */
typedef struct { int longCorpus, n, m, bar; double plusDI, minusDI, adx; } DmiGolden;
static const DmiGolden dmiGolden[] =
{
   /* TTR, 252 bars */
   { 0, 14, 14,   27, 22.10733490582222, 27.092588199589073, 22.999310364894754 },
   { 0, 14, 14,   28, 20.374652418120547, 24.969181949133347, 22.08026280184219 },
   { 0, 14, 14,  130, 37.60631902196246, 7.823263304372124, 42.934380289585704 },
   { 0, 14, 14,  251, 20.999551136095832, 21.198823355925377, 15.526058354703434 },
   { 0, 14,  9,   22, 17.589754113805004, 32.15455347941216, 17.18832277147566 },
   { 0, 14,  9,   23, 16.287680228302648, 35.16524602697408, 19.355065049599602 },
   { 0, 14,  9,  251, 20.999551136095832, 21.198823355925377, 12.580293385091329 },
   { 0, 10, 20,   29, 21.644270980030125, 21.59693662245663, 26.28863891984202 },
   { 0, 10, 20,   30, 19.861487238456615, 24.505509269704966, 25.497571456094512 },
   { 0, 10, 20,  251, 17.859911871121646, 21.113740692313943, 20.758696146517963 },
   { 0,  2,  2,    3, 24.588837961714777, 16.176867080075503, 60.31746031746033 },
   { 0,  2,  2,    4, 10.357751277683139, 19.261783077796746, 45.18940500535597 },
   { 0, 50, 50,   99, 30.92455858153147, 20.784685764397945, 12.01548992145199 },
   /* TTR, 10,000 bars */
   { 1, 14, 14, 9999, 16.060279513662, 25.76903213959758, 15.83007165761193 },
   { 1, 14,  9, 9999, 16.060279513662, 25.76903213959758, 16.533472295160408 },
   { 1, 10, 20, 9999, 13.145213924216598, 28.324537545113255, 20.95705945284875 },
   { 1, 50, 50, 9999, 25.96773229816239, 21.725865881419477, 21.50880590038215 },
   /* talipp, 10,000 bars */
   { 1, 14, 14, 5000, 15.351912295148185, 26.39417551250795, 14.926797628637155 },
   { 1, 14,  9, 5000, 15.351912295148185, 26.39417551250795, 15.518237880623568 },
   { 1, 10, 20, 5000, 12.999477866216434, 28.813668271403422, 19.405839749360062 }
};
#define NB_DMI_GOLDEN ((int)(sizeof(dmiGolden)/sizeof(dmiGolden[0])))

static int dmiClose( double got, double want )
{
   return fabs( got - want ) <= 1e-12 * fabs( want );
}

static ErrorNumber dmiRoute( const DmiBars *b, int n, int m, TA_RetCode rc, int beg, int nb )
{
   return server_verify( "DMI", 0, b->n - 1, b->n, rc, beg, nb,
                         (const TA_Real*[]){ b->high, b->low, b->close, NULL },
                         (double[]){ (double)n, (double)m }, 2,
                         (const TA_Real*[]){ dmiPlus, dmiMinus, dmiAdx, NULL }, NULL );
}

static ErrorNumber dmiGoldens( const DmiBars *shortBars, const DmiBars *longBars )
{
   const DmiGolden *g;
   const DmiBars *b;
   ErrorNumber err;
   TA_RetCode rc;
   int i, k, beg, nb;

   for( i = 0; i < NB_DMI_GOLDEN; i++ )
   {
      g = &dmiGolden[i];
      b = g->longCorpus ? longBars : shortBars;
      rc = TA_DMI( 0, b->n - 1, b->high, b->low, b->close, g->n, g->m,
                   &beg, &nb, dmiPlus, dmiMinus, dmiAdx );
      if( rc != TA_SUCCESS || beg != g->n + g->m - 1 || nb != b->n - beg )
      {
         printf( "DMI(%d,%d): retCode %d, range %d,%d\n", g->n, g->m, (int)rc, beg, nb );
         return TA_TESTUTIL_TFRR_BAD_BEGIDX;
      }
      k = g->bar - beg;
      if( !dmiClose( dmiPlus[k], g->plusDI ) || !dmiClose( dmiMinus[k], g->minusDI ) ||
          !dmiClose( dmiAdx[k], g->adx ) )
      {
         printf( "DMI(%d,%d) bar %d: %.17g %.17g %.17g, expected %.17g %.17g %.17g\n",
                 g->n, g->m, g->bar, dmiPlus[k], dmiMinus[k], dmiAdx[k],
                 g->plusDI, g->minusDI, g->adx );
         return TA_TESTUTIL_TFRR_BAD_CALCULATION;
      }
      /* The sweep moves one period at a time, so it never sends this pair. */
      if( g->n == 10 && g->bar == 251 && server_verify_active() )
      {
         err = dmiRoute( b, g->n, g->m, rc, beg, nb );
         if( err != TA_TEST_PASS )
            return err;
      }
   }
   return TA_TEST_PASS;
}

/* The last bars of one single-output function against one line of DMI. */
static ErrorNumber dmiSameBits( const char *name, int n, TA_RetCode rc, int beg, int nb,
                                int dmiBeg, int dmiNb, const TA_Real *line )
{
   if( rc != TA_SUCCESS || beg > dmiBeg || beg + nb != dmiBeg + dmiNb )
   {
      printf( "%s(%d): retCode %d, range %d,%d against DMI's %d,%d\n",
              name, n, (int)rc, beg, nb, dmiBeg, dmiNb );
      return TA_TESTUTIL_TFRR_BAD_BEGIDX;
   }
   if( memcmp( &dmiOne[dmiBeg - beg], line, dmiNb * sizeof(double) ) != 0 )
   {
      printf( "DMI(%d,%d): not the bits of %s\n", n, n, name );
      return TA_TESTUTIL_TFRR_BAD_CALCULATION;
   }
   return TA_TEST_PASS;
}

static ErrorNumber dmiIdentity( const DmiBars *b, int startIdx, int n, int *bits )
{
   int e = b->n - 1, dmiBeg, dmiNb, beg, nb;
   TA_RetCode rc;
   ErrorNumber err;

   rc = TA_DMI( startIdx, e, b->high, b->low, b->close, n, n,
                &dmiBeg, &dmiNb, dmiPlus, dmiMinus, dmiAdx );
   if( rc != TA_SUCCESS || dmiNb < 1 )
      return TA_TESTUTIL_TFRR_BAD_RETCODE;

   rc = TA_PLUS_DI( startIdx, e, b->high, b->low, b->close, n, &beg, &nb, dmiOne );
   err = dmiSameBits( "PLUS_DI", n, rc, beg, nb, dmiBeg, dmiNb, dmiPlus );
   if( err != TA_TEST_PASS )
      return err;
   rc = TA_MINUS_DI( startIdx, e, b->high, b->low, b->close, n, &beg, &nb, dmiOne );
   err = dmiSameBits( "MINUS_DI", n, rc, beg, nb, dmiBeg, dmiNb, dmiMinus );
   if( err != TA_TEST_PASS )
      return err;
   rc = TA_ADX( startIdx, e, b->high, b->low, b->close, n, &beg, &nb, dmiOne );
   err = dmiSameBits( "ADX", n, rc, beg, nb, dmiBeg, dmiNb, dmiAdx );
   if( err == TA_TEST_PASS )
      *bits += dmiNb;
   return err;
}

/* Each id alone, then together, decides the start. */
static const struct { int plusDI, minusDI, adx, n, m, lookback; } dmiStarts[] =
{
   {  0,  0,  0, 14, 14,  27 },
   {  0,  0,  0, 14,  9,  22 },
   {  0,  0,  0, 10, 20,  29 },
   { 13,  0,  0, 14, 14,  27 },
   { 40,  0,  0, 14, 14,  54 },
   {  0, 41,  0, 14, 14,  55 },
   {  0,  0, 42, 14, 14,  69 },
   {  0,  0, 42, 10, 20,  71 },
   { 90, 80, 42, 14,  9, 104 },
   /* PREC_4 is K = 10: PLUS_DI counts 10*n, ADX 16 times the longer period. */
   { TA_UNSTABLE_AUTO_PREC_4, TA_UNSTABLE_AUTO_PREC_4, TA_UNSTABLE_AUTO_PREC_4, 14, 14, 251 },
   { TA_UNSTABLE_AUTO_PREC_4, TA_UNSTABLE_AUTO_PREC_4, TA_UNSTABLE_AUTO_PREC_4, 10, 20, 349 },
   { TA_UNSTABLE_AUTO_PREC_4, TA_UNSTABLE_AUTO_PREC_4, TA_UNSTABLE_AUTO_PREC_4, 14,  9, 246 }
};
#define NB_DMI_STARTS ((int)(sizeof(dmiStarts)/sizeof(dmiStarts[0])))

/* From bar 0 an unstable period only hides bars: the bars left are those of the
 * same call without one. Equal periods cannot show a skip loop using the wrong one. */
static ErrorNumber dmiTail( const DmiBars *b, int n, int m, int lookback, int *bits )
{
   int e = b->n - 1, fullBeg, fullNb, beg, nb, k;
   TA_FuncUnstId ids[3] = { TA_FUNC_UNST_PLUS_DI, TA_FUNC_UNST_MINUS_DI, TA_FUNC_UNST_ADX };
   unsigned int kept[3];
   TA_RetCode rc;

   rc = TA_DMI( 0, e, b->high, b->low, b->close, n, m, &beg, &nb, dmiPlus, dmiMinus, dmiAdx );
   if( rc != TA_SUCCESS || beg != lookback )
      return TA_TESTUTIL_TFRR_BAD_BEGIDX;
   for( k = 0; k < 3; k++ )
   {
      kept[k] = TA_GetUnstablePeriod( ids[k] );
      TA_SetUnstablePeriod( ids[k], 0 );
   }
   rc = TA_DMI( 0, e, b->high, b->low, b->close, n, m, &fullBeg, &fullNb,
                fullPlus, fullMinus, fullAdx );
   for( k = 0; k < 3; k++ )
      TA_SetUnstablePeriod( ids[k], kept[k] );
   k = beg - fullBeg;
   if( rc != TA_SUCCESS || fullBeg != n + m - 1 || k < 0 || nb != fullNb - k ||
       memcmp( dmiPlus, fullPlus + k, nb * sizeof(double) ) != 0 ||
       memcmp( dmiMinus, fullMinus + k, nb * sizeof(double) ) != 0 ||
       memcmp( dmiAdx, fullAdx + k, nb * sizeof(double) ) != 0 )
   {
      printf( "DMI(%d,%d) from bar %d: not the tail of the call from bar %d\n", n, m, beg, fullBeg );
      return TA_TESTUTIL_TFRR_BAD_CALCULATION;
   }
   *bits += nb;
   return TA_TEST_PASS;
}

static ErrorNumber dmiUnstable( const DmiBars *longBars, int *bits )
{
   static const int periods[] = { 2, 3, 14, 50 };
   ErrorNumber err;
   TA_RetCode rc;
   int i, n, beg, nb;

   for( i = 0; i < NB_DMI_STARTS; i++ )
   {
      TA_SetUnstablePeriod( TA_FUNC_UNST_PLUS_DI, dmiStarts[i].plusDI );
      TA_SetUnstablePeriod( TA_FUNC_UNST_MINUS_DI, dmiStarts[i].minusDI );
      TA_SetUnstablePeriod( TA_FUNC_UNST_ADX, dmiStarts[i].adx );
      n = TA_DMI_Lookback( dmiStarts[i].n, dmiStarts[i].m );
      if( n != dmiStarts[i].lookback )
      {
         printf( "DMI(%d,%d) lookback, row %d: %d, expected %d\n",
                 dmiStarts[i].n, dmiStarts[i].m, i, n, dmiStarts[i].lookback );
         return TA_TESTUTIL_TFRR_BAD_BEGIDX;
      }
      err = dmiTail( longBars, dmiStarts[i].n, dmiStarts[i].m, n, bits );
      if( err != TA_TEST_PASS )
         return err;
      if( dmiStarts[i].n == dmiStarts[i].m )
      {
         err = dmiIdentity( longBars, 0, dmiStarts[i].n, bits );
         if( err != TA_TEST_PASS )
            return err;
      }
   }

   /* A late start: TA_DMI seeds 2n-1 bars plus ADX's count before it, each DI n
    * plus its own count. These counts make them the same bar. */
   for( i = 0; i < (int)(sizeof(periods)/sizeof(periods[0])); i++ )
   {
      n = periods[i];
      TA_SetUnstablePeriod( TA_FUNC_UNST_PLUS_DI, n - 1 + 7 );
      TA_SetUnstablePeriod( TA_FUNC_UNST_MINUS_DI, n - 1 + 7 );
      TA_SetUnstablePeriod( TA_FUNC_UNST_ADX, 7 );
      err = dmiIdentity( longBars, 4321, n, bits );
      if( err != TA_TEST_PASS )
         return err;
   }

   if( server_verify_active() )
   {
      DmiBars first = *longBars;
      first.n = 300;
      TA_SetUnstablePeriod( TA_FUNC_UNST_PLUS_DI, 90 );
      TA_SetUnstablePeriod( TA_FUNC_UNST_MINUS_DI, 80 );
      TA_SetUnstablePeriod( TA_FUNC_UNST_ADX, 42 );
      rc = TA_DMI( 0, first.n - 1, first.high, first.low, first.close, 14, 9,
                   &beg, &nb, dmiPlus, dmiMinus, dmiAdx );
      if( rc != TA_SUCCESS || beg != 104 )
         return TA_TESTUTIL_TFRR_BAD_BEGIDX;
      return dmiRoute( &first, 14, 9, rc, beg, nb );
   }
   return TA_TEST_PASS;
}

static ErrorNumber dmiFlat( const DmiBars *flat, int *bits )
{
   static const int periods[] = { 2, 3, 14 };
   TA_Real lateHigh[DMI_LIVE], lateLow[DMI_LIVE], lateClose[DMI_LIVE];
   DmiBars head = *flat;
   ErrorNumber err;
   TA_RetCode rc;
   int i, k, n, beg, nb, last, held;

   for( i = 0; i < (int)(sizeof(periods)/sizeof(periods[0])); i++ )
   {
      n = periods[i];
      err = dmiIdentity( flat, 0, n, bits );
      if( err != TA_TEST_PASS )
         return err;
      /* dmiIdentity left DMI's outputs: the DI lines end at 0, ADX does not. */
      last = flat->n - 1 - TA_DMI_Lookback( n, n );
      k = DMI_LIVE - TA_DMI_Lookback( n, n );
      if( dmiPlus[last] != 0.0 || dmiMinus[last] != 0.0 || !(dmiAdx[last] > 0.0) ||
          !(dmiPlus[k] + dmiMinus[k] > 0.0) )
      {
         printf( "DMI(%d,%d) after a flat run: %.17g %.17g %.17g\n", n, n,
                 dmiPlus[last], dmiMinus[last], dmiAdx[last] );
         return TA_TESTUTIL_TFRR_BAD_CALCULATION;
      }
   }

   /* Flat from the first bar. */
   head.high = head.low = head.close = &flatClose[DMI_LIVE];
   head.n = 200;
   rc = TA_DMI( 0, head.n - 1, head.high, head.low, head.close, 14, 14,
                &beg, &nb, dmiPlus, dmiMinus, dmiAdx );
   held = 0;
   for( k = 0; k < nb; k++ )
      held += dmiPlus[k] == 0.0 && dmiMinus[k] == 0.0 && dmiAdx[k] == 0.0;
   if( rc != TA_SUCCESS || beg != 27 || nb != 173 || held != nb )
      return TA_TESTUTIL_TFRR_BAD_CALCULATION;

   /* Flat, then moving from inside the ADX seed: the bars without a DX count as
    * 0 in the mean. */
   for( k = 0; k < 20; k++ )
      lateHigh[k] = lateLow[k] = lateClose[k] = flat->close[0];
   for( ; k < DMI_LIVE; k++ )
   {
      lateHigh[k] = flat->high[k-20];
      lateLow[k] = flat->low[k-20];
      lateClose[k] = flat->close[k-20];
   }
   head.high = lateHigh;
   head.low = lateLow;
   head.close = lateClose;
   head.n = DMI_LIVE;
   err = dmiIdentity( &head, 0, 14, bits );
   if( err != TA_TEST_PASS )
      return err;

   if( server_verify_active() )
   {
      /* Long enough for both sums to underflow at period 2. */
      head = *flat;
      head.n = 1400;
      rc = TA_DMI( 0, head.n - 1, head.high, head.low, head.close, 2, 3,
                   &beg, &nb, dmiPlus, dmiMinus, dmiAdx );
      if( rc != TA_SUCCESS || dmiPlus[nb-1] != 0.0 )
         return TA_TESTUTIL_TFRR_BAD_CALCULATION;
      return dmiRoute( &head, 2, 3, rc, beg, nb );
   }
   return TA_TEST_PASS;
}

ErrorNumber test_func_dmi( TA_History *history )
{
   static const int periods[] = { 2, 3, 14, 50 };
   DmiBars shortBars, longBars, flat;
   unsigned int seed = 789u;
   int i, cents = 10000, bits = 0;
   ErrorNumber err;

   shortBars.high = history->high;
   shortBars.low = history->low;
   shortBars.close = history->close;
   shortBars.n = (int)history->nbBars;
   longBars.high = gDataHigh;
   longBars.low = gDataLow;
   longBars.close = gDataClose;
   longBars.n = DMI_N;
   flat.high = flatHigh;
   flat.low = flatLow;
   flat.close = flatClose;
   flat.n = DMI_N;

   for( i = 0; i < DMI_N; i++ )
   {
      if( i < DMI_LIVE )
      {
         seed = seed * 1103515245u + 12345u;
         cents += (int)( (seed >> 16) % 201u ) - 100;
         flatClose[i] = (double)cents / 100.0;
         seed = seed * 1103515245u + 12345u;
         flatHigh[i] = (double)( cents + 1 + (int)( (seed >> 16) % 50u ) ) / 100.0;
         seed = seed * 1103515245u + 12345u;
         flatLow[i] = (double)( cents - 1 - (int)( (seed >> 16) % 50u ) ) / 100.0;
      }
      else
         flatHigh[i] = flatLow[i] = flatClose[i] = flatClose[DMI_LIVE - 1];
   }

   TA_SetUnstablePeriod( TA_FUNC_UNST_ALL, 0 );
   err = dmiGoldens( &shortBars, &longBars );
   for( i = 0; err == TA_TEST_PASS && i < (int)(sizeof(periods)/sizeof(periods[0])); i++ )
      err = dmiIdentity( &longBars, 0, periods[i], &bits );
   if( err == TA_TEST_PASS )
      err = dmiFlat( &flat, &bits );
   if( err == TA_TEST_PASS )
      err = dmiUnstable( &longBars, &bits );
   TA_SetUnstablePeriod( TA_FUNC_UNST_ALL, 0 );
   if( err == TA_TEST_PASS && bits < 100000 )
      err = TA_TESTUTIL_TFRR_BAD_CALCULATION;
   return err;
}
