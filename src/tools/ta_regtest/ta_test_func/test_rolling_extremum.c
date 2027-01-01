/* TA-LIB Copyright (c) 1999-2027, Mario Fortier
 * SPDX-License-Identifier: BSD-3-Clause
 */

/* List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  MF       Mario Fortier
 *
 * Change history:
 *
 *  MMDDYY BY   Description
 *  -------------------------------------------------------------------
 *  081026 MF   First version. Block-scan oracle for the rolling extremum
 *              family (issue #147).
 *  122926 MF,CC Window membership, a spike on every bar, also for DONCHIAN,
 *              STOCH, STOCHF, SMI, PSO and FISHER.
 */

/* Description:
 *
 * The rolling extremum family -- MIN, MAX, MINMAX, MIDPOINT, MIDPRICE and
 * WILLR -- computes its batch output with a Van Herk / Gil-Werman block scan
 * (issue #147): one backward suffix pass over a block of `period` bars, one
 * forward prefix pass over the next block clamped to what remains, and a
 * combine pass. The window that produces each output is therefore assembled
 * from two halves whose boundary MOVES with the output index, and the last
 * block is short by an amount that depends on the range length modulo the
 * period.
 *
 * That gives the family a shape the rest of the suite does not probe:
 *
 *  - The boundary between the two halves moves with the output index, and the
 *    trailing block is short by (range length mod period). Nothing else varies
 *    the range length RELATIVE to the period, so the clamp's tail was reached
 *    only incidentally.
 *
 *  - The hardcoded tables pin values at one period on one 252-bar series; they
 *    cannot sweep. They also predate the rewrite, so they pin the answer, not
 *    the block structure that now produces it.
 *
 * So this file checks the six against a naive O(n*period) window scan -- the
 * definition, not a second clever algorithm -- over a spread of periods that
 * straddle the block-structure edges, and over range lengths chosen relative to
 * each period. It also pins the in-place claim ("input and output may alias")
 * that all six carry in their source comment and that only ACCBANDS was
 * otherwise tested for.
 *
 * What this file does NOT claim to be first at: the heap arm of the scratch.
 * `build_candidates` in test_variants.c probes every integer parameter at
 * {default, min, min+1, 14, min(max,60), max}, and period 60 already drives all
 * six past the 30-element stack buffer in both the TA_ and TA_S_ bodies; the
 * fuzz vectors reach 31 and 33 the same way. The periods here straddle 30
 * because the block structure changes there too, not because nothing else got
 * that far. The one path that genuinely had no coverage is the ALLOCATION
 * FAILURE unwind, and it still has none here -- nothing in the suite makes
 * TA_Malloc fail. That is gated in the generator instead, by
 * c_circbuf_alloc_failure_frees_the_circbufs_before_it.
 *
 * On signed zeros: -0.0 and +0.0 compare equal but differ in bits, so which
 * one a window's extremum keeps is a tie-break choice. The block scan's is
 * irregular by construction -- inside the backward suffix half the LATER bar
 * holds a tie, inside the forward prefix half the EARLIER one does, and across
 * the two halves the suffix wins -- so the naive oracle cannot reproduce it
 * without copying the implementation. The comparison here is bit-exact except
 * that two zeros of either sign are accepted for each other; the sign is
 * checked by the dedicated cross-tier arm in stream_verify, not here.
 *
 *   SERVER_VERIFY: all six at periods 2, 31 and 199, shape 0, both placements.
 *   The large-period pass reaches 64 to 81; only 199 and the block boundary are
 *   this file's to witness. Aliased calls cannot route.
 */

/**** Headers ****/
#include <stdio.h>
#include <string.h>
#include <math.h>

#include "ta_test_priv.h"
#include "ta_utility.h"
#include "server_verify.h"

/**** External functions declarations. ****/
/* None */

/**** External variables declarations. ****/
/* None */

/**** Global variables definitions.    ****/
/* None */

/**** Local declarations.              ****/

#define RE_NB_BARS 400

