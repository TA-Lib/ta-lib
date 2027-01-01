/* v0.8.1, the first release with explicit fma().
 *
 * Compared from period 1 and over every MAType. The rows cover the value
 * changes made since, each sized at 3x its measured maximum; the waivers cover
 * the flat-start 0/0 (#480), TRIX at a period of 1 (#505), the index named
 * on a tie (#503), inputs near the domain bound for six of the rows, the
 * VORTEX/ULTOSC windows whose running sums are now rebuilt (#588), COPPOCK
 * on a rate of change past 1e6 percent (#692), NATR at a period of 1 (#738),
 * FOSC on a close far below an earlier one (#780), and STOCHRSI smoothed by
 * KAMA. The adapters take the current neutral value for 0.8.1's 0 on an MFI
 * window with no money flow (#760), and on a window with no price range for
 * STOCH, STOCHF, KDJ, STOCHRSI, WILLR and ULTOSC (#763). */

#include <math.h>
#include <stddef.h>
#include <string.h>

#include "ta_ref.h"

static const TaRefTol TOL[] = {
   /* The Wilder step as one multiply by (period-1)/period and one add:
    * absolute for the oscillators, output-relative for a DM (a running sum of
    * price moves). */
   { "CMO",      TA_REF_TOL_ABS,     3e-13, 0.0 }, /* measured 8.7e-14 */
   { "RSI",      TA_REF_TOL_ABS,     1.7e-13, 0.0 }, /* measured 5.68e-14 */
   { "PLUS_DI",  TA_REF_TOL_ABS,     4.7e-13, 0.0 }, /* measured 1.56e-13 */
   { "MINUS_DI", TA_REF_TOL_ABS,     2.4e-13, 0.0 }, /* measured 7.82e-14 */
   { "DX",       TA_REF_TOL_ABS,     2.9e-13, 0.0 }, /* measured 9.41e-14 */
   { "ADX",      TA_REF_TOL_ABS,     3e-13, 0.0 }, /* measured 9.95e-14 */
   { "ADXR",     TA_REF_TOL_ABS,     3e-13, 0.0 }, /* measured 7.11e-14 */
   { "PLUS_DM",  TA_REF_TOL_REL_OUT, 1.3e-14, 0.0 }, /* measured 4.13e-15 */
   { "MINUS_DM", TA_REF_TOL_REL_OUT, 1.3e-14, 0.0 }, /* measured 4.09e-15 */
   /* #434 the sums of squares rebuilt against their peak. Output-relative for
    * the variance family; BBANDS floored at the input scale, since its bands
    * carry the window average of #690; absolute for CORREL, a coefficient in
    * [-1,1], and for RVI, a bounded oscillator. */
   { "VAR",      TA_REF_TOL_REL_OUT, 2e-9,  0.0 }, /* measured 4.73e-10 */
   { "STDDEV",   TA_REF_TOL_REL_OUT, 8e-10, 0.0 }, /* measured 2.37e-10 */
   { "BBANDS",   TA_REF_TOL_REL_OUT_INFLOOR, 9.4e-12, 0.0 }, /* measured 3.12e-12 */
   { "CORREL",   TA_REF_TOL_ABS,     2e-9,  0.0 }, /* measured 3.89e-10 */
   { "RVI",      TA_REF_TOL_ABS,     3e-11, 0.0 }, /* measured 7.5e-12 */
   /* #505 the EMA step as one FMA, k*x + beta*prev. Floored at the input scale
    * for an output in price units, where a zero crossing is all cancellation;
    * floored at 1 for the percentages; absolute for the bounded oscillators.
    * EFI is price x volume, a unit no mode floors at: its row is sized by its
    * zero crossings against the price floor. */
   { "EMA",      TA_REF_TOL_REL_OUT_INFLOOR, 1e-15, 0.0 }, /* measured 3.23e-16 */
   { "DEMA",     TA_REF_TOL_REL_OUT_INFLOOR, 2e-15, 0.0 }, /* measured 5.19e-16 */
   { "TEMA",     TA_REF_TOL_REL_OUT_INFLOOR, 4e-15, 0.0 }, /* measured 1.13e-15 */
   { "ZLEMA",    TA_REF_TOL_REL_OUT_INFLOOR, 2e-15, 0.0 }, /* measured 5.83e-16 */
   { "MA",       TA_REF_TOL_REL_OUT_INFLOOR, 6e-14, 0.0 }, /* measured 1.93e-14 */
   { "MAVP",     TA_REF_TOL_REL_OUT_INFLOOR, 6e-14, 0.0 }, /* measured 1.93e-14 */
   { "KC",       TA_REF_TOL_REL_OUT_INFLOOR, 2e-15, 0.0 }, /* measured 4.37e-16 */
   { "APO",      TA_REF_TOL_REL_OUT_INFLOOR, 6e-14, 0.0 }, /* measured 1.89e-14 */
   { "MACD",     TA_REF_TOL_REL_OUT_INFLOOR, 2e-15, 0.0 }, /* measured 3.93e-16 */
   { "MACDEXT",  TA_REF_TOL_REL_OUT_INFLOOR, 4e-14, 0.0 }, /* measured 1.26e-14 */
   { "MACDFIX",  TA_REF_TOL_REL_OUT_INFLOOR, 2e-15, 0.0 }, /* measured 3.89e-16 */
   { "ERI",      TA_REF_TOL_REL_OUT_INFLOOR, 8e-16, 0.0 }, /* measured 2.6e-16 */
   { "TRIX",     TA_REF_TOL_REL_OUT_FLOOR1,  3e-13, 0.0 }, /* measured 9.17e-14 */
   { "CVI",      TA_REF_TOL_REL_OUT_FLOOR1,  2e-13, 0.0 }, /* measured 5.61e-14 */
   { "PPO",      TA_REF_TOL_REL_OUT_FLOOR1,  1.1e-11, 0.0 }, /* measured 3.66e-12 */
   { "PVO",      TA_REF_TOL_REL_OUT_FLOOR1,  1.1e-11, 0.0 }, /* measured 3.59e-12 */
   { "EFI",      TA_REF_TOL_REL_OUT_INFLOOR, 3e-12, 0.0 }, /* measured 9.62e-13 */
   { "TSI",      TA_REF_TOL_ABS,             2e-13, 0.0 }, /* measured 4.97e-14 */
   { "SMI",      TA_REF_TOL_ABS,             2e-13, 0.0 }, /* measured 5.68e-14 */
   { "STOCH",    TA_REF_TOL_ABS,             2.4e-11, 0.0 }, /* measured 7.83e-12 */
   { "STOCHF",   TA_REF_TOL_ABS,             2.4e-11, 0.0 }, /* measured 7.83e-12 */
   { "KDJ",      TA_REF_TOL_ABS,             3.4e-11, 0.0 }, /* measured 1.11e-11 */
   { "STOCHRSI", TA_REF_TOL_ABS,             1.9e-10,   0.0 }, /* measured 6.17e-11 */
   { "MASSI",    TA_REF_TOL_ABS,             3e-13, 0.0 }, /* measured 7.11e-14 */
   /* #507 ADOSC takes the EMA coefficients of #505. Volume x a ratio: it does
    * not scale with price, so no input floor applies, and the row is sized by
    * its zero crossings. */
   { "ADOSC",    TA_REF_TOL_REL_OUT,         2e-9,  0.0 }, /* measured 5.77e-10 */
   /* #560 CCI's window average as a running sum. Floored at 1: the largest move
    * is a period-2 window of two near-equal prices, all cancellation. */
   { "CCI",      TA_REF_TOL_REL_OUT_FLOOR1,  3e-10, 0.0 }, /* measured 7.34e-11 */
   /* #692 the WMA recurrence in one step per total and bar. The rows above
    * with an MAType are sized by its WMA and HMA cases. COPPOCK, a sum of
    * percentages, is floored at 1. */
   { "WMA",      TA_REF_TOL_REL_OUT_INFLOOR, 4e-14, 0.0 }, /* measured 1.1e-14 */
   { "HMA",      TA_REF_TOL_REL_OUT_INFLOOR, 8e-14, 0.0 }, /* measured 2.42e-14 */
   { "COPPOCK",  TA_REF_TOL_REL_OUT_FLOOR1,  4e-11, 0.0 }, /* measured 1.31e-11 */
   /* #690 SMA's running total in one step per bar. STOCH above is sized by its
    * SMA cases. RVOL, a ratio of volumes, is output-relative. */
   { "SMA",      TA_REF_TOL_REL_OUT_INFLOOR, 7.3e-15, 0.0 }, /* measured 2.43e-15 */
   { "ACCBANDS", TA_REF_TOL_REL_OUT_INFLOOR, 8.4e-15, 0.0 }, /* measured 2.8e-15 */
   { "ADR",      TA_REF_TOL_REL_OUT_INFLOOR, 2e-15, 0.0 }, /* measured 6.48e-16 */
   { "AO",       TA_REF_TOL_REL_OUT_INFLOOR, 1.4e-14, 0.0 }, /* measured 4.43e-15 */
   { "AC",       TA_REF_TOL_REL_OUT_INFLOOR, 4.2e-15, 0.0 }, /* measured 1.39e-15 */
   { "DPO",      TA_REF_TOL_REL_OUT_INFLOOR, 6.9e-15, 0.0 }, /* measured 2.29e-15 */
   { "QSTICK",   TA_REF_TOL_REL_OUT_INFLOOR, 5.7e-18, 0.0 }, /* measured 1.87e-18 */
   { "VWMA",     TA_REF_TOL_REL_OUT_INFLOOR, 1.2e-13, 0.0 }, /* measured 3.72e-14 */
   { "RVOL",     TA_REF_TOL_REL_OUT,         8.1e-14, 0.0 }, /* measured 2.67e-14 */
   /* #780 TRIMA's three totals in one step per bar. BBANDS, STOCH, STOCHF, KDJ
    * and STOCHRSI above are sized by their TRIMA cases. */
   { "TRIMA",    TA_REF_TOL_REL_OUT_INFLOOR, 4.1e-14, 0.0 }, /* measured 1.35e-14 */
   /* #780 the regression line evaluated from the window mean. */
   { "LINEARREG", TA_REF_TOL_REL_OUT_INFLOOR, 9.5e-16, 0.0 }, /* measured 3.16e-16 */
   { "LINEARREG_INTERCEPT", TA_REF_TOL_REL_OUT_INFLOOR, 9.5e-16, 0.0 }, /* measured 3.16e-16 */
   { "TSF",      TA_REF_TOL_REL_OUT_INFLOOR, 9.5e-16, 0.0 }, /* measured 3.16e-16 */
   { "FOSC",     TA_REF_TOL_REL_OUT_FLOOR1,  1.6e-13, 0.0 }, /* measured 5.17e-14 */
};

