/* List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  MW       Michael Williamson
 *  CC       Claude Code (AI assistant)
 *
 *
 * Change history:
 *
 *  MMDDYY BY    Description
 *  -------------------------------------------------------------------
 *  122006 MW    Initial Version
 *  071626 MF,CC Fix reversed inReal0/inReal1 roles in the algorithm
 *               description: inReal0 holds the index prices and inReal1
 *               the stock prices (SourceForge bug 98).
 *  082326 MF    Fix #242. Cancellation-free regression sums (shifted returns
 *               + reseed) and a scale-relative denominator test.
 *  082326 MF,CC #242 follow-up: restore TA_VAR's outlier trigger, at 1e3,
 *               on BOTH axes -- the output reads S_xy and S_y too.
 *  082326 MF,CC Fix #253. Test the base price of a return exactly instead of
 *               against the fixed TA_IS_ZERO band, which collapsed beta to
 *               zero for any instrument quoted small enough to fall under it.
 *  123026 MF,CC Keep the window's returns in a ring: one divide per return.
 */

int beta_lookback(int optInTimePeriod)
{
   return optInTimePeriod;
}

TA_RetCode beta(int startIdx, int endIdx,
   const double inReal0[],
   const double inReal1[],
   int optInTimePeriod,
   int *outBegIdx, int *outNBElement,
   double outReal[])
{
   double S_xx = 0.0f; /* sum of x * x */
   double S_xy = 0.0f; /* sum of x * y */
   double S_x = 0.0f; /* sum of x */
   double S_y = 0.0f; /* sum of y */
   double last_price_x = 0.0f; /* the last price read from inReal0 */
   double last_price_y = 0.0f; /* the last price read from inReal1 */
   double tmp_real = 0.0f; /* temporary variable */
   double shift_x = 0.0f; /* origin the x returns are measured against */
   double shift_y = 0.0f; /* origin the y returns are measured against */
   double denom = 0.0f; /* n*S_xx - S_x*S_x, the regression denominator */
   double denom_scale = 0.0f; /* n*S_xx, the scale denom is extracted from */
   double leaving_xx = 0.0f; /* squared x deviation the previous bar removed */
   double leaving_yy = 0.0f; /* squared y deviation the previous bar removed */
   double S_yy = 0.0f; /* sum of y * y, carried ONLY for the outlier trigger */
   int j, k, barsSinceReseed;
   double x; /* the 'x' value, which is the last change between values in inReal0 */
   double y; /* the 'y' value, which is the last change between values in inReal1 */
   double n = 0.0f;
   int i, outIdx;
   int nbInitialElementNeeded;

   /* The returns in the window: a divide each, and every bar reads one again
    * when it leaves.
    */
   typedef struct { double x; double y; } BarReturn;
   CIRCBUF_PROLOG_CLASS( ret, BarReturn, 60 );

   /** DESCRIPTION OF ALGORITHM:
    *   The Beta 'algorithm' is a measure of a stocks volatility vs from index. The index prices
    *   are given in inReal0 and the stock prices are given in inReal1. The size of these vectors
    *   should be equal. The algorithm is to calculate the change between prices in both vectors
    *   and then 'plot' these changes are points in the Euclidean plane. The x value of the point
    *   is market return and the y value is the security return. The beta value is the slope of a
    *   linear regression through these points. A beta of 1 is simple the line y=x, so the stock
    *   varies percisely with the market. A beta of less than one means the stock varies less than
    *   the market and a beta of more than one means the stock varies more than market. A related
    *   value is the Alpha value (see TA_ALPHA) which is the Y-intercept of the same linear regression.
    */

   /* Validate the calculation method type and
    * identify the minimum number of input
    * consume before the first value is output..
    */
   nbInitialElementNeeded = optInTimePeriod;

   /* Move up the start index if there is not
    * enough initial data.
    */
   if( startIdx < nbInitialElementNeeded )
      startIdx = nbInitialElementNeeded;

   /* Make sure there is still something to evaluate. */
   if( startIdx > endIdx )
   {
      *outBegIdx = 0;
      *outNBElement = 0;
      return TA_SUCCESS;
   }

   /* Consume first input. */
   CIRCBUF_INIT_CLASS( ret, BarReturn, optInTimePeriod );
   i = startIdx-nbInitialElementNeeded;
   last_price_x = inReal0[i];
   last_price_y = inReal1[i];

   /* Measure the returns against a shift near the window, as TA_VAR does for
    * its values (#118) and TA_CORREL for its prices (#242).
    *
    * Returns are near-zero-mean, so on a series that jitters this changes
    * little. It is decisive on a series that DRIFTS: a steadily rising price
    * gives near-identical returns, S_x*S_x then equals n*S_xx to every digit,
    * and the denominator n*S_xx - S_x*S_x is left as pure rounding noise --
    * measured at +/-2e-16 of its own scale, sign included. Wilkinson's BIG and
    * LITTLE are exactly that shape, and beta of such a series against itself
    * came back 0 instead of 1.
    *
    * Anchor on the window's first return here; every later re-anchor uses the
    * window mean, which is better centred but costs a pass this one cannot
    * afford before the sums exist.
    */
   i++;

   /* A return needs a non-zero base price and nothing more: the test is exact,
    * not the fixed TA_IS_ZERO band it used to be. A price carries the quote
    * unit, so that band declared every bar of a small-quoted instrument
    * "no previous price", left every return at -shift, and collapsed beta to
    * zero (issue #253).
    */
   if( last_price_x != 0.0 )
      shift_x = (inReal0[i]-last_price_x)/last_price_x;
   if( last_price_y != 0.0 )
      shift_y = (inReal1[i]-last_price_y)/last_price_y;

   while( i < startIdx )
   {
      x = 0.0;
      tmp_real = inReal0[i];
      if( last_price_x != 0.0 )
         x = (tmp_real-last_price_x)/last_price_x;
      last_price_x = tmp_real;
      ret_x[ret_Idx] = x;
      x -= shift_x;

      y = 0.0;
      tmp_real = inReal1[i++];
      if( last_price_y != 0.0 )
         y = (tmp_real-last_price_y)/last_price_y;
      last_price_y = tmp_real;
      ret_y[ret_Idx] = y;
      y -= shift_y;
      CIRCBUF_NEXT(ret);

      S_xx += x*x;
      S_yy += y*y;
      S_xy += x*y;
      S_x += x;
      S_y += y;
   }

   outIdx = 0; /* First output always start at index zero */
   n = (double)optInTimePeriod;
   barsSinceReseed = 32 * optInTimePeriod;
   do
   {
      x = 0.0;
      tmp_real = inReal0[i];
      if( last_price_x != 0.0 )
         x = (tmp_real-last_price_x)/last_price_x;
      last_price_x = tmp_real;
      ret_x[ret_Idx] = x;
      x -= shift_x;

      y = 0.0;
      tmp_real = inReal1[i++];
      if( last_price_y != 0.0 )
         y = (tmp_real-last_price_y)/last_price_y;
      last_price_y = tmp_real;
      ret_y[ret_Idx] = y;
      y -= shift_y;
      CIRCBUF_NEXT(ret);

      S_xx += x*x;
      S_yy += y*y;
      S_xy += x*y;
      S_x += x;
      S_y += y;

      denom_scale = n * S_xx;
      denom = denom_scale - (S_x * S_x);

      /* Re-anchor and rebuild when the shift has gone stale. Three triggers:
       * the denominator has shrunk below 1e-6 of the scale
       * it is extracted from; OR the return that just left sat so far from the
       * shift that its squared term dwarfs what remains; OR at least every 32
       * windows.
       *
       * The outlier trigger earns its multiply and compare here, contrary to
       * what "returns are stationary" suggests: a bad tick makes one return
       * enormous, the ordinary ones fall below its ulp and are never really
       * added, and when it leaves the subtraction takes back a term they were
       * never part of. The residue is a consistent OFFSET, so the cancellation
       * trigger above cannot see it -- denom/denom_scale stays ~1 -- and only
       * the periodic re-anchor recovers, up to 32*period bars later. Measured
       * without it: a 1e8 tick left 286 of 386 bars wrong, the worst by 0.36
       * ABSOLUTE. Cost is ~3% and mostly unmeasurable on the bench corpus
       * (randwalk/GBM/trend-chop), where it fires on 0.00% of bars -- but that
       * is a corpus figure, not a bound. Isolated against the same body without
       * the disjunct it is +16-20% on a stale-quote/illiquid series (1.5% fire
       * rate) and +54-64% on constructed near-flat or gapped shapes (5.1%).
       * The cost is the reseed it triggers, so it tracks the fire rate; on data
       * that never triggers it, the compare is free.
       *
       * BOTH axes are watched, and the y one is not redundant. The denominator
       * is x-only, so it is tempting to conclude -- as an earlier draft of this
       * did -- that a y trigger catches nothing. It catches plenty: the OUTPUT
       * also reads S_xy and S_y, which a y-side outlier corrupts with nothing on
       * the x side able to see it. Measured on test_beta_outlier_transit's own
       * ladder with the spike moved from px to py: 12 of 24 rungs fail without
       * the second disjunct, worst 156x relative; 0 of 24 with it. The earlier
       * experiment that found it inert was run on an x-only corpus, where it is
       * inert by construction. TA_CORREL, fixed by the same #242 work, watches
       * both from the start; this brings BETA level. S_yy exists only to scale
       * this test -- nothing else reads it.
       *
       * The threshold is 1e3, not the 1e6 a price-scale series takes, because a
       * return amplifies: a tick multiplying the price by k puts k-1 into the
       * return and (k-1)^2 into S_xx, so the ratio when that term leaves lands
       * an order or two below the value-scale case. At 1e6 a 1e5 tick slips
       * through and leaves a flat 2.5e-5 relative error on 285 of 386 bars.
       * Pinned by test_beta_outlier_transit.
       */
      barsSinceReseed--;
      if( denom < 0.000001 * denom_scale
         || leaving_xx > 1000.0 * S_xx
         || leaving_yy > 1000.0 * S_yy
         || barsSinceReseed <= 0 )
      {
         barsSinceReseed = 32 * optInTimePeriod;

         tmp_real = 0.0;
         shift_y = 0.0;
         k = ret_Idx;
         for( j=0; j < optInTimePeriod; j++ )
         {
            tmp_real += ret_x[k];
            shift_y += ret_y[k];
            k++;
            if( k >= optInTimePeriod )
               k = 0;
         }
         shift_x = tmp_real/n;
         shift_y = shift_y/n;

         S_xx = 0.0;
         S_yy = 0.0;
         S_xy = 0.0;
         S_x = 0.0;
         S_y = 0.0;
         k = ret_Idx;
         for( j=0; j < optInTimePeriod; j++ )
         {
            x = ret_x[k] - shift_x;
            y = ret_y[k] - shift_y;
            S_xx += x*x;
            S_yy += y*y;
            S_xy += x*y;
            S_x += x;
            S_y += y;
            k++;
            if( k >= optInTimePeriod )
               k = 0;
         }

         denom_scale = n * S_xx;
         denom = denom_scale - (S_x * S_x);

         /* n*S_xx - S_x*S_x is non-negative by Cauchy-Schwarz, but it is
          * extracted as a difference, so its SIGN is not guaranteed on a window
          * whose returns are all the same value. Enforce the invariant HERE and
          * not at the divide: a negative denom always reseeds on the same bar
          * (it makes the first trigger true whenever denom_scale is positive,
          * and denom_scale == 0 reduces that trigger to `denom < 0`), so the
          * divide below can rely on it being >= 0.
          */
         if( denom < 0.0 )
            denom = 0.0;
      }

      x = ret_x[ret_Idx] - shift_x;
      y = ret_y[ret_Idx] - shift_y;

      /* Write the output.
       *
       * The denominator is tested against ITS OWN scale, not a fixed band: it
       * is quadratic in the return volatility, so an absolute 1e-14 threshold
       * stops meaning "the regressor does not vary" and starts meaning "the
       * returns are small". The literal is TA_EPSILON, and the plain `>` also
       * rejects a negative denominator rather than dividing by it.
       */
      if( denom > 0.00000000000001 * denom_scale )
         outReal[outIdx++] = ((n * S_xy) - (S_x * S_y)) / denom;
      else
         outReal[outIdx++] = 0.0;

      /* Remove the return that leaves the window. */
      leaving_xx = x*x;
      leaving_yy = y*y;
      S_xx -= x*x;
      S_yy -= y*y;
      S_xy -= x*y;
      S_x -= x;
      S_y -= y;
   } while( i <= endIdx );

   CIRCBUF_DESTROY(ret);

   /* All done. Indicate the output limits and return. */
   *outNBElement = outIdx;
   *outBegIdx = startIdx;

   return TA_SUCCESS;
}