/* Which member of the family a case drives. */
typedef enum
{
   RE_MIN,
   RE_MAX,
   RE_MINMAX,
   RE_MIDPOINT,
   RE_MIDPRICE,
   RE_WILLR,
   RE_NB_FUNC
} RollingFunc;

/**** Local functions declarations.    ****/
/* None */

/**** Local variables definitions.     ****/

static double reHigh[RE_NB_BARS];
static double reLow [RE_NB_BARS];
static double reClose[RE_NB_BARS];

static double reOut0[RE_NB_BARS];
static double reOut1[RE_NB_BARS];
static double reAlias[RE_NB_BARS];

static const char *const reName[RE_NB_FUNC] =
{
   "MIN", "MAX", "MINMAX", "MIDPOINT", "MIDPRICE", "WILLR"
};

/* Periods worth sweeping. 2 and 3 are the declared minimum and minimum+1;
 * 29/30/31/32 straddle the 30-element CIRCBUF stack buffer, so 31 and up are
 * the first values in the whole suite that reach TA_Malloc; 64/65 put a second
 * whole block inside the range; 199 leaves only a couple of blocks in 400 bars.
 */
static const int rePeriods[] = { 2, 3, 4, 5, 29, 30, 31, 32, 33, 64, 65, 127, 199 };
#define RE_NB_PERIODS ((int)(sizeof(rePeriods)/sizeof(rePeriods[0])))

/**** Global functions definitions.   ****/

/* Fill the three price series with a shape. The shapes matter because the
 * block scan is branchless -- it cannot degrade on input -- while the tie
 * policy and the trailing-block clamp can still be shape-sensitive.
 */
static void reBuildSeries( int shape )
{
   int i;

   for( i = 0; i < RE_NB_BARS; i++ )
   {
      double base;

      switch( shape )
      {
      case 0:  /* pseudo-random walk, no ties */
         base = 100.0 + (double)((i * 7919) % 1021) * 0.125;
         break;
      case 1:  /* monotone up: the extremum sits on one edge for every window */
         base = 10.0 + (double)i;
         break;
      case 2:  /* monotone down */
         base = 10.0 + (double)(RE_NB_BARS - i);
         break;
      case 3:  /* constant: every window is one big tie */
         base = 42.0;
         break;
      case 4:  /* plateaus: long runs of equal values, ties at every boundary */
         base = 50.0 + (double)(i / 7);
         break;
      default: /* zeros and negatives around the origin */
         base = (double)(((i * 31) % 11) - 5);
         break;
      }

      reClose[i] = base;
      reHigh[i]  = base + 1.5;
      reLow[i]   = base - 1.5;
   }
}

/* -0.0 and +0.0 are accepted for each other; everything else must match bit
 * for bit. See the signed-zero note at the top of the file.
 */
static int reSameValue( double a, double b )
{
   if( a == 0.0 && b == 0.0 )
      return 1;
   return memcmp( &a, &b, sizeof(double) ) == 0;
}

/* The definition, computed the slow way: scan the whole window for every
 * output. `wantMax` picks the extremum; both are produced in one pass so
 * MINMAX/MIDPOINT/MIDPRICE/WILLR can be assembled from them.
 */
static void reNaiveWindow( const double *src, int at, int period,
                           double *outMin, double *outMax )
{
   double lo = src[at - period + 1];
   double hi = lo;
   int k;

   for( k = at - period + 2; k <= at; k++ )
   {
      if( src[k] < lo ) lo = src[k];
      if( src[k] > hi ) hi = src[k];
   }
   *outMin = lo;
   *outMax = hi;
}

/* Window membership. Each bar in turn is made the extreme of the whole series,
 * so a window that misses a bar or takes one too many at some offsets answers
 * differently in at least one run: a block scan's reads do not depend on the
 * values, so for the shapes run here that holds for any input.
 *
 * The oracle is the function itself at period 2, over inputs that already hold
 * the naive extremes of period-1 bars. It also serves the functions that smooth
 * what they scan, bit for bit, since both calls then smooth the same numbers.
 * A window wrong by the same bar at EVERY offset cancels between the two calls:
 * the written-out definitions, below and in the family's own test, catch that.
 */