/* Each ceiling sits halfway between the largest share measured on one function
 * and 1, except the #588 two: their predicate replays the exact sums, so they
 * sit at about 3x the largest share measured (0.31%). */
enum { W_RSI, W_TRIX1, W_INDEX_TIE, W_DOMAIN_EDGE, W_REBUILT_EDGE, W_REBUILT, W_COPPOCK, W_DI1, W_NATR1, W_FOSC, W_KAMA };
static const TaRefWaiver WAIVERS[] = {
   [W_RSI] = { "rsi_flat_480",
               "RSI with no change from the first bar read to the first output, where 0.8.1 answers 0 for 0/0, and STOCHRSI once a move follows (#480)", 0.56 },
   [W_TRIX1] = { "trix_period_1",
                 "TRIX at a period of 1 over a bar where (x-prev)+prev is not x: 0.8.1 takes three such steps and loses the input, the one-FMA step copies it (#505)", 0.51 },
   [W_INDEX_TIE] = { "index_tie_503",
               "MAXINDEX/MININDEX/MINMAXINDEX over a window that holds its extreme on several bars, where 0.8.1 names the oldest or the newest of them by where the call started (#503)", 0.71 },
   [W_DOMAIN_EDGE] = { "domain_edge",
               "VAR/STDDEV/CORREL/TRIX/PPO/EFI reading an input near the domain bound, where 0.8.1's rounding sits further from the current values than the rows sized on ordinary data", 0.55 },
   [W_REBUILT_EDGE] = { "rebuilt_edge_588",
               "VORTEX/ULTOSC where a vortex sum or an a-total first comes out negative as a bar near the domain bound retires: the current library rebuilds it from the window, 0.8.1 keeps the residue (#588)", 0.01 },
   [W_REBUILT] = { "rebuilt_588",
               "VORTEX/ULTOSC where a vortex sum or an a-total first comes out negative away from the domain bound, a few units in the last place below an exact zero: the current library rebuilds it from the window, 0.8.1 keeps the residue (#588)", 0.01 },
   [W_COPPOCK] = { "coppock_rate_692",
               "COPPOCK reading a rate of change past 1e6 percent: both libraries carry its rounding into the later values, which can be smaller than that rounding (#692)", 0.59 },
   [W_DI1] = { "di_period_1",
               "PLUS_DI/MINUS_DI at a period of 1, where 0.8.1 answers DM/TR and the current library 100*DM/TR, the scale of every other period (#735)", 0.55 },
   [W_NATR1] = { "natr_period_1",
                 "NATR at a period of 1, where 0.8.1 answers TR and the current library 100*TR/close, the scale of every other period (#738)", 0.55 },
   [W_FOSC] = { "fosc_unresolved_780",
                "FOSC on a close under 1e-9 of an earlier one: the running sums' rounding, divided by that close, is the output of both libraries (#780)", 0.57 },
   [W_KAMA] = { "stochrsi_kama",
                "STOCHRSI smoothed by KAMA, all of it: wherever Fast-K rests at 0 or 100, KAMA's efficiency ratio is that of the rounding noise in both libraries. Fast-K does not depend on the smoothing and is compared under the other types", 0.52 },
};

