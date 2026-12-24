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
 *  MMDDYY BY   Description
 *  -------------------------------------------------------------------
 *  112400 MF    First version.
 *  031707 MF    Add TA_MAVP tests.
 *  082326 MF,CC KAMA's flat-window efficiency ratio, pinned (#253).
 *  121526 MF,CC SMA's window re-sum every 1024 outputs, against the exact
 *               mean (#690).
 *  121726 MF,CC An SMA stream opened on a re-sum count, in every language
 *               (#690).
 *  121926 MF,CC The re-sum interval's 4096-output floor; every period
 *               replayed whole (#690).
 *  122026 MF,CC SMA opened between two re-sums; every server Peeks before
 *               each Update (#690).
 */

/* Description:
 *     Test all MA (Moving Average) functions.
 */

/**** Headers ****/
#include <stdio.h>
#include <string.h>

#include <math.h>
#include <float.h>

#include "ta_test_priv.h"
#include "ta_test_func.h"
#include "ta_test_reference.h"
#include "ta_utility.h"
#include "ta_memory.h"
#include "server_verify.h"
#include "../../ta_alloc_check.h"

/**** External functions declarations. ****/
/* None */

/**** External variables declarations. ****/
/* None */

/**** Global variables definitions.    ****/
/* None */

/**** Local declarations.              ****/
typedef enum {
  TA_ANY_MA_TEST,
  TA_MAMA_TEST,
  TA_FAMA_TEST
} TA_TestId;


typedef struct
{
   TA_Integer doRangeTestFlag;
   TA_TestId  id;

   TA_Integer unstablePeriod;

   TA_Integer startIdx;
   TA_Integer endIdx;
   TA_Integer optInTimePeriod;
   TA_Integer optInMAType_1;

   TA_RetCode expectedRetCode;

   TA_Integer oneOfTheExpectedOutRealIndex;
   TA_Real    oneOfTheExpectedOutReal;

   TA_Integer expectedBegIdx;
   TA_Integer expectedNbElement;
} TA_Test;

typedef struct
{
   const TA_Test *test;
   const TA_Real *close;
   const TA_Real *mavpPeriod;
   int   testMAVP; /* Boolean */
} TA_RangeTestParam;

/**** Local functions declarations.    ****/
static ErrorNumber do_test_ma( const TA_History *history,
                               const TA_Test *test,
							   int testMAVP /* Boolean */ );

/**** Local variables definitions.     ****/

static TA_Test tableTest[] =
{
   /************/
   /*  T3 TEST */
   /************/
   { 1, TA_ANY_MA_TEST, 0, 0, 251, 5, TA_MAType_T3, TA_SUCCESS,      0,  85.73, 24,  252-24  }, /* First Value */
   { 0, TA_ANY_MA_TEST, 0, 0, 251, 5, TA_MAType_T3, TA_SUCCESS,      1,  84.37, 24,  252-24  },
   { 0, TA_ANY_MA_TEST, 0, 0, 251, 5, TA_MAType_T3, TA_SUCCESS, 252-26, 109.03, 24,  252-24  },
   { 0, TA_ANY_MA_TEST, 0, 0, 251, 5, TA_MAType_T3, TA_SUCCESS, 252-25, 108.88, 24,  252-24  }, /* Last Value */

   /***************/
   /*  TRIMA TEST */
   /***************/
   { 1, TA_ANY_MA_TEST, 0, 0, 251, 10, TA_MAType_TRIMA, TA_SUCCESS,      0,  93.6043, 9,  252-9  }, /* First Value */
   { 0, TA_ANY_MA_TEST, 0, 0, 251, 10, TA_MAType_TRIMA, TA_SUCCESS,      1,  93.4252, 9,  252-9  },
   { 0, TA_ANY_MA_TEST, 0, 0, 251, 10, TA_MAType_TRIMA, TA_SUCCESS, 252-11, 109.1850, 9,  252-9  },
   { 0, TA_ANY_MA_TEST, 0, 0, 251, 10, TA_MAType_TRIMA, TA_SUCCESS, 252-10, 109.1407, 9,  252-9  }, /* Last Value */

   { 1, TA_ANY_MA_TEST, 0, 0, 251,  9, TA_MAType_TRIMA, TA_SUCCESS,     0,   93.8176,  8,  252-8  }, /* First Value */
   { 0, TA_ANY_MA_TEST, 0, 0, 251,  9, TA_MAType_TRIMA, TA_SUCCESS, 252-9,  109.1312,  8,  252-8  }, /* Last Value */

   { 1, TA_ANY_MA_TEST, 0, 0, 251, 12, TA_MAType_TRIMA, TA_SUCCESS,      0,  93.5329, 11,  252-11  }, /* First Value */
   { 0, TA_ANY_MA_TEST, 0, 0, 251, 12, TA_MAType_TRIMA, TA_SUCCESS, 252-12, 109.1157, 11,  252-11  }, /* Last Value */



   /*************
    * MAMA TEST *
    *************/
   { 1,   TA_MAMA_TEST, 0, 0, 251, 10, TA_MAType_MAMA, TA_SUCCESS, 0,       85.3643, 32, 252-32 }, /* First Value */
   { 0,   TA_MAMA_TEST, 0, 0, 251, 10, TA_MAType_MAMA, TA_SUCCESS, 252-33, 110.1116, 32, 252-32 }, /* Last Value */

   { 0,   TA_FAMA_TEST, 0, 0, 251, 10, TA_MAType_MAMA, TA_SUCCESS, 0,         81.88, 32, 252-32 }, /* First Value */
   { 0,   TA_FAMA_TEST, 0, 0, 251, 10, TA_MAType_MAMA, TA_SUCCESS, 252-33,   108.82, 32, 252-32 }, /* Last Value */

   { 0, TA_ANY_MA_TEST, 0, 0, 251, 10, TA_MAType_MAMA, TA_SUCCESS, 0,       85.3643, 32, 252-32 }, /* First Value */
   { 0, TA_ANY_MA_TEST, 0, 0, 251, 10, TA_MAType_MAMA, TA_SUCCESS, 252-33, 110.1116, 32, 252-32 }, /* Last Value */

   /***************************/
   /*  KAMA TEST              */
   /***************************/

   /* No output value. */
   { 0, TA_ANY_MA_TEST, 0, 1, 1,  14, TA_MAType_KAMA, TA_SUCCESS, 0, 0, 0, 0},
#ifndef TA_FUNC_NO_RANGE_CHECK
   { 0, TA_ANY_MA_TEST, 0, 0, 251,  0, TA_MAType_KAMA, TA_BAD_PARAM, 0, 0, 0, 0 },
#endif

   /* Test with period 10 */
   { 1, TA_ANY_MA_TEST, 0, 0, 251, 10, TA_MAType_KAMA, TA_SUCCESS,   0,  92.6575, 10, 252-10 }, /* First Value */
   { 0, TA_ANY_MA_TEST, 0, 0, 251, 10, TA_MAType_KAMA, TA_SUCCESS,   1,  92.7783, 10, 252-10 },
   { 0, TA_ANY_MA_TEST, 0, 0, 251, 10, TA_MAType_KAMA, TA_SUCCESS, 252-11, 109.294, 10, 252-10 }, /* Last Value */


   /*****************/
   /*   SMA TEST    */
   /*****************/

#ifndef TA_FUNC_NO_RANGE_CHECK
   /* Test with invalid parameters */
   { 0, TA_ANY_MA_TEST, 0, 0, 251, -1, TA_MAType_SMA, TA_BAD_PARAM,  0,   0,  0,  0 },
#endif

   /* Test suppose to succeed. */
   { 1, TA_ANY_MA_TEST, 0, 0, 251,  2, TA_MAType_SMA, TA_SUCCESS,   0,   93.15,  1,  252-1  }, /* First Value */
   { 0, TA_ANY_MA_TEST, 0, 0, 251,  2, TA_MAType_SMA, TA_SUCCESS,   1,   94.59,  1,  252-1  },
   { 0, TA_ANY_MA_TEST, 0, 0, 251,  2, TA_MAType_SMA, TA_SUCCESS,   2,   94.73,  1,  252-1  },
   { 0, TA_ANY_MA_TEST, 0, 0, 251,  2, TA_MAType_SMA, TA_SUCCESS, 250,  108.31,  1,  252-1  }, /* Last Value */

   { 1, TA_ANY_MA_TEST, 0, 0, 251, 30, TA_MAType_SMA, TA_SUCCESS,   0,  90.42,  29,  252-29 }, /* First Value */
   { 0, TA_ANY_MA_TEST, 0, 0, 251, 30, TA_MAType_SMA, TA_SUCCESS,   1,  90.21,  29,  252-29 },
   { 0, TA_ANY_MA_TEST, 0, 0, 251, 30, TA_MAType_SMA, TA_SUCCESS,   2,  89.96,  29,  252-29 },
   { 0, TA_ANY_MA_TEST, 0, 0, 251, 30, TA_MAType_SMA, TA_SUCCESS,  29,  87.12,  29,  252-29 },
   { 0, TA_ANY_MA_TEST, 0, 0, 251, 30, TA_MAType_SMA, TA_SUCCESS, 221, 107.95,  29,  252-29 },
   { 0, TA_ANY_MA_TEST, 0, 0, 251, 30, TA_MAType_SMA, TA_SUCCESS, 222, 108.42,  29,  252-29 }, /* Last Value */

   /*******************************/
   /*   WMA TEST                  */
   /*******************************/

#ifndef TA_FUNC_NO_RANGE_CHECK
   /* No output value. */
   { 0, TA_ANY_MA_TEST, 0, 0, 251,  0, TA_MAType_WMA, TA_BAD_PARAM, 0, 0, 0, 0 },
#endif

   /* One value tests. */
   { 0, TA_ANY_MA_TEST, 0, 2,   2,  2, TA_MAType_WMA, TA_SUCCESS,   0,  94.52,   2, 1 },

   /* Misc tests: period 2, 30 */

   { 1, TA_ANY_MA_TEST, 0, 0, 251,  2, TA_MAType_WMA, TA_SUCCESS,   0,   93.71,  1,  252-1  }, /* First Value */
   { 0, TA_ANY_MA_TEST, 0, 0, 251,  2, TA_MAType_WMA, TA_SUCCESS,   1,   94.52,  1,  252-1  },
   { 0, TA_ANY_MA_TEST, 0, 0, 251,  2, TA_MAType_WMA, TA_SUCCESS,   2,   94.85,  1,  252-1  },
   { 0, TA_ANY_MA_TEST, 0, 0, 251,  2, TA_MAType_WMA, TA_SUCCESS, 250,  108.16,  1,  252-1  }, /* Last Value */

   { 1, TA_ANY_MA_TEST, 0, 0, 251, 30, TA_MAType_WMA, TA_SUCCESS,   0,  88.567,  29,  252-29 }, /* First Value */
   { 0, TA_ANY_MA_TEST, 0, 0, 251, 30, TA_MAType_WMA, TA_SUCCESS,   1,  88.233,  29,  252-29 },
   { 0, TA_ANY_MA_TEST, 0, 0, 251, 30, TA_MAType_WMA, TA_SUCCESS,   2,  88.034,  29,  252-29 },
   { 0, TA_ANY_MA_TEST, 0, 0, 251, 30, TA_MAType_WMA, TA_SUCCESS,  29,  87.191,  29,  252-29 },
   { 0, TA_ANY_MA_TEST, 0, 0, 251, 30, TA_MAType_WMA, TA_SUCCESS, 221, 109.3466, 29,  252-29 },
   { 0, TA_ANY_MA_TEST, 0, 0, 251, 30, TA_MAType_WMA, TA_SUCCESS, 222, 109.3413, 29,  252-29 }, /* Last Value */

   /* No output value at period 14. */
   { 0, TA_ANY_MA_TEST, 0, 1, 1,  14, TA_MAType_WMA, TA_SUCCESS, 0, 0, 0, 0},

   /*******************************/
   /*   EMA TEST                  */
   /*******************************/

   /* No output value. */
   { 0, TA_ANY_MA_TEST, 0, 1, 1,  14, TA_MAType_EMA, TA_SUCCESS, 0, 0, 0, 0},
#ifndef TA_FUNC_NO_RANGE_CHECK
   { 0, TA_ANY_MA_TEST, 0, 0, 251,  0, TA_MAType_EMA, TA_BAD_PARAM, 0, 0, 0, 0 },
#endif

   /* Misc tests: period 2, 10 */
   { 1, TA_ANY_MA_TEST, 0, 0, 251,  2, TA_MAType_EMA, TA_SUCCESS,   0,  93.15, 1, 251 }, /* First Value */
   { 0, TA_ANY_MA_TEST, 0, 0, 251,  2, TA_MAType_EMA, TA_SUCCESS,   1,  93.96, 1, 251 },
   { 0, TA_ANY_MA_TEST, 0, 0, 251,  2, TA_MAType_EMA, TA_SUCCESS, 250, 108.21, 1, 251 }, /* Last Value */

   { 1, TA_ANY_MA_TEST, 0, 0, 251,  10, TA_MAType_EMA, TA_SUCCESS,    0,  93.22,  9, 243 }, /* First Value */
   { 0, TA_ANY_MA_TEST, 0, 0, 251,  10, TA_MAType_EMA, TA_SUCCESS,    1,  93.75,  9, 243 },
   { 0, TA_ANY_MA_TEST, 0, 0, 251,  10, TA_MAType_EMA, TA_SUCCESS,   20,  86.46,  9, 243 },
   { 0, TA_ANY_MA_TEST, 0, 0, 251,  10, TA_MAType_EMA, TA_SUCCESS,  242, 108.97,  9, 243 }, /* Last Value */

   /* Test with 1 unstable price bar. Test for period 2, 10 */
   { 1, TA_ANY_MA_TEST, 1, 0, 251,  2, TA_MAType_EMA, TA_SUCCESS,   0,  93.969, 1+1, 251-1 }, /* First Value */
   { 0, TA_ANY_MA_TEST, 1, 0, 251,  2, TA_MAType_EMA, TA_SUCCESS,   1,  94.720, 1+1, 251-1 },
   { 0, TA_ANY_MA_TEST, 1, 0, 251,  2, TA_MAType_EMA, TA_SUCCESS, 250-1, 108.216, 1+1, 251-1 }, /* Last Value */

   { 1, TA_ANY_MA_TEST, 1, 0, 251,  10, TA_MAType_EMA, TA_SUCCESS,    0,  93.753,  9+1, 243-1 }, /* First Value */
   { 0, TA_ANY_MA_TEST, 1, 0, 251,  10, TA_MAType_EMA, TA_SUCCESS,    1,  94.389,  9+1, 243-1 },
   { 0, TA_ANY_MA_TEST, 1, 0, 251,  10, TA_MAType_EMA, TA_SUCCESS,   20,  86.243,  9+1, 243-1 },
   { 0, TA_ANY_MA_TEST, 1, 0, 251,  10, TA_MAType_EMA, TA_SUCCESS, 242-1, 108.975,  9+1, 243-1 }, /* Last Value */

   /* Test with 2 unstable price bar. Test for period 2, 10 */
   { 0, TA_ANY_MA_TEST, 2, 0, 251,  2, TA_MAType_EMA, TA_SUCCESS,   0,  94.720, 1+2, 251-2 }, /* First Value */
   { 0, TA_ANY_MA_TEST, 2, 0, 251,  2, TA_MAType_EMA, TA_SUCCESS,   1,  94.093, 1+2, 251-2 },
   { 0, TA_ANY_MA_TEST, 2, 0, 251,  2, TA_MAType_EMA, TA_SUCCESS, 250-2, 108.216, 1+2, 251-2 }, /* Last Value */

   { 0, TA_ANY_MA_TEST, 2, 0, 251,  10, TA_MAType_EMA, TA_SUCCESS,    0,  94.389,  9+2, 243-2 }, /* First Value */
   { 0, TA_ANY_MA_TEST, 2, 0, 251,  10, TA_MAType_EMA, TA_SUCCESS,    1,  95.136,  9+2, 243-2 },
   { 0, TA_ANY_MA_TEST, 2, 0, 251,  10, TA_MAType_EMA, TA_SUCCESS,   20,  86.403,  9+2, 243-2 },
   { 0, TA_ANY_MA_TEST, 2, 0, 251,  10, TA_MAType_EMA, TA_SUCCESS,  242-2, 108.975,  9+2, 243-2 }, /* Last Value */

   /* Last 3 value with 1 unstable, period 10 */
   { 0, TA_ANY_MA_TEST, 1, 249, 251,  10, TA_MAType_EMA, TA_SUCCESS,   1, 109.017, 249, 3 },
   { 0, TA_ANY_MA_TEST, 1, 249, 251,  10, TA_MAType_EMA, TA_SUCCESS,   2, 108.809, 249, 3 },

   /* Last 3 value with 2 unstable, period 10 */
   { 0, TA_ANY_MA_TEST, 2, 249, 251,  10, TA_MAType_EMA, TA_SUCCESS,   2, 108.875, 249, 3 },

   /* Last 3 value with 3 unstable, period 10 */
   { 0, TA_ANY_MA_TEST, 3, 249, 251,  10, TA_MAType_EMA, TA_SUCCESS,   2, 108.902, 249, 3 },

   /******************/
   /*  DEMA TEST     */
   /******************/

   /* No output value. */
   { 0, TA_ANY_MA_TEST, 0, 1, 1,  14, TA_MAType_DEMA, TA_SUCCESS, 0, 0, 0, 0},
#ifndef TA_FUNC_NO_RANGE_CHECK
   { 0, TA_ANY_MA_TEST, 0, 0, 251,  0, TA_MAType_DEMA, TA_BAD_PARAM, 0, 0, 0, 0 },
#endif

   /* Test with period 14 */
   { 0, TA_ANY_MA_TEST, 0, 0, 251, 14, TA_MAType_DEMA, TA_SUCCESS,   0,  83.096, 26, 252-26 }, /* First Value */
   { 0, TA_ANY_MA_TEST, 0, 0, 251, 14, TA_MAType_DEMA, TA_SUCCESS,   1,  84.168, 26, 252-26 },
   { 0, TA_ANY_MA_TEST, 0, 0, 251, 14, TA_MAType_DEMA, TA_SUCCESS, 252-27, 109.468, 26, 252-26 }, /* Last Value */

   /* Test with 1 unstable price bar. Test for period 2, 14 */
   { 1, TA_ANY_MA_TEST, 1, 0, 251,  2, TA_MAType_DEMA, TA_SUCCESS,   0,  94.010, 4, 252-4 }, /* First Value */
   { 0, TA_ANY_MA_TEST, 1, 0, 251,  2, TA_MAType_DEMA, TA_SUCCESS,   1,  94.538, 4, 252-4 },
   { 0, TA_ANY_MA_TEST, 1, 0, 251,  2, TA_MAType_DEMA, TA_SUCCESS, 252-5, 107.940, 4, 252-4 }, /* Last Value */

   { 1, TA_ANY_MA_TEST, 1, 0, 251,  14, TA_MAType_DEMA, TA_SUCCESS,    0,  84.323,  (13*2)+2, 252-((13*2)+2) }, /* First Value */
   { 0, TA_ANY_MA_TEST, 1, 0, 251,  14, TA_MAType_DEMA, TA_SUCCESS,    1,  84.466,  (13*2)+2, 252-((13*2)+2) },
   { 0, TA_ANY_MA_TEST, 1, 0, 251,  14, TA_MAType_DEMA, TA_SUCCESS,    2,  84.356,  (13*2)+2, 252-((13*2)+2) },
   { 0, TA_ANY_MA_TEST, 1, 0, 251,  14, TA_MAType_DEMA, TA_SUCCESS,    3,  84.756,  (13*2)+2, 252-((13*2)+2) },
   { 0, TA_ANY_MA_TEST, 1, 0, 251,  14, TA_MAType_DEMA, TA_SUCCESS,   20,  89.802,  (13*2)+2, 252-((13*2)+2) },
   { 0, TA_ANY_MA_TEST, 1, 0, 251,  14, TA_MAType_DEMA, TA_SUCCESS, 252-((13*2)+2+1), 109.4676, (13*2)+2, 252-((13*2)+2) }, /* Last Value */

   /******************/
   /*  TEMA TEST     */
   /******************/
   /* No output value. */
   { 0, TA_ANY_MA_TEST, 0, 1, 1,  14, TA_MAType_TEMA, TA_SUCCESS, 0, 0, 0, 0},
#ifndef TA_FUNC_NO_RANGE_CHECK
   { 0, TA_ANY_MA_TEST, 0, 0, 251,  0, TA_MAType_TEMA, TA_BAD_PARAM, 0, 0, 0, 0 },
#endif

   /* Test with period 14 */
   { 1, TA_ANY_MA_TEST, 0, 0, 251, 14, TA_MAType_TEMA, TA_SUCCESS,   0,  84.863, 39, 252-39 }, /* First Value */
   { 0, TA_ANY_MA_TEST, 0, 0, 251, 14, TA_MAType_TEMA, TA_SUCCESS,   1,  84.225, 39, 252-39 },
   { 0, TA_ANY_MA_TEST, 0, 0, 251, 14, TA_MAType_TEMA, TA_SUCCESS, 252-40, 108.419, 39, 252-39 }, /* Last Value */
};

#define NB_TEST (sizeof(tableTest)/sizeof(TA_Test))

/* The TA_COMPATIBILITY_METASTOCK rows of 0.7.1, run under
 * TA_EMAVariation_FIRST_BAR_SEED with their values unchanged. SMA and WMA
 * carry no EMA stage, so their rows are the default's. */
static TA_Test tableFirstBarSeed[] =
{
   { 1, TA_ANY_MA_TEST, 0, 0, 251,  2, TA_MAType_SMA, TA_SUCCESS,   0,   93.15,  1,  252-1  }, /* First Value */
   { 0, TA_ANY_MA_TEST, 0, 0, 251,  2, TA_MAType_SMA, TA_SUCCESS,   1,   94.59,  1,  252-1  },
   { 0, TA_ANY_MA_TEST, 0, 0, 251,  2, TA_MAType_SMA, TA_SUCCESS,   2,   94.73,  1,  252-1  },
   { 0, TA_ANY_MA_TEST, 0, 0, 251,  2, TA_MAType_SMA, TA_SUCCESS, 250,  108.31,  1,  252-1  }, /* Last Value */
   { 1, TA_ANY_MA_TEST, 0, 0, 251, 30, TA_MAType_SMA, TA_SUCCESS,   0,  90.42,  29,  252-29 }, /* First Value */
   { 0, TA_ANY_MA_TEST, 0, 0, 251, 30, TA_MAType_SMA, TA_SUCCESS,   1,  90.21,  29,  252-29 },
   { 0, TA_ANY_MA_TEST, 0, 0, 251, 30, TA_MAType_SMA, TA_SUCCESS,   2,  89.96,  29,  252-29 },
   { 0, TA_ANY_MA_TEST, 0, 0, 251, 30, TA_MAType_SMA, TA_SUCCESS,  29,  87.12,  29,  252-29 },
   { 0, TA_ANY_MA_TEST, 0, 0, 251, 30, TA_MAType_SMA, TA_SUCCESS, 221, 107.95,  29,  252-29 },
   { 0, TA_ANY_MA_TEST, 0, 0, 251, 30, TA_MAType_SMA, TA_SUCCESS, 222, 108.42,  29,  252-29 }, /* Last Value */
   { 0, TA_ANY_MA_TEST, 0, 1, 1,  14, TA_MAType_WMA, TA_SUCCESS, 0, 0, 0, 0},
#ifndef TA_FUNC_NO_RANGE_CHECK
   { 0, TA_ANY_MA_TEST, 0, 0, 251,  0, TA_MAType_WMA, TA_BAD_PARAM, 0, 0, 0, 0 },
#endif
   { 0, TA_ANY_MA_TEST, 0, 2,   2,  2, TA_MAType_WMA, TA_SUCCESS,   0,  94.52,   2, 1 },
   { 1, TA_ANY_MA_TEST, 0, 0, 251,  2, TA_MAType_WMA, TA_SUCCESS,   0,   93.71,  1,  252-1  }, /* First Value */
   { 0, TA_ANY_MA_TEST, 0, 0, 251,  2, TA_MAType_WMA, TA_SUCCESS,   1,   94.52,  1,  252-1  },
   { 0, TA_ANY_MA_TEST, 0, 0, 251,  2, TA_MAType_WMA, TA_SUCCESS,   2,   94.85,  1,  252-1  },
   { 0, TA_ANY_MA_TEST, 0, 0, 251,  2, TA_MAType_WMA, TA_SUCCESS, 250,  108.16,  1,  252-1  }, /* Last Value */
   { 1, TA_ANY_MA_TEST, 0, 0, 251, 30, TA_MAType_WMA, TA_SUCCESS,   0,  88.567,  29,  252-29 }, /* First Value */
   { 0, TA_ANY_MA_TEST, 0, 0, 251, 30, TA_MAType_WMA, TA_SUCCESS,   1,  88.233,  29,  252-29 },
   { 0, TA_ANY_MA_TEST, 0, 0, 251, 30, TA_MAType_WMA, TA_SUCCESS,   2,  88.034,  29,  252-29 },
   { 0, TA_ANY_MA_TEST, 0, 0, 251, 30, TA_MAType_WMA, TA_SUCCESS,  29,  87.191,  29,  252-29 },
   { 0, TA_ANY_MA_TEST, 0, 0, 251, 30, TA_MAType_WMA, TA_SUCCESS, 221, 109.3466, 29,  252-29 },
   { 0, TA_ANY_MA_TEST, 0, 0, 251, 30, TA_MAType_WMA, TA_SUCCESS, 222, 109.3413, 29,  252-29 }, /* Last Value */
   { 0, TA_ANY_MA_TEST, 0, 1, 1,  14, TA_MAType_EMA, TA_SUCCESS, 0, 0, 0, 0},
#ifndef TA_FUNC_NO_RANGE_CHECK
   { 0, TA_ANY_MA_TEST, 0, 0, 251,  0, TA_MAType_EMA, TA_BAD_PARAM, 0, 0, 0, 0 },
#endif
   { 1, TA_ANY_MA_TEST, 1, 0, 251,  2, TA_MAType_EMA, TA_SUCCESS,   0,  94.15, 1+1, 251-1 }, /* First Value */
   { 0, TA_ANY_MA_TEST, 1, 0, 251,  2, TA_MAType_EMA, TA_SUCCESS,   1,  94.78, 1+1, 251-1 },
   { 0, TA_ANY_MA_TEST, 1, 0, 251,  2, TA_MAType_EMA, TA_SUCCESS, 250-1, 108.21, 1+1, 251-1 }, /* Last Value */
   { 1, TA_ANY_MA_TEST, 1, 0, 251,  10, TA_MAType_EMA, TA_SUCCESS,    0,  93.24,  9+1, 243-1 }, /* First Value */
   { 0, TA_ANY_MA_TEST, 1, 0, 251,  10, TA_MAType_EMA, TA_SUCCESS,    1,  93.97,  9+1, 243-1 },
   { 0, TA_ANY_MA_TEST, 1, 0, 251,  10, TA_MAType_EMA, TA_SUCCESS,   20,  86.23,  9+1, 243-1 },
   { 0, TA_ANY_MA_TEST, 1, 0, 251,  10, TA_MAType_EMA, TA_SUCCESS, 242-1, 108.97,  9+1, 243-1 }, /* Last Value */
   { 0, TA_ANY_MA_TEST, 2, 0, 251,  2, TA_MAType_EMA, TA_SUCCESS,   0,  94.78, 1+2, 251-2 }, /* First Value */
   { 0, TA_ANY_MA_TEST, 2, 0, 251,  2, TA_MAType_EMA, TA_SUCCESS,   1,  94.11, 1+2, 251-2 },
   { 0, TA_ANY_MA_TEST, 2, 0, 251,  2, TA_MAType_EMA, TA_SUCCESS, 250-2, 108.21, 1+2, 251-2 }, /* Last Value */
   { 0, TA_ANY_MA_TEST, 2, 0, 251,  10, TA_MAType_EMA, TA_SUCCESS,    0,  93.97,  9+2, 243-2 }, /* First Value */
   { 0, TA_ANY_MA_TEST, 2, 0, 251,  10, TA_MAType_EMA, TA_SUCCESS,    1,  94.79,  9+2, 243-2 },
   { 0, TA_ANY_MA_TEST, 2, 0, 251,  10, TA_MAType_EMA, TA_SUCCESS,   20,  86.39,  9+2, 243-2 },
   { 0, TA_ANY_MA_TEST, 2, 0, 251,  10, TA_MAType_EMA, TA_SUCCESS,  242-2, 108.97,  9+2, 243-2 }, /* Last Value */
   { 0, TA_ANY_MA_TEST, 1, 249, 251,  10, TA_MAType_EMA, TA_SUCCESS,   1, 109.22, 249, 3 },
   { 0, TA_ANY_MA_TEST, 1, 249, 251,  10, TA_MAType_EMA, TA_SUCCESS,   2, 108.97, 249, 3 },
   { 0, TA_ANY_MA_TEST, 2, 249, 251,  10, TA_MAType_EMA, TA_SUCCESS,   2, 108.97, 249, 3 },
   { 0, TA_ANY_MA_TEST, 3, 249, 251,  10, TA_MAType_EMA, TA_SUCCESS,   2, 108.97, 249, 3 },
   { 0, TA_ANY_MA_TEST, 0, 1, 1,  14, TA_MAType_DEMA, TA_SUCCESS, 0, 0, 0, 0},
#ifndef TA_FUNC_NO_RANGE_CHECK
   { 0, TA_ANY_MA_TEST, 0, 0, 251,  0, TA_MAType_DEMA, TA_BAD_PARAM, 0, 0, 0, 0 },
#endif
   { 0, TA_ANY_MA_TEST, 0, 0, 251, 14, TA_MAType_DEMA, TA_SUCCESS,   0,  83.785, 26, 252-26 }, /* First Value */
   { 0, TA_ANY_MA_TEST, 0, 0, 251, 14, TA_MAType_DEMA, TA_SUCCESS,   1,  84.768, 26, 252-26 },
   { 0, TA_ANY_MA_TEST, 0, 0, 251, 14, TA_MAType_DEMA, TA_SUCCESS, 252-27, 109.467, 26, 252-26 }, /* Last Value */
   { 1, TA_ANY_MA_TEST, 1, 0, 251,  2, TA_MAType_DEMA, TA_SUCCESS,   0,  93.960, 4, 252-4 }, /* First Value */
   { 0, TA_ANY_MA_TEST, 1, 0, 251,  2, TA_MAType_DEMA, TA_SUCCESS,   1,  94.522, 4, 252-4 },
   { 0, TA_ANY_MA_TEST, 1, 0, 251,  2, TA_MAType_DEMA, TA_SUCCESS, 252-5, 107.94, 4, 252-4 }, /* Last Value */
   { 1, TA_ANY_MA_TEST, 1, 0, 251,  14, TA_MAType_DEMA, TA_SUCCESS,    0,  84.91,  (13*2)+2, 252-((13*2)+2) }, /* First Value */
   { 0, TA_ANY_MA_TEST, 1, 0, 251,  14, TA_MAType_DEMA, TA_SUCCESS,    1,  84.97,  (13*2)+2, 252-((13*2)+2) },
   { 0, TA_ANY_MA_TEST, 1, 0, 251,  14, TA_MAType_DEMA, TA_SUCCESS,    2,  84.80,  (13*2)+2, 252-((13*2)+2) },
   { 0, TA_ANY_MA_TEST, 1, 0, 251,  14, TA_MAType_DEMA, TA_SUCCESS,    3,  85.14,  (13*2)+2, 252-((13*2)+2) },
   { 0, TA_ANY_MA_TEST, 1, 0, 251,  14, TA_MAType_DEMA, TA_SUCCESS,   20,  89.83,  (13*2)+2, 252-((13*2)+2) },
   { 0, TA_ANY_MA_TEST, 1, 0, 251,  14, TA_MAType_DEMA, TA_SUCCESS, 252-((13*2)+2+1), 109.4676, (13*2)+2, 252-((13*2)+2) }, /* Last Value */
   { 0, TA_ANY_MA_TEST, 0, 1, 1,  14, TA_MAType_TEMA, TA_SUCCESS, 0, 0, 0, 0},
#ifndef TA_FUNC_NO_RANGE_CHECK
   { 0, TA_ANY_MA_TEST, 0, 0, 251,  0, TA_MAType_TEMA, TA_BAD_PARAM, 0, 0, 0, 0 },
#endif
   { 1, TA_ANY_MA_TEST, 0, 0, 251, 14, TA_MAType_TEMA, TA_SUCCESS,   0,  84.721, 39, 252-39 }, /* First Value */
   { 0, TA_ANY_MA_TEST, 0, 0, 251, 14, TA_MAType_TEMA, TA_SUCCESS,   1,  84.089, 39, 252-39 },
   { 0, TA_ANY_MA_TEST, 0, 0, 251, 14, TA_MAType_TEMA, TA_SUCCESS, 252-40, 108.418, 39, 252-39 }, /* Last Value */
};

#define NB_TEST_FIRST_BAR_SEED (sizeof(tableFirstBarSeed)/sizeof(TA_Test))

/**** Global functions definitions.   ****/
/* KAMA's efficiency ratio on a window that has stopped moving.
 *
 * The ratio is |price(t)-price(t-n)| / (sum of the |1-day changes|), a 0/0 when
 * nothing moved, and TA-Lib has always answered 1 there -- the fastest
 * adaptation, so a market that has gone quiet is caught up to rather than
 * tracked from a distance. It used to reach that answer through TA_IS_ZERO on
 * the denominator, an absolute band on a sum of price changes, which #253
 * replaced with an exact count of flat bars.
 *
 * Nothing else in the suite can see the difference: the two answers only differ
 * on a window that is EXACTLY flat, and the sum cannot recognize one itself --
 * it is maintained by add-then-subtract, so an emptied window leaves it holding
 * residue whose size is set by the LARGEST change that ever passed through, not
 * by the current price. That is what the spike below is for. Its magnitude is
 * load-bearing and was chosen by measurement: at 1e5 the emptied sum holds
 * residue, the ratio silently becomes 0 -- the SLOWEST adaptation -- and KAMA
 * ends at 148266 against a price of 91. At 1e4, 1e6 and 1e8 the same series
 * cancels exactly and dropping the reseed is invisible. A test of this shape is
 * only as good as the residue it manages to create.
 */
static ErrorNumber test_kama_flat_window( void )
{
   enum { N = 260, TAIL = 120, PERIOD = 30 };
   static TA_Real close[N], out[N];
   TA_Integer begIdx, nbElement;
   TA_RetCode retCode;
   double p = 100.0, gap;
   int i;

   ta_test_ref_lcg_seed( 0x2530A3A4u );
   for( i = 0; i < N; i++ )
   {
      if( i < N - TAIL )
         p *= 1.0 + 0.02 * ta_test_ref_lcg_sym();
      close[i] = ( i == 60 ) ? p * 1.0e5 : p;   /* the spike, one bar wide */
   }

   TA_SetUnstablePeriod( TA_FUNC_UNST_KAMA, 0 );
   retCode = TA_KAMA( 0, N-1, close, PERIOD, &begIdx, &nbElement, out );
   if( retCode != TA_SUCCESS || nbElement < TAIL )
   {
      printf( "KAMA flat window: retCode = %d, %d output(s)\n", (int)retCode, nbElement );
      return TA_TESTUTIL_TFRR_BAD_RETCODE;
   }

   /* The last TAIL bars are exactly flat, so from the bar where the window has
    * been flat for a full period the ratio is 1 and the gap to the price closes
    * by 1-(2/3)^2 each bar: ~90 such bars leave nothing. At the slow ratio it
    * closes by 1-(2/31)^2 instead, and the spike is still visible at the end. */
   gap = fabs( out[nbElement-1] - close[N-1] ) / fabs( close[N-1] );
   if( gap > 1.0e-9 )
   {
      printf( "KAMA flat window: after %d exactly flat bars KAMA is %.17g and the"
              " price is %.17g (gap %.3g of the price).\n"
              "      A window that has stopped moving must give an efficiency ratio"
              " of 1, not the residue-dependent answer the running sum holds"
              " (issue #253).\n",
              TAIL, out[nbElement-1], close[N-1], gap );
      return TA_TESTUTIL_TFRR_BAD_CALCULATION;
   }
   return TA_TEST_PASS;
}

#define SMA_RESUM_OFFSET 140
#define SMA_RESUM_MAX    (200 - 1 + SMA_RESUM_OFFSET + 2*8192 + 40)

/* Keep in step with the library's interval. */
int sma_resum_every( int period )
{
   int every = 4096;
   while( every < 32*period )
      every <<= 1;
   return every;
}

static long long smaResumUnits[SMA_RESUM_MAX];
static TA_Real   smaResumIn[SMA_RESUM_MAX];

static double sma_resum_rel_err( double y, int bar, int period )
{
   long long sum = 0;
   double d, q, r;
   int j;

   for( j = bar - period + 1; j <= bar; j++ )
      sum += smaResumUnits[j];
   if( sum >= (1LL << 53) )
      return HUGE_VAL;
   d = 1e8 * (double)period;
   q = (double)sum / d;
   r = fma( -q, d, (double)sum );   /* exact: sum = q*d + r */
   return fabs( (y - q) - r/d ) / (q + r/d);
}

/* Checks outputs 0..2, the one before each of the first two re-sums, and the
 * three from each re-sum on. */
static ErrorNumber sma_resum_check( const char *leg, const TA_Real *out,
                                    int begIdx, int period )
{
   int every = sma_resum_every( period );
   int at[] = { 0, 1, 2,
                every-1, every, every+1, every+2,
                2*every-1, 2*every, 2*every+1, 2*every+2 };
   /* The first output sums its window in one chain: p roundings, then up to
    * two steps of two roundings each and the divide. A re-sum keeps 4 partial
    * sums of ceil(p/4) positive terms and joins them with two adds; then up
    * to three steps and the divide. Each input rounds once too, and the window
    * total moves a few percent over those bars. */
   double seedBound = (double)(period + 7) * (DBL_EPSILON/2) * 1.1;
   double bound     = (double)((period + 3)/4 + 10) * (DBL_EPSILON/2) * 1.1;
   double err;
   int k, before;

   for( k = 0; k < (int)(sizeof(at)/sizeof(at[0])); k++ )
   {
      err    = sma_resum_rel_err( out[at[k]], begIdx + at[k], period );
      if( k < 3 )
      {
         if( !(err <= seedBound) )
         {
            printf( "SMA re-sum %s Fail [N=%d] output %d (bar %d): relative error "
                    "%.3g beyond the one-chain bound %.3g\n", leg, period, at[k],
                    begIdx + at[k], err, seedBound );
            return TA_TESTUTIL_TFRR_BAD_CALCULATION;
         }
         continue;
      }
      before = (at[k] % every) == every-1;
      if( before && period < 20 )
         continue;
      if( before ? !(err > bound) : !(err <= bound) )
      {
         printf( "SMA re-sum %s Fail [N=%d] output %d (bar %d): relative error "
                 "%.3g %s the fresh-sum bound %.3g\n", leg, period, at[k],
                 begIdx + at[k], err, before ? "within" : "beyond", bound );
         return before ? TA_SMA_RESUM_VACUOUS : TA_TESTUTIL_TFRR_BAD_CALCULATION;
      }
   }
   return TA_TEST_PASS;
}

static ErrorNumber sma_resum_batch( int startIdx, int nbBars, int period,
                                    TA_Real *out )
{
   TA_Integer begIdx, nbElement;
   TA_RetCode retCode;
   ErrorNumber err;
   int svCmp, svVal, svRide, rides, firstOut, peeked;
   long long svBars;

   firstOut = startIdx > period-1 ? startIdx : period-1;
   retCode = TA_SMA( startIdx, nbBars-1, smaResumIn, period, &begIdx, &nbElement, out );
   if( retCode != TA_SUCCESS || begIdx != firstOut || nbElement != nbBars - firstOut )
   {
      printf( "SMA re-sum Fail [N=%d] start %d: rc=%d (%d,%d)\n", period, startIdx,
              (int)retCode, begIdx, nbElement );
      return TA_TESTUTIL_TFRR_BAD_BEGIDX;
   }
   if( server_verify_active() )
   {
      /* Each server replays the whole series through its stream, so its
       * re-sums are compared too: every output from bar period-1, twice. */
      svCmp  = server_verify_comparisons();
      svVal  = server_verify_value_comparisons();
      svRide = server_verify_ride_cases();
      svBars = server_verify_ride_bars();
      server_verify_set_ride_whole( 1 );
      server_verify_set_ride_peek( 1 );
      err = server_verify( "SMA", startIdx, nbBars-1, nbBars, retCode, begIdx, nbElement,
                           (const TA_Real*[]){ smaResumIn, NULL },
                           (double[]){ (double)period }, 1,
                           (const TA_Real*[]){ out, NULL }, NULL );
      peeked = server_verify_ride_honored_min();
      server_verify_set_ride_peek( 0 );
      server_verify_set_ride_whole( 0 );
      if( err != TA_TEST_PASS )
         return err;
      if( peeked < 1 )
      {
         printf( "SMA re-sum [N=%d]: a server did not Peek before each Update\n", period );
         return TA_RIDE_PEEK_VACUOUS;
      }
      rides = server_verify_ride_cases() - svRide;
      if( server_verify_value_comparisons() == svVal
          || rides != server_verify_comparisons() - svCmp
          || server_verify_ride_bars() - svBars != 2LL * (nbBars-period+1) * rides )
      {
         printf( "SMA re-sum [N=%d]: %d server(s) compared, %d replayed, %lld bars"
                 " replayed of %lld\n", period, server_verify_comparisons() - svCmp,
                 rides, server_verify_ride_bars() - svBars, 2LL * (nbBars-period+1) * rides );
         return TA_SV_ROUTED_VACUOUS;
      }
   }
   return sma_resum_check( startIdx == 0 ? "batch" : "batch offset",
                           out, begIdx, period );
}

/* A handle opened on a count of outputs, then fed to the end: every Peek and
 * Update against the batch, bit for bit. The counts land on a re-sum and between
 * two, so the countdown an open restores is checked at a phase other than 0.
 * Each server does the same with Open and with OpenAndFill. */
static ErrorNumber sma_resum_open( int period, int every, int nbBars, const TA_Real *out )
{
   static TA_Real fill[SMA_RESUM_MAX];
   const int opens[3] = { every, 2*every, every/2 + 37 };
   TA_SMA_Stream *st;
   TA_Real v, pk;
   ErrorNumber err;
   int k, i, h, beg, nb, leg;

   for( k = 0; k < 3; k++ )
   {
      h = period - 1 + opens[k];
      if( server_verify_active() )
      {
         server_verify_set_ride_whole( 1 );
         server_verify_set_ride_open_at( h );
         server_verify_set_ride_peek( 1 );
         err = server_verify( "SMA", 0, nbBars-1, nbBars, TA_SUCCESS, period-1, nbBars-period+1,
                              (const TA_Real*[]){ smaResumIn, NULL },
                              (double[]){ (double)period }, 1,
                              (const TA_Real*[]){ out, NULL }, NULL );
         i = server_verify_ride_honored_min();
         server_verify_set_ride_peek( 0 );
         server_verify_set_ride_open_at( 0 );
         server_verify_set_ride_whole( 0 );
         if( err != TA_TEST_PASS )
            return err;
         if( i < 1 )
         {
            printf( "SMA re-sum open Fail [N=%d]: a server did not open on output %d"
                    " and Peek before each Update\n", period, opens[k] );
            return TA_SMA_RESUM_OPEN_RIDE;
         }
      }
      for( leg = 0; leg < 2; leg++ )
      {
         if( leg == 0 ? TA_SMA_Open( &st, smaResumIn, h, period, &v ) != TA_SUCCESS
                      : TA_SMA_OpenAndFill( &st, smaResumIn, h, period, &beg, &nb, fill ) != TA_SUCCESS
                        || beg != period-1 || nb != opens[k]
                        || memcmp( fill, out, (size_t)nb * sizeof(double) ) != 0 )
         {
            printf( "SMA re-sum open Fail [N=%d]: %s at output %d\n", period,
                    leg == 0 ? "Open" : "OpenAndFill", opens[k] );
            return TA_SMA_RESUM_OPEN;
         }
         for( i = h; i < nbBars; i++ )
         {
            if( TA_SMA_Peek( st, smaResumIn[i], &pk ) != TA_SUCCESS
                || TA_SMA_Update( st, smaResumIn[i], &v ) != TA_SUCCESS
                || memcmp( &pk, &v, sizeof(double) ) != 0
                || memcmp( &v, &out[i-period+1], sizeof(double) ) != 0 )
            {
               printf( "SMA re-sum open Fail [N=%d] %s at output %d, output %d: "
                       "%.17g (peek %.17g), batch %.17g\n",
                       period, leg == 0 ? "Open" : "OpenAndFill", opens[k],
                       i-period+1, v, pk, out[i-period+1] );
               TA_SMA_Close( st );
               return TA_SMA_RESUM_OPEN;
            }
         }
         TA_SMA_Close( st );
      }
   }
   return TA_TEST_PASS;
}

/* Advance counts a bar the handle is not fed and moves no re-sum: a handle that
 * counts two such bars before its first re-sum matches the batch on every bar
 * after, bit for bit. Each server does the same in its Open leg, for SMA and
 * for MA with the SMA type. */
static ErrorNumber sma_resum_advance( int period, int nbBars, const TA_Real *out )
{
   static const char *const funcs[2] = { "SMA", "MA" };
   static const ErrorNumber vacuous[2] = { TA_SMA_RESUM_ADVANCE_RIDE, TA_MA_RESUM_ADVANCE_RIDE };
   TA_SMA_Stream *st;
   TA_Real v;
   ErrorNumber err;
   int adv = period + 3, f, i, honored;

   for( f = 0; f < 2 && server_verify_active(); f++ )
   {
      server_verify_set_ride_whole( 1 );
      server_verify_set_ride_advance_at( adv );
      server_verify_set_ride_peek( 1 );
      err = server_verify( funcs[f], 0, nbBars-1, nbBars, TA_SUCCESS, period-1, nbBars-period+1,
                           (const TA_Real*[]){ smaResumIn, NULL },
                           (double[]){ (double)period, (double)TA_MAType_SMA }, f + 1,
                           (const TA_Real*[]){ out, NULL }, NULL );
      honored = server_verify_ride_honored_min();
      server_verify_set_ride_peek( 0 );
      server_verify_set_ride_advance_at( 0 );
      server_verify_set_ride_whole( 0 );
      if( err != TA_TEST_PASS )
         return err;
      if( honored < 1 )
      {
         printf( "%s re-sum advance Fail [N=%d]: a server did not advance before bar %d"
                 " and Peek before each Update\n",
                 funcs[f], period, adv );
         return vacuous[f];
      }
   }
   if( TA_SMA_Open( &st, smaResumIn, period, period, &v ) != TA_SUCCESS )
   {
      printf( "SMA re-sum advance Fail [N=%d]: Open\n", period );
      return TA_SMA_RESUM_ADVANCE;
   }
   for( i = period; i < nbBars; i++ )
   {
      if( (i == adv && (TA_SMA_Advance( st ) != TA_SUCCESS || TA_SMA_Advance( st ) != TA_SUCCESS))
          || TA_SMA_Update( st, smaResumIn[i], &v ) != TA_SUCCESS
          || memcmp( &v, &out[i-period+1], sizeof(double) ) != 0 )
      {
         printf( "SMA re-sum advance Fail [N=%d] output %d: %.17g, batch %.17g\n",
                 period, i-period+1, v, out[i-period+1] );
         TA_SMA_Close( st );
         return TA_SMA_RESUM_ADVANCE;
      }
   }
   TA_SMA_Close( st );
   return TA_TEST_PASS;
}

static ErrorNumber test_sma_resum( void )
{
   static const int periods[] = { 2, 20, 32, 64, 128, 200 };
   static TA_Real out[SMA_RESUM_MAX], streamOut[SMA_RESUM_MAX];
   TA_SMA_Stream *st;
   TA_RetCode retCode;
   ErrorNumber err;
   unsigned int seed;
   long long u;
   int pr, period, nbBars, i, every;

   for( pr = 0; pr < (int)(sizeof(periods)/sizeof(periods[0])); pr++ )
   {
      period = periods[pr];
      every  = sma_resum_every( period );
      nbBars = period - 1 + SMA_RESUM_OFFSET + 2*every + 40;

      /* From period 20 on, the price falls 98% or more between two re-sums. */
      seed = 0x5A3A1u;
      u    = 6000000000000LL;   /* 60000.00000000 in units of 1e-8 */
      for( i = 0; i < nbBars; i++ )
      {
         seed = seed*1664525u + 1013904223u;
         u = u * (100000 + 5*((long long)(seed >> 22) - 512) - 1000000/(every+300)) / 100000;
         smaResumUnits[i] = u;
         smaResumIn[i]    = (double)u / 1e8;
      }

      err = sma_resum_batch( period - 1 + SMA_RESUM_OFFSET, nbBars, period, out );
      if( err != TA_TEST_PASS )
         return err;
      err = sma_resum_batch( 0, nbBars, period, out );
      if( err != TA_TEST_PASS )
         return err;

      retCode = TA_SMA_Open( &st, smaResumIn, period, period, &streamOut[0] );
      if( retCode != TA_SUCCESS )
      {
         printf( "SMA re-sum stream Fail [N=%d]: Open rc=%d\n", period, (int)retCode );
         return TA_TESTUTIL_TFRR_BAD_RETCODE;
      }
      for( i = period; i < nbBars && retCode == TA_SUCCESS; i++ )
         retCode = TA_SMA_Update( st, smaResumIn[i], &streamOut[i-period+1] );
      TA_SMA_Close( st );
      if( retCode != TA_SUCCESS )
      {
         printf( "SMA re-sum stream Fail [N=%d]: Update rc=%d\n", period, (int)retCode );
         return TA_TESTUTIL_TFRR_BAD_RETCODE;
      }
      for( i = 0; i < nbBars - period + 1; i++ )
         if( memcmp( &streamOut[i], &out[i], sizeof(double) ) != 0 )
         {
            printf( "SMA re-sum stream Fail [N=%d] output %d: %.17g, batch %.17g\n",
                    period, i, streamOut[i], out[i] );
            return TA_TESTUTIL_TFRR_BAD_CALCULATION;
         }
      err = sma_resum_check( "stream", streamOut, period - 1, period );
      if( err != TA_TEST_PASS )
         return err;
      err = sma_resum_open( period, every, nbBars, out );
      if( err != TA_TEST_PASS )
         return err;
      err = sma_resum_advance( period, nbBars, out );
      if( err != TA_TEST_PASS )
         return err;
   }
   return TA_TEST_PASS;
}

/* TA_EMA against prev + 2*(x - prev)/(n+1) in twice the working precision, from
 * the same seed. The series that alternates in sign holds the weights: there an
 * error in one of them is not covered by the level. */
#define EMA_WEIGHTS_NB 4000

static ErrorNumber test_ema_weights( void )
{
   static const int periods[] = { 2, 3, 5, 9, 14, 26, 64, 100, 200, 1000 };
   static const double tols[] = { 2e-15, 1e-14 };
   static TA_Real in[EMA_WEIGHTS_NB], out[EMA_WEIGHTS_NB];
   TA_Integer begIdx, nbElement;
   int s, p, i, n, compared = 0;

   for( s = 0; s < 2; s++ )
   {
      for( i = 0; i < EMA_WEIGHTS_NB; i++ )
      {
         in[i] = 1.0 + (double)((i * 7919) % 1009) / 1000.0;
         if( s == 0 && (i & 1) )
            in[i] = -in[i];
      }
      for( p = 0; p < (int)(sizeof(periods)/sizeof(periods[0])); p++ )
      {
         double hi = 0.0, lo = 0.0;

         n = periods[p];
         if( TA_EMA( 0, EMA_WEIGHTS_NB-1, in, n, &begIdx, &nbElement, out ) != TA_SUCCESS
             || begIdx != n-1 || nbElement != EMA_WEIGHTS_NB-n+1 )
         {
            printf( "Fail: TA_EMA weights, period %d: begIdx %d n %d\n",
                    n, (int)begIdx, (int)nbElement );
            return TA_TESTUTIL_TFRR_BAD_CALCULATION;
         }
         for( i = 0; i < n; i++ )
            hi += in[i];
         hi /= n;
         for( i = n-1; i < EMA_WEIGHTS_NB; i++ )
         {
            if( i >= n )
            {
               volatile double sum;
               double diff, back, err, q, rest;

               diff = in[i] - hi;
               back = diff - in[i];
               err  = (in[i] - (diff - back)) - (hi + back) - lo;
               q    = 2.0 * diff / (n + 1);
               rest = (fma( -q, (double)(n + 1), 2.0 * diff ) + 2.0 * err) / (n + 1) + lo;
               sum  = hi + q;
               back = sum - hi;
               rest += (hi - (sum - back)) + (q - back);
               hi = sum + rest;
               lo = rest - (hi - sum);
            }
            if( !( fabs( out[i-n+1] - hi ) <= tols[s] ) )
            {
               printf( "Fail: TA_EMA weights, series %d, period %d, bar %d: %.17g, "
                       "expected %.17g\n", s, n, i, out[i-n+1], hi );
               return TA_TESTUTIL_TFRR_BAD_CALCULATION;
            }
            compared++;
         }
      }
   }
   if( compared < 70000 )
   {
      printf( "Fail: TA_EMA weights compared %d values\n", compared );
      return TA_TESTUTIL_TFRR_BAD_CALCULATION;
   }
   return TA_TEST_PASS;
}

ErrorNumber test_func_ma( TA_History *history )
{
   unsigned int i;
   ErrorNumber retValue;

   /* Re-initialize all the unstable period to zero. */
   TA_SetUnstablePeriod( TA_FUNC_UNST_ALL, 0 );

   for( i=0; i < NB_TEST; i++ )
   {

      if( (int)tableTest[i].expectedNbElement > (int)history->nbBars )
      {
         printf( "TA_MA Failed Bad Parameter for Test #%d (%d,%d)\n",
                 i, tableTest[i].expectedNbElement, history->nbBars );
         return TA_TESTUTIL_TFRR_BAD_PARAM;
      }

      retValue = do_test_ma( history, &tableTest[i], 0 );
      if( retValue != 0 )
      {
         printf( "TA_MA Failed Test #%d (Code=%d)\n", i, retValue );
         return retValue;
      }

	  /* If TA_ANY_MA_TEST. repeat test with TA_MAVP */
	  if( tableTest[i].id == TA_ANY_MA_TEST )
	  {
         retValue = do_test_ma( history, &tableTest[i], 1 );
         if( retValue != 0 )
         {
            printf( "TA_MAVP Failed Test #%d (Code=%d)\n", i, retValue );
            return retValue;
	     }
	  }
   }

   for( i=0; i < NB_TEST_FIRST_BAR_SEED; i++ )
   {
      int mavp;
      for( mavp = 0; mavp < 2; mavp++ )
      {
         if( mavp && tableFirstBarSeed[i].id != TA_ANY_MA_TEST )
            continue;
         TA_SetEMAVariation( TA_EMAVariation_FIRST_BAR_SEED );
         retValue = do_test_ma( history, &tableFirstBarSeed[i], mavp );
         TA_SetEMAVariation( TA_EMAVariation_SMA_SEED );
         if( retValue != 0 )
         {
            printf( "%s Failed FIRST_BAR_SEED Test #%d (Code=%d)\n", mavp ? "TA_MAVP" : "TA_MA", i, retValue );
            return retValue;
         }
      }
   }

   retValue = test_ema_weights();
   if( retValue != TA_TEST_PASS )
      return retValue;

   retValue = test_kama_flat_window();
   if( retValue != TA_TEST_PASS )
      return retValue;

   retValue = test_sma_resum();
   if( retValue != TA_TEST_PASS )
      return retValue;

   /* Re-initialize all the unstable period to zero. */
   TA_SetUnstablePeriod( TA_FUNC_UNST_ALL, 0 );

   /* All test succeed. */
   return TA_TEST_PASS;
}

/**** Local functions definitions.     ****/
static TA_RetCode rangeTestFunction( TA_Integer    startIdx,
                                     TA_Integer    endIdx,
                                     TA_Real      *outputBuffer,
                                     TA_Integer   *outputBufferInt,
                                     TA_Integer   *outBegIdx,
                                     TA_Integer   *outNbElement,
                                     TA_Integer   *lookback,
                                     void         *opaqueData,
                                     unsigned int  outputNb,
                                     unsigned int *isOutputInteger )
{
  TA_RetCode retCode;
  TA_RangeTestParam *testParam;
  TA_Real *dummyBuffer;

  (void)outputBufferInt;

  *isOutputInteger = 0;

  testParam = (TA_RangeTestParam *)opaqueData;

  switch( testParam->test->optInMAType_1 )
  {
  case TA_MAType_MAMA:
     dummyBuffer = TA_Malloc( sizeof(TA_Real)*(endIdx-startIdx+600) );
     TA_TOOL_CHECK_ALLOC(dummyBuffer);
     if( outputNb == 0 )
     {
        retCode = TA_MAMA( startIdx,
                           endIdx,
                           testParam->close,
                           0.5, 0.05,
                           outBegIdx,
                           outNbElement,
                           outputBuffer,
                           &dummyBuffer[300] );
     }
     else
     {
        retCode = TA_MAMA( startIdx,
                           endIdx,
                           testParam->close,
                           0.5, 0.05,
                           outBegIdx,
                           outNbElement,
                           &dummyBuffer[300],
                           outputBuffer );
     }
     TA_Free( dummyBuffer );
     *lookback = TA_MAMA_Lookback( 0.5, 0.05 );
     break;
  default:
	  if( testParam->testMAVP )
	  {
     retCode = TA_MAVP( startIdx,
                      endIdx,
                      testParam->close,
					  testParam->mavpPeriod,
                      2,testParam->test->optInTimePeriod,
                      (TA_MAType)testParam->test->optInMAType_1,
                      outBegIdx,
                      outNbElement,
                      outputBuffer );

     *lookback = TA_MAVP_Lookback( 2, testParam->test->optInTimePeriod,
                                 (TA_MAType)testParam->test->optInMAType_1 );
	  }
	  else
	  {
     /* Test for the TA_MA function. All the MA can be done
      * through that function.
      */
     retCode = TA_MA( startIdx,
                      endIdx,
                      testParam->close,
                      testParam->test->optInTimePeriod,
                      (TA_MAType)testParam->test->optInMAType_1,
                      outBegIdx,
                      outNbElement,
                      outputBuffer );

     *lookback = TA_MA_Lookback( testParam->test->optInTimePeriod,
                                 (TA_MAType)testParam->test->optInMAType_1 );
	  }
     break;
  }

  return retCode;
}

static ErrorNumber do_test_ma( const TA_History *history,
                               const TA_Test *test,
							   int testMAVP )
{
   TA_RetCode retCode;
   ErrorNumber errNb;
   TA_Integer outBegIdx;
   TA_Integer outNbElement;
   TA_RangeTestParam testParam;
   TA_Integer temp, temp2;
   const TA_Real *referenceInput;

   /* TA_MAVP is tested only for TA_ANY_MA_TEST */
   if( testMAVP && (test->id != TA_ANY_MA_TEST) )
   {
      return TA_TEST_PASS;
   }

   /* Set to NAN all the elements of the gBuffers.  */
   clearAllBuffers();

   /* Build the input. */
   setInputBuffer( 0, history->close, history->nbBars );
   setInputBuffer( 1, history->close, history->nbBars );
   if( testMAVP )
   {
      setInputBufferValue( 2, test->optInTimePeriod, history->nbBars );
   }

   /* Re-initialize all the unstable period to zero. */
   TA_SetUnstablePeriod( TA_FUNC_UNST_ALL, 0 );

   /* Set the unstable period requested for that test. */
   switch( test->optInMAType_1 )
   {
   case TA_MAType_TEMA:
   case TA_MAType_DEMA:
   case TA_MAType_EMA:
      retCode = TA_SetUnstablePeriod( TA_FUNC_UNST_EMA, test->unstablePeriod );
      break;
   case TA_MAType_KAMA:
      retCode = TA_SetUnstablePeriod( TA_FUNC_UNST_KAMA, test->unstablePeriod );
      break;
   case TA_MAType_MAMA:
      retCode = TA_SetUnstablePeriod( TA_FUNC_UNST_MAMA, test->unstablePeriod );
      break;
   case TA_MAType_T3:
      retCode = TA_SetUnstablePeriod( TA_FUNC_UNST_T3, test->unstablePeriod );
      break;
   default:
      retCode = TA_SUCCESS;
      break;
   }

   if( retCode != TA_SUCCESS )
      return TA_TEST_TFRR_SETUNSTABLE_PERIOD_FAIL;

   /* Transform the inputs for MAMA (it is an AVGPRICE in John Ehlers book). */
   if( test->optInMAType_1 == TA_MAType_MAMA )
   {
      TA_MEDPRICE( 0, history->nbBars-1, history->high, history->low,
                   &outBegIdx, &outNbElement, gBuffer[0].in );

      TA_MEDPRICE( 0, history->nbBars-1, history->high, history->low,
                   &outBegIdx, &outNbElement, gBuffer[1].in );

      /* Will be use as reference */
      TA_MEDPRICE( 0, history->nbBars-1, history->high, history->low,
                   &outBegIdx, &outNbElement, gBuffer[2].in );
      referenceInput = gBuffer[2].in;
   }
   else
      referenceInput = history->close;



   /* Make a simple first call. */
   switch( test->id )
   {
   case TA_ANY_MA_TEST:
	  if(testMAVP)
	  {
         retCode = TA_MAVP( test->startIdx,
                            test->endIdx,
                            gBuffer[0].in,
							gBuffer[2].in,
							2, test->optInTimePeriod,
                            (TA_MAType)test->optInMAType_1,
                            &outBegIdx,
                            &outNbElement,
                            gBuffer[0].out0 );
	  }
	  else
	  {
         retCode = TA_MA( test->startIdx,
                          test->endIdx,
                          gBuffer[0].in,
                          test->optInTimePeriod,
                          (TA_MAType)test->optInMAType_1,
                          &outBegIdx,
                          &outNbElement,
                          gBuffer[0].out0 );
	  }
      break;
   case TA_MAMA_TEST:
      retCode = TA_MAMA( test->startIdx,
                         test->endIdx,
                         gBuffer[0].in,
                         0.5, 0.05,
                         &outBegIdx,
                         &outNbElement,
                         gBuffer[0].out0,
                         gBuffer[0].out2 );

     break;
   case TA_FAMA_TEST:
      retCode = TA_MAMA( test->startIdx,
                         test->endIdx,
                         gBuffer[0].in,
                         0.5, 0.05,
                         &outBegIdx,
                         &outNbElement,
                         gBuffer[0].out2,
                         gBuffer[0].out0 );

     break;
   }

   errNb = checkDataSame( gBuffer[0].in, referenceInput, history->nbBars );
   if( errNb != TA_TEST_PASS )
      return errNb;

   errNb = checkExpectedValue( gBuffer[0].out0,
                               retCode, test->expectedRetCode,
                               outBegIdx, test->expectedBegIdx,
                               outNbElement, test->expectedNbElement,
                               test->oneOfTheExpectedOutReal,
                               test->oneOfTheExpectedOutRealIndex );
   if( errNb != TA_TEST_PASS )
      return errNb;

   if( server_verify_active() )
   {
      switch( test->id )
      {
      case TA_ANY_MA_TEST:
         if( testMAVP )
         {
            errNb = server_verify("MAVP", test->startIdx, test->endIdx, history->nbBars,
                                  retCode, outBegIdx, outNbElement,
                                  (const TA_Real*[]){ gBuffer[0].in, gBuffer[2].in, NULL },
                                  (double[]){ 2, (double)test->optInTimePeriod, (double)test->optInMAType_1 }, 3,
                                  (const TA_Real*[]){ gBuffer[0].out0, NULL }, NULL);
         }
         else
         {
            errNb = server_verify("MA", test->startIdx, test->endIdx, history->nbBars,
                                  retCode, outBegIdx, outNbElement,
                                  (const TA_Real*[]){ gBuffer[0].in, NULL },
                                  (double[]){ (double)test->optInTimePeriod, (double)test->optInMAType_1 }, 2,
                                  (const TA_Real*[]){ gBuffer[0].out0, NULL }, NULL);
         }
         break;
      case TA_MAMA_TEST:
         errNb = server_verify("MAMA", test->startIdx, test->endIdx, history->nbBars,
                               retCode, outBegIdx, outNbElement,
                               (const TA_Real*[]){ gBuffer[0].in, NULL },
                               (double[]){ 0.5, 0.05 }, 2,
                               (const TA_Real*[]){ gBuffer[0].out0, gBuffer[0].out2, NULL }, NULL);
         break;
      case TA_FAMA_TEST:
         /* FAMA test swaps output order: out2=MAMA, out0=FAMA */
         errNb = server_verify("MAMA", test->startIdx, test->endIdx, history->nbBars,
                               retCode, outBegIdx, outNbElement,
                               (const TA_Real*[]){ gBuffer[0].in, NULL },
                               (double[]){ 0.5, 0.05 }, 2,
                               (const TA_Real*[]){ gBuffer[0].out2, gBuffer[0].out0, NULL }, NULL);
         break;
      }
      if( errNb != TA_TEST_PASS ) return errNb;
   }

   outBegIdx = outNbElement = 0;

   /* Make another call where the input and the output are the
    * same buffer.
    */
   switch( test->id )
   {
   case TA_ANY_MA_TEST:
	  if(testMAVP)
   	  {
      retCode = TA_MAVP( test->startIdx,
                       test->endIdx,
                       gBuffer[1].in,
					   gBuffer[2].in,
                       2,test->optInTimePeriod,
                       (TA_MAType)test->optInMAType_1,
                       &outBegIdx,
                       &outNbElement,
                       gBuffer[1].in );
	  }
	  else
	  {
      retCode = TA_MA( test->startIdx,
                       test->endIdx,
                       gBuffer[1].in,
                       test->optInTimePeriod,
                       (TA_MAType)test->optInMAType_1,
                       &outBegIdx,
                       &outNbElement,
                       gBuffer[1].in );
	  }
      break;
   case TA_MAMA_TEST:
      retCode = TA_MAMA( test->startIdx,
                         test->endIdx,
                         gBuffer[1].in,
                         0.5, 0.05,
                         &outBegIdx,
                         &outNbElement,
                         gBuffer[1].in,
                         gBuffer[0].out2 );
     break;
   case TA_FAMA_TEST:
      retCode = TA_MAMA( test->startIdx,
                         test->endIdx,
                         gBuffer[1].in,
                         0.5, 0.05,
                         &outBegIdx,
                         &outNbElement,
                         gBuffer[0].out2,
                         gBuffer[1].in );
     break;
   }

   /* The previous call to TA_MA should have the same output
    * as this call.
    */
   errNb = checkSameContent( gBuffer[0].out0, gBuffer[1].in );
   if( errNb != TA_TEST_PASS )
      return errNb;

   errNb = checkExpectedValue( gBuffer[1].in,
                               retCode, test->expectedRetCode,
                               outBegIdx, test->expectedBegIdx,
                               outNbElement, test->expectedNbElement,
                               test->oneOfTheExpectedOutReal,
                               test->oneOfTheExpectedOutRealIndex );
   if( errNb != TA_TEST_PASS )
      return errNb;

  /* Verify that the "all-purpose" TA_MA_Lookback is consistent
   * with the corresponding moving average lookback function.
   */
   if( test->optInTimePeriod >= 2 )
   {
      switch( test->optInMAType_1 )
      {
      case TA_MAType_WMA:
         temp = TA_WMA_Lookback( test->optInTimePeriod );
         break;

      case TA_MAType_SMA:
         temp = TA_SMA_Lookback( test->optInTimePeriod );
         break;

      case TA_MAType_EMA:
         temp = TA_EMA_Lookback( test->optInTimePeriod );
         break;

      case TA_MAType_DEMA:
         temp = TA_DEMA_Lookback( test->optInTimePeriod );
         break;

      case TA_MAType_TEMA:
         temp = TA_TEMA_Lookback( test->optInTimePeriod );
         break;

      case TA_MAType_KAMA:
         temp = TA_KAMA_Lookback( test->optInTimePeriod );
         break;

      case TA_MAType_MAMA:
         temp = TA_MAMA_Lookback( 0.5, 0.05 );
         break;

      case TA_MAType_TRIMA:
         temp = TA_TRIMA_Lookback( test->optInTimePeriod );
         break;

      case TA_MAType_T3:
         temp = TA_T3_Lookback( test->optInTimePeriod, 0.7 );
         break;

      default:
         return TA_TEST_TFRR_BAD_MA_TYPE;
      }

      temp2 = TA_MA_Lookback( test->optInTimePeriod, (TA_MAType)test->optInMAType_1 );

      if( temp != temp2 )
      {
         printf( "\nFailed for MA Type #%d for period %d\n", test->optInMAType_1, test->optInTimePeriod );
         return TA_TEST_TFFR_BAD_MA_LOOKBACK;
      }
   }

   /* Do a systematic test of most of the
    * possible startIdx/endIdx range.
    */
   testParam.test  = test;
   testParam.close = referenceInput;
   testParam.testMAVP = testMAVP;
   testParam.mavpPeriod = gBuffer[2].in;

   if( test->doRangeTestFlag )
   {
      switch( test->optInMAType_1 )
      {
      case TA_MAType_TEMA:
      case TA_MAType_DEMA:
      case TA_MAType_EMA:
         errNb = doRangeTest( rangeTestFunction,
                              TA_FUNC_UNST_EMA,
                              (void *)&testParam, 1, 0 );
         break;
      case TA_MAType_T3:
         errNb = doRangeTest( rangeTestFunction,
                              TA_FUNC_UNST_T3,
                              (void *)&testParam, 1, 0 );
         break;
      case TA_MAType_KAMA:
         errNb = doRangeTest( rangeTestFunction,
                              TA_FUNC_UNST_KAMA,
                              (void *)&testParam, 1, 0 );
         break;
      case TA_MAType_MAMA:
         errNb = doRangeTest( rangeTestFunction,
                              TA_FUNC_UNST_MAMA,
                              (void *)&testParam, 2, 0 );
         break;
      default:
         errNb = doRangeTest( rangeTestFunction,
                              TA_TEST_UNST_NONE,
                              (void *)&testParam, 1, 0 );
      }

      if( errNb != TA_TEST_PASS )
         return errNb;
   }

   return TA_TEST_PASS;
}