typedef enum
{
   RM_MIN, RM_MAX, RM_MINMAX, RM_MIDPRICE, RM_WILLR, RM_DONCHIAN,
   RM_STOCH, RM_STOCHF, RM_SMI, RM_PSO,
   RM_NB_FUNC
} MemberFunc;

static const char *const rmName[RM_NB_FUNC] =
{
   "MIN", "MAX", "MINMAX", "MIDPRICE", "WILLR", "DONCHIAN",
   "STOCH", "STOCHF", "SMI", "PSO"
};

static double rmOut[2][3][RE_NB_BARS];

static TA_RetCode rmCall( MemberFunc which, int endIdx, int period,
                          const double *h, const double *l, const double *c,
                          int *beg, int *nb, double out[3][RE_NB_BARS] )
{
   switch( which )
   {
   case RM_MIN:
      return TA_MIN( 0, endIdx, l, period, beg, nb, out[0] );
   case RM_MAX:
      return TA_MAX( 0, endIdx, h, period, beg, nb, out[0] );
   case RM_MINMAX:
   {
      /* One input, two extremes: each is checked where its spike is. */
      TA_RetCode rc = TA_MINMAX( 0, endIdx, l, period, beg, nb, out[0], out[2] );
      if( rc != TA_SUCCESS ) return rc;
      rc = TA_MINMAX( 0, endIdx, h, period, beg, nb, out[2], out[1] );
      memset( out[2], 0, sizeof(out[2]) );
      return rc;
   }
   case RM_MIDPRICE:
      return TA_MIDPRICE( 0, endIdx, h, l, period, beg, nb, out[0] );
   case RM_WILLR:
      return TA_WILLR( 0, endIdx, h, l, c, period, beg, nb, out[0] );
   case RM_DONCHIAN:
      return TA_DONCHIAN( 0, endIdx, h, l, period, beg, nb, out[0], out[1], out[2] );
   case RM_STOCH:
      return TA_STOCH( 0, endIdx, h, l, c, period, 3, TA_MAType_SMA, 3, TA_MAType_SMA,
                       beg, nb, out[0], out[1] );
   case RM_STOCHF:
      return TA_STOCHF( 0, endIdx, h, l, c, period, 3, TA_MAType_SMA,
                        beg, nb, out[0], out[1] );
   case RM_SMI:
      return TA_SMI( 0, endIdx, h, l, c, period, 2, 3, 2, beg, nb, out[0], out[1] );
   case RM_PSO:
      return TA_PSO( 0, endIdx, h, l, c, period, 3, beg, nb, out[0] );
   default:
      return TA_BAD_PARAM;
   }
}