/* Keeps those rows at their ordinary-data size: a case whose inputs pass
 * DOMAIN_EDGE in the span it reads is not compared at all. */
#define DOMAIN_EDGE 1e30
static int domain_edge( const TaRefCase *c )
{
   static const char *const FUNCS[] = { "VAR", "STDDEV", "CORREL", "TRIX", "PPO", "EFI", NULL };
   int i, first, j, readsVolume;

   for( i = 0; FUNCS[i] && strcmp( c->func, FUNCS[i] ) != 0; i++ ) ;
   if( !FUNCS[i] || c->lookback < 0 ) return 0;
   first = (c->startIdx > c->lookback) ? c->startIdx : c->lookback;
   if( first > c->endIdx || c->endIdx >= c->n ) return 0;
   readsVolume = strcmp( c->func, "CORREL" ) == 0 || strcmp( c->func, "EFI" ) == 0;
   for( j = first - c->lookback; j <= c->endIdx; j++ )
      if( fabs( c->close[j] ) > DOMAIN_EDGE || (readsVolume && fabs( c->volume[j] ) > DOMAIN_EDGE) )
         return 1;
   return 0;
}

/* Replays the running sums the current library keeps over the case's call
 * and reports the first bar after which it rebuilds them and 0.8.1 does not.
 * Keep the replay bit-exact with the library's order of operations: a drift
 * either fails ref or waives a real difference. A rebuild after the call's
 * last bar changes no output. The retiring bar and the one it reads decide
 * which waiver the case takes. */
