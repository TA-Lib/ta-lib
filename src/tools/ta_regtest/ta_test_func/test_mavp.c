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
 *  072626 MF,CC  First version. Targeted MAVP grouping-path legs with a
 *                per-bar TA_MA oracle and end-truncation pins (#143).
 *  072726 MF,CC  #145. Iterate the generated MAType list instead of a
 *                hand-kept one, and verify the unstable legs cross-language.
 *  092526 MF,CC  #445. The streaming bank against the batch.
 *  121726 MF,CC  #690. Every language's bank replayed past two re-sums, and
 *                opened where a slot's total re-sums.
 *  121926 MF,CC  #690. The re-sum legs at the 4096-output floor, every
 *                language replaying the whole series.
 *  122026 MF,CC  #690. Every server Peeks before each Update; an open past
 *                the series fails.
 */

/* Description:
 *
 * Targeted MAVP tests. MAVP's implementation groups outputs by their
 * clamped per-bar period and runs one bounded MA pass per distinct
 * period, so its internal paths depend on the SHAPE of the period
 * series (how many distinct periods, whether each period's outputs are
 * contiguous, where a period is last used). The generic sweeps do not
 * control that shape: the codegen sweep's volume-like period input
 * clamps every bar to maxPeriod (one distinct period) and the variant
 * gate's 2+(k%25) ramp interleaves everything (no contiguous runs).
 * This test drives each shape deliberately:
 *
 *  - Per-bar oracle: MAVP output at bar k must bit-equal TA_MA of that
 *    bar's clamped period at bar k. This is MAVP's definition, so it
 *    holds for ANY implementation, and it fails loudly if a bounded
 *    pass is cut short, a group is mis-assembled, or a copy is missed.
 *    Along the way it asserts TA_MA(outBegIdx) == MAVP(outBegIdx) for
 *    every period used — the ma_lookback monotonicity contract MAVP's
 *    output indexing relies on.
 *  - End-truncation pins: shrinking endIdx must not change any earlier
 *    output (every MA fills forward). MAVP's bounded per-period passes
 *    are only bit-safe because of this property, so it is pinned here
 *    as a public-API contract, for every MAType routed through ma().
 *  - Shapes: single distinct period (via data, via clamping from both
 *    sides, and via minPeriod==maxPeriod), contiguous blocks, strictly
 *    interleaved periods, ascending/descending staircases (descending
 *    puts the largest period's last use earliest), sawtooth, fractional
 *    period values (the (int) cast), period=1 legs (minPeriod=1), a
 *    wide sparse period range, subrange and single-bar calls, and the
 *    empty-output case (lookback beyond the data).
 *  - Each shape also runs in-place (outReal == inReal) and, at a
 *    default unstable period and a non-zero one, plus a TA_S_MAVP
 *    spot-check against a per-bar TA_S_MA oracle.
 *
 * When --codegen is active every successful full-range call is also
 * verified against the language servers (C, Rust, Java, C#) through
 * server_verify, extending every shape cross-language bitwise — at the
 * default unstable period and at a non-zero one, which server_verify
 * forwards to each server.
 */

/**** Headers ****/
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <math.h>

#include "ta_test_priv.h"
#include "ta_test_func.h"
#include "server_verify.h"

#define MV_FLOOR_MATYPES 12

/**** External functions declarations. ****/
/* None */

/**** External variables declarations. ****/
/* None */

/**** Global variables definitions.    ****/
/* None */

/**** Local declarations.              ****/
#define MV_DATA_SIZE 252   /* Daily reference data size. */
#define MV_BUF_SIZE  280

/* Every MAType routed through ma(), read at run time from ta_abstract's
 * MAType list rather than spelled out here: that list is generated from
 * ta_codegen/input/enums.yaml (backends/ta_abstract_c.rs emits
 * TA_MA_TypeDataPair straight from the enum variants), so an appended
 * MAType is exercised by this file without editing it (#145).
 *
 * Today the list covers window-slide (SMA/WMA/TRIMA), recursive
 * (EMA/DEMA/TEMA/KAMA), the period-ignoring path (MAMA), the
 * long-lookback cascades (T3/HMA — T3 goes empty on the wide-range
 * shapes, exercising the empty contract) and the period-independent
 * identity copy (DISABLED).
 */
#define MV_MAX_TYPES 32
#define MV_MIN_TYPES 11   /* non-vacuity floor: the count when this was written */
static TA_MAType mvTypes[MV_MAX_TYPES];
static int       mvNbTypes;

static TA_Real mvPeriods[MV_BUF_SIZE];
static TA_Real mvOut[MV_BUF_SIZE];
static TA_Real mvOutCut[MV_BUF_SIZE];
static TA_Real mvInplace[MV_BUF_SIZE];
static TA_Real mvMA[MV_BUF_SIZE];
static float   mvPriceS[MV_BUF_SIZE];
static float   mvPeriodsS[MV_BUF_SIZE];

/**** Local functions declarations.    ****/
static ErrorNumber mvLoadTypes( void );
static ErrorNumber mvWidestExpressibleBand( void );
static ErrorNumber mvStreamBank( void );
static ErrorNumber mvStreamResum( void );
static ErrorNumber mvOracleCheck( const char *label,
                                  const TA_History *history,
                                  const TA_Real *periods,
                                  int minPeriod, int maxPeriod,
                                  TA_MAType maType, int unstable,
                                  int startIdx, int endIdx );
static ErrorNumber mvTruncationCheck( const char *label,
                                      const TA_History *history,
                                      const TA_Real *periods,
                                      int minPeriod, int maxPeriod,
                                      TA_MAType maType );
static ErrorNumber mvSinglePrecisionCheck( const char *label,
                                           const TA_History *history,
                                           const TA_Real *periods,
                                           int minPeriod, int maxPeriod,
                                           TA_MAType maType );
static ErrorNumber mvRunShapeMatrix( const char *label,
                                     const TA_History *history,
                                     int minPeriod, int maxPeriod );

/**** Local variables definitions.     ****/
/* None */

/**** Global functions definitions.   ****/
ErrorNumber test_func_mavp( TA_History *history )
{
   ErrorNumber errNb;
   TA_RetCode retCode;
   TA_Integer outBegIdx, outNbElement;
   int i, endIdx;

   if( history->nbBars < MV_DATA_SIZE )
   {
      printf( "\nFail: MAVP tests need %d bars\n", MV_DATA_SIZE );
      return TA_REGTEST_OPTIMIZATION_REF_ERROR;
   }
   endIdx = MV_DATA_SIZE - 1;

   errNb = mvLoadTypes();
   if( errNb != TA_TEST_PASS ) return errNb;

   /* These tests assume pristine global settings. */
   TA_SetUnstablePeriod( TA_FUNC_UNST_ALL, 0 );

   /* Shape: one distinct period, straight from the data. */
   for( i = 0; i < MV_DATA_SIZE; i++ )
      mvPeriods[i] = 12.0;
   errNb = mvRunShapeMatrix( "const-mid", history, 2, 30 );
   if( errNb != TA_TEST_PASS ) return errNb;

   /* Shape: one distinct period reached by clamping up (data below min). */
   for( i = 0; i < MV_DATA_SIZE; i++ )
      mvPeriods[i] = 0.25;
   errNb = mvRunShapeMatrix( "const-clamp-up", history, 5, 30 );
   if( errNb != TA_TEST_PASS ) return errNb;

   /* Shape: one distinct period reached by clamping down (data above max,
    * the layout the generic codegen sweep always produces). */
   for( i = 0; i < MV_DATA_SIZE; i++ )
      mvPeriods[i] = 500.0;
   errNb = mvRunShapeMatrix( "const-clamp-down", history, 2, 30 );
   if( errNb != TA_TEST_PASS ) return errNb;

   /* Shape: periods too large for an int. FINITE and within +/-3e37, so inside
    * the documented input domain (input domain and finite inputs,
    * https://ta-lib.org/spec/inputs-outputs/#input-domain): ordinary doubles the caller
    * may legitimately pass.
    *
    * This is the shape that pins the clamp ORDER. Narrowing before clamping is
    * undefined in C and on x86 delivers INT_MIN for any value that does not
    * fit, so every period here would clamp DOWN to minPeriod instead of up to
    * maxPeriod -- while Java, C# and Rust saturate and clamp up. Without this
    * shape the whole fix can be reverted with every gate still green, and the
    * four backends can disagree without anything noticing. */
   for( i = 0; i < MV_DATA_SIZE; i++ )
      mvPeriods[i] = ( i % 3 == 0 ) ? 1e18 : ( ( i % 3 == 1 ) ? 2147483648.0 : 3e9 );
   errNb = mvRunShapeMatrix( "unrepresentable-periods", history, 2, 30 );
   if( errNb != TA_TEST_PASS ) return errNb;

   /* Shape: two contiguous blocks (block copies, and a hole of unused
    * periods between the two). The boundary sits at bar 200 so it stays
    * past every type's lookback at maxPeriod 30 — a boundary below the
    * lookback would leave only one block visible and silently degrade
    * the shape to the single-period fast path for that type. (The copy
    * branches are the same generated code for every MAType, so one
    * degraded type would not lose branch coverage, only shape variety.) */
   for( i = 0; i < MV_DATA_SIZE; i++ )
      mvPeriods[i] = ( i < 200 ) ? 8.0 : 21.0;
   errNb = mvRunShapeMatrix( "two-blocks", history, 2, 30 );
   if( errNb != TA_TEST_PASS ) return errNb;

   /* Shape: two strictly interleaved periods (nothing contiguous). */
   for( i = 0; i < MV_DATA_SIZE; i++ )
      mvPeriods[i] = ( i % 2 ) ? 9.0 : 17.0;
   errNb = mvRunShapeMatrix( "alternating", history, 2, 30 );
   if( errNb != TA_TEST_PASS ) return errNb;

   /* Shape: ascending staircase (every period one contiguous block). */
   for( i = 0; i < MV_DATA_SIZE; i++ )
      mvPeriods[i] = (TA_Real)( 2 + i/21 );
   errNb = mvRunShapeMatrix( "staircase-up", history, 2, 30 );
   if( errNb != TA_TEST_PASS ) return errNb;

   /* Shape: descending staircase — the largest period's last use is the
    * EARLIEST bar, so its bounded pass is the shortest. */
   for( i = 0; i < MV_DATA_SIZE; i++ )
      mvPeriods[i] = (TA_Real)( 13 - i/21 );
   errNb = mvRunShapeMatrix( "staircase-down", history, 2, 30 );
   if( errNb != TA_TEST_PASS ) return errNb;

   /* Shape: sawtooth — every period recurs to the end of the range. */
   for( i = 0; i < MV_DATA_SIZE; i++ )
      mvPeriods[i] = (TA_Real)( 2 + i % 12 );
   errNb = mvRunShapeMatrix( "sawtooth", history, 2, 30 );
   if( errNb != TA_TEST_PASS ) return errNb;

   /* Shape: fractional period values — the (int) cast must truncate. */
   for( i = 0; i < MV_DATA_SIZE; i++ )
      mvPeriods[i] = 3.0 + (TA_Real)( i % 9 ) + ( ( i % 2 ) ? 0.99 : 0.25 );
   errNb = mvRunShapeMatrix( "fractional", history, 2, 30 );
   if( errNb != TA_TEST_PASS ) return errNb;

   /* Shape: minPeriod == maxPeriod forces one period whatever the data. */
   for( i = 0; i < MV_DATA_SIZE; i++ )
      mvPeriods[i] = 7.3 + (TA_Real)( i % 40 );
   errNb = mvRunShapeMatrix( "min-eq-max", history, 15, 15 );
   if( errNb != TA_TEST_PASS ) return errNb;

   /* Shape: period=1 legs inside the grouping (minPeriod=1). */
   for( i = 0; i < MV_DATA_SIZE; i++ )
      mvPeriods[i] = (TA_Real)( 1 + i % 13 );
   errNb = mvRunShapeMatrix( "period-one", history, 1, 13 );
   if( errNb != TA_TEST_PASS ) return errNb;

   /* Shape: wide sparse range — many distinct periods, few bars each. */
   for( i = 0; i < MV_DATA_SIZE; i++ )
      mvPeriods[i] = (TA_Real)( 2 + ( i * 7 ) % 99 );
   errNb = mvRunShapeMatrix( "wide-100", history, 2, 100 );
   if( errNb != TA_TEST_PASS ) return errNb;

   /* Boundary calls (SMA): single-bar range, subrange, empty output. */
   for( i = 0; i < MV_DATA_SIZE; i++ )
      mvPeriods[i] = (TA_Real)( 2 + i/21 );
   errNb = mvOracleCheck( "single-bar", history, mvPeriods, 2, 30,
                          TA_MAType_SMA, 0, endIdx, endIdx );
   if( errNb != TA_TEST_PASS ) return errNb;

   for( i = 0; i < MV_DATA_SIZE; i++ )
      mvPeriods[i] = ( i % 2 ) ? 9.0 : 17.0;
   errNb = mvOracleCheck( "subrange", history, mvPeriods, 2, 30,
                          TA_MAType_SMA, 0, 100, 200 );
   if( errNb != TA_TEST_PASS ) return errNb;

   errNb = mvOracleCheck( "empty-output", history, mvPeriods, 2, 5000,
                          TA_MAType_SMA, 0, 0, endIdx );
   if( errNb != TA_TEST_PASS ) return errNb;

   /* An inverted window (minPeriod > maxPeriod) must be rejected cleanly,
    * leaving the range as the caller had it. */
   outBegIdx = outNbElement = -1;
   retCode = TA_MAVP( 0, endIdx, history->close, mvPeriods, 30, 2,
                      TA_MAType_SMA, &outBegIdx, &outNbElement, mvOut );
   if( retCode != TA_BAD_PARAM || outBegIdx != -1 || outNbElement != -1 )
   {
      printf( "\nFail: MAVP(min=30,max=2): rc=%d beg=%d nb=%d, expected clean TA_BAD_PARAM\n",
              (int)retCode, (int)outBegIdx, (int)outNbElement );
      return TA_REGTEST_OPTIMIZATION_REF_ERROR;
   }
   {
      TA_MAVP_Stream *stream = NULL;

      retCode = TA_MAVP_OpenAndFill( &stream, history->close, mvPeriods, endIdx + 1, 30, 2,
                                     TA_MAType_SMA, &outBegIdx, &outNbElement, mvOut );
      if( retCode == TA_SUCCESS && stream != NULL )
         TA_MAVP_Close( stream );
      if( retCode != TA_BAD_PARAM || outBegIdx != -1 || outNbElement != -1 )
      {
         printf( "\nFail: MAVP OpenAndFill(min=30,max=2): rc=%d beg=%d nb=%d, expected clean "
                 "TA_BAD_PARAM\n", (int)retCode, (int)outBegIdx, (int)outNbElement );
         return TA_REGTEST_OPTIMIZATION_REF_ERROR;
      }
   }

   /* End-truncation pins for every MA type (sawtooth shape). */
   for( i = 0; i < MV_DATA_SIZE; i++ )
      mvPeriods[i] = (TA_Real)( 2 + i % 12 );
   for( i = 0; i < mvNbTypes; i++ )
   {
      char label[64];
      snprintf( label, sizeof(label), "truncation maType=%d", (int)mvTypes[i] );
      errNb = mvTruncationCheck( label, history, mvPeriods, 2, 30, mvTypes[i] );
      if( errNb != TA_TEST_PASS ) return errNb;
   }

   /* TA_S_ spot-checks on the two shapes with the most distinct paths. */
   for( i = 0; i < MV_DATA_SIZE; i++ )
      mvPeriods[i] = ( i < 200 ) ? 8.0 : 21.0;
   errNb = mvSinglePrecisionCheck( "TA_S two-blocks SMA", history, mvPeriods,
                                   2, 30, TA_MAType_SMA );
   if( errNb != TA_TEST_PASS ) return errNb;
   errNb = mvSinglePrecisionCheck( "TA_S two-blocks EMA", history, mvPeriods,
                                   2, 30, TA_MAType_EMA );
   if( errNb != TA_TEST_PASS ) return errNb;

   for( i = 0; i < MV_DATA_SIZE; i++ )
      mvPeriods[i] = 12.0;
   errNb = mvSinglePrecisionCheck( "TA_S const SMA", history, mvPeriods,
                                   2, 30, TA_MAType_SMA );
   if( errNb != TA_TEST_PASS ) return errNb;

   /* The widest bucket table the API can ask for is sized sanely (#145). */
   errNb = mvWidestExpressibleBand();
   if( errNb != TA_TEST_PASS ) return errNb;

   /* The streaming bank against the batch, bit for bit (#445). */
   errNb = mvStreamBank();
   if( errNb != TA_TEST_PASS ) return errNb;
   TA_SetUnstablePeriod( TA_FUNC_UNST_ALL, 7 );
   errNb = mvStreamBank();
   if( errNb != TA_TEST_PASS ) return errNb;
   TA_SetUnstablePeriod( TA_FUNC_UNST_ALL, 0 );
   errNb = mvStreamResum();
   if( errNb != TA_TEST_PASS ) return errNb;

   /* Leave globals as found. */
   TA_SetUnstablePeriod( TA_FUNC_UNST_ALL, 0 );

   /* A floor, not an equality: the MAType list legitimately GROWS (HMA #139,
    * DISABLED #93, DEFAULT #182 were all added), so pinning it exactly would
    * break on every future member. Shrinking it is the deliberate edit. */
   if( mvNbTypes < MV_FLOOR_MATYPES )
   {
      printf( "\nFail: MAVP grouping swept %d MAType(s) from the generated "
              "ta_abstract list, written with %d.\n", mvNbTypes, MV_FLOOR_MATYPES );
      return TA_MAVP_VACUOUS;
   }

   return TA_TEST_PASS;
}

/**** Local functions definitions.     ****/

/* Fill mvTypes from ta_abstract's generated MAType list, found by name on
 * MAVP's own optInMAType parameter (not by a hardcoded parameter index).
 */
static ErrorNumber mvLoadTypes( void )
{
   const TA_FuncHandle *handle;
   const TA_FuncInfo   *funcInfo;
   const TA_OptInputParameterInfo *optInfo;
   const TA_IntegerList *list = NULL;
   unsigned int i;

   if( TA_GetFuncHandle( "MAVP", &handle ) != TA_SUCCESS ||
       TA_GetFuncInfo( handle, &funcInfo ) != TA_SUCCESS )
   {
      printf( "\nFail: MAVP: cannot reach ta_abstract metadata\n" );
      return TA_REGTEST_OPTIMIZATION_REF_ERROR;
   }

   for( i = 0; i < funcInfo->nbOptInput; i++ )
   {
      if( TA_GetOptInputParameterInfo( handle, i, &optInfo ) != TA_SUCCESS )
         continue;
      if( optInfo->type == TA_OptInput_IntegerList &&
          strcmp( optInfo->paramName, "optInMAType" ) == 0 )
      {
         list = (const TA_IntegerList *)optInfo->dataSet;
         break;
      }
   }
   if( list == NULL || list->data == NULL )
   {
      printf( "\nFail: MAVP: no optInMAType integer list in ta_abstract\n" );
      return TA_REGTEST_OPTIMIZATION_REF_ERROR;
   }

   /* Floor, not an equality: the count must never SHRINK (that would make
    * every matrix below quietly thinner), but a newly appended MAType is
    * meant to be picked up here with no edit. */
   if( list->nbElement < MV_MIN_TYPES || list->nbElement > MV_MAX_TYPES )
   {
      printf( "\nFail: MAVP: MAType list has %u entries, expected %d..%d\n",
              list->nbElement, MV_MIN_TYPES, MV_MAX_TYPES );
      return TA_REGTEST_OPTIMIZATION_REF_ERROR;
   }

   for( i = 0; i < list->nbElement; i++ )
      mvTypes[i] = (TA_MAType)list->data[i].value;
   mvNbTypes = (int)list->nbElement;

   return TA_TEST_PASS;
}

/* Issue #145: the bucket table must be sized by the SPREAD of periods actually
 * used, not by the largest one. The pre-#145 `malloc((maxUsed+2) * sizeof(int))`
 * asked for ~40KB to describe a two-wide band clustered near 10000.
 *
 * The widest band the API can express is optInMinPeriod = 1,
 * optInMaxPeriod = 10000 with the period series hitting both ends — a
 * 10001-int table. The narrow band at the top of the range is a two-int table.
 * Both shapes are checked here.
 */
static ErrorNumber mvWidestExpressibleBand( void )
{
   TA_RetCode retCode;
   TA_Integer outBegIdx, outNbElement;
   int i;

   for( i = 0; i < MV_DATA_SIZE; i++ )
      mvInplace[i] = 100.0 + (TA_Real)i;

   /* Widest band the guarded API can express: spread 9999. Sized by the
    * spread, so this must succeed rather than be refused. */
   for( i = 0; i < MV_DATA_SIZE; i++ )
      mvPeriods[i] = ( i % 2 ) ? 1.0 : 10000.0;
   outBegIdx = outNbElement = -1;
   retCode = TA_MAVP( 0, MV_DATA_SIZE-1, mvInplace, mvPeriods,
                      1, 10000, TA_MAType_DISABLED,
                      &outBegIdx, &outNbElement, mvOut );
   if( retCode != TA_SUCCESS || outBegIdx != 0 || outNbElement != MV_DATA_SIZE )
   {
      printf( "\nFail: MAVP widest expressible band: rc=%d beg=%d nb=%d,"
              " expected the identity copy over %d bars\n",
              (int)retCode, (int)outBegIdx, (int)outNbElement, MV_DATA_SIZE );
      return TA_REGTEST_OPTIMIZATION_REF_ERROR;
   }
   for( i = 0; i < MV_DATA_SIZE; i++ )
   {
      if( !( mvOut[i] == mvInplace[i] ) )
      {
         printf( "\nFail: MAVP widest expressible band [%d]: got %.17g,"
                 " expected %.17g\n", i, mvOut[i], mvInplace[i] );
         return TA_REGTEST_OPTIMIZATION_REF_ERROR;
      }
   }

   /* Narrow band at the top of the range: the spread is 0, so relative
    * indexing makes this a two-int table. Absolute indexing would have asked
    * for ~40KB to describe a single period. */
   for( i = 0; i < MV_DATA_SIZE; i++ )
      mvPeriods[i] = 10000.0;
   outBegIdx = outNbElement = -1;
   retCode = TA_MAVP( 0, MV_DATA_SIZE-1, mvInplace, mvPeriods,
                      10000, 10000, TA_MAType_DISABLED,
                      &outBegIdx, &outNbElement, mvOut );
   if( retCode != TA_SUCCESS || outBegIdx != 0 || outNbElement != MV_DATA_SIZE )
   {
      printf( "\nFail: MAVP narrow band at the range top: rc=%d beg=%d nb=%d,"
              " expected the identity copy over %d bars\n",
              (int)retCode, (int)outBegIdx, (int)outNbElement, MV_DATA_SIZE );
      return TA_REGTEST_OPTIMIZATION_REF_ERROR;
   }

   /* Control: ordinary in-contract periods are untouched. */
   for( i = 0; i < MV_DATA_SIZE; i++ )
      mvPeriods[i] = (TA_Real)( 2 + i % 50 );
   outBegIdx = outNbElement = -1;
   retCode = TA_MAVP( 0, MV_DATA_SIZE-1, mvInplace, mvPeriods,
                      1, 10000, TA_MAType_DISABLED,
                      &outBegIdx, &outNbElement, mvOut );
   if( retCode != TA_SUCCESS || outNbElement != MV_DATA_SIZE )
   {
      printf( "\nFail: MAVP in-contract control: rc=%d nb=%d\n",
              (int)retCode, (int)outNbElement );
      return TA_REGTEST_OPTIMIZATION_REF_ERROR;
   }

   return TA_TEST_PASS;
}

/* #445: the stream against the batch, bit for bit, for every MAType.
 *
 * Every slot reads its price history from one tape the bank shares, so what
 * can go wrong is a wrong lag in one slot, a tape one slot too short, a peek
 * that sees a slot the commit would not, a fork sharing the tape, or the tape
 * drifting from the bars after an Advance. Each leg below exists to see one:
 *  - bands whose deepest lag is exactly a power of two ([2,2], [2,32], [2,33],
 *    [2,65]), the only place an undersized tape shows;
 *  - a ramp that selects every slot every nBank+2 bars, and a staircase that
 *    holds each period for 8p+1 bars, so a WMA/HMA re-anchor bar is selected
 *    in every slot;
 *  - Peek before every Update;
 *  - a fork driven to the end BEFORE its original, so a shared tape shows;
 *  - two handles fed alike, one of them Advanced once.
 */
#define MV_SB_MAXN 18500
static TA_Real mvSbPrice[MV_SB_MAXN];
static TA_Real mvSbPer[MV_SB_MAXN];
static TA_Real mvSbBatch[MV_SB_MAXN];
static TA_Real mvSbOut[MV_SB_MAXN];
static TA_Real mvSbFork[MV_SB_MAXN];
static long    mvSbCompared;

static int mvSbSame( TA_Real a, TA_Real b )
{
   return memcmp( &a, &b, sizeof(TA_Real) ) == 0;
}

static ErrorNumber mvSbFail( const char *what, TA_MAType type, int minP, int maxP,
                             const char *series, int bar, TA_Real got, TA_Real want )
{
   printf( "\nFail: MAVP stream %s: type=%d band=[%d,%d] %s bar %d:"
           " got %.17g, batch %.17g\n",
           what, (int)type, minP, maxP, series, bar, got, want );
   return TA_MAVP_STREAM_MISMATCH;
}

/* Open at `prefix`, then Peek and Update every remaining bar. With `forkAt`,
 * a clone taken there runs to the end first. With `twin`, a second handle
 * takes the same bars and one Advance at the midpoint. */
static ErrorNumber mvSbDrive( TA_MAType type, int minP, int maxP, const char *series,
                              int n, int lb, int prefix, int forkAt, int twin )
{
   TA_MAVP_Stream *h = NULL, *fork = NULL, *h2 = NULL;
   TA_Real v, pk, v2;
   int t, u, beg, nb, beg2, nb2;
   ErrorNumber err = TA_TEST_PASS;

   if( TA_MAVP_Open( &h, mvSbPrice, mvSbPer, prefix, minP, maxP, type, &v ) != TA_SUCCESS ||
       ( twin && TA_MAVP_Open( &h2, mvSbPrice, mvSbPer, prefix, minP, maxP, type, &v2 ) != TA_SUCCESS ) )
   {
      printf( "\nFail: MAVP stream Open: type=%d band=[%d,%d] %s prefix %d\n",
              (int)type, minP, maxP, series, prefix );
      err = TA_MAVP_STREAM_CALL_FAILED;
      goto done;
   }
   if( !mvSbSame( v, mvSbBatch[prefix - 1 - lb] ) )
   {
      err = mvSbFail( "Open", type, minP, maxP, series, prefix - 1, v, mvSbBatch[prefix - 1 - lb] );
      goto done;
   }
   for( t = prefix; t < n; t++ )
   {
      if( t == forkAt )
      {
         if( TA_MAVP_Clone( h, &fork ) != TA_SUCCESS )
         {
            err = TA_MAVP_STREAM_CALL_FAILED;
            goto done;
         }
         for( u = t; u < n; u++ )
            TA_MAVP_Update( fork, mvSbPrice[u], mvSbPer[u], &mvSbFork[u] );
      }
      if( twin && t == ( prefix + n ) / 2 && TA_MAVP_Advance( h2 ) != TA_SUCCESS )
      {
         err = TA_MAVP_STREAM_CALL_FAILED;
         goto done;
      }
      if( TA_MAVP_Peek( h, mvSbPrice[t], mvSbPer[t], &pk ) != TA_SUCCESS ||
          TA_MAVP_Update( h, mvSbPrice[t], mvSbPer[t], &v ) != TA_SUCCESS ||
          ( twin && TA_MAVP_Update( h2, mvSbPrice[t], mvSbPer[t], &v2 ) != TA_SUCCESS ) )
      {
         err = TA_MAVP_STREAM_CALL_FAILED;
         goto done;
      }
      if( !mvSbSame( v, mvSbBatch[t - lb] ) )
      {
         err = mvSbFail( "Update", type, minP, maxP, series, t, v, mvSbBatch[t - lb] );
         goto done;
      }
      if( !mvSbSame( pk, v ) )
      {
         err = mvSbFail( "Peek", type, minP, maxP, series, t, pk, v );
         goto done;
      }
      if( fork && !mvSbSame( mvSbFork[t], v ) )
      {
         err = mvSbFail( "Clone", type, minP, maxP, series, t, mvSbFork[t], v );
         goto done;
      }
      if( twin && !mvSbSame( v2, v ) )
      {
         err = mvSbFail( "Advance twin", type, minP, maxP, series, t, v2, v );
         goto done;
      }
      mvSbCompared++;
   }
   if( twin )
   {
      TA_MAVP_OutRange( h, &beg, &nb );
      TA_MAVP_OutRange( h2, &beg2, &nb2 );
      if( beg2 != beg || nb2 != nb + 1 )
      {
         printf( "\nFail: MAVP stream Advance twin range: [%d,%d] vs [%d,%d]\n",
                 beg2, nb2, beg, nb );
         err = TA_MAVP_STREAM_MISMATCH;
      }
   }
done:
   TA_MAVP_Close( h );
   TA_MAVP_Close( fork );
   TA_MAVP_Close( h2 );
   return err;
}

/* (#690) The bank's SMA slots re-sum their window every 4096 or 8192 outputs,
 * by period, on one schedule the whole bank keeps, through Update, OpenAndFill
 * and a fill continued by Update alike. A price falling from 60000 to about 7
 * leaves a skipped or late re-sum in the low bits. [2,140] and [100,160] mix
 * the two intervals, and the open points sit at, just before and just after a
 * re-sum.
 */
#define MV_RS_BARS 17000

/* Each server's stream replays the series against its own batch: every slot
 * of the bank, 8192-bar interval included, past its second re-sum. */
static ErrorNumber mvSbRide( int minP, int maxP, int lb )
{
   int rides0, rides, peeked, n = lb + MV_RS_BARS;
   long long bars0, bars;
   ErrorNumber err;

   if( !server_verify_active() )
      return TA_TEST_PASS;
   rides0 = server_verify_ride_cases();
   bars0 = server_verify_ride_bars();
   server_verify_set_ride_whole( 1 );
   server_verify_set_ride_peek( 1 );
   err = server_verify( "MAVP", 0, n - 1, n, TA_SUCCESS, lb, MV_RS_BARS,
                        (const TA_Real*[]){ mvSbPrice, mvSbPer, NULL },
                        (const double[]){ (double)minP, (double)maxP, (double)TA_MAType_SMA }, 3,
                        (const TA_Real*[]){ mvSbBatch, NULL }, NULL );
   peeked = server_verify_ride_honored_min();
   server_verify_set_ride_peek( 0 );
   server_verify_set_ride_whole( 0 );
   if( err != TA_TEST_PASS )
      return err;
   if( peeked < 1 )
   {
      printf( "\nFail: MAVP re-sum band=[%d,%d]: a server did not Peek before each Update\n",
              minP, maxP );
      return TA_RIDE_PEEK_VACUOUS;
   }
   rides = server_verify_ride_cases() - rides0;
   bars = server_verify_ride_bars() - bars0;
   if( rides == 0 || bars < 2LL * rides * ( 2*8192 + 1 ) )
   {
      printf( "\nFail: MAVP re-sum band=[%d,%d]: %d stream(s) replayed %lld bars\n",
              minP, maxP, rides, bars );
      return TA_MAVP_RESUM_RIDE;
   }
   return TA_TEST_PASS;
}

/* Each server opens both stream legs where a slot's total is due a re-sum: the
 * band's shortest, middle and longest period. Then it counts two bars by
 * Advance before every re-sum, which must move none. */
static ErrorNumber mvSbOpenAt( int minP, int maxP, int lb )
{
   const int periods[3] = { minP, (minP + maxP) / 2, maxP };
   int n = lb + MV_RS_BARS, k, h, honored;
   ErrorNumber err;

   if( !server_verify_active() )
      return TA_TEST_PASS;
   for( k = 0; k < 3; k++ )
   {
      h = periods[k] - 1 + sma_resum_every( periods[k] );
      if( h <= lb || h + 1 >= n )
      {
         printf( "\nFail: MAVP re-sum band=[%d,%d]: no open on %d bars of %d\n",
                 minP, maxP, h, n );
         return TA_MAVP_RESUM_OPEN_REACH;
      }
      server_verify_set_ride_whole( 1 );
      server_verify_set_ride_open_at( h );
      server_verify_set_ride_peek( 1 );
      err = server_verify( "MAVP", 0, n - 1, n, TA_SUCCESS, lb, n - lb,
                           (const TA_Real*[]){ mvSbPrice, mvSbPer, NULL },
                           (const double[]){ (double)minP, (double)maxP, (double)TA_MAType_SMA }, 3,
                           (const TA_Real*[]){ mvSbBatch, NULL }, NULL );
      honored = server_verify_ride_honored_min();
      server_verify_set_ride_peek( 0 );
      server_verify_set_ride_open_at( 0 );
      server_verify_set_ride_whole( 0 );
      if( err != TA_TEST_PASS )
         return err;
      if( honored < 1 )
      {
         printf( "\nFail: MAVP re-sum band=[%d,%d]: a server did not open on %d bars"
                 " and Peek before each Update\n",
                 minP, maxP, h );
         return TA_MAVP_RESUM_OPEN_RIDE;
      }
   }
   h = lb + 4;
   server_verify_set_ride_whole( 1 );
   server_verify_set_ride_advance_at( h );
   server_verify_set_ride_peek( 1 );
   err = server_verify( "MAVP", 0, n - 1, n, TA_SUCCESS, lb, n - lb,
                        (const TA_Real*[]){ mvSbPrice, mvSbPer, NULL },
                        (const double[]){ (double)minP, (double)maxP, (double)TA_MAType_SMA }, 3,
                        (const TA_Real*[]){ mvSbBatch, NULL }, NULL );
   honored = server_verify_ride_honored_min();
   server_verify_set_ride_peek( 0 );
   server_verify_set_ride_advance_at( 0 );
   server_verify_set_ride_whole( 0 );
   if( err != TA_TEST_PASS )
      return err;
   if( honored < 1 )
   {
      printf( "\nFail: MAVP re-sum band=[%d,%d]: a server did not advance before bar %d"
              " and Peek before each Update\n",
              minP, maxP, h );
      return TA_MAVP_RESUM_ADVANCE_RIDE;
   }
   return TA_TEST_PASS;
}

static ErrorNumber mvStreamResum( void )
{
   static const int bands[][2] = { {2,30}, {2,140}, {100,160}, {129,129} };
   TA_MAVP_Stream *h;
   TA_Real x, v, pk;
   TA_Integer beg, nb;
   unsigned int seed;
   long compared;
   int b, f, i, t, n, lb, minP, maxP, nBank, fill;
   ErrorNumber err;

   compared = mvSbCompared;
   for( b = 0; b < (int)( sizeof(bands) / sizeof(bands[0]) ); b++ )
   {
      minP = bands[b][0];
      maxP = bands[b][1];
      nBank = maxP - minP + 1;
      lb = TA_MAVP_Lookback( minP, maxP, TA_MAType_SMA );
      n = lb + MV_RS_BARS;
      seed = 690 + (unsigned int)b;
      x = 60000.0;
      for( i = 0; i < n; i++ )
      {
         seed = seed * 1103515245u + 12345u;
         x *= 0.99947 + ( (double)( ( seed >> 8 ) % 2001 ) - 1000.0 ) / 200000.0;
         x = floor( x * 100.0 + 0.5 ) / 100.0;
         if( x < 1.0 ) x = 1.0;
         mvSbPrice[i] = x;
         mvSbPer[i] = minP - 2 + (int)( ( seed >> 16 ) % (unsigned int)( nBank + 4 ) ) + ( i % 2 ? 0.5 : 0.0 );
      }
      if( TA_MAVP( 0, n - 1, mvSbPrice, mvSbPer, minP, maxP, TA_MAType_SMA,
                   &beg, &nb, mvSbBatch ) != TA_SUCCESS || beg != lb || nb != n - lb )
      {
         printf( "\nFail: MAVP re-sum batch: band=[%d,%d]\n", minP, maxP );
         return TA_MAVP_STREAM_CALL_FAILED;
      }

      /* A fill over the whole series, then fills that Update continues: the
       * first Update at a re-sum, and one 3000 outputs past it. */
      for( f = 0; f < 3; f++ )
      {
         fill = f == 0 ? n : f == 1 ? lb + 4096 : lb + 7096;
         h = NULL;
         if( TA_MAVP_OpenAndFill( &h, mvSbPrice, mvSbPer, fill, minP, maxP, TA_MAType_SMA,
                                  &beg, &nb, mvSbOut ) != TA_SUCCESS || beg != lb || nb != fill - lb )
         {
            TA_MAVP_Close( h );
            printf( "\nFail: MAVP re-sum OpenAndFill: band=[%d,%d] fill %d\n", minP, maxP, fill );
            return TA_MAVP_STREAM_CALL_FAILED;
         }
         for( i = 0; i < nb; i++ )
         {
            if( !mvSbSame( mvSbOut[i], mvSbBatch[i] ) )
            {
               TA_MAVP_Close( h );
               return mvSbFail( "OpenAndFill", TA_MAType_SMA, minP, maxP, "re-sum",
                                lb + i, mvSbOut[i], mvSbBatch[i] );
            }
            mvSbCompared++;
         }
         for( t = fill; t < n; t++ )
         {
            if( TA_MAVP_Peek( h, mvSbPrice[t], mvSbPer[t], &pk ) != TA_SUCCESS ||
                TA_MAVP_Update( h, mvSbPrice[t], mvSbPer[t], &v ) != TA_SUCCESS )
            {
               TA_MAVP_Close( h );
               return TA_MAVP_STREAM_CALL_FAILED;
            }
            if( !mvSbSame( v, mvSbBatch[t - lb] ) || !mvSbSame( pk, v ) )
            {
               TA_MAVP_Close( h );
               return mvSbFail( mvSbSame( pk, v ) ? "Update after OpenAndFill" : "Peek after OpenAndFill",
                                TA_MAType_SMA, minP, maxP, "re-sum", t,
                                mvSbSame( pk, v ) ? v : pk, mvSbSame( pk, v ) ? mvSbBatch[t - lb] : v );
            }
            mvSbCompared++;
         }
         TA_MAVP_Close( h );
      }

      err = mvSbDrive( TA_MAType_SMA, minP, maxP, "re-sum", n, lb, lb + 1, -1, 0 );
      if( err == TA_TEST_PASS )
         err = mvSbDrive( TA_MAType_SMA, minP, maxP, "re-sum", n, lb, lb + 4095, lb + 8192, 0 );
      if( err == TA_TEST_PASS )
         err = mvSbDrive( TA_MAType_SMA, minP, maxP, "re-sum", n, lb, lb + 8193, -1, 1 );
      if( err == TA_TEST_PASS )
         err = mvSbRide( minP, maxP, lb );
      if( err == TA_TEST_PASS )
         err = mvSbOpenAt( minP, maxP, lb );
      if( err != TA_TEST_PASS )
         return err;
   }

   /* Per band: six legs, each over at least the bars past lb + 8193. */
   if( mvSbCompared - compared < 4L * 6 * ( MV_RS_BARS - 8193 ) )
   {
      printf( "\nFail: MAVP re-sum compared %ld values\n", mvSbCompared - compared );
      return TA_MAVP_RESUM_VACUOUS;
   }
   return TA_TEST_PASS;
}

static ErrorNumber mvStreamBank( void )
{
   static const int bands[][2] = { {1,1}, {2,2}, {1,13}, {2,12}, {2,13}, {2,32}, {2,33}, {2,65} };
   TA_MAVP_Stream *h;
   TA_Real x;
   TA_Integer beg, nb;
   unsigned int seed;
   int b, s, ti, i, n, lb, minP, maxP, nBank, stairLen, p, held;
   ErrorNumber err;
   const char *series;

   /* Two-decimal prices are not dyadic, so a wrong lag cannot cancel out;
    * the flat runs and the rare large prints reach KAMA's and WMA's edge
    * paths. */
   seed = 445;
   x = 100.0;
   for( i = 0; i < MV_SB_MAXN; i++ )
   {
      seed = seed * 1103515245u + 12345u;
      if( i % 1500 < 1460 )
      {
         if( i % 997 == 0 )
            x = x * ( ( i / 997 ) % 2 ? 3.7 : 0.29 );
         else
            x += ( (double)( ( seed >> 8 ) % 201 ) - 100.0 ) / 100.0;
      }
      if( x < 1.0 ) x = 1.0 + (double)( ( seed >> 8 ) % 97 ) / 100.0;
      x = floor( x * 100.0 + 0.5 ) / 100.0;
      mvSbPrice[i] = x;
   }

   mvSbCompared = 0;
   for( ti = 0; ti < mvNbTypes; ti++ )
   for( b = 0; b < (int)( sizeof(bands) / sizeof(bands[0]) ); b++ )
   for( s = 0; s < 2; s++ )
   {
      minP = bands[b][0];
      maxP = bands[b][1];
      nBank = maxP - minP + 1;
      lb = TA_MAVP_Lookback( minP, maxP, mvTypes[ti] );
      if( s == 0 )
      {
         series = "ramp";
         n = lb + 3000;
         for( i = 0; i < n; i++ )
            mvSbPer[i] = minP - 1 + ( i % ( nBank + 2 ) ) + ( i % 3 == 1 ? 0.37 : 0.0 );
      }
      else
      {
         series = "staircase";
         stairLen = 0;
         for( p = minP; p <= maxP; p++ )
            stairLen += 8 * p + 1;
         n = lb + 16 + stairLen;
         if( n > MV_SB_MAXN )
         {
            printf( "\nFail: MAVP stream staircase needs %d bars\n", n );
            return TA_MAVP_STREAM_CALL_FAILED;
         }
         p = minP;
         held = 0;
         for( i = 0; i < n; i++ )
         {
            mvSbPer[i] = p;
            if( i > lb && ++held == 8 * p + 1 && p < maxP )
            {
               p++;
               held = 0;
            }
         }
      }

      if( TA_MAVP( 0, n - 1, mvSbPrice, mvSbPer, minP, maxP, mvTypes[ti],
                   &beg, &nb, mvSbBatch ) != TA_SUCCESS || beg != lb || nb != n - lb )
      {
         printf( "\nFail: MAVP stream batch: type=%d band=[%d,%d] %s\n",
                 (int)mvTypes[ti], minP, maxP, series );
         return TA_MAVP_STREAM_CALL_FAILED;
      }

      h = NULL;
      if( TA_MAVP_OpenAndFill( &h, mvSbPrice, mvSbPer, n, minP, maxP, mvTypes[ti],
                               &beg, &nb, mvSbOut ) != TA_SUCCESS || beg != lb || nb != n - lb )
      {
         TA_MAVP_Close( h );
         printf( "\nFail: MAVP stream OpenAndFill: type=%d band=[%d,%d] %s\n",
                 (int)mvTypes[ti], minP, maxP, series );
         return TA_MAVP_STREAM_CALL_FAILED;
      }
      TA_MAVP_Close( h );
      for( i = 0; i < nb; i++ )
      {
         if( !mvSbSame( mvSbOut[i], mvSbBatch[i] ) )
            return mvSbFail( "OpenAndFill", mvTypes[ti], minP, maxP, series,
                             lb + i, mvSbOut[i], mvSbBatch[i] );
         mvSbCompared++;
      }

      err = mvSbDrive( mvTypes[ti], minP, maxP, series, n, lb, lb + 1, -1, 0 );
      if( err == TA_TEST_PASS )
         err = mvSbDrive( mvTypes[ti], minP, maxP, series, n, lb, lb + 2, -1, 1 );
      if( err == TA_TEST_PASS )
         err = mvSbDrive( mvTypes[ti], minP, maxP, series, n, lb, lb + ( n - lb ) / 3,
                          lb + ( n - lb ) / 2, 0 );
      if( err != TA_TEST_PASS )
         return err;
   }

   /* The widest band, over the types a stream serves without a bank: every
    * bar's period jumps across the band and past both ends. */
   for( b = 0; b < 2; b++ )
   {
      static const double jumps[] = { 2.0, 7.0, 5000.5, 9999.0, 10000.0, 0.5, 1e9 };
      TA_MAType wideType = b == 0 ? TA_MAType_ALMA : TA_MAType_DISABLED;

      minP = b == 0 ? 2 : 1;
      maxP = 10000;
      lb = TA_MAVP_Lookback( minP, maxP, wideType );
      n = lb + 3000;
      for( i = 0; i < n; i++ )
         mvSbPer[i] = jumps[i % (int)( sizeof(jumps) / sizeof(jumps[0]) )];
      if( TA_MAVP( 0, n - 1, mvSbPrice, mvSbPer, minP, maxP, wideType,
                   &beg, &nb, mvSbBatch ) != TA_SUCCESS || beg != lb || nb != n - lb )
      {
         printf( "\nFail: MAVP stream batch: type=%d band=[%d,%d] wide\n",
                 (int)wideType, minP, maxP );
         return TA_MAVP_STREAM_CALL_FAILED;
      }
      h = NULL;
      if( TA_MAVP_OpenAndFill( &h, mvSbPrice, mvSbPer, n, minP, maxP, wideType,
                               &beg, &nb, mvSbOut ) != TA_SUCCESS || beg != lb || nb != n - lb )
      {
         TA_MAVP_Close( h );
         printf( "\nFail: MAVP stream OpenAndFill: type=%d band=[%d,%d] wide\n",
                 (int)wideType, minP, maxP );
         return TA_MAVP_STREAM_CALL_FAILED;
      }
      TA_MAVP_Close( h );
      for( i = 0; i < nb; i++ )
      {
         if( !mvSbSame( mvSbOut[i], mvSbBatch[i] ) )
            return mvSbFail( "OpenAndFill", wideType, minP, maxP, "wide",
                             lb + i, mvSbOut[i], mvSbBatch[i] );
         mvSbCompared++;
      }
      err = mvSbDrive( wideType, minP, maxP, "wide", n, lb, lb + 1, lb + 1500, 1 );
      if( err != TA_TEST_PASS )
         return err;
   }

   if( mvSbCompared < 1000000 )
   {
      printf( "\nFail: MAVP stream compared %ld values\n", mvSbCompared );
      return TA_MAVP_STREAM_VACUOUS;
   }

   /* A history is not checked for finite values, so OpenAndFill over one that
    * holds a NaN and an infinity must equal the batch, NaN for NaN. */
   for( ti = 0; ti < mvNbTypes; ti++ )
   {
      TA_Real keepNaN, keepInf;
      minP = 2;
      maxP = 33;
      lb = TA_MAVP_Lookback( minP, maxP, mvTypes[ti] );
      n = lb + 400;
      for( i = 0; i < n; i++ )
         mvSbPer[i] = minP - 1 + ( i % ( maxP - minP + 3 ) );
      keepNaN = mvSbPrice[lb + 40];
      keepInf = mvSbPrice[lb + 120];
      mvSbPrice[lb + 40] = NAN;
      mvSbPrice[lb + 120] = INFINITY;
      h = NULL;
      if( TA_MAVP( 0, n - 1, mvSbPrice, mvSbPer, minP, maxP, mvTypes[ti],
                   &beg, &nb, mvSbBatch ) != TA_SUCCESS ||
          TA_MAVP_OpenAndFill( &h, mvSbPrice, mvSbPer, n, minP, maxP, mvTypes[ti],
                               &beg, &nb, mvSbOut ) != TA_SUCCESS || nb != n - lb )
      {
         TA_MAVP_Close( h );
         printf( "\nFail: MAVP stream non-finite history: type=%d\n", (int)mvTypes[ti] );
         return TA_MAVP_STREAM_CALL_FAILED;
      }
      TA_MAVP_Close( h );
      mvSbPrice[lb + 40] = keepNaN;
      mvSbPrice[lb + 120] = keepInf;
      for( i = 0; i < nb; i++ )
      {
         if( !mvSbSame( mvSbOut[i], mvSbBatch[i] ) && !( isnan( mvSbOut[i] ) && isnan( mvSbBatch[i] ) ) )
            return mvSbFail( "OpenAndFill over a non-finite history", mvTypes[ti], minP, maxP,
                             "ramp", lb + i, mvSbOut[i], mvSbBatch[i] );
      }
   }
   return TA_TEST_PASS;
}

/* Clamp a raw period value exactly like the implementation does.
 *
 * Clamps in the REAL domain, then narrows -- the same order the implementation
 * uses, and it is load-bearing here rather than cosmetic. Narrowing first is
 * undefined in C for a value the int cannot hold, and on x86 every such value
 * lands on INT_MIN, so a period of 1e18 would clamp to the MINIMUM. Writing the
 * oracle the old way would pin that wrong answer and read as a failure of the
 * implementation.
 */
static int mvClamp( TA_Real raw, int minPeriod, int maxPeriod )
{
   int p;
   if( !(raw >= minPeriod) )
      p = minPeriod;
   else if( raw > maxPeriod )
      p = maxPeriod;
   else
      p = (int)raw;
   return p;
}

/* One shape x {unstable 0, 7}, all MA types, with server verification. */
static ErrorNumber mvRunShapeMatrix( const char *label,
                                     const TA_History *history,
                                     int minPeriod, int maxPeriod )
{
   ErrorNumber errNb;
   int t, u;
   char subLabel[96];

   for( t = 0; t < mvNbTypes; t++ )
   {
      for( u = 0; u <= 1; u++ )
      {
         snprintf( subLabel, sizeof(subLabel), "%s maType=%d unstable=%d",
                   label, (int)mvTypes[t], u ? 7 : 0 );
         errNb = mvOracleCheck( subLabel, history, mvPeriods,
                                minPeriod, maxPeriod, mvTypes[t], u ? 7 : 0,
                                0, MV_DATA_SIZE - 1 );
         if( errNb != TA_TEST_PASS )
            return errNb;
      }
   }
   return TA_TEST_PASS;
}

/* The definitional oracle: MAVP at bar k == TA_MA of that bar's clamped
 * period at bar k, bitwise, plus the shape/in-place/server checks.
 */
static ErrorNumber mvOracleCheck( const char *label,
                                  const TA_History *history,
                                  const TA_Real *periods,
                                  int minPeriod, int maxPeriod,
                                  TA_MAType maType, int unstable,
                                  int startIdx, int endIdx )
{
   TA_RetCode retCode;
   TA_Integer outBegIdx, outNbElement;
   TA_Integer maBegIdx, maNbElement;
   int i, p, lookbackTotal, expectedBegIdx, used;

   TA_SetUnstablePeriod( TA_FUNC_UNST_ALL, unstable );

   for( i = 0; i < MV_BUF_SIZE; i++ )
      mvOut[i] = TA_REAL_MIN;   /* poison: a stale slot cannot pass the oracle */

   retCode = TA_MAVP( startIdx, endIdx, history->close, periods,
                      minPeriod, maxPeriod, maType,
                      &outBegIdx, &outNbElement, mvOut );
   if( retCode != TA_SUCCESS )
   {
      printf( "\nFail: MAVP %s: retCode %d\n", label, (int)retCode );
      return TA_REGTEST_OPTIMIZATION_REF_ERROR;
   }

   /* Shape contract, including the empty-output case. */
   lookbackTotal = TA_MAVP_Lookback( minPeriod, maxPeriod, maType );
   expectedBegIdx = ( startIdx > lookbackTotal ) ? startIdx : lookbackTotal;
   if( expectedBegIdx > endIdx )
   {
      if( outNbElement != 0 || outBegIdx != 0 )
      {
         printf( "\nFail: MAVP %s: expected empty output, got beg=%d nb=%d\n",
                 label, (int)outBegIdx, (int)outNbElement );
         return TA_REGTEST_OPTIMIZATION_REF_ERROR;
      }
      return TA_TEST_PASS;
   }
   if( outBegIdx != expectedBegIdx ||
       outBegIdx + outNbElement - 1 != endIdx )
   {
      printf( "\nFail: MAVP %s: beg=%d nb=%d, expected beg=%d through %d\n",
              label, (int)outBegIdx, (int)outNbElement, expectedBegIdx, endIdx );
      return TA_REGTEST_OPTIMIZATION_REF_ERROR;
   }

   /* Nothing may be written past outNBElement (the poison must survive). */
   for( i = outNbElement; i < MV_BUF_SIZE; i++ )
   {
      if( mvOut[i] != TA_REAL_MIN )
      {
         printf( "\nFail: MAVP %s: wrote %.17g past outNBElement at [%d]\n",
                 label, mvOut[i], i );
         return TA_REGTEST_OPTIMIZATION_REF_ERROR;
      }
   }

   /* Per-bar oracle, one full-range TA_MA call per period in use. */
   for( p = minPeriod; p <= maxPeriod; p++ )
   {
      used = 0;
      for( i = outBegIdx; i <= endIdx && !used; i++ )
         used = ( mvClamp( periods[i], minPeriod, maxPeriod ) == p );
      if( !used )
         continue;

      retCode = TA_MA( outBegIdx, endIdx, history->close, p, maType,
                       &maBegIdx, &maNbElement, mvMA );
      if( retCode != TA_SUCCESS )
      {
         printf( "\nFail: %s: oracle TA_MA(%d) retCode %d\n", label, p, (int)retCode );
         return TA_REGTEST_OPTIMIZATION_REF_ERROR;
      }
      /* The alignment MAVP's output indexing relies on: a smaller period
       * never has a larger lookback (ma_lookback monotone in the period).
       */
      if( maBegIdx != outBegIdx || maNbElement != outNbElement )
      {
         printf( "\nFail: %s: TA_MA(%d) beg=%d nb=%d misaligned with MAVP beg=%d nb=%d"
                 " (ma_lookback monotonicity contract)\n",
                 label, p, (int)maBegIdx, (int)maNbElement,
                 (int)outBegIdx, (int)outNbElement );
         return TA_REGTEST_OPTIMIZATION_REF_ERROR;
      }
      for( i = outBegIdx; i <= endIdx; i++ )
      {
         if( mvClamp( periods[i], minPeriod, maxPeriod ) != p )
            continue;
         if( !( mvOut[i - outBegIdx] == mvMA[i - outBegIdx] ) )
         {
            printf( "\nFail: %s: bar %d (period %d): got %.17g, expected %.17g\n",
                    label, i, p, mvOut[i - outBegIdx], mvMA[i - outBegIdx] );
            return TA_REGTEST_OPTIMIZATION_REF_ERROR;
         }
      }
   }

   /* In-place call (outReal == inReal) must produce the same bits. */
   memcpy( mvInplace, history->close, MV_DATA_SIZE * sizeof(TA_Real) );
   retCode = TA_MAVP( startIdx, endIdx, mvInplace, periods,
                      minPeriod, maxPeriod, maType,
                      &maBegIdx, &maNbElement, mvInplace );
   if( retCode != TA_SUCCESS ||
       maBegIdx != outBegIdx || maNbElement != outNbElement )
   {
      printf( "\nFail: %s: in-place rc=%d beg=%d nb=%d\n",
              label, (int)retCode, (int)maBegIdx, (int)maNbElement );
      return TA_REGTEST_OPTIMIZATION_REF_ERROR;
   }
   for( i = 0; i < outNbElement; i++ )
   {
      if( !( mvInplace[i] == mvOut[i] ) )
      {
         printf( "\nFail: %s: in-place [%d] got %.17g, expected %.17g\n",
                 label, i, mvInplace[i], mvOut[i] );
         return TA_REGTEST_OPTIMIZATION_REF_ERROR;
      }
   }

   /* Cross-language, on every leg. server_verify forwards the current
    * TA_SetUnstablePeriod state to each server before the call
    * (sync_unstable_periods), so the unstable legs verify too: with the
    * forwarding disabled these fail on the EMA-family types, where the
    * unstable period moves outBegIdx (#145).
    */
   if( server_verify_active() )
   {
      ErrorNumber errNb;
      errNb = server_verify( "MAVP", startIdx, endIdx, MV_DATA_SIZE,
                             TA_SUCCESS, outBegIdx, outNbElement,
                             (const TA_Real*[]){ history->close, periods, NULL },
                             (const double[]){ (double)minPeriod, (double)maxPeriod,
                                               (double)maType }, 3,
                             (const TA_Real*[]){ mvOut, NULL }, NULL );
      if( errNb != TA_TEST_PASS )
      {
         printf( "Fail: %s: server verification\n", label );
         return errNb;
      }
   }

   TA_SetUnstablePeriod( TA_FUNC_UNST_ALL, 0 );
   return TA_TEST_PASS;
}

/* Shrinking endIdx must leave every earlier output bit-unchanged: the
 * forward-fill (causality) property MAVP's bounded per-period passes
 * rely on, pinned at the public API for each MAType.
 */
static ErrorNumber mvTruncationCheck( const char *label,
                                      const TA_History *history,
                                      const TA_Real *periods,
                                      int minPeriod, int maxPeriod,
                                      TA_MAType maType )
{
   TA_RetCode retCode;
   TA_Integer begFull, nbFull, begCut, nbCut;
   int i, c, cuts[3];

   retCode = TA_MAVP( 0, MV_DATA_SIZE - 1, history->close, periods,
                      minPeriod, maxPeriod, maType,
                      &begFull, &nbFull, mvOut );
   if( retCode != TA_SUCCESS || nbFull < 3 )
   {
      printf( "\nFail: %s: full call rc=%d nb=%d\n", label, (int)retCode, (int)nbFull );
      return TA_REGTEST_OPTIMIZATION_REF_ERROR;
   }

   cuts[0] = begFull;                          /* single output      */
   cuts[1] = begFull + nbFull / 2;             /* mid-range          */
   cuts[2] = MV_DATA_SIZE - 2;                 /* one bar short      */
   for( c = 0; c < 3; c++ )
   {
      for( i = 0; i < MV_BUF_SIZE; i++ )
         mvOutCut[i] = TA_REAL_MIN;   /* poison: a shorter-than-reported write must not
                                       * compare equal against a previous cut's data */
      retCode = TA_MAVP( 0, cuts[c], history->close, periods,
                         minPeriod, maxPeriod, maType,
                         &begCut, &nbCut, mvOutCut );
      if( retCode != TA_SUCCESS || begCut != begFull ||
          begCut + nbCut - 1 != cuts[c] )
      {
         printf( "\nFail: %s: cut=%d rc=%d beg=%d nb=%d\n",
                 label, cuts[c], (int)retCode, (int)begCut, (int)nbCut );
         return TA_REGTEST_OPTIMIZATION_REF_ERROR;
      }
      for( i = 0; i < nbCut; i++ )
      {
         if( !( mvOutCut[i] == mvOut[i] ) )
         {
            printf( "\nFail: %s: cut=%d [%d] got %.17g, full-range %.17g\n",
                    label, cuts[c], i, mvOutCut[i], mvOut[i] );
            return TA_REGTEST_OPTIMIZATION_REF_ERROR;
         }
      }
   }
   return TA_TEST_PASS;
}

/* TA_S_MAVP against a per-bar TA_S_MA oracle (float inputs, double out). */
static ErrorNumber mvSinglePrecisionCheck( const char *label,
                                           const TA_History *history,
                                           const TA_Real *periods,
                                           int minPeriod, int maxPeriod,
                                           TA_MAType maType )
{
   TA_RetCode retCode;
   TA_Integer outBegIdx, outNbElement;
   TA_Integer maBegIdx, maNbElement;
   int i, p, used;

   for( i = 0; i < MV_DATA_SIZE; i++ )
   {
      mvPriceS[i] = (float)history->close[i];
      mvPeriodsS[i] = (float)periods[i];
   }
   for( i = 0; i < MV_BUF_SIZE; i++ )
      mvOut[i] = TA_REAL_MIN;

   retCode = TA_S_MAVP( 0, MV_DATA_SIZE - 1, mvPriceS, mvPeriodsS,
                        minPeriod, maxPeriod, maType,
                        &outBegIdx, &outNbElement, mvOut );
   if( retCode != TA_SUCCESS )
   {
      printf( "\nFail: %s: retCode %d\n", label, (int)retCode );
      return TA_REGTEST_OPTIMIZATION_REF_ERROR;
   }

   for( p = minPeriod; p <= maxPeriod; p++ )
   {
      used = 0;
      for( i = outBegIdx; i < MV_DATA_SIZE && !used; i++ )
         used = ( mvClamp( (TA_Real)mvPeriodsS[i], minPeriod, maxPeriod ) == p );
      if( !used )
         continue;

      retCode = TA_S_MA( outBegIdx, MV_DATA_SIZE - 1, mvPriceS, p, maType,
                         &maBegIdx, &maNbElement, mvMA );
      if( retCode != TA_SUCCESS || maBegIdx != outBegIdx )
      {
         printf( "\nFail: %s: oracle TA_S_MA(%d) rc=%d beg=%d\n",
                 label, p, (int)retCode, (int)maBegIdx );
         return TA_REGTEST_OPTIMIZATION_REF_ERROR;
      }
      for( i = outBegIdx; i < MV_DATA_SIZE; i++ )
      {
         if( mvClamp( (TA_Real)mvPeriodsS[i], minPeriod, maxPeriod ) != p )
            continue;
         if( !( mvOut[i - outBegIdx] == mvMA[i - outBegIdx] ) )
         {
            printf( "\nFail: %s: bar %d (period %d): got %.17g, expected %.17g\n",
                    label, i, p, mvOut[i - outBegIdx], mvMA[i - outBegIdx] );
            return TA_REGTEST_OPTIMIZATION_REF_ERROR;
         }
      }
   }
   return TA_TEST_PASS;
}