static ErrorNumber testWindowMembership( void )
{
   static double hh[RE_NB_BARS], ll[RE_NB_BARS];
   unsigned int nbRun[RM_NB_FUNC] = { 0 };
   int p, spike, f, t, i, k;

   for( p = 0; p < RE_NB_PERIODS; p++ )
   {
      const int period = rePeriods[p];
      const int shift  = period - 2;
      /* Whole series, one bar less, half a block less: the last block's length. */
      const int ends[] = { RE_NB_BARS - 1, RE_NB_BARS - 2, RE_NB_BARS - 1 - period/2 };

      for( spike = 0; spike < RE_NB_BARS; spike++ )
      {
         reBuildSeries( 0 );
         reHigh[spike] = 1.0e6;
         reLow [spike] = 1.0e-3;

         for( i = shift; i < RE_NB_BARS; i++ )
         {
            hh[i-shift] = reHigh[i];
            ll[i-shift] = reLow[i];
            for( k = i - shift; k < i; k++ )
            {
               if( reHigh[k] > hh[i-shift] ) hh[i-shift] = reHigh[k];
               if( reLow[k]  < ll[i-shift] ) ll[i-shift] = reLow[k];
            }
         }

         for( t = 0; t < 3; t++ )
         {
            for( f = 0; f < RM_NB_FUNC; f++ )
            {
               int beg[2] = { -1, -1 }, nb[2] = { -1, -1 };
               TA_RetCode rc[2];

               memset( rmOut, 0, sizeof(rmOut) );
               rc[0] = rmCall( (MemberFunc)f, ends[t], period, reHigh, reLow, reClose,
                               &beg[0], &nb[0], rmOut[0] );
               rc[1] = rmCall( (MemberFunc)f, ends[t] - shift, 2, hh, ll, &reClose[shift],
                               &beg[1], &nb[1], rmOut[1] );
               if( rc[0] != TA_SUCCESS || rc[1] != TA_SUCCESS || nb[0] < 1 ||
                   nb[0] != nb[1] || beg[0] != beg[1] + shift ||
                   memcmp( rmOut[0], rmOut[1], sizeof(rmOut[0]) ) != 0 )
               {
                  printf( "Fail: %s window membership (period=%d, spike on bar %d, endIdx=%d): "
                          "rc %d/%d begIdx %d/%d nbElement %d/%d\n", rmName[f], period, spike,
                          ends[t], rc[0], rc[1], beg[0], beg[1] + shift, nb[0], nb[1] );
                  return TA_REGTEST_ROLLING_EXTREMUM_VALUE;
               }
               nbRun[f]++;
            }
         }
      }
   }

   for( f = 0; f < RM_NB_FUNC; f++ )
      if( nbRun[f] != (unsigned int)(3 * RE_NB_BARS * RE_NB_PERIODS) )
         return TA_REGTEST_ROLLING_EXTREMUM_VACUOUS;

   return TA_TEST_PASS;
}

/* EMA of period 2, seeded with the mean of the first two. Returns the count. */
static int reEma2( double *x, int n )
{
   double e = (x[0] + x[1]) / 2.0;
   int i;
   x[0] = e;
   for( i = 2; i < n; i++ )
   {
      e += (x[i] - e) * (2.0/3.0);
      x[i-1] = e;
   }
   return n - 1;
}

/* DONCHIAN, STOCH, STOCHF, PSO and SMI written out over a naive window, with
 * the shortest smoothing each accepts. */
static ErrorNumber testWindowDefinition( void )
{
   static const MemberFunc fn[] = { RM_DONCHIAN, RM_STOCH, RM_STOCHF, RM_PSO, RM_SMI };
   static double want[5][RE_NB_BARS], den[RE_NB_BARS];
   int p, f, i;

   reBuildSeries( 0 );

   for( p = 0; p < RE_NB_PERIODS; p++ )
   {
      const int period = rePeriods[p];
      const int n = RE_NB_BARS - period + 1;

      for( i = 0; i < n; i++ )
      {
         const int at = i + period - 1;
         double lo, hi, ignored;
         reNaiveWindow( reLow,  at, period, &lo, &ignored );
         reNaiveWindow( reHigh, at, period, &ignored, &hi );
         want[0][i] = hi;
         want[1][i] = want[2][i] = 100.0 * (reClose[at] - lo) / (hi - lo);
         want[3][i] = tanh( 0.05 * (want[2][i] - 50.0) );
         want[4][i] = reClose[at] - 0.5 * (hi + lo);
         den[i]     = hi - lo;
      }
      reEma2( den, reEma2( den, n ) );
      reEma2( want[4], reEma2( want[4], n ) );
      for( i = 0; i < n - 2; i++ )
         want[4][i] = 200.0 * want[4][i] / den[i];

      for( f = 0; f < 5; f++ )
      {
         /* SMI's first output waits for the signal line too. */
         const int skip = fn[f] == RM_SMI ? 3 : 0;
         int beg = -1, nb = -1, bad;
         double *out = rmOut[0][0], *out2 = rmOut[0][1];
         TA_RetCode rc;

         switch( fn[f] )
         {
         case RM_DONCHIAN:
            rc = rmCall( RM_DONCHIAN, RE_NB_BARS-1, period, reHigh, reLow, reClose, &beg, &nb, rmOut[0] );
            break;
         case RM_STOCH:
            rc = TA_STOCH( 0, RE_NB_BARS-1, reHigh, reLow, reClose, period, 1, TA_MAType_SMA,
                           1, TA_MAType_SMA, &beg, &nb, out, out2 );
            break;
         case RM_STOCHF:
            rc = TA_STOCHF( 0, RE_NB_BARS-1, reHigh, reLow, reClose, period, 1, TA_MAType_SMA,
                            &beg, &nb, out, out2 );
            break;
         case RM_PSO:
            rc = TA_PSO( 0, RE_NB_BARS-1, reHigh, reLow, reClose, period, 1, &beg, &nb, out );
            break;
         default:
            rc = TA_SMI( 0, RE_NB_BARS-1, reHigh, reLow, reClose, period, 2, 2, 2, &beg, &nb, out, out2 );
            break;
         }
         bad = rc != TA_SUCCESS || nb != n - skip || beg != RE_NB_BARS - nb;
         for( i = 0; !bad && i < nb; i++ )
            if( !( fabs( out[i] - want[f][i+(skip ? 1 : 0)] ) <= 1e-9 ) )
               bad = 1;
         if( bad )
         {
            printf( "Fail: %s against its definition (period=%d): rc=%d begIdx=%d nbElement=%d, output %d\n",
                    rmName[fn[f]], period, rc, beg, nb, i - 1 );
            return TA_REGTEST_ROLLING_EXTREMUM_VALUE;
         }
      }
   }

   return TA_TEST_PASS;
}

