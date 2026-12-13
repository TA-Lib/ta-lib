/* TA-LIB Copyright (c) 1999-2027, Mario Fortier
 * SPDX-License-Identifier: BSD-3-Clause
 */

/* List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  MF       Mario Fortier
 *  RM       Robert Meier (talib@meierlim.com http://www.meierlim.com)
 *
 * Change history:
 *
 *  MMDDYY BY     Description
 *  -------------------------------------------------------------------
 *  052603 MF     Adapt code to compile with .NET Managed C++
 *  123004 RM,MF  Adapt code to work with Visual Studio 2005
 *  071926 MF,CC  Remove dead .NET/Java preprocessor branches (plain C only)
 *  072726 MF,CC  Bound TA_Set/GetUnstablePeriod below as well as above (#144)
 *  072826 MF,CC  Range-check against TA_FUNC_UNST_COUNT; ALL is now INT_MAX
 *  112726 MF,CC  TA_SetEMAVariation / TA_GetEMAVariation (#622)
 *
 */

#include "ta_utility.h"
#include "ta_func.h"
#include "ta_memory.h"

TA_RetCode TA_SetUnstablePeriod( TA_FuncUnstId id,
                                 unsigned int  unstablePeriod )
{
   int i;

   /* The wildcard sits far above every id, so it is tested by value and
    * everything else must land inside the table. The unsigned compare wraps a
    * negative id past the count instead of indexing behind the array (#144),
    * and stays correct whether the compiler gives the enum a signed or unsigned
    * underlying type (any width up to unsigned int).
    */
   if( id != TA_FUNC_UNST_ALL &&
       (unsigned int)id >= (unsigned int)TA_FUNC_UNST_COUNT )
      return TA_BAD_PARAM;

   /* The period is added to a lookback which is then used as an index, so an
    * unbounded one overflows that lookback NEGATIVE and the function indexes
    * far past the end of its input. TA_INDEX_MAX is the ceiling the index space
    * already enforces on startIdx/endIdx; a warm-up longer than the largest
    * addressable series could never produce output, so nothing legitimate is
    * refused. Guarding here rather than in each lookback keeps the invariant in
    * one place -- every unstable-period function derives its lookback from this
    * value. An Auto level is stored as itself and resolved to a count by each
    * lookback (TA_GLOBALS_UNSTABLE).
    */
   if( unstablePeriod > (unsigned int)TA_INDEX_MAX &&
       unstablePeriod != (unsigned int)TA_UNSTABLE_AUTO_PREC_4 &&
       unstablePeriod != (unsigned int)TA_UNSTABLE_AUTO_PREC_8 )
      return TA_BAD_PARAM;

   if( id == TA_FUNC_UNST_ALL )
   {
      for( i=0; i < TA_FUNC_UNST_COUNT; i++ )
	  {
         TA_Globals->unstablePeriod[i] = unstablePeriod;
	  }
   }
   else
   {
      TA_Globals->unstablePeriod[id] = unstablePeriod;
   }

   return TA_SUCCESS;
}

unsigned int TA_GetUnstablePeriod( TA_FuncUnstId id )
{
   /* Unsigned compare -- see TA_SetUnstablePeriod above. The wildcard names no
    * single function, so it and any out-of-range id read as 0 rather than off
    * the end of the array.
    */
   if( (unsigned int)id >= (unsigned int)TA_FUNC_UNST_COUNT )
	   return 0;

   return TA_Globals->unstablePeriod[id];
}

TA_RetCode TA_SetEMAVariation( TA_EMAVariation value )
{
   /* Unsigned, for the reason TA_SetUnstablePeriod gives. */
   if( (unsigned int)value > (unsigned int)TA_EMAVariation_FIRST_BAR_SEED )
      return TA_BAD_PARAM;

   TA_Globals->emaVariation = value;
   return TA_SUCCESS;
}

TA_EMAVariation TA_GetEMAVariation( void )
{
   return TA_Globals->emaVariation;
}

/* DEPRECATED and inert since 0.8.1: there is no compatibility state left to
 * set. The pair is kept so existing sources still compile and link -- the
 * setter accepts any value and changes nothing, and the getter reports the only
 * behaviour the library has. TA_LibcPriv carries no field for this on purpose:
 * a body that tried to store the value would not compile.
 */
TA_LIB_API TA_RetCode TA_SetCompatibility( TA_Compatibility value )
{
   (void)value;
   return TA_SUCCESS;
}

TA_LIB_API TA_Compatibility TA_GetCompatibility( void )
{
   return TA_COMPATIBILITY_DEFAULT;
}

