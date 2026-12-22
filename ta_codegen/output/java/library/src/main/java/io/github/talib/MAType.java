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
 *  MMDDYY BY     Description
 *  -------------------------------------------------------------------
 *  121005 MF     First Version
 */

package io.github.talib;

public enum MAType 
{
   SMA,
   EMA,
   WMA,
   DEMA,
   TEMA,
   TRIMA,
   KAMA,
   MAMA,
   T3,
   HMA,
   /** Not a moving average: the input is copied through unchanged. */
   DISABLED,
   /** Not a moving average: selects the documented default of whichever parameter it is passed to. */
   DEFAULT,
   ZLEMA,
   RMA,
   VIDYA,
   ALMA,
   SSF,
   USF
};