/* The same for FISHER, which scans one midpoint series for both extremes and so
 * has no period-2 form: its recursion written out over a naive window. */
static ErrorNumber testFisherMembership( void )
{
   int p, spike, side, t, i;
   unsigned int nbRun = 0;

   reBuildSeries( 0 );

   for( p = 0; p < RE_NB_PERIODS; p++ )
   {
      const int period = rePeriods[p];
      const int ends[] = { RE_NB_BARS - 1, RE_NB_BARS - 2, RE_NB_BARS - 1 - period/2 };

      for( spike = 0; spike < RE_NB_BARS; spike++ )
      {
         for( side = 0; side < 2; side++ )
         {
            const double kept = reClose[spike];
            double x = 0.0, fish = 0.0;

            reClose[spike] = side ? 1.0e6 : 1.0e-3;
            for( i = period - 1; i < RE_NB_BARS; i++ )
            {
               double lo, hi;
               reNaiveWindow( reClose, i, period, &lo, &hi );
               x = 0.66 * ((reClose[i] - lo) / (hi - lo) - 0.5) + 0.67 * x;
               if( x > 0.99 )  x = 0.999;
               if( x < -0.99 ) x = -0.999;
               fish = 0.5 * log( (1.0 + x) / (1.0 - x) ) + 0.5 * fish;
               rmOut[1][0][i-period+1] = fish;
            }

            for( t = 0; t < 3; t++ )
            {
               int beg = -1, nb = -1;
               TA_RetCode rc = TA_FISHER( 0, ends[t], reClose, reClose, period, &beg, &nb,
                                          rmOut[0][0], rmOut[0][1] );
               int bad = rc != TA_SUCCESS || beg != period - 1 || nb != ends[t] - period + 2;
               for( i = 0; !bad && i < nb; i++ )
               {
                  const double want = rmOut[1][0][i];
                  if( !( fabs( rmOut[0][0][i] - want ) <=
                         1e-11 * (fabs(want) > 1.0 ? fabs(want) : 1.0) ) )
                     bad = 1;
               }
               if( bad )
               {
                  printf( "Fail: FISHER window membership (period=%d, spike on bar %d, "
                          "side=%d, endIdx=%d): rc=%d begIdx=%d nbElement=%d\n",
                          period, spike, side, ends[t], rc, beg, nb );
                  return TA_REGTEST_ROLLING_EXTREMUM_VALUE;
               }
               nbRun++;
            }
            reClose[spike] = kept;
         }
      }
   }

   return nbRun == (unsigned int)(6 * RE_NB_BARS * RE_NB_PERIODS)
        ? TA_TEST_PASS : TA_REGTEST_ROLLING_EXTREMUM_VACUOUS;
}