static int bar_at_edge( const TaRefCase *c, int j )
{
   return fabs( c->high[j] ) > DOMAIN_EDGE || fabs( c->low[j] ) > DOMAIN_EDGE
       || fabs( c->close[j] ) > DOMAIN_EDGE;
}

static int rebuilt_window( const TaRefCase *c, int span )
{
   int j;
   for( j = span; j >= 0 && j >= span - 1; j-- )
      if( bar_at_edge( c, j ) ) return W_REBUILT_EDGE;
   return W_REBUILT;
}

static double true_range( const TaRefCase *c, int i )
{
   double tr = c->high[i] - c->low[i];
   double d = fabs( c->close[i-1] - c->high[i] );
   if( d > tr ) tr = d;
   d = fabs( c->close[i-1] - c->low[i] );
   if( d > tr ) tr = d;
   return tr;
}

static int vortex_rebuilt( const TaRefCase *c )
{
   int n = (int)ta_ref_opt( c, "optInTimePeriod", 0 );
   int s, t, i, nullRun = 0, live;
   double sTR = 0.0, sP = 0.0, sM = 0.0, tr;

   if( n < 1 || c->endIdx >= c->n ) return -1;
   s = c->startIdx > n ? c->startIdx : n;
   if( s > c->endIdx ) return -1;
   for( i = s - n + 1; i < s; i++ )
   {
      tr = true_range( c, i );
      sTR += tr;
      sP  += fabs( c->high[i] - c->low[i-1] );
      sM  += fabs( c->low[i] - c->high[i-1] );
      live = tr <= 0.0 ? 0 : 1;
      nullRun = (nullRun + 1) & (live - 1);
   }
   for( t = s; t <= c->endIdx; t++ )
   {
      tr = true_range( c, t );
      sTR += tr;
      sP  += fabs( c->high[t] - c->low[t-1] );
      sM  += fabs( c->low[t] - c->high[t-1] );
      live = tr <= 0.0 ? 0 : 1;
      nullRun = (nullRun + 1) & (live - 1);
      if( nullRun >= n ) { nullRun = n; sTR = 0.0; }
      i = t - n + 1;
      sTR -= true_range( c, i );
      sP  -= fabs( c->high[i] - c->low[i-1] );
      sM  -= fabs( c->low[i] - c->high[i-1] );
      if( (sP < 0.0 || sM < 0.0) && t < c->endIdx ) return rebuilt_window( c, i );
   }
   return -1;
}

