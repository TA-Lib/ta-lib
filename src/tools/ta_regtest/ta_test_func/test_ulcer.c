/* TA-LIB Copyright (c) 1999-2026, Mario Fortier
 * All rights reserved.
 *
 * Redistribution and use in source and binary forms, with or
 * without modification, are permitted provided that the following
 * conditions are met:
 *
 * - Redistributions of source code must retain the above copyright
 *   notice, this list of conditions and the following disclaimer.
 *
 * - Redistributions in binary form must reproduce the above copyright
 *   notice, this list of conditions and the following disclaimer
 *   in the documentation and/or other materials provided with the
 *   distribution.
 *
 * - Neither name of author nor the names of its contributors
 *   may be used to endorse or promote products derived from this
 *   software without specific prior written permission.
 *
 * THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS
 * ``AS IS'' AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT
 * LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS
 * FOR A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE
 * REGENTS OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT,
 * INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES
 * (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR
 * SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION)
 * HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT,
 * STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE)
 * ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED
 * OF THE POSSIBILITY OF SUCH DAMAGE.
 */

/* Regression test for Peter Martin's Ulcer Index (issue #627).
 * The 21-close worked example from Martin and McCann, The Investor's Guide
 * to Fidelity Funds (1989), Table 6-2, prints 6.68. The unrounded result
 * is 6.6775089242449281; compare at the book's 0.01 precision.
 */

#include <math.h>
#include <stdio.h>

#include "ta_test_priv.h"
#include "ta_test_func.h"

ErrorNumber test_func_ulcer( TA_History *history )
{
   static const double closes[] =
   {
      20.65, 20.58, 21.13, 20.41, 20.56, 19.30, 17.57, 18.37, 18.57,
      19.06, 18.99, 20.11, 20.64, 20.61, 20.56, 21.03, 21.01, 21.72,
      22.31, 22.95, 23.41
   };
   static const double rising[] = { 10.0, 11.0, 12.0, 13.0, 14.0, 15.0 };
   double out[32];
   TA_Integer outBegIdx, outNBElement;
   TA_RetCode retCode;
   int i;

   retCode = TA_ULCER( 0, 20, closes, 21, &outBegIdx, &outNBElement, out );
   if( retCode != TA_SUCCESS || outBegIdx != 20 || outNBElement != 1 ||
       fabs( out[0] - 6.68 ) > 0.005 )
   {
      printf( "ULCER book example failed: ret=%d beg=%d n=%d value=%.17g\n",
              (int)retCode, (int)outBegIdx, (int)outNBElement,
              outNBElement > 0 ? out[0] : 0.0 );
      return TA_TESTUTIL_TFRR_BAD_CALCULATION;
   }

   retCode = TA_ULCER( 0, 5, rising, 3, &outBegIdx, &outNBElement, out );
   if( retCode != TA_SUCCESS || outBegIdx != 2 || outNBElement != 4 )
      return TA_TESTUTIL_TFRR_BAD_CALCULATION;

   for( i = 0; i < outNBElement; i++ )
   {
      if( out[i] != 0.0 || signbit( out[i] ) )
      {
         printf( "ULCER rising series failed at output %d: %.17g\n", i, out[i] );
         return TA_TESTUTIL_TFRR_BAD_CALCULATION;
      }
   }

   (void)history;
   return TA_TEST_PASS;
}