/* Drive one member of the family over [startIdx,endIdx] at `period`. */
static TA_RetCode reCall( RollingFunc which, int startIdx, int endIdx, int period,
                          const double *high, const double *low, const double *close,
                          int *outBegIdx, int *outNBElement,
                          double *out0, double *out1 )
{
   switch( which )
   {
   case RE_MIN:
      return TA_MIN( startIdx, endIdx, close, period, outBegIdx, outNBElement, out0 );
   case RE_MAX:
      return TA_MAX( startIdx, endIdx, close, period, outBegIdx, outNBElement, out0 );
   case RE_MINMAX:
      return TA_MINMAX( startIdx, endIdx, close, period, outBegIdx, outNBElement, out0, out1 );
   case RE_MIDPOINT:
      return TA_MIDPOINT( startIdx, endIdx, close, period, outBegIdx, outNBElement, out0 );
   case RE_MIDPRICE:
      return TA_MIDPRICE( startIdx, endIdx, high, low, period, outBegIdx, outNBElement, out0 );
   case RE_WILLR:
      return TA_WILLR( startIdx, endIdx, high, low, close, period, outBegIdx, outNBElement, out0 );
   default:
      return TA_BAD_PARAM;
   }
}

/* The expected outputs for bar `at`, from the naive window. */
static void reExpected( RollingFunc which, int at, int period,
                        double *exp0, double *exp1 )
{
   double lo, hi, hiOfHigh, loOfLow;

   switch( which )
   {
   case RE_MIN:
      reNaiveWindow( reClose, at, period, exp0, &hi );
      break;
   case RE_MAX:
      reNaiveWindow( reClose, at, period, &lo, exp0 );
      break;
   case RE_MINMAX:
      reNaiveWindow( reClose, at, period, exp0, exp1 );
      break;
   case RE_MIDPOINT:
      reNaiveWindow( reClose, at, period, &lo, &hi );
      *exp0 = (hi + lo) / 2.0;
      break;
   case RE_MIDPRICE:
      reNaiveWindow( reHigh, at, period, &lo, &hiOfHigh );
      reNaiveWindow( reLow,  at, period, &loOfLow, &hi );
      *exp0 = (hiOfHigh + loOfLow) / 2.0;
      break;
   case RE_WILLR:
      reNaiveWindow( reHigh, at, period, &lo, &hiOfHigh );
      reNaiveWindow( reLow,  at, period, &loOfLow, &hi );
      /* The definition, and deliberately without the implementation's
       * flat-window guard or its [-100,0] clamp: every shape here has a range
       * of 3.0 with the close inside it, so neither is reachable, and an
       * oracle carrying the clamp could not report it if it ever fired. */
      *exp0 = ((hiOfHigh - reClose[at]) / (hiOfHigh - loOfLow)) * (-100.0);
      break;
   default:
      *exp0 = 0.0;
      break;
   }
}

/* MINMAX is the only two-output member. */
static int reNbOutputs( RollingFunc which )
{
   return (which == RE_MINMAX) ? 2 : 1;
}

