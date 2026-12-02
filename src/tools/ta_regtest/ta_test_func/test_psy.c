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
 *   notice, this list of conditions and the following disclaimer in
 *   the documentation and/or other materials provided with the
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
 * (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS
 * OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS
 * INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY,
 * WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE
 * OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE,
 * EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
 */

/* List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  NL       Nimesh Lokhande
 *  MF       Mario Fortier
 *  CC       Claude Code (AI assistant)
 *
 * Change history:
 *
 *  MMDDYY BY     Description
 *  -------------------------------------------------------------------
 *  112926 NL     Initial Version (#625).
 *  120226 MF,CC  External goldens on a series with flat runs (#625).
 */

/* Description:
 *
 *   Test TA_PSY (Psychological Line).
 *
 *   Legs:
 *     A. EXTERNAL ORACLE: trading-signals 8.3.0 (class PSL) goldens on the
 *        252-bar reference close at zero tolerance, including bar 101 (the
 *        flat close-to-close bar that discriminates strict '>' from '>=').
 *     B. Lookback and output range, including one bar short, one bar, and
 *        startIdx < lookback clamp.
 *     C. Synthetic legs: strictly rising (100.0), strictly falling (0.0),
 *        all-flat (0.0), and hand-computed mixed series.
 *     D. In-place aliasing (outReal == inReal), bitwise against out-of-place.
 *     E. Range invariance, bitwise, for every startIdx.
 *     F. Naive per-window definition check, bitwise.
 *     G. Cross-language routing (server_verify) on synthetic series.
 *     H. EXTERNAL ORACLES on a hand series whose flat run fills whole windows
 *        and whose repeats enter and leave the window, at zero tolerance.
 */

/**** Headers ****/
#include <math.h>
#include <stdio.h>
#include <string.h>

#include "ta_test_priv.h"
#include "ta_test_func.h"
#include "ta_utility.h"
#include "server_verify.h"

/**** Local declarations. ****/
#define PSY_CAP 1024 /* > history->nbBars */

typedef struct {
  const char *tag;
  const double *in;
  int nb;
} PsySeries;

typedef struct {
  int period;
  int bar;
  double want;
} PsyGolden;

/* trading-signals 8.3.0 (`npm install trading-signals@8.3.0`, class `PSL`
 * with `{ interval: N }`) run over the 252 reference closes
 * (`TA_SREF_close_daily_ref_0_PRIV`). Tolerance is zero (bitwise equal):
 * every value is `(100.0 * k) / N`. Bar 101 has `close[100] == close[101] ==
 * 116.0`, so any `>=` bug fails every period's bar-101 golden. */
static const PsyGolden psyOracle[] = {
    {1, 1, 100.00000000000000},    {1, 2, 0.00000000000000},
    {1, 3, 100.00000000000000},    {1, 101, 0.00000000000000},
    {1, 251, 0.00000000000000},    {2, 2, 50.00000000000000},
    {2, 101, 0.00000000000000},    {2, 251, 0.00000000000000},
    {10, 10, 60.00000000000000},   {10, 12, 70.00000000000000},
    {10, 101, 20.00000000000000},  {10, 251, 50.00000000000000},
    {12, 12, 66.666666666666671},  {12, 13, 58.333333333333336},
    {12, 14, 66.666666666666671},  {12, 101, 25.000000000000000},
    {12, 102, 16.666666666666668}, {12, 251, 50.000000000000000},
    {14, 14, 64.285714285714292},  {14, 101, 35.714285714285715},
    {14, 102, 28.571428571428573}, {14, 251, 50.000000000000000},
    {24, 24, 54.166666666666664},  {24, 25, 50.000000000000000},
    {24, 101, 45.833333333333336}, {24, 102, 41.666666666666664},
    {24, 251, 54.166666666666664},
};
#define NB_PSY_ORACLE ((int)(sizeof(psyOracle) / sizeof(psyOracle[0])))

/* ta-lib-oracles capture_625_psy.py (43fbee6), whose PSY was written from the
 * Rakuten, Nomura, Futu and MyTT statements alone, over its hand_series():
 * trading-signals 8.3.0 (class PSL) and pandas-ta-classic 0.6.52 (`ta.psl`,
 * from bar N on) give the same doubles. */
#define PSY_HAND_NB 110
static const double psyHand[PSY_HAND_NB] = {
    50.0,  50.0,  50.0,  50.0,  50.0,  50.0,  50.0,  50.0,  50.0,  50.0,
    50.0,  50.0,  50.0,  50.0,  50.0,  50.0,  50.0,  50.0,  50.0,  50.0,
    50.0,  50.0,  50.0,  50.0,  50.0,  50.0,  50.0,  50.0,  50.0,  50.0,
    50.25, 50.5,  50.75, 51.0,  51.25, 51.5,  51.75, 52.0,  52.25, 52.5,
    52.75, 53.0,  53.25, 53.5,  53.75, 54.0,  54.25, 54.5,  54.75, 55.0,
    55.25, 55.5,  55.75, 56.0,  56.25, 56.5,  56.75, 57.0,  57.25, 57.5,
    57.13, 56.76, 56.39, 56.02, 55.65, 55.28, 54.91, 54.54, 54.17, 53.8,
    53.43, 53.06, 52.69, 52.32, 51.95, 51.58, 51.21, 50.84, 50.47, 50.1,
    49.73, 49.36, 48.99, 48.62, 48.25, 47.88, 47.51, 47.14, 46.77, 46.4,
    44.1,  44.1,  44.35, 44.35, 44.2,  44.2,  44.2,  44.6,  44.45, 44.45,
    44.9,  44.9,  44.9,  44.9,  45.15, 45.05, 45.05, 45.3,  45.3,  45.31};
static const PsyGolden psyHandOracle[] = {
    {1, 30, 100.0},                {1, 60, 0.0},
    {1, 91, 0.0},                  {3, 29, 0.0},
    {3, 30, 33.333333333333336},   {3, 31, 66.666666666666671},
    {3, 32, 100.0},                {3, 60, 66.666666666666671},
    {3, 92, 33.333333333333336},   {3, 93, 33.333333333333336},
    {3, 109, 66.666666666666671},  {12, 29, 0.0},
    {12, 30, 8.3333333333333339},  {12, 41, 100.0},
    {12, 60, 91.666666666666671},  {12, 72, 0.0},
    {12, 100, 25.0},               {12, 109, 33.333333333333336},
    {25, 29, 0.0},                 {25, 30, 4.0},
    {25, 54, 100.0},               {25, 60, 96.0},
    {25, 85, 0.0},                 {25, 109, 24.0},
};
#define NB_PSY_HAND_ORACLE ((int)(sizeof(psyHandOracle) / sizeof(psyHandOracle[0])))

#define PSY_MIXED_NB 10
static const double psyMixed[PSY_MIXED_NB] = {
    /* diffs: +1, 0, -1, +1, +1, 0, +1, -1, +1 */
    10.0, 11.0, 11.0, 10.0, 12.0, 13.0, 13.0, 14.0, 12.0, 15.0};

#define PSY_SYNTH_NB 20
static const double psyRising[PSY_SYNTH_NB] = {
    1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20};
static const double psyFalling[PSY_SYNTH_NB] = {
    20, 19, 18, 17, 16, 15, 14, 13, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1};
static const double psyFlat[PSY_SYNTH_NB] = {50, 50, 50, 50, 50, 50, 50,
                                             50, 50, 50, 50, 50, 50, 50,
                                             50, 50, 50, 50, 50, 50};

/**** Local functions declarations. ****/
static ErrorNumber test_psy_oracle(const TA_History *history, int *nbCompared);
static ErrorNumber test_psy_hand_oracle(int *nbCompared);
static ErrorNumber test_psy_range(const TA_History *history, int *nbCalls);
static ErrorNumber test_psy_synthetic(int *nbCompared);
static ErrorNumber test_psy_inplace(const TA_History *history, int *nbCompared);
static ErrorNumber test_psy_invariance(const PsySeries *s, int period,
                                       int *nbCompared);
static ErrorNumber test_psy_definition(const PsySeries *s, int period,
                                       int *nbCompared);
static ErrorNumber test_psy_route(const PsySeries *s, int period,
                                  int *nbRouted);

/**** Global functions definitions. ****/
ErrorNumber test_func_psy(TA_History *history) {
  static const int invPeriods[] = {1, 2, 3, 12, 24};
  static const int defPeriods[] = {1, 2, 3, 5, 12, 24, 50};
  PsySeries close, mixed, rising, falling, flat;
  ErrorNumber e;
  int nbOracle = 0, nbHand = 0, nbRange = 0, nbSynth = 0, nbInplace = 0;
  int nbInv = 0, nbInvMixed = 0, nbDef = 0, nbDefMixed = 0, nbRouted = 0;
  unsigned int p;

  TA_SetUnstablePeriod(TA_FUNC_UNST_ALL, 0);

  close.tag = "reference close";
  close.in = history->close;
  close.nb = (int)history->nbBars;
  mixed.tag = "mixed";
  mixed.in = psyMixed;
  mixed.nb = PSY_MIXED_NB;
  rising.tag = "rising";
  rising.in = psyRising;
  rising.nb = PSY_SYNTH_NB;
  falling.tag = "falling";
  falling.in = psyFalling;
  falling.nb = PSY_SYNTH_NB;
  flat.tag = "flat";
  flat.in = psyFlat;
  flat.nb = PSY_SYNTH_NB;

  e = test_psy_oracle(history, &nbOracle);
  if (e != TA_TEST_PASS)
    return e;
  if (nbOracle != NB_PSY_ORACLE) {
    printf("PSY oracle Fail: compared %d values, expected %d\n", nbOracle,
           NB_PSY_ORACLE);
    return TA_TESTUTIL_TFRR_BAD_CALCULATION;
  }

  e = test_psy_hand_oracle(&nbHand);
  if (e != TA_TEST_PASS)
    return e;
  if (nbHand != NB_PSY_HAND_ORACLE) {
    printf("PSY hand oracle Fail: compared %d values, expected %d\n", nbHand,
           NB_PSY_HAND_ORACLE);
    return TA_TESTUTIL_TFRR_BAD_CALCULATION;
  }

  e = test_psy_range(history, &nbRange);
  if (e != TA_TEST_PASS)
    return e;

  e = test_psy_synthetic(&nbSynth);
  if (e != TA_TEST_PASS)
    return e;

  e = test_psy_inplace(history, &nbInplace);
  if (e != TA_TEST_PASS)
    return e;

  for (p = 0; p < sizeof(invPeriods) / sizeof(invPeriods[0]); p++) {
    e = test_psy_invariance(&close, invPeriods[p], &nbInv);
    if (e != TA_TEST_PASS)
      return e;
    if (invPeriods[p] < mixed.nb) {
      e = test_psy_invariance(&mixed, invPeriods[p], &nbInvMixed);
      if (e != TA_TEST_PASS)
        return e;
    }
  }

  for (p = 0; p < sizeof(defPeriods) / sizeof(defPeriods[0]); p++) {
    e = test_psy_definition(&close, defPeriods[p], &nbDef);
    if (e != TA_TEST_PASS)
      return e;
    if (defPeriods[p] < mixed.nb) {
      e = test_psy_definition(&mixed, defPeriods[p], &nbDefMixed);
      if (e != TA_TEST_PASS)
        return e;
    }
  }

  if (nbRange == 0 || nbSynth == 0 || nbInplace == 0 || nbInv == 0 ||
      nbInvMixed == 0 || nbDef == 0 || nbDefMixed == 0) {
    printf("PSY Fail: a leg compared nothing (range %d, synth %d, inplace %d, "
           "inv %d, inv mixed %d, def %d, def mixed %d)\n",
           nbRange, nbSynth, nbInplace, nbInv, nbInvMixed, nbDef, nbDefMixed);
    return TA_TESTUTIL_TFRR_BAD_CALCULATION;
  }

  if (server_verify_active()) {
    static const struct {
      int series;
      int period;
    } route[] = {
        {0, 1}, {0, 3}, {0, 5}, {1, 1}, {1, 12}, {2, 12}, {3, 1}, {3, 12},
    };
    const PsySeries *rs[4];
    unsigned int r;

    rs[0] = &mixed;
    rs[1] = &rising;
    rs[2] = &falling;
    rs[3] = &flat;
    for (r = 0; r < sizeof(route) / sizeof(route[0]); r++) {
      e = test_psy_route(rs[route[r].series], route[r].period, &nbRouted);
      if (e != TA_TEST_PASS)
        return e;
    }
  }

  return TA_TEST_PASS;
}

/**** Local functions definitions. ****/

static int psy_bit_eq(double a, double b) {
  return memcmp(&a, &b, sizeof(double)) == 0;
}

static ErrorNumber psy_call(const char *label, const double *in, int startIdx,
                            int endIdx, int period, int wantBeg, int wantNb,
                            double *out) {
  TA_Integer begIdx, nbElement;
  TA_RetCode retCode;

  retCode = TA_PSY(startIdx, endIdx, in, period, &begIdx, &nbElement, out);
  if (retCode != TA_SUCCESS) {
    printf("PSY Fail [%s N=%d %d..%d]: retCode = %d\n", label, period, startIdx,
           endIdx, (int)retCode);
    return TA_TESTUTIL_TFRR_BAD_RETCODE;
  }
  if (nbElement != wantNb || (wantNb != 0 && begIdx != wantBeg)) {
    printf("PSY Fail [%s N=%d %d..%d]: shape got (%d,%d) expected (%d,%d)\n",
           label, period, startIdx, endIdx, begIdx, nbElement, wantBeg, wantNb);
    return nbElement != wantNb ? TA_TESTUTIL_TFRR_BAD_OUTNBELEMENT
                               : TA_TESTUTIL_TFRR_BAD_BEGIDX;
  }
  return TA_TEST_PASS;
}

static ErrorNumber test_psy_oracle(const TA_History *history, int *nbCompared) {
  static double out[PSY_CAP];
  int nbBars = (int)history->nbBars;
  int k, lastPeriod = -1;

  if (nbBars != 252) {
    printf("PSY oracle Fail: goldens need the 252-bar corpus, got %d\n",
           nbBars);
    return TA_TESTUTIL_TFRR_BAD_PARAM;
  }

  for (k = 0; k < NB_PSY_ORACLE; k++) {
    int period = psyOracle[k].period;
    double got, want = psyOracle[k].want;

    if (period != lastPeriod) {
      ErrorNumber e;
      lastPeriod = period;
      e = psy_call("oracle", history->close, 0, nbBars - 1, period, period,
                   nbBars - period, out);
      if (e != TA_TEST_PASS)
        return e;
    }

    got = out[psyOracle[k].bar - period];
    (*nbCompared)++;
    if (!psy_bit_eq(got, want)) {
      printf("PSY oracle Fail [trading-signals 8.3.0 N=%d] at bar %d: got "
             "%.17g expected %.17g\n",
             period, psyOracle[k].bar, got, want);
      return TA_TESTUTIL_TFRR_BAD_CALCULATION;
    }
  }
  return TA_TEST_PASS;
}

static ErrorNumber test_psy_hand_oracle(int *nbCompared) {
  static double out[PSY_CAP];
  int k, lastPeriod = -1;

  for (k = 0; k < NB_PSY_HAND_ORACLE; k++) {
    int period = psyHandOracle[k].period;
    double got, want = psyHandOracle[k].want;

    if (period != lastPeriod) {
      ErrorNumber e;
      lastPeriod = period;
      e = psy_call("hand oracle", psyHand, 0, PSY_HAND_NB - 1, period, period,
                   PSY_HAND_NB - period, out);
      if (e != TA_TEST_PASS)
        return e;
    }

    got = out[psyHandOracle[k].bar - period];
    (*nbCompared)++;
    if (!psy_bit_eq(got, want)) {
      printf("PSY hand oracle Fail [N=%d] at bar %d: got %.17g expected "
             "%.17g\n",
             period, psyHandOracle[k].bar, got, want);
      return TA_TESTUTIL_TFRR_BAD_CALCULATION;
    }
  }
  return TA_TEST_PASS;
}

static ErrorNumber test_psy_range(const TA_History *history, int *nbCalls) {
  static const int periods[] = {1, 2, 10, 12, 14, 24, 100};
  static double out[PSY_CAP];
  int nbBars = (int)history->nbBars;
  unsigned int p;
  ErrorNumber e;

  for (p = 0; p < sizeof(periods) / sizeof(periods[0]); p++) {
    int period = periods[p];
    int lookback = period;

    if (TA_PSY_Lookback(period) != lookback) {
      printf("PSY lookback Fail [N=%d]: got %d expected %d\n", period,
             TA_PSY_Lookback(period), lookback);
      return TA_TESTUTIL_TFRR_BAD_BEGIDX;
    }
    e = psy_call("full", history->close, 0, nbBars - 1, period, lookback,
                 nbBars - lookback, out);
    if (e != TA_TEST_PASS)
      return e;
    e = psy_call("one short", history->close, 0, lookback - 1, period, 0, 0,
                 out);
    if (e != TA_TEST_PASS)
      return e;
    e = psy_call("one bar", history->close, 0, lookback, period, lookback, 1,
                 out);
    if (e != TA_TEST_PASS)
      return e;
    e = psy_call("clamp", history->close, lookback - 1, nbBars - 1, period,
                 lookback, nbBars - lookback, out);
    if (e != TA_TEST_PASS)
      return e;
    *nbCalls += 4;
  }
  return TA_TEST_PASS;
}

static ErrorNumber test_psy_synthetic(int *nbCompared) {
  static const int periods[] = {1, 2, 5, 12};
  /* psyMixed diffs (bars 1..9): +1, 0, -1, +1, +1, 0, +1, -1, +1
   * N=3 up counts for bars 3..9: 1, 1, 2, 2, 2, 1, 2 -> 100*k/3 */
  static const double mixedN3[] = {100.0 / 3.0, 100.0 / 3.0, 200.0 / 3.0,
                                   200.0 / 3.0, 200.0 / 3.0, 100.0 / 3.0,
                                   200.0 / 3.0};
  static double out[PSY_CAP];
  unsigned int p;
  int i;
  ErrorNumber e;

  for (p = 0; p < sizeof(periods) / sizeof(periods[0]); p++) {
    int period = periods[p];
    int nbOut = PSY_SYNTH_NB - period;

    e = psy_call("rising", psyRising, 0, PSY_SYNTH_NB - 1, period, period,
                 nbOut, out);
    if (e != TA_TEST_PASS)
      return e;
    for (i = 0; i < nbOut; i++) {
      (*nbCompared)++;
      if (!psy_bit_eq(out[i], 100.0)) {
        printf("PSY rising Fail [N=%d] at %d: got %.17g expected 100.0\n",
               period, i, out[i]);
        return TA_TESTUTIL_TFRR_BAD_CALCULATION;
      }
    }

    e = psy_call("falling", psyFalling, 0, PSY_SYNTH_NB - 1, period, period,
                 nbOut, out);
    if (e != TA_TEST_PASS)
      return e;
    for (i = 0; i < nbOut; i++) {
      (*nbCompared)++;
      if (!psy_bit_eq(out[i], 0.0)) {
        printf("PSY falling Fail [N=%d] at %d: got %.17g expected 0.0\n",
               period, i, out[i]);
        return TA_TESTUTIL_TFRR_BAD_CALCULATION;
      }
    }

    e = psy_call("flat", psyFlat, 0, PSY_SYNTH_NB - 1, period, period, nbOut,
                 out);
    if (e != TA_TEST_PASS)
      return e;
    for (i = 0; i < nbOut; i++) {
      (*nbCompared)++;
      if (!psy_bit_eq(out[i], 0.0)) {
        printf("PSY flat Fail [N=%d] at %d: got %.17g expected 0.0\n", period,
               i, out[i]);
        return TA_TESTUTIL_TFRR_BAD_CALCULATION;
      }
    }
  }

  e = psy_call("mixed N=3", psyMixed, 0, PSY_MIXED_NB - 1, 3, 3,
               PSY_MIXED_NB - 3, out);
  if (e != TA_TEST_PASS)
    return e;
  for (i = 0; i < PSY_MIXED_NB - 3; i++) {
    (*nbCompared)++;
    if (!psy_bit_eq(out[i], mixedN3[i])) {
      printf("PSY mixed Fail [N=3] at bar %d: got %.17g expected %.17g\n",
             3 + i, out[i], mixedN3[i]);
      return TA_TESTUTIL_TFRR_BAD_CALCULATION;
    }
  }

  return TA_TEST_PASS;
}

static ErrorNumber test_psy_inplace(const TA_History *history,
                                    int *nbCompared) {
  static const int periods[] = {1, 2, 10, 12, 14, 24};
  static double ref[PSY_CAP], buf[PSY_CAP];
  int nbBars = (int)history->nbBars;
  unsigned int p;
  int i;
  ErrorNumber e;

  for (p = 0; p < sizeof(periods) / sizeof(periods[0]); p++) {
    int period = periods[p];
    int nbOut = nbBars - period;

    e = psy_call("inplace ref", history->close, 0, nbBars - 1, period, period,
                 nbOut, ref);
    if (e != TA_TEST_PASS)
      return e;

    memcpy(buf, history->close, (size_t)nbBars * sizeof(double));
    e = psy_call("inplace", buf, 0, nbBars - 1, period, period, nbOut, buf);
    if (e != TA_TEST_PASS)
      return e;

    for (i = 0; i < nbOut; i++) {
      (*nbCompared)++;
      if (!psy_bit_eq(buf[i], ref[i])) {
        printf("PSY inplace Fail [N=%d] at bar %d: got %.17g expected %.17g\n",
               period, period + i, buf[i], ref[i]);
        return TA_TESTUTIL_TFRR_BAD_CALCULATION;
      }
    }
  }
  return TA_TEST_PASS;
}

static ErrorNumber test_psy_invariance(const PsySeries *s, int period,
                                       int *nbCompared) {
  static double full[PSY_CAP], sub[PSY_CAP];
  int startIdx, i;
  ErrorNumber e;

  e = psy_call(s->tag, s->in, 0, s->nb - 1, period, period, s->nb - period,
               full);
  if (e != TA_TEST_PASS)
    return e;

  for (startIdx = 0; startIdx < s->nb; startIdx++) {
    int wantBeg = startIdx < period ? period : startIdx;
    int wantNb = s->nb - wantBeg;
    e = psy_call(s->tag, s->in, startIdx, s->nb - 1, period, wantBeg, wantNb,
                 sub);
    if (e != TA_TEST_PASS)
      return e;
    for (i = 0; i < wantNb; i++) {
      (*nbCompared)++;
      if (!psy_bit_eq(sub[i], full[(wantBeg - period) + i])) {
        printf("PSY invariance Fail [%s N=%d startIdx=%d] at bar %d: got %.17g "
               "full %.17g\n",
               s->tag, period, startIdx, wantBeg + i, sub[i],
               full[(wantBeg - period) + i]);
        return TA_TESTUTIL_TFRR_BAD_CALCULATION;
      }
    }
  }
  return TA_TEST_PASS;
}

static ErrorNumber test_psy_definition(const PsySeries *s, int period,
                                       int *nbCompared) {
  static double got[PSY_CAP];
  int nbOut = s->nb - period;
  int i, j;
  ErrorNumber e;

  e = psy_call(s->tag, s->in, 0, s->nb - 1, period, period, nbOut, got);
  if (e != TA_TEST_PASS)
    return e;

  for (i = 0; i < nbOut; i++) {
    int bar = period + i;
    int up = 0;
    double want;
    for (j = bar - period + 1; j <= bar; j++) {
      if (s->in[j] > s->in[j - 1])
        up++;
    }
    want = (100.0 * (double)up) / (double)period;
    (*nbCompared)++;
    if (!psy_bit_eq(got[i], want)) {
      printf("PSY definition Fail [%s N=%d] at bar %d: got %.17g definition "
             "%.17g\n",
             s->tag, period, bar, got[i], want);
      return TA_TESTUTIL_TFRR_BAD_CALCULATION;
    }
  }
  return TA_TEST_PASS;
}

static ErrorNumber test_psy_route(const PsySeries *s, int period,
                                  int *nbRouted) {
  static double out[PSY_CAP];
  int nbOut = s->nb - period;
  int cmpBefore;
  double optIn[1];
  ErrorNumber e;

  e = psy_call(s->tag, s->in, 0, s->nb - 1, period, period, nbOut, out);
  if (e != TA_TEST_PASS)
    return e;

  optIn[0] = (double)period;
  cmpBefore = server_verify_comparisons();
  e = server_verify("PSY", 0, s->nb - 1, s->nb, TA_SUCCESS, period, nbOut,
                    (const TA_Real *[]){s->in, NULL}, optIn, 1,
                    (const TA_Real *[]){out, NULL}, NULL);
  if (e != TA_TEST_PASS)
    return e;
  if (server_verify_comparisons() == cmpBefore) {
    printf("PSY route [%s N=%d]: compared no server despite live pipes\n",
           s->tag, period);
    return TA_SV_ROUTED_VACUOUS;
  }
  (*nbRouted)++;
  return TA_TEST_PASS;
}