static void ultosc_terms( const TaRefCase *c, int i, double *a, double *b )
{
   double trueLow = c->low[i] < c->close[i-1] ? c->low[i] : c->close[i-1];
   *a = c->close[i] - trueLow;
   *b = true_range( c, i );
}

static int ultosc_rebuilt( const TaRefCase *c )
{
   int p[3], k, m, s, t, i, nullRun = 0, live;
   double A[3] = { 0.0, 0.0, 0.0 }, B[3] = { 0.0, 0.0, 0.0 }, a, b;

   p[0] = (int)ta_ref_opt( c, "optInTimePeriod1", 0 );
   p[1] = (int)ta_ref_opt( c, "optInTimePeriod2", 0 );
   p[2] = (int)ta_ref_opt( c, "optInTimePeriod3", 0 );
   for( k = 0; k < 2; k++ )
      for( m = 0; m < 2 - k; m++ )
         if( p[m] > p[m+1] ) { i = p[m]; p[m] = p[m+1]; p[m+1] = i; }
   if( p[0] < 1 || c->endIdx >= c->n ) return -1;
   s = c->startIdx > p[2] ? c->startIdx : p[2];
   if( s > c->endIdx ) return -1;
   for( i = s - p[2] + 1; i < s; i++ )
   {
      ultosc_terms( c, i, &a, &b );
      live = b + fabs( a ) <= 0.0 ? 0 : 1;
      nullRun = (nullRun + 1) & (live - 1);
      for( k = 0; k < 3; k++ )
         if( i >= s - p[k] + 1 ) { A[k] += a; B[k] += b; }
   }
   for( t = s; t <= c->endIdx; t++ )
   {
      ultosc_terms( c, t, &a, &b );
      for( k = 0; k < 3; k++ ) A[k] += a;
      for( k = 0; k < 3; k++ ) B[k] += b;
      live = b + fabs( a ) <= 0.0 ? 0 : 1;
      nullRun = (nullRun + 1) & (live - 1);
      for( k = 0; k < 3 && nullRun >= p[k]; k++ ) { A[k] = 0.0; B[k] = 0.0; }
      if( nullRun > p[2] ) nullRun = p[2];
      for( k = 0; k < 3; k++ )
      {
         ultosc_terms( c, t - p[k] + 1, &a, &b );
         A[k] -= a;
         B[k] -= b;
      }
      for( k = 0; k < 3 && A[k] >= 0.0; k++ ) ;
      if( k < 3 && t < c->endIdx )
      {
         if( (t - s + p[2]) % p[2] == 0 ) return rebuilt_window( c, t - p[k] + 1 );
         ultosc_terms( c, s - p[2] + 1 + (t - s + p[2] - 1) / p[2] * p[2], &a, &b );
         if( a >= 0.0 ) return rebuilt_window( c, t - p[k] + 1 );
      }
   }
   return -1;
}

