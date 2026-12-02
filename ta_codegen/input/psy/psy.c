/* List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  NL       Nimesh Lokhande
 *
 * Change history:
 *
 *  MMDDYY BY     Description
 *  -------------------------------------------------------------------
 *  112926 NL     Initial version (#625).
 *  120226 NL     Branch-free integer count and hoisted period cast (#625).
 */

int psy_lookback(int optInTimePeriod) { return optInTimePeriod; }

TA_RetCode psy(int startIdx, int endIdx, const double inReal[],
   int optInTimePeriod, int *outBegIdx, int *outNBElement,
   double outReal[]) {
   int outIdx;
   int today, trailingIdx, lookbackTotal, i, count;
   double period, tempReal, prevValue, trailingValue;

   *outBegIdx = 0;
   *outNBElement = 0;

   lookbackTotal = psy_lookback(optInTimePeriod);

   if (startIdx < lookbackTotal)
      startIdx = lookbackTotal;

   if (startIdx > endIdx)
      return TA_SUCCESS;

   /* `trailingValue` caches the oldest price so dropping the oldest change
    * reads only inReal[trailingIdx] (a slot not yet written when outReal ==
    * inReal). Comparisons use branch-free selects because bar-to-bar direction
    * is ~50/50 unpredictable on price series.
    */
   period = (double)optInTimePeriod;
   today = startIdx - lookbackTotal;
   trailingIdx = today + 1;
   prevValue = inReal[today];
   trailingValue = prevValue;

   count = 0;
   for (i = 0; i < optInTimePeriod; i++) {
      today++;
      tempReal = inReal[today];
      count += tempReal > prevValue ? 1 : 0;
      prevValue = tempReal;
   }

   /* Scale before dividing: 100*count is exact over the full period range, so
    * (100.0 * (double)count) / period is a single correctly-rounded division.
    */
   outIdx = 0;
   outReal[outIdx++] = (100.0 * (double)count) / period;

   today++;
   while (today <= endIdx) {
      tempReal = inReal[trailingIdx];
      count -= tempReal > trailingValue ? 1 : 0;
      trailingValue = tempReal;
      trailingIdx++;

      tempReal = inReal[today];
      count += tempReal > prevValue ? 1 : 0;
      prevValue = tempReal;

      outReal[outIdx++] = (100.0 * (double)count) / period;
      today++;
   }

   *outBegIdx = startIdx;
   *outNBElement = outIdx;

   return TA_SUCCESS;
}