ErrorNumber test_func_rolling_extremum( TA_History *history )
{
   int shape, p, f, r, i;
   int startIdx, endIdx;
   int outBegIdx, outNBElement;
   TA_RetCode retCode;
   int nbCase = 0;
   int nbHeapCase = 0;

   (void)history;   /* Deterministic synthetic series only: the sweep needs
                     * more bars than the 252-bar reference history, and the
                     * shapes are chosen for the algorithm, not for realism. */

   for( shape = 0; shape < 6; shape++ )
   {
      reBuildSeries( shape );

      for( p = 0; p < RE_NB_PERIODS; p++ )
      {
         const int period = rePeriods[p];

         /* Range lengths relative to the period: exactly one output, one short
          * of a whole block, exactly a whole block, one past it, two blocks,
          * and the whole series. These are the cases where the prefix pass's
          * clamp to endIdx changes the tail.
          */
         const int lengths[] = { period, period + 1, 2*period - 1, 2*period,
                                 2*period + 1, 3*period + 2, RE_NB_BARS };

         for( r = 0; r < (int)(sizeof(lengths)/sizeof(lengths[0])); r++ )
         {
            int len = lengths[r];
            if( len > RE_NB_BARS ) continue;

            /* Two placements: anchored at 0 (startIdx below the lookback, so
             * the function moves it up) and floated (startIdx already past the
             * lookback, the case where the output index and the bar index
             * differ).
             */
            for( i = 0; i < 2; i++ )
            {
               startIdx = (i == 0) ? 0 : (RE_NB_BARS - len);
               endIdx   = startIdx + len - 1;
               if( startIdx < 0 || endIdx >= RE_NB_BARS ) continue;

               for( f = 0; f < RE_NB_FUNC; f++ )
               {
                  int nbOut = reNbOutputs( (RollingFunc)f );
                  int k;

                  memset( reOut0, 0, sizeof(reOut0) );
                  memset( reOut1, 0, sizeof(reOut1) );

                  retCode = reCall( (RollingFunc)f, startIdx, endIdx, period,
                                    reHigh, reLow, reClose,
                                    &outBegIdx, &outNBElement, reOut0, reOut1 );
                  if( retCode != TA_SUCCESS )
                  {
                     printf( "Fail: %s(shape=%d,period=%d,[%d,%d]) retCode=%d\n",
                             reName[f], shape, period, startIdx, endIdx, retCode );
                     return TA_REGTEST_ROLLING_EXTREMUM_CALL;
                  }

                  /* The lookback contract: the first output is the first bar
                   * with a whole window behind it, at or after startIdx. */
                  {
                     int expectBeg = (startIdx < period - 1) ? period - 1 : startIdx;
                     int expectNb  = endIdx - expectBeg + 1;
                     if( expectNb < 0 ) expectNb = 0;
                     if( expectNb > 0 && outBegIdx != expectBeg )
                     {
                        printf( "Fail: %s(shape=%d,period=%d,[%d,%d]) outBegIdx=%d, expected %d\n",
                                reName[f], shape, period, startIdx, endIdx, outBegIdx, expectBeg );
                        return TA_REGTEST_ROLLING_EXTREMUM_BEGIDX;
                     }
                     if( outNBElement != expectNb )
                     {
                        printf( "Fail: %s(shape=%d,period=%d,[%d,%d]) outNBElement=%d, expected %d\n",
                                reName[f], shape, period, startIdx, endIdx, outNBElement, expectNb );
                        return TA_REGTEST_ROLLING_EXTREMUM_NBELEM;
                     }
                  }

                  for( k = 0; k < outNBElement; k++ )
                  {
                     double exp0 = 0.0, exp1 = 0.0;
                     reExpected( (RollingFunc)f, outBegIdx + k, period, &exp0, &exp1 );

                     if( !reSameValue( reOut0[k], exp0 ) )
                     {
                        printf( "Fail: %s(shape=%d,period=%d,[%d,%d]) out0[%d]=%.17g, "
                                "naive window says %.17g\n",
                                reName[f], shape, period, startIdx, endIdx, k, reOut0[k], exp0 );
                        return TA_REGTEST_ROLLING_EXTREMUM_VALUE;
                     }
                     if( nbOut == 2 && !reSameValue( reOut1[k], exp1 ) )
                     {
                        printf( "Fail: %s(shape=%d,period=%d,[%d,%d]) out1[%d]=%.17g, "
                                "naive window says %.17g\n",
                                reName[f], shape, period, startIdx, endIdx, k, reOut1[k], exp1 );
                        return TA_REGTEST_ROLLING_EXTREMUM_VALUE;
                     }
                  }

                  /* The routed slice. Deliberately thin: every extra call is a
                   * round trip to four servers, and the axis the rest of the
                   * suite misses is the period, not the shape or the length. */
                  if( shape == 0 && len == 2*period + 1
                      && (period == 2 || period == 31 || period == 199)
                      && server_verify_active() )
                  {
                     const TA_Real *svIn[4];
                     const TA_Real *svOut[3];
                     int cmpBefore = server_verify_comparisons();
                     ErrorNumber svErr;
                     int n = 0;

                     if( f == RE_MIDPRICE || f == RE_WILLR )
                     {
                        svIn[n++] = reHigh;
                        svIn[n++] = reLow;
                     }
                     if( f != RE_MIDPRICE )
                        svIn[n++] = reClose;
                     svIn[n] = NULL;

                     svOut[0] = reOut0;
                     svOut[1] = (nbOut == 2) ? reOut1 : NULL;
                     svOut[2] = NULL;

                     svErr = server_verify( reName[f], startIdx, endIdx, RE_NB_BARS,
                                            retCode, outBegIdx, outNBElement,
                                            svIn, (double[]){ (double)period }, 1,
                                            svOut, NULL );
                     if( svErr != TA_TEST_PASS )
                        return svErr;
                     if( server_verify_comparisons() == cmpBefore )
                     {
                        printf( "Fail: rolling extremum %s(shape=%d,period=%d,[%d,%d]) "
                                "routed but compared no server\n",
                                reName[f], shape, period, startIdx, endIdx );
                        return TA_SV_ROUTED_VACUOUS;
                     }
                  }

                  nbCase++;
                  if( period > 30 ) nbHeapCase++;

                  /* In-place: every one of these carries "input and output may
                   * be the same buffer" in its source comment, and the block
                   * scan only holds because both scratch arrays are COPIES.
                   * Single-input members only -- aliasing one of a price
                   * bundle's arrays is not part of the claim.
                   */
                  if( f == RE_MIN || f == RE_MAX || f == RE_MIDPOINT )
                  {
                     memcpy( reAlias, reClose, sizeof(reAlias) );
                     retCode = reCall( (RollingFunc)f, startIdx, endIdx, period,
                                       reHigh, reLow, reAlias,
                                       &outBegIdx, &outNBElement, reAlias, NULL );
                     if( retCode != TA_SUCCESS )
                     {
                        printf( "Fail: %s in-place(shape=%d,period=%d,[%d,%d]) retCode=%d\n",
                                reName[f], shape, period, startIdx, endIdx, retCode );
                        return TA_REGTEST_ROLLING_EXTREMUM_CALL;
                     }
                     for( k = 0; k < outNBElement; k++ )
                     {
                        if( memcmp( &reAlias[k], &reOut0[k], sizeof(double) ) != 0 )
                        {
                           printf( "Fail: %s in-place(shape=%d,period=%d,[%d,%d]) out[%d]=%.17g "
                                   "differs from the separate-buffer result %.17g\n",
                                   reName[f], shape, period, startIdx, endIdx, k,
                                   reAlias[k], reOut0[k] );
                           return TA_REGTEST_ROLLING_EXTREMUM_INPLACE;
                        }
                     }
                  }
               }
            }
         }
      }
   }

   /* Guard the sweep itself: the heap arm of the CIRCBUF scratch is the part
    * no other test reaches, so a change that quietly stopped reaching it would
    * make this file look green for the wrong reason.
    */
   if( nbCase == 0 || nbHeapCase == 0 )
   {
      printf( "Fail: rolling extremum sweep ran %d case(s), %d of them above the "
              "CIRCBUF stack buffer -- neither may be zero\n", nbCase, nbHeapCase );
      return TA_REGTEST_ROLLING_EXTREMUM_VACUOUS;
   }

   {
      ErrorNumber retValue = testWindowDefinition();
      if( retValue == TA_TEST_PASS )
         retValue = testWindowMembership();
      return retValue != TA_TEST_PASS ? retValue : testFisherMembership();
   }
}

/**** Local functions definitions.     ****/
/* None */