static int coppock_rate( const TaRefCase *c )
{
   int lag[2], k, j, first;
   double base;

   lag[0] = (int)ta_ref_opt( c, "optInROC1Period", 0 );
   lag[1] = (int)ta_ref_opt( c, "optInROC2Period", 0 );
   if( lag[0] < 1 || lag[1] < 1 || c->lookback < 0 || c->endIdx >= c->n ) return 0;
   first = (c->startIdx > c->lookback) ? c->startIdx : c->lookback;
   first += (lag[0] > lag[1] ? lag[0] : lag[1]) - c->lookback;
   for( k = 0; k < 2; k++ )
      for( j = first; j <= c->endIdx; j++ )
      {
         base = c->close[j-lag[k]];
         if( base != 0.0 && fabs( c->close[j]/base - 1.0 ) > 1e4 ) return 1;
      }
   return 0;
}

/* RSI's gain and loss sums are both zero while nothing has moved since the
 * first bar read, so the bars from that one to the first output tell whether
 * the case starts on a 0/0. */
static int flat( const double *x, int from, int to )
{
   int t;

   for( t = from + 1; t <= to; t++ )
      if( x[t] != x[t-1] ) return 0;
   return 1;
}

static int fosc_unresolved( const TaRefCase *c )
{
   int j, first;
   double peak = 0.0, mag;

   if( c->lookback < 0 || c->endIdx >= c->n ) return 0;
   first = (c->startIdx > c->lookback) ? c->startIdx : c->lookback;
   for( j = first - c->lookback; j <= c->endIdx; j++ )
   {
      mag = fabs( c->close[j] );
      if( mag != 0.0 && mag < 1e-9 * peak ) return 1;
      if( mag > peak ) peak = mag;
   }
   return 0;
}

/* STOCHRSI ranks the RSI inside its own recent range: on input flat
 * throughout both RSIs are constant, so it is waived only when a move follows
 * the flat start. Its lookback also spans the stochastic,
 * so the RSI's seed is sized by optInTimePeriod. The predicate is wider than
 * the difference: many waived cases match. */
