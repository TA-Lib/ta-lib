/* TA-LIB Copyright (c) 1999-2027, Mario Fortier
 * SPDX-License-Identifier: BSD-3-Clause
 */

#ifndef SERVER_VERIFY_H
#define SERVER_VERIFY_H

#include "ta_error_number.h"
#include "ta_libc.h"
#include "codegen_pipe.h"

#define SV_MAX_PIPES 6

/* Initialize server verification with one or more server pipes.
 * `langs[i]` is the language token of pipes[i] ("c"/"rust"/"java"/"csharp"/"ts"/"go"),
 * used to pick the per-pipe comparison policy (bitwise vs the language's
 * transcendental bound). Called from ta_regtest.c when --codegen is active. */
void server_verify_init(CodegenPipe *pipes[], const char *langs[], int nbPipes);

/* Shut down server verification (frees buffers). */
void server_verify_shutdown(void);

/* Returns 1 if server verification is active (at least one pipe). */
int server_verify_active(void);

/* How many candle-setting changes have been pushed to servers, summed over all
 * pipes (#215). A caller that varies the settings asserts this moved: a sweep
 * whose settings never reached the servers compares every language at the
 * defaults and passes without testing anything it claims to test. */
int server_verify_ride_silent_pipes(void);
int server_verify_ride_cases(void);
/* Open/Update plus OpenAndFill bars the ride compared, summed over pipes. */
long long server_verify_ride_bars(void);

int server_verify_candle_syncs(void);

/* Comparisons whose verdict was actually taken, summed over pipes. Require this
 * to ADVANCE across a gate: "no failure reported" and "nothing was ever
 * compared" are otherwise the same observation, which is how a server erroring
 * every request produced a byte-identical green run. */
int server_verify_comparisons(void);

/* The subset of those that compared output VALUES. Read this, not the total,
 * in a floor asking whether a test group verified anything: `comparisons` also
 * counts server_verify_lookback_parity, which compares no number. */
int server_verify_value_comparisons(void);

/* Verify a C function call against all active servers.
 *
 * Uses ta_abstract metadata to build JSON-RPC requests internally.
 * Test authors only need to pass the same data they already have.
 *
 * funcName:         Function name WITHOUT "TA_" prefix (e.g. "RSI", "BBANDS")
 * startIdx/endIdx:  Range passed to the C function
 * nbBars:           Length of input arrays
 * crefRetCode:      Return code from C reference call
 * crefOutBegIdx:    outBegIdx from C reference call
 * crefOutNbElement: outNbElement from C reference call
 * inputs:           NULL-terminated array of input data pointers in signature order.
 *                   For Price inputs, pass components in OHLCV+OI order (only used ones).
 *                   For Real inputs, pass each array in order.
 * optParams:        Optional parameter values in signature order, all as double.
 *                   Integer params are truncated internally based on ta_abstract type info.
 *                   NULL if no optional params.
 * nbOptParams:      Number of elements in optParams (0 if none).
 * outReal:          NULL-terminated array of C real output buffers, or NULL if none.
 * outInteger:       NULL-terminated array of C integer output buffers, or NULL if none.
 *
 * Returns TA_TEST_PASS on success (or if no servers are active).
 */
/* While on, server_verify() asks each server for its single-precision tier
 * ("use_float"), so the caller's outputs must come from TA_S_<F> and its inputs
 * must be float-representable. Languages with no single-precision surface are
 * skipped; a server that does not acknowledge the float path fails. */
void server_verify_set_float(int on);

/* The bound held to a language that never fuses, where the caller's data leaves
 * mostly rounding: about 3x the largest deviation measured. 0 restores
 * CODEGEN_UNFUSED_TOL. */
void server_verify_set_unfused_tol(double tol);

/* 1 if a live pipe serves the single-precision tier. A float-mode call asserts
 * it compared something only under this, not under server_verify_active(). */
int server_verify_float_active(void);

/* While on, each server replays the whole request through its stream tiers
 * instead of only its first bars. A request over the ride cap is not
 * replayed at all. */
void server_verify_set_ride_whole(int on);

/* While nonzero, each server opens both its stream legs on this many bars
 * (Open, then OpenAndFill) and feeds the rest by Update. */
void server_verify_set_ride_open_at(int historyLen);
/* While nonzero, the Open leg calls Advance twice before Update on this bar. */
void server_verify_set_ride_advance_at(int bar);
/* While on, both stream legs Peek each bar before its Update and require the
 * two to agree bit for bit. */
void server_verify_set_ride_peek(int on);
/* The fewest passing replays, over the live pipes, that echoed back every ride
 * setting above that is nonzero. Each setter clears the count. */
int server_verify_ride_honored_min(void);

ErrorNumber server_verify(
    const char       *funcName,
    TA_Integer        startIdx,
    TA_Integer        endIdx,
    int               nbBars,
    TA_RetCode        crefRetCode,
    TA_Integer        crefOutBegIdx,
    TA_Integer        crefOutNbElement,
    const TA_Real    *inputs[],
    const double      optParams[],
    int               nbOptParams,
    const TA_Real    *outReal[],
    const TA_Integer *outInteger[]
);

/* Lookback-tier vs batch-tier agreement, WITHIN one server (issue #256).
 *
 * A different property from server_verify() above: that function deliberately
 * skips reject cases ("parameter validation is implementation-specific and may
 * differ between C and server") because it compares ACROSS languages. This
 * checks the property that must hold regardless: does server X's own
 * abstract_get_lookback verdict for a parameter vector (accept iff lookback >=
 * 0) agree with server X's own batch-call verdict for the SAME vector (accept
 * iff retCode == Success)? A caller sizes its buffers from the lookback before
 * trusting the batch call, so a lookback that answers a plausible number for
 * parameters the batch call will reject is a lie a wrapper cannot detect --
 * the same rule test_period_boundary.c's pbSweepRunCase already asserts
 * in-process for C (TA_GetLookback vs TA_CallFunc), extended here to each
 * generated server. No cross-language comparison and no output values: `inputs`
 * only needs to be shape-valid (a batch request must serialize SOME array of
 * the right length), so callers reuse whatever data they already have on hand.
 *
 * funcName/startIdx/endIdx/nbBars/inputs/optParams/nbOptParams: same meaning as
 * server_verify() above. Returns TA_TEST_PASS on agreement (or if no servers
 * are active).
 */
ErrorNumber server_verify_lookback_parity(
    const char    *funcName,
    TA_Integer     startIdx,
    TA_Integer     endIdx,
    int            nbBars,
    const TA_Real *inputs[],
    const double   optParams[],
    int            nbOptParams
);

/* The lookback each server answers for one parameter vector against the
 * in-process library's, under the unstable periods and candle settings the
 * library holds at the call. Every other lookback comparison with C runs at
 * the default settings, and a port's lookback call evaluated on default
 * settings is invisible through a batch outBegIdx wherever the body restates
 * the expression instead of calling it. optParams NULL selects the defaults.
 */
ErrorNumber server_verify_lookback_value(
    const char   *funcName,
    const double  optParams[],
    int           nbOptParams
);

/* How many lookback numbers server_verify_lookback_value compared. */
int server_verify_lookback_values(void);

#endif