static int waive( const TaRefCase *c )
{
   int isRsi = strcmp( c->func, "RSI" ) == 0;
   int first, from, seed;

   if( domain_edge( c ) ) return W_DOMAIN_EDGE;
   if( strcmp( c->func, "VORTEX" ) == 0 ) return vortex_rebuilt( c );
   if( strcmp( c->func, "ULTOSC" ) == 0 ) return ultosc_rebuilt( c );
   if( strcmp( c->func, "FOSC" ) == 0 ) return fosc_unresolved( c ) ? W_FOSC : -1;
   if( strcmp( c->func, "COPPOCK" ) == 0 ) return coppock_rate( c ) ? W_COPPOCK : -1;
   if( strcmp( c->func, "PLUS_DI" ) == 0 || strcmp( c->func, "MINUS_DI" ) == 0 )
      return (int)ta_ref_opt( c, "optInTimePeriod", 0 ) == 1 ? W_DI1 : -1;
   if( strcmp( c->func, "NATR" ) == 0 )
      return (int)ta_ref_opt( c, "optInTimePeriod", 0 ) == 1 ? W_NATR1 : -1;
   if( strcmp( c->func, "TRIX" ) == 0 )
   {
      if( (int)ta_ref_opt( c, "optInTimePeriod", 0 ) != 1 || c->lookback < 0 ) return -1;
      first = (c->startIdx > c->lookback) ? c->startIdx : c->lookback;
      if( first > c->endIdx || c->endIdx >= c->n ) return -1;
      for( from = first - c->lookback + 1; from <= c->endIdx; from++ )
         if( (c->close[from] - c->close[from-1]) + c->close[from-1] != c->close[from] )
            return W_TRIX1;
      return -1;
   }
   if( strcmp( c->func, "MAXINDEX" ) == 0 || strcmp( c->func, "MININDEX" ) == 0 ||
       strcmp( c->func, "MINMAXINDEX" ) == 0 )
      return ta_ref_index_tie( c ) ? W_INDEX_TIE : -1;
   if( !isRsi && strcmp( c->func, "STOCHRSI" ) != 0 ) return -1;
   if( !isRsi && (int)ta_ref_opt( c, "optInFastD_MAType", 0 ) == 6 ) return W_KAMA;
   if( c->lookback < 1 ) return -1;
   first = (c->startIdx > c->lookback) ? c->startIdx : c->lookback;
   if( first > c->endIdx || c->endIdx >= c->n ) return -1;
   from = first - c->lookback;

   if( isRsi )
      return flat( c->close, from, first ) ? W_RSI : -1;

   seed = (int)ta_ref_opt( c, "optInTimePeriod", 0 );
   if( seed < 1 || seed > c->lookback ) return -1;
   return flat( c->close, from, from + seed ) && !flat( c->close, from, c->endIdx ) ? W_RSI : -1;
}

/* Replays the current library's money flow bit-exactly: a drift either fails
 * ref or adapts a real difference. A frozen value other than 0 is left to
 * fail. */
#define MFI_EPSILON 1e-14 /* TA_EPSILON */
static int mfi_empty_window( const TaRefCase *c, int outBegIdx, int outNBElement,
                             double *const *outReal )
{
   int period = (int)ta_ref_opt( c, "optInTimePeriod", 0 );
   int j, run = 0, nb = 0;
   double prev, tp, d, scale, flow;

   if( strcmp( c->func, "MFI" ) != 0 || period < 1 || outBegIdx < period
       || outBegIdx + outNBElement > c->n ) return 0;
   j = outBegIdx - period;
   prev = (c->high[j] + c->low[j] + c->close[j]) / 3.0;
   for( j++; j < outBegIdx + outNBElement; j++ )
   {
      tp = (c->high[j] + c->low[j] + c->close[j]) / 3.0;
      d = tp - prev;
      scale = fabs( tp ) + fabs( prev );
      prev = tp;
      flow = fabs( d ) <= MFI_EPSILON * scale ? 0.0 : tp * c->volume[j];
      run = flow == 0.0 ? run + 1 : 0;
      if( j >= outBegIdx && run >= period && outReal[0][j-outBegIdx] == 0.0 )
      {
         outReal[0][j-outBegIdx] = 50.0;
         nb++;
      }
   }
   return nb;
}

/* Replays 0.8.1's sums, and rewrites an output only where the replay gives the
 * frozen value bit for bit. */
static int ultosc_empty_window( const TaRefCase *c, int outBegIdx, int outNBElement,
                                double *const *outReal )
{
   static const double WEIGHT[3] = { 4.0, 2.0, 1.0 };
   int p[3], k, m, t, i, nullRun = 0, live, empty, nb = 0;
   double A[3] = { 0.0, 0.0, 0.0 }, B[3] = { 0.0, 0.0, 0.0 }, a, b, was, now;

   if( strcmp( c->func, "ULTOSC" ) != 0 ) return 0;
   p[0] = (int)ta_ref_opt( c, "optInTimePeriod1", 0 );
   p[1] = (int)ta_ref_opt( c, "optInTimePeriod2", 0 );
   p[2] = (int)ta_ref_opt( c, "optInTimePeriod3", 0 );
   for( k = 0; k < 2; k++ )
      for( m = 0; m < 2 - k; m++ )
         if( p[m] > p[m+1] ) { i = p[m]; p[m] = p[m+1]; p[m+1] = i; }
   if( p[0] < 1 || outBegIdx < p[2] || outBegIdx + outNBElement > c->n ) return 0;
   for( i = outBegIdx - p[2] + 1; i < outBegIdx + outNBElement; i++ )
   {
      ultosc_terms( c, i, &a, &b );
      live = b + fabs( a ) <= 0.0 ? 0 : 1;
      nullRun = (nullRun + 1) & (live - 1);
      for( k = 0; k < 3; k++ )
         if( i >= outBegIdx - p[k] + 1 ) { A[k] += a; B[k] += b; }
      if( i < outBegIdx ) continue;
      t = i - outBegIdx;
      was = now = 0.0;
      empty = 0;
      for( k = 0; k < 3; k++ )
      {
         if( nullRun >= p[k] ) { A[k] = 0.0; B[k] = 0.0; }
         if( B[k] > 0.0 )
         {
            was += WEIGHT[k] * (A[k] / B[k]);
            now += WEIGHT[k] * (A[k] / B[k]);
         }
         else { now += WEIGHT[k] / 2.0; empty = 1; }
         ultosc_terms( c, i - p[k] + 1, &a, &b );
         A[k] -= a;
         B[k] -= b;
      }
      if( empty && outReal[0][t] == 100.0 * (was / 7.0) )
      {
         outReal[0][t] = 100.0 * (now / 7.0);
         nb++;
      }
   }
   return nb;
}

static const TaRefAdapter ADAPTERS[] = {
   { "mfi_empty_760",
     "MFI over a window with no money flow, where 0.8.1 answers 0 for 0/0 and the current library 50 (#760)",
     mfi_empty_window },
   { "flat_range_763",
     "STOCH/STOCHF/KDJ/STOCHRSI/WILLR over a window with no range, where 0.8.1 answers 0 for 0/0 and the current library 50, or -50 for WILLR (#763)",
     ta_ref_flat_range },
   { "ultosc_empty_763",
     "ULTOSC with a window whose true ranges total zero or less (empty, or residue past a huge spike), which 0.8.1 counts as 0 and the current library as 0.5 (#763)",
     ultosc_empty_window },
};

const TaRefMember ta_ref_member = {
   .commit      = "5e766ddf650bbd4f5b49ac3c03489559ee094f28",
   .nbFunctions = 201,
   .tol         = TOL,
   .nbTol       = (int)(sizeof(TOL) / sizeof(TOL[0])),
   .waivers     = WAIVERS,
   .nbWaivers   = (int)(sizeof(WAIVERS) / sizeof(WAIVERS[0])),
   .waive       = waive,
   .adapters    = ADAPTERS,
   .nbAdapters  = (int)(sizeof(ADAPTERS) / sizeof(ADAPTERS[0])),
};
