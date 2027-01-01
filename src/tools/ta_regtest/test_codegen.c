/* TA-LIB Copyright (c) 1999-2027, Mario Fortier
 * SPDX-License-Identifier: BSD-3-Clause
 */

/* test_codegen.c — generic ta_abstract-driven codegen verification
 *
 * Replaces 3 hand-coded callbacks (SMA, MULT, RSI) with one generic
 * callback that uses ta_abstract to call ANY TA function. Handles
 * price inputs, multi-output, integer outputs, real optional params,
 * and unstable periods.
 */
#include "test_codegen.h"
#include "ta_test_priv.h"
#include "codegen_pipe.h"
#include "server_verify.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <math.h>
#include <float.h>
#include <time.h>

/* Display flag set by ta_regtest.c --no-guarded */
int g_hideGuarded = 0;

/* Float legs that actually compared values, i.e. where the server acknowledged
 * "use_float". Asserted non-zero so the leg cannot pass by never running —
 * but only when a language that HAS a float surface was tested. Rust is
 * concrete f64 and has none, so a Rust-only run legitimately compares zero
 * (that is what the dev nightly's debug-profile job does). */
static long g_floatLegCompared = 0;
static int  g_floatCapableLangTested = 0;
#include <limits.h>
#ifdef __APPLE__
#include <mach/mach_time.h>
#endif
#if defined(WIN32) || defined(_WIN32)
#include <windows.h>
/* Portability shims for the report-writing paths (MSVC has the same
 * functionality under different names). */
#define popen  _popen
#define pclose _pclose
/* Only the allocating form: realpath(rel, NULL) is _fullpath(NULL, rel, 0). */
#define realpath(rel, abs) _fullpath((abs), (rel), 0)
#endif

#include "ta_libc.h"
#include "ta_abstract.h"
#include "ta_utility.h"  /* TA_IS_ZERO / TA_IS_ZERO_SCALED / TA_IS_ZERO_OR_NEG (predicate parity truth) */
#include "fuzz_data.h"   /* shared, byte-identical input generator + output hasher */
#include "ta_stream_frame.h"  /* in-process Open/OpenAndFill/Close dispatch (issue #256) */
#include "ta_runtime_info_keys.h"
#include "../ta_alloc_check.h"

/* ---- Language definitions ---- */

typedef struct {
    const char *name;           /* "rust", "c", "java", "csharp", "ts", "tswasm", "go" */
    const char *display;        /* "Rust", "C", "Java", "C#", "TypeScript", "TS-WASM", "Go" */
    const char *const *argv;    /* NULL-terminated command array */
} CodegenLanguage;

static const char *const argv_rust[]  = {"./ta_codegen_serve_rust", NULL};
static const char *const argv_c[]     = {"./ta_codegen_serve_c", NULL};
static const char *const argv_java[]  = {"java", "-cp", "ta_codegen_java", "TaCodegenServe", NULL};
static const char *const argv_csharp[]= {"dotnet", "ta_codegen_csharp/TaCodegenServe.dll", NULL};
static const char *const argv_ts[]    = {"node", "ta_codegen_ts/tools/taCodegenServe.js", NULL};
static const char *const argv_tswasm[]= {"node", "ta_codegen_ts/tools/taCodegenServe.js", "--engine=wasm", NULL};
static const char *const argv_go[]    = {"./ta_codegen_serve_go", NULL};
static const CodegenLanguage ALL_LANGUAGES[] = {
    {"c",      "C",            argv_c},
    {"rust",   "Rust",         argv_rust},
    {"java",   "Java",         argv_java},
    {"csharp", "C#",           argv_csharp},
    {"ts",     "TypeScript",   argv_ts},
    {"tswasm", "TS-WASM",      argv_tswasm},
    {"go",     "Go",           argv_go},
};
#define NUM_LANGUAGES (sizeof(ALL_LANGUAGES) / sizeof(ALL_LANGUAGES[0]))

/* Which language servers implement the state-equivalence leg (#240): the
 * handle after Open(P) + (n-P) updates compared field-by-field against the
 * handle after Open(n).
 *
 * C only, and the reason is structural rather than a plan to catch up: the C
 * server is ONE translation unit that #includes every ta_*.c, so a stream
 * state struct is a complete type there and the comparator costs no new API
 * surface. In Rust the state lives in the `ta-lib` crate and the server is a
 * separate crate; Java and C# would need the fields opened up to their
 * servers. What the leg catches — a wrong offset in an emitted ring read — is
 * one IR rewrite reaching all four backends identically, which is the same
 * argument check_candle_windows.py makes for scanning one backend. */
static int codegen_lang_has_stream_state_probe(const char *lang)
{
    return lang && strcmp(lang, "c") == 0;
}

/* Which servers answer the peek non-commit leg: a handle peeked across the
 * history must be bit-identical to a twin that was not.
 *
 * It needs its own leg because the value legs cannot see the whole class. They
 * peek bar t and then update bar t with the SAME arguments, so a peek that
 * stored what the update was about to store leaves both the values and the
 * end-of-run state compare alike. Peeking a handle nobody then updates is what
 * makes the store survive to be seen.
 *
 * Measured, against a generator sabotage that commits every shadowed store at
 * its own slot: over a 32-function sample the leg ran on 23 and caught 15, of
 * which THREE were its alone — CCI (circular buffer), AVGDEV and IMI (rescan
 * window) were green on every other leg. It is blind on the extrema family
 * (MIN/MAX/VAR/LINEARREG/CORREL/MIDPRICE/WILLR/STDDEV) because the state
 * comparator skips the slack above the live window, which is exactly the slot
 * a peek touches there — and the next update overwrites it, so that one is
 * inert. The TOTAL gate for the property is structural, in the generator:
 * tests/all/peek_suite.rs asserts no peek frame stores into a handle buffer at all.
 *
 * C only, for the same structural reason the state-equivalence leg above is:
 * the probe compares the handle field-by-field around a peek, and only the C
 * server has the struct as a complete type. All four backends run a
 * non-committing frame, so what is C-only here is the OBSERVER, not the
 * property — which is why each backend also carries its own generator sweep. */
static int codegen_lang_has_peek_probe(const char *lang)
{
    return lang && strcmp(lang, "c") == 0;
}

/* The bound for a language that cannot be held bit-identical on a call that
 * reaches a transcendental, 0 for one that can. THE single definition — every
 * gate reads it (--xlang-hash through XlangServer.tolTranscendental), because
 * when they were separate literals they disagreed.
 *
 * Java: fdlibm is not the C libm (#113).
 * C#:   .NET does not guarantee `Math.*` reaches the platform libm, and on
 *       some hosts it does not. dev-nightly run 30776189041 produced 25 TA_LN
 *       mismatches on ubuntu-latest x86-64 from a commit that was bitwise-clean
 *       on ubuntu-24.04-arm and on a glibc-2.39 + .NET-10.0.10 box. Not a
 *       special-value problem: C and C# agree bit-for-bit on 0.0, -0.0 and
 *       negatives including the NaN payload, so it is a normal-value 1 ULP
 *       difference. A bitwise claim verified on one machine is a claim about
 *       that machine.
 * TS:   a JS engine's `Math.*` is neither correctly rounded nor glibc, and can
 *       differ between engines and engine versions.
 * Go:   the math package is Go's own, not libm, and its bits move with GOARCH
 *       and GOAMD64, which decide where its own polynomials fuse. */
double codegen_lang_transcendental_tol(const char *lang)
{
    if( !lang ) return 0.0;
    if( strcmp(lang, "java") == 0 || strcmp(lang, "csharp") == 0 )
        return CODEGEN_TRANSCENDENTAL_TOL;
    if( strcmp(lang, "ts") == 0 || strcmp(lang, "tswasm") == 0 )
        return CODEGEN_TRANSCENDENTAL_TOL_TS;
    if( strcmp(lang, "go") == 0 )
        return CODEGEN_TRANSCENDENTAL_TOL_GO;
    return 0.0;
}

/* TypeScript and its WASM engine never fuse a product and a sum, so the C with
 * their bits is ta_regtest_unfused's, which serves them and nothing else. Here
 * they are held only to the distance the spec states (rD2). */
#ifdef TA_REGTEST_UNFUSED
#define FUSES_APART(lang) 0
int codegen_lang_served(const char *lang)
{
    return strcmp(lang, "ts") == 0 || strcmp(lang, "tswasm") == 0;
}
#else
#define FUSES_APART(lang) (strcmp((lang), "ts") == 0 || strcmp((lang), "tswasm") == 0)
int codegen_lang_served(const char *lang)
{
    return !FUSES_APART(lang);
}
#endif

/* Rust and Go are concrete f64. */
int codegen_lang_serves_float(const char *lang)
{
    return !(lang && (strcmp(lang, "rust") == 0 || strcmp(lang, "go") == 0));
}

int codegen_lang_has_vmath_kernel(const char *lang)
{
    return strcmp(lang, "c") == 0 || strcmp(lang, "rust") == 0;
}

double codegen_scaled_dev(double c, double s)
{
    if( !isfinite(c) || !isfinite(s) )
        return ((isnan(c) && isnan(s)) || c == s) ? 0.0 : INFINITY;
    return fabs(c - s) / fmax(1.0, fabs(c));
}

/* Per language and function, the largest scaled deviation any tolerance-lane
 * compare saw. Reported for every function the lane compared, not only the
 * failing ones: the margin under the bound is what says whether it holds. */
#define TRANSC_MAX_FUNCS 512
typedef struct { char name[48]; double maxDev; } TranscMax;
static TranscMax g_transcMax[NUM_LANGUAGES][TRANSC_MAX_FUNCS];
static int       g_transcMaxCount[NUM_LANGUAGES];
/* Notes the full table could not hold. The caller has already passed the
 * compare on the strength of the report failing it later, so a dropped note
 * must fail the run, never vanish. */
static long      g_transcMaxDropped[NUM_LANGUAGES];

void codegen_transcendental_note(const char *lang, const char *funcName, double dev)
{
    unsigned int li;
    int f;
    if( !lang || !funcName ) return;
    for( li = 0; li < NUM_LANGUAGES; li++ )
        if( strcmp(ALL_LANGUAGES[li].name, lang) == 0 ) break;
    if( li == NUM_LANGUAGES ) return;
    for( f = 0; f < g_transcMaxCount[li]; f++ )
        if( strcmp(g_transcMax[li][f].name, funcName) == 0 ) break;
    if( f == g_transcMaxCount[li] )
    {
        if( f == TRANSC_MAX_FUNCS ) { g_transcMaxDropped[li]++; return; }
        snprintf(g_transcMax[li][f].name, sizeof(g_transcMax[li][f].name), "%s", funcName);
        g_transcMax[li][f].maxDev = 0.0;
        g_transcMaxCount[li]++;
    }
    if( !(dev <= g_transcMax[li][f].maxDev) )
        g_transcMax[li][f].maxDev = dev;
}

static int transc_max_by_name(const void *a, const void *b)
{
    return strcmp(((const TranscMax *)a)->name, ((const TranscMax *)b)->name);
}

int codegen_transcendental_report(void)
{
    int over = 0;
    for( unsigned int li = 0; li < NUM_LANGUAGES; li++ )
    {
        double bound = codegen_lang_transcendental_tol(ALL_LANGUAGES[li].name);
        if( bound <= 0.0 ) continue;
        qsort(g_transcMax[li], (size_t)g_transcMaxCount[li], sizeof(TranscMax),
              transc_max_by_name);
        for( int f = 0; f < g_transcMaxCount[li]; f++ )
        {
            double dev = g_transcMax[li][f].maxDev;
            printf("TRANSCENDENTAL MAX [%s] TA_%s %.3e\n",
                   ALL_LANGUAGES[li].name, g_transcMax[li][f].name, dev);
            if( !(dev <= bound) ) over++;
        }
        if( g_transcMaxDropped[li] > 0 )
        {
            printf("TRANSCENDENTAL MAX [%s] table full at %d functions: %ld "
                   "deviation(s) of other functions went unrecorded\n",
                   ALL_LANGUAGES[li].name, TRANSC_MAX_FUNCS, g_transcMaxDropped[li]);
            over++;
        }
    }
    if( over > 0 )
        printf("TRANSCENDENTAL LANE FAILED: %d function(s) over their language's "
               "bound (the TRANSCENDENTAL MAX lines above)\n", over);
    return over;
}

int codegen_vmath_near(double a, double b)
{
    return fuzz_vmath_near(a, b);
}

/* Which languages can be ASKED whether TA_INTEGER_DEFAULT on an enum:MAType
 * parameter selects the declared default. C and C# type that parameter as an
 * integer (a C# enum is an int with names), so the sentinel reaches their
 * validation and the substitution is what maps it back (#162). Rust types it as
 * a real enum yet stays answerable: its library-side TryFrom maps i32::MIN to
 * MAType::DEFAULT, which the per-slot prologue then substitutes -- do NOT "fix"
 * that asymmetry by adding rust below, it would delete a working leg. Java's MAType is
 * a real enum and Core takes MAType: the value is unrepresentable rather than
 * mishandled, its server would die constructing one
 * (MAType.values()[Integer.MIN_VALUE] throws), and substituting server-side
 * would only manufacture a green. Withheld vectors are counted and printed.
 * TS types it as the enum's literal union plus the sentinel, so it is asked.
 *
 * Lives up here with its sibling capability predicates because it has TWO
 * consumers: --xlang-hash's parameter vectors and the sentinel float leg
 * (#170). Same reason codegen_lang_transcendental_tol is one definition. */
static int codegen_lang_can_pass_enum_sentinel(const char *lang)
{
    if( !lang ) return 1;
    return strcmp(lang, "java") != 0;
}

/* The choice list's DEFAULT member (#182), or -1 when the enum declares none.
 * This is the spelling a typed enum CAN carry, so it reaches the substitution in
 * the one backend TA_INTEGER_DEFAULT cannot. Keyed on the name rather than a
 * literal 11: the value is enums.yaml's to choose. */
static int codegen_enum_default_member(const TA_OptInputParameterInfo *optInfo)
{
    const TA_IntegerList *l;
    unsigned int e;
    if( !optInfo || optInfo->type != TA_OptInput_IntegerList ) return -1;
    l = (const TA_IntegerList *)optInfo->dataSet;
    if( !l ) return -1;
    for( e = 0; e < l->nbElement; e++ )
        if( l->data[e].string && strcmp(l->data[e].string, "DEFAULT") == 0 )
            return l->data[e].value;
    return -1;
}

/* ---- Default-sentinel float leg counters (issue #170) ----
 * The sentinel pass is a SUBSET of the float leg, so it gets its own counters
 * rather than folding into g_floatLegCompared: a small subset behind a big
 * aggregate can be switched off entirely while the aggregate's floor stays
 * green on the cases that still run (the #162 lesson). Per LANGUAGE, because
 * the interesting failure — one server erroring on every sentinel request — is
 * invisible in a total that another server keeps non-zero.
 *
 * `eligible` counts functions that reached the pass with at least one slot
 * actually carrying a sentinel; it is what makes the floor precise under
 * --function= filters that select only parameterless functions. */
static long g_floatSentinelCompared[NUM_LANGUAGES];
static long g_floatSentinelEligible[NUM_LANGUAGES];
/* Of the comparisons, those that actually diffed OUTPUT ELEMENTS. A pass whose
 * two halves both answer "success, zero elements" compares retCode and nothing
 * else, so counting it as coverage would be the empty-output vacuity every
 * sibling gate here guards against. This, not `compared`, is what the floor
 * tests. */
static long g_floatSentinelWithOutput[NUM_LANGUAGES];
static long g_floatSentinelEnumWithheld = 0;

/* ---- startIdx-axis sweep counters (#236 step 2) ----
 * Per LANGUAGE, for the same reason as the sentinel counters above: a total
 * stays green while one server errors on every non-zero-startIdx request,
 * because the others keep it non-zero.
 *
 * `compared` counts (function, range) pairs that reached a real comparison;
 * `withOutput` counts those that diffed at least one OUTPUT ELEMENT. A pair
 * where both sides answer "success, zero elements" compares a retCode and
 * nothing else, so it is `compared` but not coverage — which is exactly the
 * shape this axis is meant to reach, since a produced count of zero is the one
 * case where the output bound switches off. */
static long g_startSweepCompared[NUM_LANGUAGES];
static long g_startSweepWithOutput[NUM_LANGUAGES];

/* ---- zero-produced-count comparisons ----
 * Calls where C answered TA_SUCCESS with outNBElement == 0 and the server's own
 * count was compared against it. Per LANGUAGE, for the reason the two counter
 * blocks above give: one server dropping out of the check is invisible in a
 * total the others keep non-zero.
 *
 * These are the calls the sibling counters deliberately do NOT count as
 * coverage — no output element is diffed, so as evidence about VALUES they are
 * vacuous. That is a statement about values, and it was read as a statement
 * about the whole response: the count comparison was skipped along with them.
 * It is cheap and it is not vacuous, because the two sides can disagree.
 *
 * What is still NOT compared at a zero count is outBegIdx. C's early returns
 * write 0 into it, but that is the C library's habit rather than a documented
 * contract, and the four backends were never held to it; asserting it here
 * would be a new cross-backend requirement rather than the closing of a hole,
 * so it stays a separate question. Named rather than left implicit — an
 * unstated omission here is what this counter exists to prevent. */
static long g_zeroCountCompared[NUM_LANGUAGES];

/* ---- Return-code census (#236 step 4) ----
 * The retCode of every value-comparison call and every index-range case,
 * counted per LANGUAGE and per code. NOT every code on the wire: the unstable
 * period, candle-setting, predicate-parity and stream_verify legs answer codes
 * this census does not see.
 *
 * Two jobs. The first is a floor: the server is about to become the place where
 * a thrown failure is turned back into a code, and a normalisation layer is a
 * new place for vacuity to hide. If it mapped everything onto one code and the
 * corpus only ever produced that code, nothing would notice — so the codes the
 * corpus is known to reach are required to keep being reached, per language,
 * because one server erroring on every request of a kind is invisible in a total
 * another server keeps non-zero. Same lesson as the float-sentinel counters
 * above, same shape.
 *
 * The second was a one-off: the printed distribution was captured from the
 * C-shaped path BEFORE the harness was pointed at the public API and diffed
 * against the same run afterwards, byte for byte, which is how the switch was
 * shown to move no return code — something no value comparison can see, because
 * a rejected call has no values to compare. That diff was manual and nothing
 * here re-checks it; what SURVIVES in the code is the floor above. Pinning the
 * exact counts was considered and rejected: they move with every added
 * function, so the pin would be re-baselined rather than believed.
 */
#define RC_BUCKETS 8
static const int RC_CODE[RC_BUCKETS] = { 0, 2, 3, 12, 13, 17, 5000, -1 };
static const char *const RC_NAME[RC_BUCKETS] = {
    "Success", "BadParam", "AllocErr", "OutOfRangeStartIndex",
    "OutOfRangeEndIndex", "InsufficientHistory", "InternalError", "other"
};
static long g_retCodeSeen[NUM_LANGUAGES][RC_BUCKETS];
/* Set when a language's pass COMPLETED, which `g_codegenCompared[]` cannot
 * stand in for: a filter that selects no function compares no values and
 * leaves that counter at 0 on a language that very much ran. */
static int g_langRan[NUM_LANGUAGES];

static void record_retcode( int langIndex, int code )
{
    int b;
    if( langIndex < 0 || langIndex >= (int)NUM_LANGUAGES )
        return;
    /* Every C internal-error site carries its own id (issue #259), so C reports
     * TA_INTERNAL_ERROR+id while the other three report the bare 5000. Fold the
     * whole trapped band onto the bucket: `== 5000` would file C's under
     * "other", which is the exact mistake the id form makes easy to write. */
    if( code >= 5000 && code <= 5999 )
        code = 5000;
    for( b = 0; b < RC_BUCKETS - 1; b++ )
        if( RC_CODE[b] == code ) { g_retCodeSeen[langIndex][b]++; return; }
    g_retCodeSeen[langIndex][RC_BUCKETS - 1]++;
}

/* Calls where the server REPORTED allocating an output buffer larger than the
 * count it produced. Counted and floored: with the servers sized to the produced
 * count by default, dropping this would leave the whole harness proving only
 * that the minimum is accepted, never that anything above it is — and the bound
 * is a minimum, which is the whole point (a caller re-using a pre-allocated
 * buffer passes a larger one).
 *
 * Read off the server's own `out_len`, not off the pad this file asked for. A
 * counter incremented beside `outPad = OUT_SLACK_PAD` measures the harness's
 * intention: set the pad to 0, or break the server's parsing of it, and the
 * floor stays green over calls that are all exactly sized. */
static long g_slackCalls[NUM_LANGUAGES];
/* Padded calls whose spare slots the server reported checking (`out_tail_dirty`).
 * C is exempt: its server writes into fixed statics, and the in-process range
 * test already fences every C output with canaries. */
static long g_tailChecked[NUM_LANGUAGES];
/* How much larger. Small on purpose — a big pad is the state this replaced, and
 * would not distinguish "the bound is a minimum" from "the bound is unchecked". */
#define OUT_SLACK_PAD 7
/* Edge-sweep calls repeated with a pad whose spare slots the server reported
 * checking, for a language whose arrays drop an out-of-range store silently. */
static long g_edgeTailChecked[NUM_LANGUAGES];

/* A typed-array store past the end is a no-op in JS, so on an exact-size output
 * buffer TS cannot fail the way Java, C# and Rust do; only a pad can see it. */
static int lang_drops_oob_stores(const char *lang)
{
    return lang && strcmp(lang, "ts") == 0;
}

/* Functions that reached a real value comparison, per language: the closing
 * banner claims a pass only off this, never off a count of servers that
 * started. Zero on an unfiltered run means the sweep went dark. */
static long g_codegenCompared[NUM_LANGUAGES];

/* Offsets above each IntegerRange default that the large-period pass stresses.
 * Two, because one alone fixes the PARITY of every stressed period: the defaults
 * are usually even, so +50 reaches only even periods and never the odd arm of a
 * parity-split body. It also fixes whether the period is a power of two, where
 * 1/period is exact -- RSI's default+50 is 64, so a scaling change from a divide
 * to a reciprocal is bit-identical there. */
static const int LARGE_INT_OFFSETS[] = { 50, 51 };
#define NB_LARGE_INT_OFFSETS ((int)(sizeof(LARGE_INT_OFFSETS)/sizeof(LARGE_INT_OFFSETS[0])))

/* Output slots visited per large-period offset, one per (function, output) the
 * pass reached. Not every visit ends in a value diff -- an unsupported or
 * value-exempt function is counted here and compared nothing -- so this is a
 * measure of REACH, which is what the floor below needs. */
static long g_largePeriodCompared[NB_LARGE_INT_OFFSETS];

/* Floors on the large-period pass, deliberately LITERAL rather than derived from
 * LARGE_INT_OFFSETS: a count computed from the table would shrink with it, so
 * deleting an offset would still "pass its floor" -- which is the regression this
 * exists to catch. Same reasoning as LEGACY_FLOOR_* in ta_test_legacy.c. Raising
 * the corpus only makes the floor easier to clear; lowering it has to be said
 * here.
 *
 * PER LANGUAGE, because g_largePeriodCompared counts one visit per (function,
 * output, language): the reach of a run is proportional to how many servers it
 * started, so one total cannot floor both a four-language run and a
 * --language=rust one. A single 200 floored the two narrowed nightly legs
 * (--language=c,rust reached 158, --language=rust 79) while asserting nothing
 * either had actually lost. Measured reach is ~79 per language, so this keeps
 * about a quarter in hand at every width and is STRICTER than the old total
 * wherever that one applied. */
#define LARGE_INT_OFFSETS_EXPECTED  2
#define LARGE_PERIOD_FLOOR_PER_LANG 60

/* Which fuzz data shapes the stream legs actually requested this run. The
 * variant->shape mapping has drifted before (#240 left MONO_UP requested by
 * nobody), and nothing downstream notices a shape that is never asked for. */
static int g_streamShapeSeen[FUZZ_NSHAPES];

/* ---- Global timing results store (Task 12) ---- */

#define MAX_FUNCTIONS 512

typedef struct {
    char   funcName[64];
    struct {
        int    tested;   /* 0=skipped, 1=pass, -1=fail */
        double avg_ns;
    } langs[NUM_LANGUAGES];
} FuncTimingResult;

static FuncTimingResult g_timingResults[MAX_FUNCTIONS];
static int              g_numTimingResults = 0;

/* ---- Per-function stream counters, per language ------------------------- *
 *
 * `legs` and `benign` are deterministic integers over the same algorithm and
 * the same generated inputs, so two languages that render the SAME source
 * must produce the SAME pair for every function. That is the only observer
 * this tree has for a class of defect nothing else can see: `svXtierNe`
 * counts a cross-tier +0.0/-0.0 difference as benign and never fails, and
 * `stream_verify` runs both of its arms inside ONE server — so a defect whose
 * only symptom is a zero's sign is green in the stream gate, absent from
 * --xlang-hash (batch only), and invisible in the nightly.
 *
 * `legs` is compared JAVA vs C#, TS and Go, and not against C: C counts candidate
 * prefixes rather than successful opens, so its `legs` is on a different
 * accounting entirely. `benign` is compared only between languages whose
 * streams leave the same zero where +0.0 and -0.0 tie for an extreme
 * (TA_StreamTies): Java's and Go's built-in max and min rank -0.0 below +0.0. */
typedef struct {
    char      funcName[64];
    int       seen[NUM_LANGUAGES];
    int       legs[NUM_LANGUAGES];
    long long benign[NUM_LANGUAGES];
} FuncStreamCounters;

static FuncStreamCounters g_streamCounters[MAX_FUNCTIONS];
static int                g_numStreamCounters = 0;

/* Bits set in `v`. Only the range-site mask uses it, and only in a message and
 * a floor, so a loop is clearer here than a builtin that is not C89. */
static int codegen_popcount( int v )
{
    int n = 0;
    unsigned int u = (unsigned int)v;
    while( u ) { n += (int)(u & 1u); u >>= 1; }
    return n;
}

static void record_stream_counters( const char *funcName, int langIndex,
                                    int legs, long long benign )
{
    int i;
    if( langIndex < 0 || langIndex >= (int)NUM_LANGUAGES )
        return;
    for( i = 0; i < g_numStreamCounters; i++ )
    {
        if( strcmp(g_streamCounters[i].funcName, funcName) == 0 )
            break;
    }
    if( i == g_numStreamCounters )
    {
        if( g_numStreamCounters >= MAX_FUNCTIONS )
            return;
        memset(&g_streamCounters[i], 0, sizeof(FuncStreamCounters));
        strncpy(g_streamCounters[i].funcName, funcName,
                sizeof(g_streamCounters[i].funcName) - 1);
        g_numStreamCounters++;
    }
    g_streamCounters[i].seen[langIndex]   = 1;
    g_streamCounters[i].legs[langIndex]   = legs;
    g_streamCounters[i].benign[langIndex] = benign;
}

/* Index of a language by its --language= name, or -1. */
static int lang_index_by_name( const char *name )
{
    unsigned int i;
    for( i = 0; i < NUM_LANGUAGES; i++ )
    {
        if( strcmp(ALL_LANGUAGES[i].name, name) == 0 )
            return (int)i;
    }
    return -1;
}

/* How `lang`'s stream of the function breaks a tie of +0.0 and -0.0: equal
 * numbers, one rule. */
static int stream_tie_rule( const char *funcName, const char *lang )
{
    const TA_StreamTieRow *row;
    int i;
    for( row = TA_StreamTies; row->name; row++ )
    {
        if( strcmp(row->name, funcName) != 0 )
            continue;
        for( i = 0; i < (int)(sizeof(TA_STREAM_TIE_LANGS) / sizeof(TA_STREAM_TIE_LANGS[0])); i++ )
        {
            if( strcmp(TA_STREAM_TIE_LANGS[i], lang) == 0 )
                return row->rule[i];
        }
    }
    return 0;
}

/* The number of functions whose counters in languages `a` and `b` disagree.
 * Prints each. Silent (and 0) when either language was not exercised in this
 * run: `--language=csharp` alone has nothing to compare against, which is a
 * narrowed run, not a failure. */
static int check_stream_counter_pair( const char *a, const char *b, int withLegs )
{
    int ia = lang_index_by_name(a);
    int ib = lang_index_by_name(b);
    int i, bad = 0;

    if( ia < 0 || ib < 0 )
        return 0;

    for( i = 0; i < g_numStreamCounters; i++ )
    {
        const FuncStreamCounters *r = &g_streamCounters[i];
        if( !r->seen[ia] || !r->seen[ib] )
            continue;
        if( (withLegs && r->legs[ia] != r->legs[ib]) ||
            (r->benign[ia] != r->benign[ib] &&
             stream_tie_rule(r->funcName, a) == stream_tie_rule(r->funcName, b)) )
        {
            if( withLegs )
                printf("STREAM COUNTER MISMATCH [TA_%s]: %s legs=%d benign=%lld, "
                       "%s legs=%d benign=%lld\n",
                       r->funcName,
                       a, r->legs[ia], r->benign[ia],
                       b, r->legs[ib], r->benign[ib]);
            else
                printf("STREAM COUNTER MISMATCH [TA_%s]: %s benign=%lld, %s benign=%lld\n",
                       r->funcName, a, r->benign[ia], b, r->benign[ib]);
            bad++;
        }
    }
    return bad;
}

static int check_stream_counter_parity( void )
{
    return check_stream_counter_pair("java", "csharp", 1)
         + check_stream_counter_pair("java", "ts", 1)
         + check_stream_counter_pair("java", "go", 1)
         + check_stream_counter_pair("rust", "csharp", 0);
}

/* ---- Constants ---- */

#define JSON_BUF_SIZE    (128 * 1024)   /* 128KB: enough for OHLCV inputs */
#define MAX_OUTPUTS      CODEGEN_MAX_OUTPUTS   /* enforced at startup, issue #352 */

/* ---- Minimal JSON helpers (no library dependency) ---- */

/* As IEEE-754 bits (the hex-string form every server's array parser takes), so
 * the double leg's bitwise compare never hinges on a decimal round trip. widen
 * rounds each value to float first. */
static int json_write_double_array(char *buf, int buf_size, int pos,
                                   const TA_Real *data, int count, int widen)
{
    pos = codegen_appendc(buf, buf_size, pos, '"');
    for( int i = 0; i < count; i++ )
    {
        double v = widen ? (double)(float)data[i] : data[i];
        unsigned long long bits;
        memcpy(&bits, &v, sizeof(bits));
        pos = codegen_appendf(buf, buf_size, pos, "%016llx", bits);
    }
    return codegen_appendc(buf, buf_size, pos, '"');
}

/* Lossless input transport (issue #115, shared via test_codegen.h): serialize
 * each double as its 16-hex-char IEEE-754 bit pattern inside one JSON string,
 * decoded byte-exactly by every server's array parser. No %.15g rounding to hide
 * a divergence behind. Used by --xlang-hash's Java leg and by server_verify. */
int codegen_write_hexbits_array(char *buf, int buf_size, int pos,
                                const TA_Real *data, int count)
{
    pos = codegen_appendc(buf, buf_size, pos, '"');
    for( int i = 0; i < count; i++ )
    {
        unsigned long long bits;
        memcpy(&bits, &data[i], sizeof(bits));
        pos = codegen_appendf(buf, buf_size, pos, "%016llx", bits);
    }
    return codegen_appendc(buf, buf_size, pos, '"');
}

const char *json_find_field(const char *json, const char *field, int *len)
{
    char pattern[256];
    snprintf(pattern, sizeof(pattern), "\"%s\":", field);
    const char *p = strstr(json, pattern);
    if( !p ) return NULL;
    p += strlen(pattern);
    while( *p == ' ' ) p++;

    const char *start = p;
    if( *p == '"' )
    {
        p++;
        while( *p && *p != '"' ) p++;
        if( *p == '"' ) p++;
    }
    else if( *p == '[' )
    {
        int depth = 1;
        p++;
        while( *p && depth > 0 )
        {
            if( *p == '[' ) depth++;
            else if( *p == ']' ) depth--;
            p++;
        }
    }
    else
    {
        while( *p && *p != ',' && *p != '}' ) p++;
    }

    *len = (int)(p - start);
    return start;
}

int json_get_int(const char *json, const char *field)
{
    int len;
    const char *val = json_find_field(json, field, &len);
    if( !val ) return 0;
    return atoi(val);
}

/* A real output array is a STRING of concatenated 16-hex-char groups, each one
 * f64's IEEE-754 bit pattern — the lossless encoding the INPUT arrays have used
 * since #115, now written by every server for outputs too (#257/#258). Decoded
 * exactly: no strtod, so nothing rounds on the way in either.
 *
 * The `[` arm reads a JSON number array. Nothing in this tree writes one any
 * more (all six servers this file drives are built from the current transport),
 * and it is NOT a fallback that makes a lossy server acceptable — it is there
 * so a driver pointed at an older or third-party server reads its values rather
 * than zero of them, which several callers would not notice: they loop
 * `i < parsed`, so a zero count compares nothing at all and reads green.
 * What actually catches a server still writing decimal text is
 * xlang_selfcheck_array_transport, where the SAME call's array and hash
 * responses stop agreeing the moment one of them is rounded. */
static int json_get_double_array(const char *json, const char *field,
                                 TA_Real *out, int max_count)
{
    int len;
    const char *val = json_find_field(json, field, &len);
    if( !val ) return 0;

    int count = 0;
    const char *p = val + 1;
    if( *val == '"' )
    {
        while( count < max_count && *p && *p != '"' )
        {
            unsigned long long bits = 0;
            int k, bad = 0;
            for( k = 0; k < 16 && p[k] && p[k] != '"'; k++ )
            {
                char c = p[k];
                unsigned int v;
                if     ( c >= '0' && c <= '9' ) v = (unsigned int)(c - '0');
                else if( c >= 'a' && c <= 'f' ) v = (unsigned int)(c - 'a' + 10);
                else if( c >= 'A' && c <= 'F' ) v = (unsigned int)(c - 'A' + 10);
                /* Reject, never decode as zero: this parser exists to read
                 * servers this tree may not control, and a group like
                 * "NaN0000000000000" would otherwise become a plausible
                 * number that flows into the compare instead of a short count
                 * the caller reports. Same rule as the servers' own scalar
                 * reader, json_find_f64_bits. */
                else { bad = 1; break; }
                bits = (bits << 4) | v;
            }
            if( bad || k < 16 ) break;   /* malformed or truncated trailing group */
            memcpy(&out[count], &bits, sizeof(double));
            count++;
            p += 16;
        }
        return count;
    }
    if( *val != '[' ) return 0;

    while( *p && *p != ']' && count < max_count )
    {
        while( *p == ' ' || *p == ',' ) p++;
        if( *p == ']' ) break;
        out[count] = strtod(p, (char **)&p);
        count++;
    }
    return count;
}

static int json_get_int_array(const char *json, const char *field,
                              TA_Integer *out, int max_count)
{
    int len;
    const char *val = json_find_field(json, field, &len);
    if( !val || *val != '[' ) return 0;

    int count = 0;
    const char *p = val + 1;
    while( *p && *p != ']' && count < max_count )
    {
        while( *p == ' ' || *p == ',' ) p++;
        if( *p == ']' ) break;
        out[count] = (TA_Integer)strtol(p, (char **)&p, 10);
        count++;
    }
    return count;
}

static int json_is_error(const char *json)
{
    return strstr(json, "\"error\"") != NULL;
}

/* json_get_int reads an absent retCode as 0, which is TA_SUCCESS. */
static int json_lacks_retcode(const char *json)
{
    int len;
    return json_is_error(json) || !json_find_field(json, "retCode", &len);
}

/* The only error responses a `call` may legitimately answer: a name this
 * backend does not implement. Every other error on that path is a defect --
 * see the caller. */
static int json_error_is_unsupported(const char *json)
{
    return strstr(json, "Unknown function") != NULL ||
           strstr(json, "Unknown method")   != NULL;
}

/* ---- Unstable period lookup ---- */

/* Map function name to TA_FuncUnstId for range-sweep tolerance selection.
 * Entries are the functions that carry TA_FUNC_FLG_UNST_PER, plus the
 * derived functions (DEMA/TEMA/TRIX/MACD/MACDEXT/MACDFIX + APO/PPO via EMA,
 * ADXR/STOCHRSI via ADX/RSI) that converge through an internal callee. APO and PPO now default to EMA (issue #120), so their
 * default-parameter range sweep is EMA-converging and needs the loose convergence
 * envelope; the envelope is a safe superset for their finite-window (SMA/WMA/…)
 * parameterisations too. (MACDEXT and KSTEXT default to SMA but are in this list on the same
 * safe-superset basis — they converge only when an optional MA type is set to EMA.)
 * IMI and MFI are deliberately excluded (finite-window, stable).
 */
typedef struct {
    const char   *name;
    TA_FuncUnstId id;
} UnstableLookup;

static const UnstableLookup UNSTABLE_MAP[] = {
    {"ADX",          TA_FUNC_UNST_ADX},
    {"ATR",          TA_FUNC_UNST_ATR},
    {"CMO",          TA_FUNC_UNST_CMO},
    {"DX",           TA_FUNC_UNST_DX},
    {"EMA",          TA_FUNC_UNST_EMA},
    {"HA",           TA_FUNC_UNST_HA},
    {"HT_DCPERIOD",  TA_FUNC_UNST_HT_DCPERIOD},
    {"HT_DCPHASE",   TA_FUNC_UNST_HT_DCPHASE},
    {"HT_PHASOR",    TA_FUNC_UNST_HT_PHASOR},
    {"HT_SINE",      TA_FUNC_UNST_HT_SINE},
    {"HT_TRENDLINE", TA_FUNC_UNST_HT_TRENDLINE},
    {"HT_TRENDMODE", TA_FUNC_UNST_HT_TRENDMODE},
    /* IMI and MFI are NOT listed here on purpose. Both are finite
     * sliding-window indicators, not recursive/converging ones, so their
     * range sweep must use the tight TA_TEST_UNST_NONE tolerance (IMI is
     * bit-exact; MFI drifts only ~1e-13 via its running accumulator), not
     * the loose convergence envelope this map selects. Their TA_FUNC_UNST_*
     * enum entries are retained for ABI but no longer advertise instability.
     */
    {"KAMA",         TA_FUNC_UNST_KAMA},
    {"ERI",          TA_FUNC_UNST_EMA},
    {"MAMA",         TA_FUNC_UNST_MAMA},
    {"MINUS_DI",     TA_FUNC_UNST_MINUS_DI},
    {"MINUS_DM",     TA_FUNC_UNST_MINUS_DM},
    {"NATR",         TA_FUNC_UNST_NATR},
    /* PSO inherits: both of its smoothings are sized by ema_lookback, so it
     * takes no id of its own. Without this row the range-stability leg classifies it
     * EPSILON and the stream leg never runs it at a non-zero unstable period. */
    {"PSO",          TA_FUNC_UNST_EMA},
    {"PLUS_DI",      TA_FUNC_UNST_PLUS_DI},
    {"PLUS_DM",      TA_FUNC_UNST_PLUS_DM},
    {"RMA",          TA_FUNC_UNST_RMA},
    {"RSI",          TA_FUNC_UNST_RSI},
    {"RVI",          TA_FUNC_UNST_RVI},
    {"FRAMA",        TA_FUNC_UNST_FRAMA},
    {"MCGD",         TA_FUNC_UNST_MCGD},
    {"VIDYA",        TA_FUNC_UNST_VIDYA},
    /* STC also inherits UNST_EMA through its MACD line; its own id never
     * varies EMA's, so the sweep needs both rows. */
    {"STC",          TA_FUNC_UNST_STC},
    {"STC",          TA_FUNC_UNST_EMA},
    {"SWAK_2PHP",    TA_FUNC_UNST_SWAK_2PHP},
    {"SWAK_BP",      TA_FUNC_UNST_SWAK_BP},
    {"SWAK_BUTTER",  TA_FUNC_UNST_SWAK_BUTTER},
    {"SWAK_GAUSS",   TA_FUNC_UNST_SWAK_GAUSS},
    {"SWAK_HP",      TA_FUNC_UNST_SWAK_HP},
    {"SSF",          TA_FUNC_UNST_SSF},
    {"LRSI",         TA_FUNC_UNST_LRSI},
    {"ROOFING",      TA_FUNC_UNST_ROOFING},
    {"UNIOSC",       TA_FUNC_UNST_UNIOSC},
    {"USF",          TA_FUNC_UNST_USF},
    {"T3",           TA_FUNC_UNST_T3},
    /* EMA-derived: doRangeTest sweeps UNST_EMA, as the hand MA tests do. */
    {"DEMA",         TA_FUNC_UNST_EMA},
    {"TEMA",         TA_FUNC_UNST_EMA},
    {"TRIX",         TA_FUNC_UNST_EMA},
    {"MACD",         TA_FUNC_UNST_EMA},
    {"MACDEXT",      TA_FUNC_UNST_EMA},
    {"KSTEXT",       TA_FUNC_UNST_EMA},
    {"MACDFIX",      TA_FUNC_UNST_EMA},
    {"MACDV",        TA_FUNC_UNST_EMA},
    {"MACDV",        TA_FUNC_UNST_ATR},
    /* APO/PPO default to EMA (#120) -> EMA-converging, like MACDEXT. PVO is
     * PPO over volume and defaults to EMA the same way, so it belongs here for
     * the same reason. Without it PVO classifies EPSILON -- measured, it moves
     * by whole multiples across startIdx (4.7 at 40, 25.1 at 80) where a
     * genuine EPSILON function moves by ~1e-13. */
    {"APO",          TA_FUNC_UNST_EMA},
    {"PPO",          TA_FUNC_UNST_EMA},
    {"PVO",          TA_FUNC_UNST_EMA},
    /* EFI smooths its force series with the same EMA. */
    {"EFI",          TA_FUNC_UNST_EMA},
    /* ZLEMA de-lags the input and hands it to the same EMA recurrence, seeded
     * the same way, so its whole trajectory shifts with UNST_EMA. */
    {"ZLEMA",        TA_FUNC_UNST_EMA},
    /* CVI smooths the high-low spread with the same EMA and takes a percent
     * rate of change of it, so both the anchor and the whole line move with
     * UNST_EMA. */
    {"CVI",          TA_FUNC_UNST_EMA},
    /* MASSI stacks two EMA of the high-low range and sums their ratio, so both
     * of its stage anchors -- and therefore the whole line -- move with
     * UNST_EMA. Its lookback carries the unstable period TWICE. */
    {"MASSI",        TA_FUNC_UNST_EMA},
    /* KC is recursive through BOTH of its callees -- EMA of the typical price
     * and the Wilder ATR -- so it is converging, not finite-window, and it is
     * the first function here whose legs carry DIFFERENT ids. BOTH rows are
     * required: each leg seeds at its own lookback, so sweeping one id warms one
     * leg and leaves the other exactly as cold as it was, while the envelope
     * tightens around it. Measured with only UNST_EMA listed, KC moved 1.8%
     * across startIdx at unstable period 140 where 0.15% was allowed. Without
     * any entry it classified EPSILON and moved 0.25% where ~1e-13 was allowed. */
    /* KVO is converging, as ADOSC is: the difference of two EMA of the volume
     * force, both seeded on the same anchor bar, with a third EMA as trigger.
     * The cumulative range two starts carry differs only until the first trend
     * change after both, which resets it for both alike; what is left is the
     * seed error, fading at the slow EMA's rate (54/56 per bar at the defaults).
     * It owns no id -- all three smoothings are EMA sub-calls sharing one
     * anchor -- so this row is what classes it CONVERGING for the range sweep
     * and what makes the stream K-leg drive it at a non-zero EMA period; the
     * grace that sweep needs is keyed on its name in perFuncGrace. */
    {"KVO",          TA_FUNC_UNST_EMA},
    {"KC",           TA_FUNC_UNST_EMA},
    {"KC",           TA_FUNC_UNST_ATR},
    /* WAVETREND inherits EMA three times over -- the price average, the
     * deviation average and the oscillator smoothing -- all under one id,
     * so one row carries all three. */
    {"WAVETREND",    TA_FUNC_UNST_EMA},
    /* DOSC inherits two ids as well: RSI for its first stage and EMA for the
     * two smoothings stacked on it. The EMA row has to be here even though
     * KC already carries one -- the map is keyed by function, not by id. */
    {"DOSC",         TA_FUNC_UNST_RSI},
    {"DOSC",         TA_FUNC_UNST_EMA},
    /* SMI's three EMA stages are seeded exactly as ema.c does,
     * and its lookback is the sum of three ema_lookback() terms, so the whole
     * pipeline shifts with UNST_EMA. Measured: outBegIdx 45 -> 54 at the
     * defaults when the unstable period is set to 3. */
    {"SMI",          TA_FUNC_UNST_EMA},
    /* TSI carries the raw momentum and its magnitude through two EMA stages
     * seeded exactly as ema.c seeds, and its lookback sums two ema_lookback()
     * terms, so both stage anchors and the whole line shift with UNST_EMA. */
    {"TSI",          TA_FUNC_UNST_EMA},
    /* ADXR/STOCHRSI own knobs were inert and retired (#129); they converge
     * via their internal ADX/RSI, like the EMA-derived set above. */
    {"ADXR",         TA_FUNC_UNST_ADX},
    /* DMI starts where the last of its three ids puts it. */
    {"DMI",          TA_FUNC_UNST_ADX},
    {"DMI",          TA_FUNC_UNST_PLUS_DI},
    {"DMI",          TA_FUNC_UNST_MINUS_DI},
    {"STOCHRSI",     TA_FUNC_UNST_RSI},
    /* CRSI has no id of its own; both Wilder legs follow UNST_RSI. Without
     * this row it classifies EPSILON and still passes at the defaults, where
     * 1+P sets the lookback; at (2,2,2) it moves 16.6 points across startIdx. */
    {"CRSI",         TA_FUNC_UNST_RSI},
    /* RVIR averages two RVI legs, one over the highs and one over the lows, and
     * each leg is the same converging RVI recurrence, so both anchors move with
     * UNST_RVI. Unlike KC above, ONE row covers both legs: the two legs carry
     * the SAME id, so sweeping it warms both, where KC's legs carry different
     * ids and needed a row each. Measured at bar 380 with the defaults: 16.80
     * at startIdx 0, 48.09 at 40, 89.68 at 80 -- whole multiples, the same
     * shape RVI itself shows, where a genuine EPSILON function moves by
     * ~1e-13. Without this row it classifies EPSILON and the range gate fails
     * it by 5.8%. */
    {"RVIR",         TA_FUNC_UNST_RVI},
    /* ALLIGATOR's three legs are TA_RMA of the median price, each seeded at its
     * own lookback, so one RMA row warms all three. */
    {"ALLIGATOR",    TA_FUNC_UNST_RMA},
    {"GATOR",        TA_FUNC_UNST_RMA},
    {"CKSP",         TA_FUNC_UNST_ATR},
    {"CE",           TA_FUNC_UNST_ATR},
    /* SUPERTREND is listed for the SECOND consumer of this map, not the first.
     * It carries `path_dependent`, so stability_class() answers SKIP before it
     * ever asks about an unstable id and the range envelope is not what this row
     * buys. What it buys is the stream K-leg: `isUnstable` is this map OR the
     * function's own flag, and SUPERTREND declares neither, so without a row
     * here stream_verify runs every language at K == 0 only -- and the ATR
     * warm-up loop the body carries for exactly that setting is never entered on
     * the streaming path in any of the four. */
    {"SUPERTREND",   TA_FUNC_UNST_ATR},
    /* ADOSC is the difference of two EMA of the A/D line, both seeded on the
     * same first A/D value: the offset between two starts' A/D lines cancels
     * and only the seed error is left, fading at the slower EMA's rate. */
    {"ADOSC",        TA_FUNC_UNST_EMA},
    /* KDJ declares no unstable flag of its own -- its instability arrives
     * through the MA type its two smoothing hops select, and the default is
     * the recursive RMA. Without a row here stability_class() falls to the
     * EPSILON default and the range sweep compares a converging function at
     * ~1e-13; the second consumer is the stream K-leg, whose v == 0 defaults
     * vector runs only for a function this map calls unstable. */
    {"KDJ",          TA_FUNC_UNST_RMA},
    /* FISHER smooths the channel position with a 0.33/0.67 recursion and
     * the transform with a 0.5 one, both seeded at zero and both its own:
     * it calls nothing, so the id is its own rather than inherited. */
    {"FISHER",       TA_FUNC_UNST_FISHER},
};
#define NUM_UNSTABLE_MAP (sizeof(UNSTABLE_MAP) / sizeof(UNSTABLE_MAP[0]))

static TA_FuncUnstId get_unst_id(const char *funcName)
{
    for( unsigned int i = 0; i < NUM_UNSTABLE_MAP; i++ )
    {
        if( strcmp(funcName, UNSTABLE_MAP[i].name) == 0 )
            return UNSTABLE_MAP[i].id;
    }
    return TA_TEST_UNST_NONE;
}

/* Every unstable-period id one function inherits, not just the first.
 *
 * A function may appear on more than one row: it is recursive through callees
 * that carry DIFFERENT ids (KC, through TA_EMA and TA_ATR). The range sweep has
 * to move all of them together -- it warms only the ids it is handed, so an id
 * left at zero is a leg that never converges while the envelope tightens around
 * it, and the sweep then fails for a reason that has nothing to do with the
 * function being wrong. Returns the count written. */
static int get_unst_ids(const char *funcName, TA_FuncUnstId *out, int maxOut)
{
    int n = 0;
    for( unsigned int i = 0; i < NUM_UNSTABLE_MAP; i++ )
    {
        if( strcmp(funcName, UNSTABLE_MAP[i].name) != 0 )
            continue;
        if( n < maxOut )
            out[n] = UNSTABLE_MAP[i].id;
        n++;
    }
    return n > maxOut ? maxOut : n;
}

/* Self-check on UNSTABLE_MAP, run on every ta_regtest invocation.
 *
 * The table is hand-maintained against the generator's own answer (see
 * generator/tests/all/stability_suite.rs, which pins what each function inherits),
 * so the two can drift. What is checked here is the property the sweep depends
 * on rather than the contents: no row names TA_TEST_UNST_NONE, no (name,id) pair
 * repeats, setting a function's set moves every member, and at least one
 * function carries more than one id -- without that last one the multi-id path
 * below is dead code and nothing would notice it breaking. */
ErrorNumber test_codegen_unstable_map( void )
{
    unsigned int i, j;
    int multi = 0;

    for( i = 0; i < NUM_UNSTABLE_MAP; i++ )
    {
        if( UNSTABLE_MAP[i].id == TA_TEST_UNST_NONE )
        {
            printf( "\nUNSTABLE_MAP: row %u (%s) names TA_TEST_UNST_NONE\n",
                    i, UNSTABLE_MAP[i].name );
            return TA_UNSTABLE_MAP_INCOMPLETE;
        }
        for( j = i + 1; j < NUM_UNSTABLE_MAP; j++ )
        {
            if( strcmp( UNSTABLE_MAP[i].name, UNSTABLE_MAP[j].name ) == 0
                && UNSTABLE_MAP[i].id == UNSTABLE_MAP[j].id )
            {
                printf( "\nUNSTABLE_MAP: %s repeats id %d\n",
                        UNSTABLE_MAP[i].name, (int)UNSTABLE_MAP[i].id );
                return TA_UNSTABLE_MAP_INCOMPLETE;
            }
        }
    }

    for( i = 0; i < NUM_UNSTABLE_MAP; i++ )
    {
        TA_FuncUnstId ids[TA_MAX_SWEPT_UNST];
        int n, k, seen = 0;

        for( j = 0; j < i; j++ )
            if( strcmp( UNSTABLE_MAP[i].name, UNSTABLE_MAP[j].name ) == 0 )
                seen = 1;
        if( seen )
            continue;   /* count each function once, not each row */

        n = get_unst_ids( UNSTABLE_MAP[i].name, ids, TA_MAX_SWEPT_UNST );
        if( n >= 2 )
            multi++;

        /* Behavioural: the sweep's setter must move every id of the set. */
        for( k = 0; k < n; k++ )
            TA_SetUnstablePeriod( ids[k], 0 );
        sweep_set_unstable( ids, n, 7 );
        for( k = 0; k < n; k++ )
        {
            if( TA_GetUnstablePeriod( ids[k] ) != 7 )
            {
                printf( "\nUNSTABLE_MAP: %s id %d did not move with its set\n",
                        UNSTABLE_MAP[i].name, (int)ids[k] );
                return TA_UNSTABLE_MAP_INCOMPLETE;
            }
            TA_SetUnstablePeriod( ids[k], 0 );
        }
    }

    if( multi < 1 )
    {
        printf( "\nUNSTABLE_MAP: no function declares more than one unstable id, "
                "so the multi-id sweep is never exercised. A composite recursive "
                "through two different ids (KC: TA_EMA + TA_ATR) must list both.\n" );
        return TA_UNSTABLE_MAP_INCOMPLETE;
    }

    return TA_TEST_PASS;
}

/* ---- Generic CodegenRangeTestParam (Task 6) ---- */

/* Widest optional-parameter list any pass may drive at once. Sizes
 * CodegenRangeTestParam::optOverride[] below; the ref differential sweep
 * (which introduced it) refuses functions with more than this many. */
#define SWEEP_MAX_OPT 16

typedef struct {
    /* ta_abstract function metadata */
    const TA_FuncInfo *funcInfo;
    TA_ParamHolder   *paramHolder;

    /* Input data */
    const TA_History *history;
    int nbBars;

    /* Output buffers indexed by outputNb (logical output index).
     * Each output is EITHER real or integer, never both.
     * We allocate both arrays per outputNb for simplicity; only
     * the correct one (per outputIsInteger[i]) is used. */
    TA_Real    *outRealBufs[MAX_OUTPUTS];
    TA_Integer *outIntBufs[MAX_OUTPUTS];
    int         outputIsInteger[MAX_OUTPUTS];   /* Flag per output */
    int         totalOutputs;

    /* Cached results from TA_CallFunc (for multi-output) */
    TA_RetCode  lastRetCode;
    TA_Integer  lastBegIdx;
    TA_Integer  lastNbElement;

    /* Unstable period info */
    TA_FuncUnstId unstId;

    /* Codegen pipe (language server under test) */
    CodegenPipe *cp;
    /* Which language `cp` speaks: its ALL_LANGUAGES name and index. The pipe
     * alone does not say, and the sentinel float leg needs both — the name to
     * decide whether that language's optional-parameter surface can carry the
     * enum sentinel, the index for its per-language non-vacuity counters. */
    const char *langName;
    int         langIndex;
    char *requestBuf;
    char *responseBuf;

    /* Error tracking */
    ErrorNumber codegenError;
    /* A transcendental-lane compare over the bound. Kept out of codegenError,
     * which stops every later leg, so the function's TRANSCENDENTAL MAX covers
     * the whole sweep; folded into it before the verdict. */
    ErrorNumber transcendentalError;

    /* When non-zero, the offset above the default that build_json_request uses
     * for every IntegerRange opt param (Task 10 large-period coverage). Carries
     * the offset rather than a flag so the two passes below emit the same period
     * the holder was set to; 0 means "use the default". */
    int useLargePeriod;

    /* Parameter sweep: when optOverrideActive, build_json_request
     * emits optOverride[i] for optional param i instead of the default (or
     * large-period) value. Stored as double; integer params truncate on
     * emission. Takes precedence over useLargePeriod. */
    int    optOverrideActive;
    double optOverride[SWEEP_MAX_OPT];

    /* Float-variant leg: build_json_request adds "use_float":1, routing the
     * servers through the single-precision TA_S_ API. */
    int    useFloat;
    /* Float leg: when set, build_json_request rounds every input value to float
     * and back to double (serialized with %.17g, exact) so the double-variant
     * baseline and the use_float single-precision leg operate on identical
     * float-derived inputs. Lets the float leg assert TA_S_<F> == TA_<F> on
     * widened inputs bit-for-bit (the single-precision variants now compute in
     * double, PR #33). */
    int    widenFloatInputs;
    int    sweepFloatLeg;   /* run the float leg per sweep variant (C only) */

    /* Extra elements the server is asked to allocate past the produced count.
     *
     * The output bound is a MINIMUM, not an equality — a caller re-using a
     * pre-allocated buffer passes a larger one, and the reported OutRange is
     * what says which part was written. Both halves need exercising, and they
     * pull in opposite directions: sized to the produced count the bound is
     * reachable at last (#236 step 2), sized larger it proves slack is still
     * accepted. So the full-range value comparison sends a pad and the
     * startIdx axis sends none, rather than every call being one or the
     * other. */
    int    outPad;

    /* Set once the default full-range pass has shown this language answers this
     * function at all (a non-error response). Distinguishes "this backend does
     * not implement it" from "it implements it and broke on this range", which
     * the edge sweep needs: an error response is silently skipped as an
     * unsupported function, and with output buffers sized to the produced count
     * an out-of-bounds write becomes exactly such a response (an
     * ArrayIndexOutOfBoundsException in Java, a panic-closed pipe in Rust). */
    int    langSupported;

    /* Timing */
    long long server_total_ns;
    int       timing_count;
} CodegenRangeTestParam;

/* Forward declaration: defined with the sweep further below, used by the
 * per-function default pass as well. */
static void run_float_leg(CodegenRangeTestParam *p, int withSentinel);

/* ---- Large-period stress coverage (Task 10) ----
 * The default codegen sweep uses each opt param's default (e.g. period 14), so a
 * period-dependent buffer sized smaller than a larger period would never be
 * exercised. These helpers drive a second comparison pass with every
 * IntegerRange opt param pushed above the historical CIRCBUF static-buffer sizes
 * (50 for MFI, 30 for CCI), catching that class of regression for ALL
 * period-parameterized indicators. */

/* A stress period for an IntegerRange opt param: above the historical CIRCBUF
 * static buffers (50/30), clamped to [min,max] and bounded so meaningful output
 * remains. Uses default+offset (not a fixed constant) so multi-period functions
 * like APO/PPO/ADOSC keep their fast<slow ordering and don't collapse to an
 * all-zero difference series (which would make the comparison pass while
 * verifying nothing).
 *
 */
static int compute_large_int(const TA_OptInputParameterInfo *optInfo, int nbBars,
                             int offset)
{
    const TA_IntegerRange *r = (const TA_IntegerRange *)optInfo->dataSet;
    int lo = r ? (int)r->min : 1;
    int hi = r ? (int)r->max : 1;
    int target = (int)optInfo->defaultValue + offset;
    if( target > hi ) target = hi;
    if( target > nbBars - 5 ) target = nbBars - 5;
    if( target < lo ) target = lo;
    return target;
}

/* Set every IntegerRange opt param on the holder to its stress period; IntegerList
 * (enums) and Real* params are left at their defaults. Returns the count that
 * ended up strictly larger than the default (so a large-period pass is meaningful). */
static int set_large_opt_periods(TA_ParamHolder *paramHolder,
                                 const TA_FuncInfo *funcInfo, int nbBars,
                                 int offset)
{
    unsigned int i;
    int nLarger = 0;
    for( i = 0; i < funcInfo->nbOptInput; i++ )
    {
        const TA_OptInputParameterInfo *optInfo;
        TA_GetOptInputParameterInfo(funcInfo->handle, i, &optInfo);
        if( optInfo->type != TA_OptInput_IntegerRange )
            continue;
        int large = compute_large_int(optInfo, nbBars, offset);
        if( large > (int)optInfo->defaultValue )
            nLarger++;
        TA_SetOptInputParamInteger(paramHolder, i, large);
    }
    return nLarger;
}

/* Restore every IntegerRange opt param to its default. */
static void reset_opt_periods_to_default(TA_ParamHolder *paramHolder,
                                         const TA_FuncInfo *funcInfo)
{
    unsigned int i;
    for( i = 0; i < funcInfo->nbOptInput; i++ )
    {
        const TA_OptInputParameterInfo *optInfo;
        TA_GetOptInputParameterInfo(funcInfo->handle, i, &optInfo);
        if( optInfo->type == TA_OptInput_IntegerRange )
            TA_SetOptInputParamInteger(paramHolder, i, (int)optInfo->defaultValue);
    }
}

/* ---- Generic JSON request builder (Task 7) ---- */

/* Optional parameter i as build_json_request sends it: the override, else the
 * large-period value, else the default. The in-process baseline calls with the
 * same value, which is what makes it the baseline for that request. */
static double request_opt_value(const CodegenRangeTestParam *p, unsigned int i)
{
    const TA_OptInputParameterInfo *optInfo;
    TA_GetOptInputParameterInfo(p->funcInfo->handle, i, &optInfo);
    if( p->optOverrideActive )
        return optInfo->type == TA_OptInput_IntegerRange || optInfo->type == TA_OptInput_IntegerList
               ? (double)(int)p->optOverride[i] : p->optOverride[i];
    if( p->useLargePeriod && optInfo->type == TA_OptInput_IntegerRange )
        return (double)compute_large_int(optInfo, p->nbBars, p->useLargePeriod);
    return optInfo->type == TA_OptInput_IntegerRange || optInfo->type == TA_OptInput_IntegerList
           ? (double)(int)optInfo->defaultValue : optInfo->defaultValue;
}

static int build_json_request(CodegenRangeTestParam *p,
                              TA_Integer startIdx, TA_Integer endIdx)
{
    const TA_FuncInfo *fi = p->funcInfo;
    char *buf = p->requestBuf;
    int bufSize = JSON_BUF_SIZE;
    int pos = 0;
    unsigned int i;
    int realInputCount = 0;

    /* Method and startIdx/endIdx */
    pos = codegen_appendf(buf, bufSize, pos,
        "{\"method\":\"TA_%s\",\"params\":{\"startIdx\":%d,\"endIdx\":%d,\"out_pad\":%d",
        fi->name, (int)startIdx, (int)endIdx, p->outPad);

    /* Pre-count real inputs to decide naming convention */
    int totalRealInputs = 0;
    for( i = 0; i < fi->nbInput; i++ )
    {
        const TA_InputParameterInfo *tmpInfo;
        TA_GetInputParameterInfo(fi->handle, i, &tmpInfo);
        if( tmpInfo->type == TA_Input_Real )
            totalRealInputs++;
    }

    /* Input parameters */
    for( i = 0; i < fi->nbInput; i++ )
    {
        const TA_InputParameterInfo *inputInfo;
        TA_GetInputParameterInfo(fi->handle, i, &inputInfo);

        switch( inputInfo->type )
        {
        case TA_Input_Price:
        {
            TA_InputFlags flags = inputInfo->flags;
            if( flags & TA_IN_PRICE_OPEN )
            {
                pos = codegen_appendf(buf, bufSize, pos, ",\"inOpen\":");
                pos = json_write_double_array(buf, bufSize, pos,
                           p->history->open, p->nbBars, p->widenFloatInputs);
            }
            if( flags & TA_IN_PRICE_HIGH )
            {
                pos = codegen_appendf(buf, bufSize, pos, ",\"inHigh\":");
                pos = json_write_double_array(buf, bufSize, pos,
                           p->history->high, p->nbBars, p->widenFloatInputs);
            }
            if( flags & TA_IN_PRICE_LOW )
            {
                pos = codegen_appendf(buf, bufSize, pos, ",\"inLow\":");
                pos = json_write_double_array(buf, bufSize, pos,
                           p->history->low, p->nbBars, p->widenFloatInputs);
            }
            if( flags & TA_IN_PRICE_CLOSE )
            {
                pos = codegen_appendf(buf, bufSize, pos, ",\"inClose\":");
                pos = json_write_double_array(buf, bufSize, pos,
                           p->history->close, p->nbBars, p->widenFloatInputs);
            }
            if( flags & TA_IN_PRICE_VOLUME )
            {
                pos = codegen_appendf(buf, bufSize, pos, ",\"inVolume\":");
                pos = json_write_double_array(buf, bufSize, pos,
                           p->history->volume, p->nbBars, p->widenFloatInputs);
            }
            if( flags & TA_IN_PRICE_OPENINTEREST )
            {
                pos = codegen_appendf(buf, bufSize, pos, ",\"inOpenInterest\":");
                pos = json_write_double_array(buf, bufSize, pos,
                           p->history->openInterest, p->nbBars, p->widenFloatInputs);
            }
            break;
        }
        case TA_Input_Real:
        {
            if( totalRealInputs == 1 )
            {
                /* Single real input: "inReal" */
                pos = codegen_appendf(buf, bufSize, pos, ",\"inReal\":");
                pos = json_write_double_array(buf, bufSize, pos,
                           p->history->close, p->nbBars, p->widenFloatInputs);
            }
            else
            {
                /* Multiple real inputs: "inReal0", "inReal1", etc.
                 * Map: inReal0=close, inReal1=volume (matches old MULT behavior).
                 */
                const TA_Real *data;
                if( realInputCount == 0 )
                    data = p->history->close;
                else if( realInputCount == 1 )
                    data = p->history->volume;
                else
                    data = p->history->close;  /* fallback */

                pos = codegen_appendf(buf, bufSize, pos, ",\"inReal%d\":", realInputCount);
                pos = json_write_double_array(buf, bufSize, pos,
                           data, p->nbBars, p->widenFloatInputs);
            }
            realInputCount++;
            break;
        }
        case TA_Input_Integer:
            /* Integer inputs are rare (unused in practice).
             * Pass close prices cast to integers as placeholder. */
            break;
        }
    }

    /* Optional input parameters */
    for( i = 0; i < fi->nbOptInput; i++ )
    {
        const TA_OptInputParameterInfo *optInfo;
        TA_GetOptInputParameterInfo(fi->handle, i, &optInfo);

        pos = codegen_appendf(buf, bufSize, pos, ",\"%s\":", optInfo->paramName);

        if( optInfo->type == TA_OptInput_RealRange || optInfo->type == TA_OptInput_RealList )
            pos = codegen_appendf(buf, bufSize, pos, "%.17g", request_opt_value(p, i));
        else
            pos = codegen_appendf(buf, bufSize, pos, "%d", (int)request_opt_value(p, i));
    }

    /* Unstable period (for functions with TA_FUNC_FLG_UNST_PER) */
    if( fi->flags & TA_FUNC_FLG_UNST_PER )
    {
        int unstPeriod = (p->unstId != TA_TEST_UNST_NONE)
                         ? (int)TA_GetUnstablePeriod(p->unstId) : 0;
        pos = codegen_appendf(buf, bufSize, pos, ",\"unstablePeriod\":%d", unstPeriod);
    }

    if( p->useFloat )
        pos = codegen_appendf(buf, bufSize, pos, ",\"use_float\":1");

    pos = codegen_appendf(buf, bufSize, pos, "}}");

    return pos;
}

/* ---- Generic output comparison (Task 8) ---- */


/* The JSON response key for output `o`: the type name plus that output's rank
 * among outputs of the SAME type, rank omitted at 0 — so [real, integer, real]
 * is "outReal", "outInteger", "outReal1".
 *
 * The rank is PER-TYPE, never the output's position. The two agree for exactly
 * as long as one function's outputs all share a type, which is why the
 * positional spelling this replaced passed on all 176 shipped functions and
 * misses two of SYNTH12's three keys. `json_find_field` matches the literal
 * key, so a wrong one reads as absent rather than as a near miss.
 *
 * The rule is the servers' `output_json_key` (server_gen.rs), and it is built
 * by hand here, in `ta_abstract_serve.c` and in `test_abstract.c`. Those two
 * already counted per type; this file had four sites that did not. */
static void codegen_output_field( char *buf, size_t size,
                                  const int *outIsInteger, unsigned int o )
{
    const char *base = outIsInteger[o] ? "outInteger" : "outReal";
    unsigned int rank = 0, k;
    for( k = 0; k < o; k++ )
        if( outIsInteger[k] == outIsInteger[o] ) rank++;
    if( rank == 0 ) snprintf(buf, size, "%s", base);
    else            snprintf(buf, size, "%s%u", base, rank);
}

/* The response DECLARED outNBElement (checked against C's just above) — this
 * asserts the array actually carried that many values. Both loops below are
 * bounded by `i < parsed`, so without this a payload the parser could not read
 * — a truncated response, a malformed hex group, an array spelling this reader
 * does not know (a server predating #257/#258) — compares FEWER elements and
 * reports success. At `parsed == 0` it compares nothing at all and the whole
 * function reads green. Returns 1 when the caller should stop. */
static int codegen_check_parsed(CodegenRangeTestParam *p, const char *fieldName, int parsed)
{
    if( parsed == p->lastNbElement ) return 0;
    printf("CODEGEN MISMATCH [TA_%s]: %s carried %d value(s), but the response "
           "declared outNBElement=%d — the array payload is truncated or "
           "unreadable, NOT a value difference\n",
           p->funcInfo->name, fieldName, parsed, (int)p->lastNbElement);
    p->codegenError = TA_CODEGEN_NBELEMENT_MISMATCH;
    return 1;
}

static void compare_codegen_output_generic(
    CodegenRangeTestParam *p,
    unsigned int outputNb)
{
    /* Skip if we already have an error */
    if( p->codegenError != TA_TEST_PASS )
        return;

    /* An error response is one of two very different things. A name this
     * backend does not implement is the legitimate skip this leg has always
     * allowed. Anything else is an exception that ESCAPED -- and #236 step 4
     * put the public wrapper in this call path, which is exactly where a
     * genuine NullPointerException or IndexOutOfBounds would newly surface
     * (a carried failure is converted to a code and never reaches here).
     *
     * Returning silently on the second counted the call as compared --
     * `ctx->passed++` runs regardless -- so a crash in the tier this harness
     * now exists to test read as PASS. */
    if( json_is_error(p->responseBuf) )
    {
        if( json_error_is_unsupported(p->responseBuf) )
            return;
        printf("CODEGEN MISMATCH [TA_%s]: %s answered an ERROR response where a "
               "retCode was due -- an exception escaped the public API: %s\n",
               p->funcInfo->name, ALL_LANGUAGES[p->langIndex].display,
               p->responseBuf);
        p->codegenError = TA_CODEGEN_RETCODE_MISMATCH;
        return;
    }

    /* Compare retCode */
    int cg_retCode = json_get_int(p->responseBuf, "retCode");
    /* Once per CALL, not once per output: the census counts what the server
     * answered, and it answers once however many outputs are then read out. */
    if( outputNb == 0 )
        record_retcode(p->langIndex, cg_retCode);
    if( (int)p->lastRetCode != cg_retCode )
    {
        printf("CODEGEN MISMATCH [TA_%s]: retCode C=%d codegen=%d\n",
               p->funcInfo->name, (int)p->lastRetCode, cg_retCode);
        p->codegenError = TA_CODEGEN_RETCODE_MISMATCH;
        return;
    }

    /* If C returned error, both agree -- done */
    if( p->lastRetCode != TA_SUCCESS )
        return;

    /* Compare outNBElement.
     *
     * BEFORE the zero-output return below, not after it. The produced count is
     * a claim the server makes whatever its value, and at C's zero it was the
     * one claim nothing checked: the early return skipped this compare along
     * with the value diff, so a server answering "success, 3 elements" where C
     * answered "success, 0" read as agreement. The other direction — C
     * produces, the server does not — always failed here, so the leg was
     * one-sided rather than absent, which is why a green run said nothing
     * about it.
     *
     * That is not a corner of the corpus. Every range short of the lookback
     * lands here, which is most of what the startIdx axis sends (its own
     * counters split `compared` from `withOutput` for exactly this reason),
     * and a produced count is precisely what an off-by-one in a backend's
     * lookback arithmetic gets wrong at the boundary where output begins. */
    int cg_nbElement = json_get_int(p->responseBuf, "outNBElement");
    if( p->lastNbElement != cg_nbElement )
    {
        printf("CODEGEN MISMATCH [TA_%s]: outNBElement C=%d codegen=%d\n",
               p->funcInfo->name, (int)p->lastNbElement, cg_nbElement);
        p->codegenError = TA_CODEGEN_NBELEMENT_MISMATCH;
        return;
    }

    /* Both sides produced nothing: the counts agreed just above, and there is
     * no element to diff. outBegIdx is deliberately NOT compared here — see
     * the counter's comment at the top of this file for what that leaves open
     * and why it is a separate question. Counted per language and per output
     * so the check above cannot go quiet unnoticed. */
    if( p->lastNbElement == 0 )
    {
        if( p->langIndex >= 0 && p->langIndex < (int)NUM_LANGUAGES )
            g_zeroCountCompared[p->langIndex]++;
        return;
    }

    /* Compare outBegIdx */
    int cg_begIdx = json_get_int(p->responseBuf, "outBegIdx");
    if( p->lastBegIdx != cg_begIdx )
    {
        printf("CODEGEN MISMATCH [TA_%s]: outBegIdx C=%d codegen=%d\n",
               p->funcInfo->name, (int)p->lastBegIdx, cg_begIdx);
        p->codegenError = TA_CODEGEN_BEGIDX_MISMATCH;
        return;
    }

    /* Compare output values for the requested outputNb */
    if( p->outputIsInteger[outputNb] )
    {
        /* Integer output comparison (exact match) */
        char fieldName[64];
        codegen_output_field(fieldName, sizeof(fieldName), p->outputIsInteger, outputNb);

        TA_Integer cg_out[MAX_NB_TEST_ELEMENT];
        int parsed = json_get_int_array(p->responseBuf, fieldName,
                                         cg_out, MAX_NB_TEST_ELEMENT);
        if( codegen_check_parsed(p, fieldName, parsed) ) return;
        for( int i = 0; i < p->lastNbElement && i < parsed; i++ )
        {
            if( p->outIntBufs[outputNb][i] != cg_out[i] )
            {
                printf("CODEGEN MISMATCH [TA_%s]: %s[%d] C=%d codegen=%d\n",
                       p->funcInfo->name, fieldName, i,
                       (int)p->outIntBufs[outputNb][i], (int)cg_out[i]);
                p->codegenError = TA_CODEGEN_OUTPUT_MISMATCH;
                return;
            }
        }
    }
    else
    {
        /* Real output comparison */
        char fieldName[64];
        codegen_output_field(fieldName, sizeof(fieldName), p->outputIsInteger, outputNb);

        TA_Real cg_out[MAX_NB_TEST_ELEMENT];
        int parsed = json_get_double_array(p->responseBuf, fieldName,
                                            cg_out, MAX_NB_TEST_ELEMENT);
        if( codegen_check_parsed(p, fieldName, parsed) ) return;
        /* The double leg's baseline is the in-process library on the same
         * inputs, so every server is held bit for bit, bar the calls that reach
         * a transcendental on a language whose math is not the C libm. */
        int transcendental = 0;
        double transcTol = 0.0, callMaxDev = 0.0;
        if( !p->widenFloatInputs && p->langIndex >= 0 && p->langIndex < (int)NUM_LANGUAGES )
            transcTol = codegen_lang_transcendental_tol(ALL_LANGUAGES[p->langIndex].name);
        if( transcTol > 0.0 )
        {
            double optVals[SWEEP_MAX_OPT];
            unsigned int k;
            for( k = 0; k < p->funcInfo->nbOptInput && k < SWEEP_MAX_OPT; k++ )
                optVals[k] = request_opt_value(p, k);
            transcendental = codegen_call_is_transcendental(p->funcInfo->handle, optVals, (int)k);
        }
        for( int i = 0; i < p->lastNbElement && i < parsed; i++ )
        {
            double cVal = p->outRealBufs[outputNb][i];
            double diff = fabs(cVal - cg_out[i]);
            double threshold;
            /* The float leg compares one server with itself, its float entry
             * point against its double one on the same widened inputs: the same
             * computation, so the same bits in every language. */
            if( p->widenFloatInputs || !transcendental )
            {
                if( memcmp(&cVal, &cg_out[i], sizeof(double)) != 0 )
                {
                    printf("CODEGEN MISMATCH [TA_%s]: %s[%d] C=%.17g (%a) codegen=%.17g (%a), "
                           "bitwise\n", p->funcInfo->name, fieldName, i,
                           cVal, cVal, cg_out[i], cg_out[i]);
                    p->codegenError = TA_CODEGEN_OUTPUT_MISMATCH;
                    return;
                }
                continue;
            }
            /* A bound scaled by |value| is infinite at an infinity, and a NaN
             * fails every comparison: both must match in kind before it applies
             * (a NaN's payload may differ between languages). */
            double dev = codegen_scaled_dev(cVal, cg_out[i]);
            if( dev > callMaxDev ) callMaxDev = dev;
            threshold = transcTol * fmax(1.0, fabs(cVal));
            if( (!isfinite(cVal) || !isfinite(cg_out[i])) ? dev > 0.0 : diff > threshold )
            {
                if( p->transcendentalError == TA_TEST_PASS )
                    printf("CODEGEN MISMATCH [TA_%s]: %s[%d] C=%.17g (%a) codegen=%.17g (%a) "
                           "scaled diff=%.3e over the transcendental bound %g\n",
                           p->funcInfo->name, fieldName, i, cVal, cVal, cg_out[i], cg_out[i],
                           dev, transcTol);
                p->transcendentalError = TA_CODEGEN_OUTPUT_MISMATCH;
            }
        }
        if( transcendental )
            codegen_transcendental_note(ALL_LANGUAGES[p->langIndex].name,
                                        p->funcInfo->name, callMaxDev);
    }

    /* Parse server timing_ns if present */
    int len;
    const char *timingVal = json_find_field(p->responseBuf, "timing_ns", &len);
    if( timingVal )
    {
        long long serverNs = strtoll(timingVal, NULL, 10);
        if( outputNb == 0 && serverNs == 0 )
            fprintf(stderr, "DEBUG timing_ns=0 for TA_%s, raw='%.20s'\n", p->funcInfo->name, timingVal);
        p->server_total_ns += serverNs;
        p->timing_count++;
    }
    else if( outputNb == 0 )
    {
        /* Debug: show first 120 chars of response when timing_ns is missing */
        fprintf(stderr, "DEBUG no timing_ns for TA_%s: %.120s\n", p->funcInfo->name, p->responseBuf);
    }

}

/* ---- Edge-range server sweep ----
 * The full-range codegen comparison (and the doRangeTest sweep) exercise the
 * language servers only at the full range [0, nbBars-1]. That misses the
 * lookback-boundary corners where a composed indicator forms an empty/short
 * internal sub-range -- e.g. APO/PPO computing (fastMA - slowMA) while the slow
 * MA is still empty, or IMI's window at startIdx == lookback. In a release
 * server the resulting usize underflow wraps harmlessly (the wrapped value is
 * dead); in a DEBUG-profile server it panics on the overflow check.
 *
 * This sweep drives the server across short ranges near the lookback (startIdx 0,
 * endIdx 0..lookback+margin) and diffs each against the in-process library, so:
 *   - release: adds value-coherency coverage at the lookback boundary, and
 *   - debug:   turns any arithmetic overflow/underflow into a hard failure
 *              (a server crash closes the pipe -> a non-PASS read here).
 *
 * Comparing both at the SAME (startIdx, endIdx) is always valid, so no
 * DO_NOT_COMPARE exemptions are needed: path-dependence (AD/OBV/SAR/...) only
 * affects cross-range coherency, which this does not test. */
#define EDGE_SWEEP_MARGIN 3

static void setup_inputs(TA_ParamHolder *paramHolder, const TA_FuncInfo *funcInfo,
                         const TA_History *history);

/* The baseline every server's double leg is diffed against: the in-process
 * library, called with exactly what build_json_request sends -- the same
 * inputs, the optional values of request_opt_value(), and the unstable periods
 * the request reads from this process. */
static void inproc_baseline(CodegenRangeTestParam *p, TA_Integer startIdx, TA_Integer endIdx)
{
    TA_ParamHolder *h = NULL;
    TA_Integer beg = 0, nb = 0;
    unsigned int i;

    if( TA_ParamHolderAlloc(p->funcInfo->handle, &h) != TA_SUCCESS )
    {
        p->lastRetCode = TA_ALLOC_ERR;
        p->lastBegIdx = p->lastNbElement = 0;
        return;
    }
    setup_inputs(h, p->funcInfo, p->history);
    for( i = 0; i < p->funcInfo->nbOptInput; i++ )
    {
        const TA_OptInputParameterInfo *optInfo;
        TA_GetOptInputParameterInfo(p->funcInfo->handle, i, &optInfo);
        if( optInfo->type == TA_OptInput_RealRange || optInfo->type == TA_OptInput_RealList )
            TA_SetOptInputParamReal(h, i, request_opt_value(p, i));
        else
            TA_SetOptInputParamInteger(h, i, (TA_Integer)request_opt_value(p, i));
    }
    for( i = 0; i < p->funcInfo->nbOutput && i < MAX_OUTPUTS; i++ )
    {
        if( p->outputIsInteger[i] )
            TA_SetOutputParamIntegerPtr(h, i, p->outIntBufs[i]);
        else
            TA_SetOutputParamRealPtr(h, i, p->outRealBufs[i]);
    }
    p->lastRetCode   = TA_CallFunc(h, startIdx, endIdx, &beg, &nb);
    p->lastBegIdx    = beg;
    p->lastNbElement = nb;
    TA_ParamHolderFree(h);
}

/* One (startIdx, endIdx) pair, the in-process library against the server under
 * test, with `pad` spare output slots. Returns 0 when the caller should stop
 * (the error is already recorded and printed), 1 to carry on. */
static int edge_call_compare(CodegenRangeTestParam *p, TA_Integer startIdx,
                             TA_Integer endIdx, int pad)
{
    p->outPad = pad;
    build_json_request(p, startIdx, endIdx);
    p->outPad = 0;
    inproc_baseline(p, startIdx, endIdx);

    /* Language server under test. A crash (e.g. a debug-build arithmetic
     * overflow) closes the pipe, so the read returns non-PASS here. */
    ErrorNumber rlang = codegen_pipe_call(p->cp, p->requestBuf,
                                          p->responseBuf, JSON_BUF_SIZE);
    if( rlang != TA_TEST_PASS )
    {
        printf("CODEGEN EDGE CRASH [TA_%s]: server stopped responding at "
               "range (%d,%d) out_pad %d -- likely a debug-build arithmetic overflow\n",
               p->funcInfo->name, (int)startIdx, (int)endIdx, pad);
        p->codegenError = rlang;
        return 0;
    }

    /* An error from a server that answered the same function at the full range
     * is a divergence, not an unsupported-skip -- and compare_codegen_output_
     * generic returns SILENTLY on an error response, so without this the
     * interesting failures land in the one place nothing looks. */
    if( p->langSupported && json_is_error(p->responseBuf) )
    {
        printf("CODEGEN EDGE MISMATCH [TA_%s]: server error at range (%d,%d) "
               "out_pad %d where the in-process library produced a result: %.160s\n",
               p->funcInfo->name, (int)startIdx, (int)endIdx, pad, p->responseBuf);
        p->codegenError = TA_CODEGEN_RETCODE_MISMATCH;
        return 0;
    }

    for( unsigned int o = 0; o < p->funcInfo->nbOutput; o++ )
        compare_codegen_output_generic(p, o);
    if( p->codegenError != TA_TEST_PASS )
    {
        printf("  (edge range was (%d,%d) out_pad %d)\n", (int)startIdx, (int)endIdx, pad);
        return 0;
    }
    return 1;
}

static int edge_compare_one(CodegenRangeTestParam *p, TA_Integer startIdx,
                            TA_Integer endIdx, int countAsStartSweep)
{
    int validLang = p->langIndex >= 0 && p->langIndex < (int)NUM_LANGUAGES;

    if( !edge_call_compare(p, startIdx, endIdx, 0) )
        return 0;
    TA_Integer refNb = p->lastNbElement;

    if( validLang && lang_drops_oob_stores(ALL_LANGUAGES[p->langIndex].name) )
    {
        long tailReports = codegen_tail_reports_ever();
        if( !edge_call_compare(p, startIdx, endIdx, OUT_SLACK_PAD) )
            return 0;
        if( !json_is_error(p->responseBuf)
            && json_get_int(p->responseBuf, "out_len") > p->lastNbElement
            && codegen_tail_reports_ever() > tailReports )
            g_edgeTailChecked[p->langIndex]++;
    }

    if( countAsStartSweep && validLang )
    {
        g_startSweepCompared[p->langIndex]++;
        if( refNb > 0 )
            g_startSweepWithOutput[p->langIndex]++;
    }
    return 1;
}

static void run_edge_range_sweep(CodegenRangeTestParam *p)
{
    if( p->codegenError != TA_TEST_PASS )
        return;

    TA_Integer lookback = 0;
    if( TA_GetLookback(p->paramHolder, &lookback) != TA_SUCCESS || lookback < 0 )
        return;

    TA_Integer maxEnd = lookback + EDGE_SWEEP_MARGIN;
    if( maxEnd > p->nbBars - 1 )
        maxEnd = p->nbBars - 1;

    p->useLargePeriod = 0;
    for( TA_Integer endIdx = 0; endIdx <= maxEnd; endIdx++ )
        if( !edge_compare_one(p, 0, endIdx, 0) )
            return;

    /* ---- The startIdx axis (#236 step 2) ----
     * Every other server-facing call in this file pins startIdx to 0, and two
     * things are unreachable there.
     *
     * One: a guard that is wrong only when startIdx > 0. No suite and no
     * cross-language leg could see one -- that is the defect class this axis
     * exists for, and it is why the pairs below are not all at the lookback
     * boundary.
     *
     * Two: the CLAMP itself. At startIdx <= lookback the call begins at the
     * lookback and produces fewer values than the range is wide; above it, it
     * begins where it was asked to and produces exactly the range width. Both
     * arms of `max(startIdx, lookback)` need a case, and the pair that separates
     * a correct produced-count bound from a range-width one is the FIRST arm --
     * which startIdx 0 does reach, but only ever with the whole series, so a
     * server sizing its buffers to the range width was slack by exactly the
     * lookback and never approached the bound. Sized to the produced extent
     * (see the server emitters), each pair below is now a live test of it.
     *
     * Comparing both at the SAME (startIdx, endIdx) is valid whatever
     * the function's range-stability class, so no exemptions are needed here
     * either: path dependence affects cross-range coherency, which this does
     * not test. */
    {
        TA_Integer N = p->nbBars;
        TA_Integer pairs[6][2];
        int nPairs = 0, i, j;

        pairs[nPairs][0] = lookback > 0 ? lookback - 1 : 0;
        pairs[nPairs++][1] = N - 1;                   /* just below the clamp */
        pairs[nPairs][0] = lookback;
        pairs[nPairs++][1] = N - 1;                   /* exactly at the clamp */
        pairs[nPairs][0] = lookback + 1;
        pairs[nPairs++][1] = N - 1;                   /* just above it */
        pairs[nPairs][0] = N / 2;
        pairs[nPairs++][1] = N - 1;                   /* mid-series */
        pairs[nPairs][0] = N - 1;
        pairs[nPairs++][1] = N - 1;                   /* a single trailing bar */
        pairs[nPairs][0] = lookback + 1;
        pairs[nPairs++][1] = lookback + 2;            /* narrow, and not at 0 */

        for( i = 0; i < nPairs; i++ )
        {
            TA_Integer sIdx = pairs[i][0], eIdx = pairs[i][1];
            int dup = 0;

            if( sIdx < 1 || sIdx > N - 1 || eIdx > N - 1 || eIdx < sIdx )
                continue;   /* startIdx 0 is the sweep above; the rest is off the series */
            for( j = 0; j < i; j++ )
                if( pairs[j][0] == sIdx && pairs[j][1] == eIdx ) { dup = 1; break; }
            if( dup )
                continue;

            if( !edge_compare_one(p, sIdx, eIdx, 1) )
                return;
        }
    }
}

/* ---- Generic doRangeTest callback (Task 8) ---- */

static TA_RetCode codegen_range_generic(
    TA_Integer startIdx, TA_Integer endIdx,
    TA_Real *outputBuffer, TA_Integer *outputBufferInt,
    TA_Integer *outBegIdx, TA_Integer *outNbElement,
    TA_Integer *lookback, void *opaqueData,
    unsigned int outputNb, unsigned int *isOutputInteger)
{
    CodegenRangeTestParam *p = (CodegenRangeTestParam *)opaqueData;

    /* Unstable integer outputs (HT_TRENDMODE) go through the real-path
     * comparator. */
    *isOutputInteger = (unsigned int)p->outputIsInteger[outputNb];
    if( p->outputIsInteger[outputNb] && p->unstId != TA_TEST_UNST_NONE )
        *isOutputInteger = 0;

    /* Get lookback */
    TA_GetLookback(p->paramHolder, lookback);

    /* Call TA_CallFunc for EVERY invocation (not just outputNb==0).
     * doRangeTest iterates all startIdx values for output 0, then all for
     * output 1, etc. — so the startIdx/endIdx differ between outputNb calls
     * and we cannot cache across them. */

    /* The requested output is written straight into the sweep's buffer, so
     * its out-of-bound checks see every slot the call writes. */
    for( unsigned int i = 0; i < p->funcInfo->nbOutput; i++ )
    {
        if( p->outputIsInteger[i] )
            TA_SetOutputParamIntegerPtr(p->paramHolder, i,
                                        i == outputNb ? outputBufferInt : p->outIntBufs[i]);
        else
            TA_SetOutputParamRealPtr(p->paramHolder, i,
                                     i == outputNb ? outputBuffer : p->outRealBufs[i]);
    }

    p->lastRetCode = TA_CallFunc(p->paramHolder, startIdx, endIdx,
                                  &p->lastBegIdx, &p->lastNbElement);

    /* The sweep's buffer is freed when it returns: leave the holder on its own. */
    if( p->outputIsInteger[outputNb] )
        TA_SetOutputParamIntegerPtr(p->paramHolder, outputNb, p->outIntBufs[outputNb]);
    else
        TA_SetOutputParamRealPtr(p->paramHolder, outputNb, p->outRealBufs[outputNb]);

    *outBegIdx = p->lastBegIdx;
    *outNbElement = p->lastNbElement;

    if( p->lastRetCode == TA_SUCCESS && p->outputIsInteger[outputNb] && !*isOutputInteger )
    {
        for( int i = 0; i < p->lastNbElement; i++ )
            outputBuffer[i] = (TA_Real)outputBufferInt[i];
    }

    /* Codegen comparison is done once in test_one_function (full range).
     * This callback only handles C reference coherency for doRangeTest. */

    return p->lastRetCode;
}

/* ---- Setup helpers (Task 9) ---- */

static void setup_inputs(TA_ParamHolder *paramHolder,
                         const TA_FuncInfo *funcInfo,
                         const TA_History *history)
{
    unsigned int i;
    int realInputCount = 0;

    for( i = 0; i < funcInfo->nbInput; i++ )
    {
        const TA_InputParameterInfo *inputInfo;
        TA_GetInputParameterInfo(funcInfo->handle, i, &inputInfo);

        switch( inputInfo->type )
        {
        case TA_Input_Price:
            TA_SetInputParamPricePtr(paramHolder, i,
                inputInfo->flags & TA_IN_PRICE_OPEN         ? history->open : NULL,
                inputInfo->flags & TA_IN_PRICE_HIGH         ? history->high : NULL,
                inputInfo->flags & TA_IN_PRICE_LOW          ? history->low  : NULL,
                inputInfo->flags & TA_IN_PRICE_CLOSE        ? history->close : NULL,
                inputInfo->flags & TA_IN_PRICE_VOLUME       ? history->volume : NULL,
                inputInfo->flags & TA_IN_PRICE_OPENINTEREST ? history->openInterest : NULL);
            break;

        case TA_Input_Real:
        {
            const TA_Real *data;
            if( realInputCount == 0 )
                data = history->close;
            else if( realInputCount == 1 )
                data = history->volume;
            else
                data = history->close;  /* fallback */
            TA_SetInputParamRealPtr(paramHolder, i, data);
            realInputCount++;
            break;
        }
        case TA_Input_Integer:
            /* Integer inputs are rare; pass NULL -- TA_CallFunc will
             * return an error for these functions, which is fine. */
            break;
        }
    }
}

/* Optional inputs are left at defaults (TA_ParamHolderAlloc sets them). */

/* ---- What raising an unstable period does ----
 *
 * SERVER_VERIFY: no output value, since each assertion relates two calls of
 * the C library to each other. Every function's lookback under the raised
 * periods is compared with each server's.
 */

#define SHIFT_K    5
#define SHIFT_CAP  512

/* Parameter vectors: the defaults, every integer range at its minimum, then
 * every list parameter (an MA type) at its n-th value. */
#define SHIFT_VEC_DEFAULT   0
#define SHIFT_VEC_MINIMUM   1
#define SHIFT_VEC_LIST      2

typedef struct {
    TA_RetCode rc;
    TA_Integer lookback, beg, nb;
    int        moved;   /* parameters this vector took off their default */
    int        lists;   /* values in the function's longest list parameter */
    double     real[MAX_OUTPUTS][SHIFT_CAP];
    int        integer[MAX_OUTPUTS][SHIFT_CAP];
} ShiftRun;

typedef struct {
    const TA_History *history;
    ErrorNumber error;
    int owners;          /* functions carrying TA_FUNC_FLG_UNST_PER */
    int ownersAtMinimum; /* of those, compared again with a parameter at its minimum */
    int movers;          /* functions whose default call an unstable period reaches */
    int flatDefault;     /* calls no period reaches, compared unchanged: defaults */
    int flatMinimum;     /* the same, with an integer parameter at its minimum */
    int flatList;        /* the same, with a list parameter off its default */
} ShiftCtx;

/* One call over the whole history at one parameter vector. Reads the unstable
 * periods in force. */
static void shift_run(const TA_FuncInfo *funcInfo, const TA_History *history,
                      int vector, ShiftRun *run)
{
    TA_ParamHolder *h = NULL;
    unsigned int i;

    memset(run, 0, sizeof(*run));
    run->lookback = -1;
    run->rc = TA_ParamHolderAlloc(funcInfo->handle, &h);
    if( run->rc != TA_SUCCESS )
        return;
    setup_inputs(h, funcInfo, history);
    for( i = 0; i < funcInfo->nbOptInput; i++ )
    {
        const TA_OptInputParameterInfo *oi;
        int value;

        TA_GetOptInputParameterInfo(funcInfo->handle, i, &oi);
        if( oi->type == TA_OptInput_IntegerList && oi->dataSet &&
            (int)((const TA_IntegerList *)oi->dataSet)->nbElement > run->lists )
            run->lists = (int)((const TA_IntegerList *)oi->dataSet)->nbElement;
        if( vector == SHIFT_VEC_MINIMUM && oi->type == TA_OptInput_IntegerRange && oi->dataSet )
            value = ((const TA_IntegerRange *)oi->dataSet)->min;
        else if( vector >= SHIFT_VEC_LIST && oi->type == TA_OptInput_IntegerList && oi->dataSet &&
                 (unsigned int)(vector - SHIFT_VEC_LIST) < ((const TA_IntegerList *)oi->dataSet)->nbElement )
            value = ((const TA_IntegerList *)oi->dataSet)->data[vector - SHIFT_VEC_LIST].value;
        else
            continue;
        if( value != (int)oi->defaultValue )
            run->moved++;
        TA_SetOptInputParamInteger(h, i, value);
    }
    for( i = 0; i < funcInfo->nbOutput && i < MAX_OUTPUTS; i++ )
    {
        const TA_OutputParameterInfo *oo;
        TA_GetOutputParameterInfo(funcInfo->handle, i, &oo);
        if( oo->type == TA_Output_Integer )
            TA_SetOutputParamIntegerPtr(h, i, run->integer[i]);
        else
            TA_SetOutputParamRealPtr(h, i, run->real[i]);
    }
    if( TA_GetLookback(h, &run->lookback) != TA_SUCCESS )
        run->lookback = -1;
    run->rc = TA_CallFunc(h, 0, (TA_Integer)history->nbBars - 1, &run->beg, &run->nb);
    TA_ParamHolderFree(h);
}

/* Is `later` the run `first` with its `delta` leading values removed? */
static int shift_same_tail(const TA_FuncInfo *funcInfo, const ShiftRun *first,
                           const ShiftRun *later, int delta)
{
    unsigned int o;

    if( later->beg != first->beg + delta || later->nb != first->nb - delta )
        return 0;
    for( o = 0; o < funcInfo->nbOutput && o < MAX_OUTPUTS; o++ )
    {
        if( memcmp(later->real[o], first->real[o] + delta,
                   sizeof(double) * (size_t)later->nb) != 0 ||
            memcmp(later->integer[o], first->integer[o] + delta,
                   sizeof(int) * (size_t)later->nb) != 0 )
            return 0;
    }
    return 1;
}

/* Any call: with every id set above its lookback, either the lookback moves,
 * or no unstable period reaches the call and nothing it writes may change.
 * Returns 0 once the vectors run out. */
static int shift_recipe(const TA_FuncInfo *funcInfo, ShiftCtx *ctx, int vector)
{
    static ShiftRun at0, raised;

    TA_SetUnstablePeriod(TA_FUNC_UNST_ALL, 0);
    shift_run(funcInfo, ctx->history, vector, &at0);
    if( vector >= SHIFT_VEC_LIST + at0.lists )
        return 0;
    if( vector != SHIFT_VEC_DEFAULT && at0.moved == 0 )
        return 1;   /* repeats the defaults */
    if( at0.lookback < 0 )
    {
        if( vector == SHIFT_VEC_DEFAULT )
        {
            printf("\nUNSTABLE SHIFT [%s]: no lookback at the default parameters\n",
                   funcInfo->name);
            ctx->error = TA_UNSTABLE_SHIFT_FAIL;
        }
        return 1;   /* a combination the function rejects */
    }
    if( at0.rc != TA_SUCCESS )
    {
        printf("\nUNSTABLE SHIFT [%s]: the call failed (rc=%d, vector %d)\n",
               funcInfo->name, (int)at0.rc, vector);
        ctx->error = TA_UNSTABLE_SHIFT_FAIL;
        return 0;
    }
    TA_SetUnstablePeriod(TA_FUNC_UNST_ALL, (unsigned int)at0.lookback + 1);
    shift_run(funcInfo, ctx->history, vector, &raised);
    if( vector == SHIFT_VEC_DEFAULT )
    {
        ErrorNumber svErr = server_verify_lookback_value(funcInfo->name, NULL, 0);
        if( svErr != TA_TEST_PASS )
        {
            TA_SetUnstablePeriod(TA_FUNC_UNST_ALL, 0);
            ctx->error = svErr;
            return 0;
        }
    }
    TA_SetUnstablePeriod(TA_FUNC_UNST_ALL, 0);
    if( raised.lookback != at0.lookback )
    {
        if( vector != SHIFT_VEC_DEFAULT )
            return 1;
        ctx->movers++;
        if( get_unst_id(funcInfo->name) == TA_TEST_UNST_NONE )
        {
            printf("\nUNSTABLE SHIFT [%s]: an unstable period moves its lookback (%d to %d) "
                   "but UNSTABLE_MAP has no row for it\n",
                   funcInfo->name, (int)at0.lookback, (int)raised.lookback);
            ctx->error = TA_UNSTABLE_SHIFT_FAIL;
        }
        return 1;
    }
    if( raised.rc != TA_SUCCESS || !shift_same_tail(funcInfo, &at0, &raised, 0) )
    {
        printf("\nUNSTABLE SHIFT [%s]: its lookback does not move with the unstable "
               "periods, yet its output does (vector %d)\n", funcInfo->name, vector);
        ctx->error = TA_UNSTABLE_SHIFT_FAIL;
        return 0;
    }
    if( at0.nb > 0 )
    {
        if( vector == SHIFT_VEC_DEFAULT )      ctx->flatDefault++;
        else if( vector == SHIFT_VEC_MINIMUM ) ctx->flatMinimum++;
        else                                   ctx->flatList++;
    }
    return 1;
}

/* An owner: its own id (its first UNSTABLE_MAP row) adds exactly that many bars
 * and leaves every value it still reports as it was. */
static void shift_owner(const TA_FuncInfo *funcInfo, ShiftCtx *ctx, int vector)
{
    static ShiftRun at0, raised;
    const char *where = vector == SHIFT_VEC_MINIMUM ? " at minimum parameters" : "";
    TA_FuncUnstId own = get_unst_id(funcInfo->name);
    int delta, heldAtPeriod1;

    if( own == TA_TEST_UNST_NONE )
    {
        printf("\nUNSTABLE SHIFT [%s]: owns an unstable period but UNSTABLE_MAP has "
               "no row for it\n", funcInfo->name);
        ctx->error = TA_UNSTABLE_SHIFT_FAIL;
        return;
    }
    shift_run(funcInfo, ctx->history, vector, &at0);
    if( vector == SHIFT_VEC_MINIMUM && at0.moved == 0 )
        return;   /* no integer parameter: the defaults again */
    TA_SetUnstablePeriod(own, SHIFT_K);
    shift_run(funcInfo, ctx->history, vector, &raised);
    TA_SetUnstablePeriod(own, 0);

    /* The four that take no unstable period at period 1. */
    heldAtPeriod1 = vector == SHIFT_VEC_MINIMUM &&
        ( strcmp(funcInfo->name, "MINUS_DI") == 0 || strcmp(funcInfo->name, "MINUS_DM") == 0 ||
          strcmp(funcInfo->name, "PLUS_DI")  == 0 || strcmp(funcInfo->name, "PLUS_DM")  == 0 );
    delta = heldAtPeriod1 ? 0 : SHIFT_K;

    if( at0.rc != TA_SUCCESS || raised.rc != TA_SUCCESS ||
        raised.lookback != at0.lookback + delta )
    {
        printf("\nUNSTABLE SHIFT [%s]%s: its own unstable period at %d moved the lookback "
               "from %d to %d, expected %d more (rc %d, %d)\n",
               funcInfo->name, where, SHIFT_K, (int)at0.lookback, (int)raised.lookback,
               delta, (int)at0.rc, (int)raised.rc);
        ctx->error = TA_UNSTABLE_SHIFT_FAIL;
        return;
    }
    if( raised.nb <= 0 )
    {
        printf("\nUNSTABLE SHIFT [%s]%s: no value left to compare on %u bars\n",
               funcInfo->name, where, ctx->history->nbBars);
        ctx->error = TA_UNSTABLE_SHIFT_VACUOUS;
        return;
    }
    if( !shift_same_tail(funcInfo, &at0, &raised, delta) )
    {
        printf("\nUNSTABLE SHIFT [%s]%s: raising its own unstable period to %d changed "
               "a value it still reports\n", funcInfo->name, where, SHIFT_K);
        ctx->error = TA_UNSTABLE_SHIFT_FAIL;
        return;
    }
    if( vector == SHIFT_VEC_MINIMUM ) ctx->ownersAtMinimum++;
    else                              ctx->owners++;
}

static void shift_one_function(const TA_FuncInfo *funcInfo, void *opaque)
{
    ShiftCtx *ctx = (ShiftCtx *)opaque;
    int vector;

    for( vector = SHIFT_VEC_DEFAULT; ctx->error == TA_TEST_PASS; vector++ )
        if( !shift_recipe(funcInfo, ctx, vector) )
            break;
    TA_SetUnstablePeriod(TA_FUNC_UNST_ALL, 0);
    if( ctx->error != TA_TEST_PASS || !(funcInfo->flags & TA_FUNC_FLG_UNST_PER) )
        return;
    shift_owner(funcInfo, ctx, SHIFT_VEC_DEFAULT);
    if( ctx->error == TA_TEST_PASS )
        shift_owner(funcInfo, ctx, SHIFT_VEC_MINIMUM);
}

ErrorNumber test_func_unstable_shift( TA_History *history )
{
    ShiftCtx ctx;
    int serverLookbacks = server_verify_lookback_values();

    memset(&ctx, 0, sizeof(ctx));
    ctx.history = history;
    ctx.error = TA_TEST_PASS;
    if( history->nbBars > SHIFT_CAP )
    {
        printf("\nUNSTABLE SHIFT: the history outgrew the test's %d-bar buffers\n", SHIFT_CAP);
        return TA_UNSTABLE_SHIFT_VACUOUS;
    }
    TA_ForEachFunc(shift_one_function, &ctx);
    TA_SetUnstablePeriod(TA_FUNC_UNST_ALL, 0);
    if( ctx.error != TA_TEST_PASS )
        return ctx.error;
    if( ctx.owners == 0 || ctx.ownersAtMinimum == 0 || ctx.movers <= ctx.owners ||
        ctx.flatDefault == 0 || ctx.flatMinimum == 0 || ctx.flatList == 0 )
    {
        printf("\nUNSTABLE SHIFT: %d owner(s) compared, %d again at a minimum parameter; "
               "%d function(s) whose lookback moves, which must exceed the owners; "
               "%d call(s) compared unchanged at the defaults, %d at a minimum parameter "
               "and %d at another list value\n",
               ctx.owners, ctx.ownersAtMinimum, ctx.movers, ctx.flatDefault,
               ctx.flatMinimum, ctx.flatList);
        return TA_UNSTABLE_SHIFT_VACUOUS;
    }
    if( server_verify_active() && server_verify_lookback_values() == serverLookbacks )
    {
        printf("\nUNSTABLE SHIFT: no lookback was compared with any language server\n");
        return TA_UNSTABLE_SHIFT_VACUOUS;
    }
    return TA_TEST_PASS;
}

static void setup_outputs(CodegenRangeTestParam *p)
{
    unsigned int i;

    memset(p->outputIsInteger, 0, sizeof(p->outputIsInteger));
    memset(p->outRealBufs, 0, sizeof(p->outRealBufs));
    memset(p->outIntBufs, 0, sizeof(p->outIntBufs));
    p->totalOutputs = 0;

    for( i = 0; i < p->funcInfo->nbOutput && i < MAX_OUTPUTS; i++ )
    {
        const TA_OutputParameterInfo *outputInfo;
        TA_GetOutputParameterInfo(p->funcInfo->handle, i, &outputInfo);

        switch( outputInfo->type )
        {
        case TA_Output_Real:
            p->outputIsInteger[i] = 0;
            p->outRealBufs[i] = (TA_Real *)calloc(MAX_NB_TEST_ELEMENT, sizeof(TA_Real));
            TA_TOOL_CHECK_ALLOC(p->outRealBufs[i]);
            TA_SetOutputParamRealPtr(p->paramHolder, i, p->outRealBufs[i]);
            break;
        case TA_Output_Integer:
            p->outputIsInteger[i] = 1;
            p->outIntBufs[i] = (TA_Integer *)calloc(MAX_NB_TEST_ELEMENT, sizeof(TA_Integer));
            TA_TOOL_CHECK_ALLOC(p->outIntBufs[i]);
            TA_SetOutputParamIntegerPtr(p->paramHolder, i, p->outIntBufs[i]);
            break;
        }
        p->totalOutputs++;
    }
}

static void free_outputs(CodegenRangeTestParam *p)
{
    for( int i = 0; i < p->totalOutputs; i++ )
    {
        free(p->outRealBufs[i]);
        p->outRealBufs[i] = NULL;
        free(p->outIntBufs[i]);
        p->outIntBufs[i] = NULL;
    }
}

/* ---- Determine integer tolerance for doRangeTest ---- */

static unsigned int get_integer_tolerance(const TA_FuncInfo *funcInfo)
{
    /* Compare values by default (#98: DO_NOT_COMPARE-for-all hid the TRIX
     * mislabeling for two decades). Exceptions: accumulations seeded at
     * startIdx and path-dependent state machines cannot converge.
     * Tolerances mirror the hand-written tests (test_adx.c, test_1in_*.c),
     * extended to the whole Wilder family for sampling robustness. */
    /* The start-dependent set is declared at the function definition site by the
     * `path_dependent` YAML flag (issue #127), surfaced through ta_abstract as
     * TA_FUNC_FLG_PATH_DEP — a single source of truth read here from the same
     * flags every ta_abstract consumer sees, no hand-edited second list for each
     * new cumulative / seed-anchored indicator. */
    static const struct { const char *name; unsigned int tol; } perFuncTol[] = {
        { "MINUS_DI", 2 }, { "PLUS_DI", 2 }, { "DX", 2 },
        { "ADX", 2 }, { "ADXR", 2 },
        { "ATR", 2 }, { "NATR", 2 }, { "RSI", 2 }, { "CMO", 2 },
        { "MACD", 10 }, { "MACDEXT", 10 }, { "MACDFIX", 10 },
        { "HT_DCPHASE", 360 },
        { "HT_SINE", 10 },
    };
    if( funcInfo->flags & TA_FUNC_FLG_PATH_DEP )
        return TA_DO_NOT_COMPARE;
    for( unsigned int i = 0; i < sizeof(perFuncTol)/sizeof(perFuncTol[0]); i++ )
    {
        if( strcmp(funcInfo->name, perFuncTol[i].name) == 0 )
            return perFuncTol[i].tol;
    }
    return 0;
}

/* The grace of the TA_STABLE_CONVERGING envelope, per function: bars left
 * uncompared, counted from the output's start plus the swept unstable period.
 * 0 is the id's own (100, or 200 for T3 / STC / SWAK_BP, in test_util.c). A
 * function listed here inherits its id and converges more slowly than the id's
 * owner, so the grace is keyed on its name, not on a new id. On the 252-bar
 * corpus nothing is reachable past 252 - lookback - 1, so a grace that long
 * compares nothing: doRangeTestMulti fails a CONVERGING sweep that compared
 * no value, and that floor is what bounds every row here from above. */
static const struct { const char *name; unsigned int grace; } perFuncGrace[] = {
    /* KVO is a small difference of two large EMA of the volume force: on the
     * corpus mean |KVO| is 7% of either average, so one seed error is ~14x the
     * output.
     * MEASURED (#484): 160 fails, 175 compares bars 230-251 at worst 0.13 of
     * the tolerance, 197 and up compares nothing (252 - 55 - 1 = 196). */
    { "KVO", 175 },
    /* At its defaults STC's lookback is 67, which leaves the id's own grace
     * nothing to compare. MEASURED: 150 fails on 4 of 4 seeds, 175 holds on
     * 48 of 48. */
    { "STC", 175 },
};

static unsigned int get_grace_period(const TA_FuncInfo *funcInfo)
{
    return codegen_range_grace(funcInfo->name);
}

/* Documented in test_codegen.h. */
unsigned int codegen_range_grace(const char *funcName)
{
    for( unsigned int i = 0; i < sizeof(perFuncGrace)/sizeof(perFuncGrace[0]); i++ )
    {
        if( strcmp(funcName, perFuncGrace[i].name) == 0 )
            return perFuncGrace[i].grace;
    }
    return 0;
}

/* ---- Determine range-stability class for doRangeTestEx ---- */

/* Explicit per-function range-test tolerance class (see TA_RangeStability).
 * This REPLACES the old implicit "unstId == NONE ? tight : loose" inference:
 * the tolerance now follows each function's numerical nature, not merely whether
 * it carries an unstable-period id.
 *
 *   SKIP       - accumulation seeded at startIdx / path-dependent state machine
 *                (derived from get_integer_tolerance()==DO_NOT_COMPARE, the same
 *                single source the integer-output skip uses -- never a 2nd list).
 *   EXACT      - fresh-recomputed finite window; bit-exact across ranges.
 *   EPSILON    - finite window with running-accumulator / reorder FP drift, and
 *                the default for anything without an unstable period.
 *   CONVERGING - carries an unstable-period id (recursive / IIR).
 *
 * SKIP, then the explicit EXACT/EPSILON entries, are checked BEFORE the
 * unstId-derived CONVERGING, so a vestigial unstable-period id (the IMI/MFI trap)
 * trips the guard in doRangeTestEx instead of silently drawing the loose
 * tolerance. */
static TA_RangeStability stability_class(const TA_FuncInfo *funcInfo)
{
    /* SKIP is NOT maintained as a second list here: it is exactly the set that
     * get_integer_tolerance() marks TA_DO_NOT_COMPARE -- the functions carrying
     * the `path_dependent` YAML flag (accumulations seeded at startIdx and
     * path-dependent state machines), surfaced through ta_abstract as
     * TA_FUNC_FLG_PATH_DEP (issue #127).
     * Deriving it from that single source guarantees the real-output skip (this
     * class, via dataWithinReasonableRange) and the integer-output skip
     * (doRangeTestFixSize, keyed on the same DO_NOT_COMPARE) can never drift
     * apart. Checked first: a skipped function is skipped whatever else it is. */
    if( get_integer_tolerance(funcInfo) == TA_DO_NOT_COMPARE )
        return TA_STABLE_SKIP;

    /* Fresh-recomputed finite window -> bit-exact across ranges: every output bar
     * rebuilds its result from the raw input window (or one input element) with
     * NO floating-point total carried across bars, so the value is independent of
     * startIdx. Audited function-by-function from the input .c sources and then
     * confirmed by this range gate running at the strict TA_STABLE_EXACT (==)
     * tolerance. (IMI is the archetype, issue #14.) */
    static const char *exact[] = {
        /* per-element vector math / unary transforms */
        "ACOS", "ASIN", "ATAN", "CEIL", "COS", "COSH", "EXP", "FLOOR", "LN",
        "LOG10", "SIN", "SINH", "SQRT", "TAN", "TANH", "ADD", "SUB", "MULT", "DIV",
        /* per-bar price transforms */
        "AVGPRICE", "MEDPRICE", "TYPPRICE", "WCLPRICE", "BOP", "TRANGE", "CPR",
        /* per-bar momentum (difference / ratio of two bars) */
        "MOM", "ROC", "ROCP", "ROCR", "ROCR100",
        /* comparison-selected window extrema (cached min/max, no FP accumulation) */
        "MIN", "MAX", "MINMAX", "MIDPOINT", "MIDPRICE", "WILLR", "AROON", "AROONOSC",
        "ICHIMOKU",
        /* fresh per-bar rescan (window re-summed in bar-absolute order each output) */
        "AVGDEV", "ALMA", "ULCER_ROLL", "SWMA", "SINWMA",
        /* running sums held exactly, so no rounding is carried across bars */
        "CG",
        /* fresh per-bar rescan, integer count -- no FP total carried across bars */
        "PERCENTRANK",
        /* incrementally maintained sorted window -- the state is exact copies
         * of input values, so the output is an input element verbatim */
        "PERCENTILE",
        /* fresh sliding window, no accumulator */
        "IMI",
        /* NOTE: LINEARREG / LINEARREG_ANGLE / LINEARREG_INTERCEPT / LINEARREG_SLOPE
         * / TSF moved OUT of EXACT to the EPSILON default (perf #103): they now
         * carry SumY/SumXY in an O(1) sliding recurrence instead of re-summing the
         * window each bar, so their output picks up running-accumulator drift
         * across ranges -- the same class as SMA/CORREL/STDDEV.
         *
         * They STAY at EPSILON after #254, and the reason is not that nothing
         * changed. #103's residue was unbounded in the length of the call, so the
         * 1e-10 tier held only because ta_regtest's history is 252 bars: it broke
         * at ~2000 bars, or at 252 with one large print. #254 re-anchors the sums
         * every 32*period bars and on the bar a large value leaves the window,
         * which bounds the residue by one interval instead of by the call --
         * measured worst 6.2e-12 at 100000 bars, against 1.0e-07 before.
         *
         * EXACT is still wrong for them, because the re-anchor points are counted
         * from the call's own start: two calls with different startIdx reseed on
         * different bars and agree closely rather than bitwise. That is the same
         * reason TA_VAR / TA_CORREL / TA_BETA sit here with the identical
         * mechanism. What changed is that the class is now true at every length
         * this library accepts rather than only on a short corpus. */
    };

    /* Finite window carried in a RUNNING ACCUMULATOR (running sum/total updated
     * add-head/subtract-trailing, or MA-based at the default SMA type) -> differs
     * only by ~1e-9 FP rounding across ranges. This is also the default for any
     * function not listed above, so the array need only carry MFI (issue #4) as a
     * documented archetype. Audited running-accumulator functions that rely on
     * that default: ACCBANDS, BBANDS, BETA, CCI, CORREL, MA, MAVP, SMA,
     * STDDEV, STOCH, STOCHF, SUM, TRIMA, ULTOSC, VAR, WMA. MACDEXT — and now
     * APO/PPO (issue #120) — stay CONVERGING: they are EPSILON at the SMA MA type
     * but carry the EMA unstable-period id (via UNSTABLE_MAP), so the convergence
     * envelope covers every MA-type sweep. APO/PPO default to EMA (their default
     * sweep is genuinely converging); MACDEXT defaults to SMA and is listed on the
     * safe-superset basis (converging only for its EMA-type parameterisations). */
    static const char *epsilon[] = { "MFI" };

    for( unsigned int i = 0; i < sizeof(exact)/sizeof(exact[0]); i++ )
        if( strcmp(funcInfo->name, exact[i]) == 0 )
            return TA_STABLE_EXACT;
    for( unsigned int i = 0; i < sizeof(epsilon)/sizeof(epsilon[0]); i++ )
        if( strcmp(funcInfo->name, epsilon[i]) == 0 )
            return TA_STABLE_EPSILON;

    if( get_unst_id(funcInfo->name) != TA_TEST_UNST_NONE )
        return TA_STABLE_CONVERGING;

    /* Default: a finite-window function without an unstable period compares at
     * the tight epsilon tolerance (identical to the pre-explicit behaviour). */
    return TA_STABLE_EPSILON;
}


/* ---- Filter helper ---- */

/* Documented in test_codegen.h. */
int codegen_short_filter_token_matches(const char *name, const char *token)
{
    size_t len = strlen(token);
    const char *p = name;

    while( *p )
    {
        const char *end = strchr(p, '_');
        size_t segLen = (end == NULL) ? strlen(p) : (size_t)(end - p);

        if( segLen == len && strncmp(p, token, len) == 0 )
            return 1;
        if( end == NULL )
            return 0;
        p = end + 1;
    }
    return 0;
}

/* A server's response, read into the baseline fields compare_codegen_output_
 * generic() diffs against: the float leg's baseline is the server's own double
 * answer. Field names mirror compare_codegen_output_generic() exactly (output 0
 * has no numeric suffix). */
static void parse_server_baseline(CodegenRangeTestParam *p)
{
    p->lastRetCode   = (TA_RetCode)json_get_int(p->responseBuf, "retCode");
    p->lastBegIdx    = json_get_int(p->responseBuf, "outBegIdx");
    p->lastNbElement = json_get_int(p->responseBuf, "outNBElement");

    if( p->lastRetCode == TA_SUCCESS && p->lastNbElement > 0 )
    {
        /* `&& o < MAX_OUTPUTS` matches every other output loop in this file;
         * the buffers it indexes are all sized by that bound. */
        for( unsigned int o = 0; o < p->funcInfo->nbOutput && o < MAX_OUTPUTS; o++ )
        {
            char fieldName[64];
            codegen_output_field(fieldName, sizeof(fieldName), p->outputIsInteger, o);
            if( p->outputIsInteger[o] )
                json_get_int_array(p->responseBuf, fieldName,
                                   p->outIntBufs[o], MAX_NB_TEST_ELEMENT);
            else
                json_get_double_array(p->responseBuf, fieldName,
                                      p->outRealBufs[o], MAX_NB_TEST_ELEMENT);
        }
    }
}

/* ---- Per-function callback for TA_ForEachFunc (Task 9) ---- */

typedef struct {
    const TA_History *history;
    const char       *functionFilter;
    CodegenPipe      *cp;
    char             *requestBuf;
    char             *responseBuf;
    ErrorNumber       error;
    int               passed;
    int               failed;
    int               skipped;
    char              intInputSkipNames[MAX_FUNCTIONS][20];
    int               nbIntInputSkipNames;
    /* Passed functions that reached the range-stability leg, and of those the
     * ones whose class compares VALUES across ranges (TA_STABLE_SKIP checks
     * coherency only). */
    int               rangeChecked;
    int               rangeValueCompared;
    int               langIndex;   /* index into ALL_LANGUAGES */
    const CodegenLanguage *lang;
    /* Parameter sweep counters */
    int               sweepVariants;
    int               sweepFunctions;
    int               sweepEmaFunctions;  /* functions the FIRST_BAR_SEED pass ran */
    long long         sweepEmaMoved;      /* of its variants, those the setting moved */
    /* Stream verification counters */
    int               streamFunctions;
    int               streamEmaFunctions; /* streaming functions FIRST_BAR_SEED moves */
    long long         streamEmaLegs;      /* their requests under it that ran a leg */
    long long         streamEmaDigests;   /* of those, the ones whose batch digest C held */
    int               streamLegs;
    int               streamSkipped;
    int               streamRejectArms;
    int               streamFillFunctions; /* funcs whose OpenAndFill == batch(0,n-1) bitwise */
    long long         streamAutoFillBars[2]; /* output bars fill-compared under PREC_4, PREC_8, where the level moved the first bar */
    int               streamPeekFunctions; /* funcs that ran the peek non-commit leg */
    long long         streamPeekProbes;    /* peeks run by that leg */
    int               streamPeekRepFunctions; /* funcs that ran the repeat probe */
    long long         streamPeekRepProbes;    /* triples run (peek t, peek t-1, peek t) */
    int               streamStateFunctions; /* funcs whose handle state matched Open(n) (#240) */
    int               streamStateLegs;      /* legs that compared handle state (#240) */
    int               streamRangeFunctions; /* funcs whose handle OutRange matched batch (#241) */
    int               streamRangeLegs;      /* legs that compared the handle's OutRange (#241) */
    int               streamRangeSites;     /* OR of the range-compare sites that fired (#241) */
    int               streamRangeSitesAll;  /* the set of sites this server says it has */
    int               streamCloneFunctions; /* funcs whose fork was driven to the end (#287) */
    int               streamValueFunctions; /* funcs whose Value accessor was probed (#287) */
    long long         streamValueLegs;      /* Value probes run */
    long long         streamCloneLegs;      /* fork legs run */
    int               streamNonGe1Functions; /* funcs whose stream row has nonGe1Tap */
    long long         streamRangeMinLegs;   /* value legs compared on a range-minimum vector */
    long long         streamBenign;        /* cross-tier +0.0/-0.0 pairs (#147) — never a failure */
    long long         streamVmath;         /* pairs the server held by fuzz_vmath_near */
    /* Ride-along counters: the server's own batch-vs-stream check on whatever
     * data the request carried. Separate from every stream_verify counter
     * above on purpose -- those are already non-zero corpus-wide, so folding
     * these into them would let the whole leg die unseen. */
    int               rideResponses;      /* responses that carried the fields at all */
    int               rideOpenFunctions;  /* funcs that compared >=1 bar via Open+Update */
    int               rideFillFunctions;  /* funcs that compared >=1 bar via OpenAndFill */
    long long         rideOpenBars;
    long long         rideFillBars;
    int               rideDedup;
    long long         rideBenign;
    int               rideEligible;       /* streaming funcs that reached the read site */
    int               rideSkipFunctions;  /* funcs the server declined to replay */
    int               rideFnOpen;         /* per-function scratch, folded by the caller */
    int               rideFnFill;
    int               rideFnSkip;
} ForEachFuncContext;

static int stream_flag(const char *resp, const char *key);

/* The server's `ride_skip` numbering, in one place. A collapsed total says the
 * ride declined; only the reason says whether it walked past a rejection. */
static const char *const g_rideSkipName[CODEGEN_RIDE_SKIP_N] = {
    "replayed", "over-cap", "no-bars", "too-short", "non-finite",
    "batch-empty", "beg!=lb", "lookback-vs-batch"
};

static void ride_read(ForEachFuncContext *ctx, const char *funcName, const char *resp)
{
    int ok = stream_flag(resp, "\"ride_ok\":");
    (void)funcName;
    if( ok < 0 ) return;
    ctx->rideResponses++;
    /* A divergence is detected and reported by codegen_pipe_call, which sees
     * EVERY response rather than this one site; here it only stops the run. */
    if( ok == 0 )
    {
        ctx->failed++;
        ctx->error = TA_CODEGEN_RIDE_MISMATCH;
        return;
    }
    {
        int ob = stream_flag(resp, "\"ride_open_bars\":");
        int fb = stream_flag(resp, "\"ride_fill_bars\":");
        int bn = stream_flag(resp, "\"ride_benign\":");
        if( ob > 0 ) { ctx->rideOpenBars += ob; ctx->rideFnOpen = 1; }
        if( fb > 0 ) { ctx->rideFillBars += fb; ctx->rideFnFill = 1; }
        if( bn > 0 ) ctx->rideBenign += bn;
        if( stream_flag(resp, "\"ride_dedup\":") > 0 ) ctx->rideDedup++;
        if( stream_flag(resp, "\"ride_skip\":")  > 0 ) ctx->rideFnSkip = 1;
    }
}


static void test_one_function(const TA_FuncInfo *funcInfo, void *opaqueData)
{
    ForEachFuncContext *ctx = (ForEachFuncContext *)opaqueData;

    /* Stop iterating if we already hit an error */
    if( ctx->error != TA_TEST_PASS )
        return;

    /* Apply function filter */
    if( !filterMatchesName(ctx->functionFilter, funcInfo->name) )
        return;

    /* Skip functions with integer inputs (very rare, no test data) */
    unsigned int hasIntegerInput = 0;
    for( unsigned int i = 0; i < funcInfo->nbInput; i++ )
    {
        const TA_InputParameterInfo *inputInfo;
        TA_GetInputParameterInfo(funcInfo->handle, i, &inputInfo);
        if( inputInfo->type == TA_Input_Integer )
        {
            hasIntegerInput = 1;
            break;
        }
    }
    if( hasIntegerInput )
    {
        /* Record skip in global table */
        int ridx = -1;
        for( int i = 0; i < g_numTimingResults; i++ )
        {
            if( strcmp(g_timingResults[i].funcName, funcInfo->name) == 0 )
            {
                ridx = i;
                break;
            }
        }
        if( ridx < 0 && g_numTimingResults < MAX_FUNCTIONS )
        {
            ridx = g_numTimingResults++;
            memset(&g_timingResults[ridx], 0, sizeof(FuncTimingResult));
            strncpy(g_timingResults[ridx].funcName, funcInfo->name,
                    sizeof(g_timingResults[ridx].funcName) - 1);
        }
        /* langs[langIndex].tested stays 0 (skipped) */
        if( ctx->nbIntInputSkipNames < MAX_FUNCTIONS )
            strncpy(ctx->intInputSkipNames[ctx->nbIntInputSkipNames++], funcInfo->name,
                    sizeof(ctx->intInputSkipNames[0]) - 1);
        ctx->skipped++;
        return;
    }

    /* Each function starts from unstable period 0, whatever ran before it. */
    TA_SetUnstablePeriod(TA_FUNC_UNST_ALL, 0);

    printf("  %-40s ", funcInfo->name);
    fflush(stdout);

    /* Allocate param holder */
    TA_ParamHolder *paramHolder = NULL;
    TA_RetCode retCode = TA_ParamHolderAlloc(funcInfo->handle, &paramHolder);
    if( retCode != TA_SUCCESS )
    {
        printf("FAILED (ParamHolderAlloc: %d)\n", retCode);
        ctx->error = TA_CODEGEN_ALLOC_FAILED;
        return;
    }

    /* Build CodegenRangeTestParam */
    CodegenRangeTestParam params;
    memset(&params, 0, sizeof(params));
    params.funcInfo    = funcInfo;
    params.paramHolder = paramHolder;
    params.history     = ctx->history;
    params.nbBars      = (int)ctx->history->nbBars;
    params.unstId      = get_unst_id(funcInfo->name);
    params.cp          = ctx->cp;
    params.langName    = ctx->lang->name;
    params.langIndex   = ctx->langIndex;
    params.requestBuf  = ctx->requestBuf;
    params.responseBuf = ctx->responseBuf;
    params.codegenError = TA_TEST_PASS;

    /* Set up inputs (using defaults for optional params) */
    setup_inputs(paramHolder, funcInfo, ctx->history);

    /* Set up output buffers */
    setup_outputs(&params);

    /* This leg — the full-range value comparison and its baseline — is the one
     * that sends an OVER-SIZED output. See CodegenRangeTestParam::outPad. */
    params.outPad = OUT_SLACK_PAD;
    inproc_baseline(&params, 0, params.nbBars - 1);
    /* Default-period element count, captured for the doRangeTest guard below
     * (params.lastNbElement is overwritten by the large-period pass). */
    TA_Integer nbElem = params.lastNbElement;

    /* Warmup call: discard the first call to eliminate cold-start effects
     * (JVM class loading, Rust monomorphization, CPU cache priming, etc.) */
    build_json_request(&params, 0, params.nbBars - 1);
    codegen_pipe_call(params.cp, params.requestBuf,
                      params.responseBuf, JSON_BUF_SIZE);

    /* Codegen comparison: one full-range JSON-RPC call, compare all outputs.
     * This is done BEFORE doRangeTest to separate concerns:
     * - codegen comparison: does the server match the in-process library?
     * - range test: is the C function coherent across sub-ranges?
     */
    build_json_request(&params, 0, params.nbBars - 1);
    long tailReports = codegen_tail_reports_ever();
    ErrorNumber codegenErr = codegen_pipe_call(params.cp, params.requestBuf,
                                               params.responseBuf, JSON_BUF_SIZE);
    if( codegenErr != TA_TEST_PASS )
    {
        params.codegenError = codegenErr;
    }
    else
    {
        for( unsigned int outNb = 0; outNb < funcInfo->nbOutput; outNb++ )
            compare_codegen_output_generic(&params, outNb);
        ctx->rideFnOpen = 0;
        ctx->rideFnFill = 0;
        ctx->rideFnSkip = 0;
        ride_read(ctx, funcInfo->name, params.responseBuf);
        if( ctx->rideFnOpen ) ctx->rideOpenFunctions++;
        if( ctx->rideFnFill ) ctx->rideFillFunctions++;
        if( ctx->rideFnSkip ) ctx->rideSkipFunctions++;
        /* Denominator taken from the published flag, never from the
         * ride-along's own reporting: a leg that stopped answering must move
         * the ratio, not the bar it is measured against. */
        if( (funcInfo->flags & TA_FUNC_FLG_STREAM) && ctx->rideResponses > 0 )
            ctx->rideEligible++;
    }

    /* Back to the produced count for every leg below: the edge sweep and the
     * startIdx axis are what make the bound reachable, and a pad would undo
     * exactly that. */
    params.outPad = 0;

    /* Did the server actually allocate more than it produced? `out_len` is what
     * it allocated; `lastNbElement` is what it wrote. Counted here, off the
     * response, so the floor below tests the effect and not this file's
     * intention. A server that ignored `out_pad` reports the two as equal and
     * the floor fires. */
    if( codegenErr == TA_TEST_PASS && !json_is_error(params.responseBuf)
        && ctx->langIndex >= 0 && ctx->langIndex < (int)NUM_LANGUAGES )
    {
        int outLen = json_get_int(params.responseBuf, "out_len");
        if( outLen > params.lastNbElement )
            g_slackCalls[ctx->langIndex]++;
        if( outLen > params.lastNbElement
            && codegen_tail_reports_ever() > tailReports )
            g_tailChecked[ctx->langIndex]++;
    }

    /* Whether the backend supported this function at the default period (non-error
     * response). Used so the large-period pass can flag a server error that appears
     * ONLY at the large period as a real regression, not an unsupported-skip. */
    int defaultSupported = (codegenErr == TA_TEST_PASS)
                           && !json_is_error(params.responseBuf);
    params.langSupported = defaultSupported;

    /* Server timing from the full-range comparison call. */
    double s_avg_ns = (params.timing_count > 0)
                      ? (double)params.server_total_ns / (double)params.timing_count
                      : 0.0;

    /* ---- Float-variant pass ----
     * Every function at default params: the language's single-precision entry
     * point against its OWN double entry point on float-widened inputs. That is
     * PR #33's contract, it needs no oracle, and it holds per language.
     *
     * C, Java and C# all ship a float surface (TA_S_<N>, the float[] overload of
     * the Java core, the float[] overload of the C# core).
     * Rust and Go are concrete f64 and have none.
     *
     * This ran C-only until the Java and C# servers gained a float path. While
     * it did, a k-factor defect sat in all three float surfaces and only C's was
     * reachable by any gate.
     *
     * withSentinel=1: this is the pass that reaches Java and C#, so it is where
     * the default-parameter sentinel has to be sent (issue #170). It runs after
     * the timing snapshot above, so the extra calls do not skew the reported ns.
     */
    if( codegen_lang_serves_float(ctx->lang->name) )
        g_floatCapableLangTested = 1;
    if( params.codegenError == TA_TEST_PASS && codegen_lang_serves_float(ctx->lang->name) )
        run_float_leg(&params, 1);

    /* ---- Large-period pass (Task 10) ----
     * Re-run the codegen value comparison with every IntegerRange opt param pushed
     * above the historical CIRCBUF static-buffer sizes (50/30), so period-dependent
     * buffer regressions (the MFI/CCI overflow class) are caught. Runs after the
     * timing snapshot (no skew); periods are restored before doRangeTest. Skipped
     * when the default pass already failed. Note: an indicator whose large-period
     * lookback exceeds the test history (e.g. high EMA-multiplier functions like T3)
     * produces no output and is skipped here — such functions have no period-sized
     * buffer, so the overflow class does not apply to them. */
    for( int lo = 0;
         lo < NB_LARGE_INT_OFFSETS && params.codegenError == TA_TEST_PASS;
         lo++ )
    {
        const int largeOffset = LARGE_INT_OFFSETS[lo];
        int nLarge = set_large_opt_periods(paramHolder, funcInfo, params.nbBars,
                                           largeOffset);
        if( nLarge > 0 )
        {
            params.useLargePeriod = largeOffset;
            build_json_request(&params, 0, params.nbBars - 1);
            inproc_baseline(&params, 0, params.nbBars - 1);
            {
                if( params.lastNbElement > 0 )
                {
                    ErrorNumber le = codegen_pipe_call(params.cp, params.requestBuf,
                                                       params.responseBuf, JSON_BUF_SIZE);
                    if( le != TA_TEST_PASS )
                        params.codegenError = le;
                    else if( defaultSupported && json_is_error(params.responseBuf) )
                    {
                        /* The library produced output at this period but the backend
                         * errored only at the large period -- a real divergence, not
                         * an unsupported-skip. */
                        printf("CODEGEN MISMATCH [TA_%s]: large-period +%d (lnb=%d) "
                               "server error where the in-process library succeeded\n",
                               funcInfo->name, largeOffset,
                               (int)params.lastNbElement);
                        params.codegenError = TA_CODEGEN_RETCODE_MISMATCH;
                    }
                    else
                        for( unsigned int o = 0; o < funcInfo->nbOutput; o++ )
                        {
                            compare_codegen_output_generic(&params, o);
                            g_largePeriodCompared[lo]++;
                        }
                }
            }
            /* No output at the large period (the lookback exceeds the test
             * history): nothing to compare. */
            params.useLargePeriod = 0;
        }
        /* set_large_opt_periods mutated the holder (for every IntegerRange param,
         * even when nLarge==0); always restore so doRangeTest and the next function
         * run at the default period. */
        reset_opt_periods_to_default(paramHolder, funcInfo);
    }

    /* Edge-range server sweep: drive the server across short ranges near the
     * lookback and diff each against the in-process library (see run_edge_range_sweep).
     * Runs at default params, after the large-period restore above. */
    run_edge_range_sweep(&params);

    /* Run doRangeTest with the generic callback (C reference coherency only).
     * Skip when lookback exceeds data range (no output possible) or the edge
     * sweep already failed. */
    ErrorNumber errNb = TA_TEST_PASS;
    int rangeChecked = 0;
    if( nbElem > 0 && params.codegenError == TA_TEST_PASS )
    {
        TA_FuncUnstId sweepIds[TA_MAX_SWEPT_UNST];
        int nbSweepIds = get_unst_ids(funcInfo->name, sweepIds, TA_MAX_SWEPT_UNST);
        errNb = doRangeTestMulti(
            codegen_range_generic,
            stability_class(funcInfo),
            sweepIds, nbSweepIds,
            (void *)&params,
            funcInfo->nbOutput,
            get_integer_tolerance(funcInfo),
            get_grace_period(funcInfo));
        rangeChecked = 1;
    }

    /* Record results in global timing table */
    int resultIdx = -1;
    for( int i = 0; i < g_numTimingResults; i++ )
    {
        if( strcmp(g_timingResults[i].funcName, funcInfo->name) == 0 )
        {
            resultIdx = i;
            break;
        }
    }
    if( resultIdx < 0 && g_numTimingResults < MAX_FUNCTIONS )
    {
        resultIdx = g_numTimingResults++;
        memset(&g_timingResults[resultIdx], 0, sizeof(FuncTimingResult));
        strncpy(g_timingResults[resultIdx].funcName, funcInfo->name,
                sizeof(g_timingResults[resultIdx].funcName) - 1);
    }

    /* Check for codegen mismatch */
    if( params.codegenError == TA_TEST_PASS )
        params.codegenError = params.transcendentalError;
    if( params.codegenError != TA_TEST_PASS )
    {
        printf("CODEGEN FAILED (code=%d)\n", params.codegenError);
        if( resultIdx >= 0 && ctx->langIndex < (int)NUM_LANGUAGES )
        {
            g_timingResults[resultIdx].langs[ctx->langIndex].tested  = -1;
            g_timingResults[resultIdx].langs[ctx->langIndex].avg_ns  = s_avg_ns;
        }
        free_outputs(&params);
        TA_ParamHolderFree(paramHolder);
        ctx->failed++;
        ctx->error = params.codegenError;
        return;
    }

    if( errNb != TA_TEST_PASS )
    {
        printf("RANGE TEST FAILED (code=%d)\n", errNb);
        if( resultIdx >= 0 && ctx->langIndex < (int)NUM_LANGUAGES )
        {
            g_timingResults[resultIdx].langs[ctx->langIndex].tested  = -1;
            g_timingResults[resultIdx].langs[ctx->langIndex].avg_ns  = s_avg_ns;
        }
        free_outputs(&params);
        TA_ParamHolderFree(paramHolder);
        ctx->failed++;
        ctx->error = errNb;
        return;
    }

    /* Mark pass in global table */
    if( resultIdx >= 0 && ctx->langIndex < (int)NUM_LANGUAGES )
    {
        g_timingResults[resultIdx].langs[ctx->langIndex].tested  = 1;
        g_timingResults[resultIdx].langs[ctx->langIndex].avg_ns  = s_avg_ns;
    }

    if( s_avg_ns > 0 )
        printf("PASS   (%s: %.0fns)\n", ctx->lang->display, s_avg_ns);
    else
        printf("PASS\n");
    ctx->passed++;
    if( rangeChecked )
    {
        ctx->rangeChecked++;
        if( stability_class(funcInfo) != TA_STABLE_SKIP )
            ctx->rangeValueCompared++;
    }

    free_outputs(&params);
    TA_ParamHolderFree(paramHolder);
}


/* ---- Parameter sweep (#94 groundwork) ----
 * The default and large-period passes above diff each language server against
 * the in-process library at two parameter points per function. This sweep
 * broadens the sample: every IntegerRange param at a few non-default values,
 * every IntegerList (MAType) value, RealRange params at their suggested bounds,
 * plus an unstable-period pass at the defaults. For every variant the server
 * must agree on retCode, outBegIdx, outNBElement and every output value.
 */

/* SWEEP_MAX_OPT is defined with CodegenRangeTestParam, which sizes
 * optOverride[] by it — the two were always coupled (sweep_one_function bails
 * on nbOptInput > SWEEP_MAX_OPT precisely so the writes fit), just not visibly. */

/* MAType values a frozen release predates: it rejects them where the current
 * library computes, so --ref's vectors skip them, and says how many. */
static long long g_frozenEnumSkips = 0;

static int frozen_excludes_enum_value(const TA_OptInputParameterInfo *oi, int value, int max)
{
    if( oi->paramName && strstr(oi->paramName, "MAType")
        && value > max )
    {
        g_frozenEnumSkips++;
        return 1;
    }
    return 0;
}

/* Everything a float-leg pass overwrites in *p, so the leg can be a no-op on
 * the caller's state.
 *
 * Every pass calls parse_server_baseline(), which rewrites lastRetCode /
 * lastBegIdx / lastNbElement and the output buffers, and the sentinel pass
 * additionally rewrites optOverride[]: without the snapshot, any leg run after
 * this one would compare against the float leg's baseline (issue #170).
 *
 * File-static (~10KB): the structs that reach here are main() locals on a 1MB
 * Windows stack.
 * Not reentrant — nothing calls the leg from inside the leg. */
static struct {
    TA_RetCode lastRetCode;
    TA_Integer lastBegIdx;
    TA_Integer lastNbElement;
    TA_Real    real[MAX_OUTPUTS][MAX_NB_TEST_ELEMENT];
    TA_Integer integer[MAX_OUTPUTS][MAX_NB_TEST_ELEMENT];
    int        optOverrideActive;
    double     optOverride[SWEEP_MAX_OPT];
    /* Request-shaping flags and the timing accumulators compare_codegen_output_
     * generic() adds to. Snapshotted rather than zeroed on the way out so this
     * really is "everything the leg touches" — a later reader should not have to
     * re-derive which of these the callers happen to leave at zero. */
    int        useFloat;
    int        widenFloatInputs;
    long long  server_total_ns;
    int        timing_count;
} g_floatLegSaved;

static void float_leg_save_state(const CodegenRangeTestParam *p)
{
    unsigned int o;
    g_floatLegSaved.lastRetCode       = p->lastRetCode;
    g_floatLegSaved.lastBegIdx        = p->lastBegIdx;
    g_floatLegSaved.lastNbElement     = p->lastNbElement;
    g_floatLegSaved.optOverrideActive = p->optOverrideActive;
    g_floatLegSaved.useFloat          = p->useFloat;
    g_floatLegSaved.widenFloatInputs  = p->widenFloatInputs;
    g_floatLegSaved.server_total_ns   = p->server_total_ns;
    g_floatLegSaved.timing_count      = p->timing_count;
    memcpy(g_floatLegSaved.optOverride, p->optOverride,
           sizeof(g_floatLegSaved.optOverride));
    for( o = 0; o < p->funcInfo->nbOutput && o < MAX_OUTPUTS; o++ )
    {
        if( p->outRealBufs[o] )
            memcpy(g_floatLegSaved.real[o], p->outRealBufs[o],
                   MAX_NB_TEST_ELEMENT * sizeof(TA_Real));
        if( p->outIntBufs[o] )
            memcpy(g_floatLegSaved.integer[o], p->outIntBufs[o],
                   MAX_NB_TEST_ELEMENT * sizeof(TA_Integer));
    }
}

static void float_leg_restore_state(CodegenRangeTestParam *p)
{
    unsigned int o;
    p->lastRetCode       = g_floatLegSaved.lastRetCode;
    p->lastBegIdx        = g_floatLegSaved.lastBegIdx;
    p->lastNbElement     = g_floatLegSaved.lastNbElement;
    p->optOverrideActive = g_floatLegSaved.optOverrideActive;
    p->useFloat          = g_floatLegSaved.useFloat;
    p->widenFloatInputs  = g_floatLegSaved.widenFloatInputs;
    p->server_total_ns   = g_floatLegSaved.server_total_ns;
    p->timing_count      = g_floatLegSaved.timing_count;
    memcpy(p->optOverride, g_floatLegSaved.optOverride,
           sizeof(g_floatLegSaved.optOverride));
    for( o = 0; o < p->funcInfo->nbOutput && o < MAX_OUTPUTS; o++ )
    {
        if( p->outRealBufs[o] )
            memcpy(p->outRealBufs[o], g_floatLegSaved.real[o],
                   MAX_NB_TEST_ELEMENT * sizeof(TA_Real));
        if( p->outIntBufs[o] )
            memcpy(p->outIntBufs[o], g_floatLegSaved.integer[o],
                   MAX_NB_TEST_ELEMENT * sizeof(TA_Integer));
    }
}

/* One float-leg pass at whatever parameter vector p->optOverride* currently
 * selects: the language's single-precision entry point against its OWN double
 * one, on float-widened inputs. Returns 1 when an acknowledged comparison
 * happened, 0 when the server could not answer at all.
 *
 * `strict` makes an error response from the double half a FAILURE instead of a
 * skip, and `what` labels the pass in that message. Only the sentinel pass sets
 * it: the resolved-default pass has already proven this server answers this
 * function, so an error can then only mean the sentinel did not resolve.
 *
 * The float half needs no `strict` equivalent — an error response carries no
 * "used_float", so the acknowledgment check below already fails it. */
static int float_leg_pass(CodegenRangeTestParam *p, int strict, const char *what)
{
    int compared = 0;

    /* TA_S_<F>(float) is now bit-identical to TA_<F>((double)float) (the
     * single-precision variants widen every float input read, PR #33). Verify
     * that invariant bit-for-bit: the baseline is the double variant on
     * float-widened inputs; the use_float leg is the single-precision variant on
     * the same inputs. Both hit the C server with %.17g-exact widened inputs
     * (the use_float leg rounds back to float, idempotent). Replaces the old
     * comparison against the frozen single-precision reference, which computed
     * in float. */
    p->widenFloatInputs = 1;

    /* Baseline: double variant on the float-widened inputs. */
    p->useFloat = 0;
    build_json_request(p, 0, p->nbBars - 1);
    int callOk = (codegen_pipe_call(p->cp, p->requestBuf, p->responseBuf,
                                    JSON_BUF_SIZE) == TA_TEST_PASS);
    if( callOk && !json_is_error(p->responseBuf) )
    {
        parse_server_baseline(p);

        /* Single-precision variant on the same inputs. */
        p->useFloat = 1;
        build_json_request(p, 0, p->nbBars - 1);
        if( codegen_pipe_call(p->cp, p->requestBuf, p->responseBuf,
                              JSON_BUF_SIZE) != TA_TEST_PASS )
            p->codegenError = TA_CODEGEN_RETCODE_MISMATCH;
        else
        {
            /* The server must SAY it took the float path. Without this the leg
             * fails open: a server that ignores "use_float" returns the double
             * result twice, and every comparison below passes trivially — which
             * is indistinguishable from "the float surface is verified". Every
             * sibling gate in this file carries a floor like this. */
            int len = 0;
            const char *ack = json_find_field(p->responseBuf, "used_float", &len);
            if( !ack || strtol(ack, NULL, 10) != 1 )
            {
                printf("CODEGEN FLOAT LEG NOT TAKEN [TA_%s]%s: server did not acknowledge "
                       "use_float — the leg would have passed while comparing the double "
                       "result against itself\n", p->funcInfo->name, what);
                p->codegenError = TA_CODEGEN_OUTPUT_MISMATCH;
            }
            else
            {
                compared = 1;
                for( unsigned int o = 0; o < p->funcInfo->nbOutput; o++ )
                    compare_codegen_output_generic(p, o);
            }
        }
        if( p->codegenError != TA_TEST_PASS )
            printf("  (mismatch above is the FLOAT (TA_S_) leg%s: TA_S_ vs TA_ on widened inputs)\n",
                   what);
    }
    else if( strict )
    {
        printf("CODEGEN FLOAT LEG REJECTED [TA_%s]%s: %s where the resolved-default "
               "request on the same function succeeded\n",
               p->funcInfo->name, what,
               callOk ? "the server answered with an error"
                      : "the server call failed (pipe closed?)");
        p->codegenError = TA_CODEGEN_RETCODE_MISMATCH;
    }

    p->useFloat = 0;
    p->widenFloatInputs = 0;
    return compared;
}

/* Put every optional parameter at its "use the declared default" sentinel.
 * Returns how many slots actually carry one.
 *
 * The single exclusion is a CHOICE-LIST parameter on a language whose
 * optional-parameter surface cannot represent the value — Java, whose Core
 * takes a real MAType enum and whose generated test server dies constructing
 * one from Integer.MIN_VALUE (#162). That slot is left at its explicit default
 * and counted; the function's other parameters still ride the sentinel, which
 * is strictly more coverage than skipping the function. */
static int float_leg_set_sentinels(CodegenRangeTestParam *p)
{
    unsigned int i;
    int nbSent = 0;

    /* optOverrideActive makes build_json_request read optOverride[i] for EVERY
     * optional parameter, so a function wider than the array would send it off
     * the end. The parameter sweep holds the same invariant by refusing such a
     * function up front; here it cannot be a silent skip — that would drop the
     * function's sentinel coverage without saying so. */
    if( p->funcInfo->nbOptInput > SWEEP_MAX_OPT )
    {
        printf("CODEGEN FLOAT SENTINEL OVERFLOW [TA_%s]: %u optional parameters "
               "exceeds SWEEP_MAX_OPT (%d) — raise it, do not skip the function\n",
               p->funcInfo->name, p->funcInfo->nbOptInput, SWEEP_MAX_OPT);
        p->codegenError = TA_CODEGEN_OUTPUT_MISMATCH;
        return 0;
    }

    for( i = 0; i < p->funcInfo->nbOptInput; i++ )
    {
        const TA_OptInputParameterInfo *optInfo;
        int enumDefaultMember;
        TA_GetOptInputParameterInfo(p->funcInfo->handle, i, &optInfo);
        enumDefaultMember = codegen_enum_default_member(optInfo);

        switch( optInfo->type )
        {
        case TA_OptInput_IntegerRange:
            p->optOverride[i] = (double)TA_INTEGER_DEFAULT;
            nbSent++;
            break;
        case TA_OptInput_IntegerList:
            if( codegen_lang_can_pass_enum_sentinel(p->langName) )
            {
                p->optOverride[i] = (double)TA_INTEGER_DEFAULT;
                nbSent++;
            }
            else if( enumDefaultMember >= 0 )
            {
                /* Java cannot hold TA_INTEGER_DEFAULT here, but the enum's own
                 * DEFAULT member carries the identical contract (#182) and IS
                 * representable — and Java's float overload is the one surface
                 * whose substitution no other gate reaches. */
                p->optOverride[i] = (double)enumDefaultMember;
                nbSent++;
            }
            else
            {
                p->optOverride[i] = optInfo->defaultValue;
                g_floatSentinelEnumWithheld++;
            }
            break;
        case TA_OptInput_RealRange:
        case TA_OptInput_RealList:
            p->optOverride[i] = TA_REAL_DEFAULT;
            nbSent++;
            break;
        default:
            p->optOverride[i] = optInfo->defaultValue;
            break;
        }
    }
    p->optOverrideActive = 1;
    return nbSent;
}

/* Float-variant leg: re-run the current request through the TA_S_ API on the
 * server under test ("use_float":1) and diff single-precision against its own
 * double result.
 *
 * withSentinel adds a SECOND pass with every optional parameter set to
 * TA_INTEGER_DEFAULT / TA_REAL_DEFAULT (issue #170). Both halves of that pass
 * carry the sentinel, so the property under test is "each tier substitutes the
 * SAME declared default" — self-contained, and needing no baseline.
 *
 * That vector is the one that exposed the TA_S_EMA defect fixed in 2e9767397:
 * the float body derived EMA's k factor from the raw sentinel because the
 * initialiser ran before the prologue substituted it, while the double tier
 * was right. The same defect was live in Java's float emaInternal and C#'s
 * float Ema, where no gate could see it — reaching only resolved defaults,
 * this leg could not have caught it.
 *
 * Not asserted here: float(sentinel) == float(default). A body that mishandles
 * the sentinel diverges from its own double tier (the pair check above) or is
 * rejected outright (the `strict` arm), and the double tier's own
 * sentinel-selects-the-default contract is gated by --xlang-hash (#148).
 *
 * The sweep passes withSentinel=0: it is C-only, already varies parameters, and
 * a per-variant sentinel pass would re-send one identical request each time. */
static void run_float_leg(CodegenRangeTestParam *p, int withSentinel)
{
    if( p->codegenError != TA_TEST_PASS )
        return;

    float_leg_save_state(p);

    if( float_leg_pass(p, 0, "") )
    {
        g_floatLegCompared++;

        if( withSentinel && p->codegenError == TA_TEST_PASS
            && p->langIndex >= 0 && p->langIndex < (int)NUM_LANGUAGES )
        {
            /* A function with no sentinel-able optional parameter has nothing
             * to add here — the pass would repeat the request just made. */
            if( float_leg_set_sentinels(p) > 0 )
            {
                g_floatSentinelEligible[p->langIndex]++;
                if( float_leg_pass(p, 1, " [default-sentinel]") )
                {
                    g_floatSentinelCompared[p->langIndex]++;
                    if( p->lastNbElement > 0 )
                        g_floatSentinelWithOutput[p->langIndex]++;
                }
            }
        }
    }

    float_leg_restore_state(p);
}

/* Whether the in-process output moves under TA_EMAVariation_FIRST_BAR_SEED
 * over `history`, at the defaults or with one MAType parameter on any other
 * value of its list. The EMA-variation passes of the sweep, the stream legs
 * and --xlang-hash run on these functions only, so a function that starts
 * reading the setting joins them without a list to edit. */
int codegen_ema_variation_moves(const TA_FuncInfo *fi, const TA_History *history)
{
    static TA_Real    r[2][MAX_OUTPUTS][MAX_NB_TEST_ELEMENT];
    static TA_Integer n[2][MAX_OUTPUTS][MAX_NB_TEST_ELEMENT];
    double opt[64];
    unsigned int i, j, e;
    int moved = 0, nbBars = (int)history->nbBars;

    if( fi->nbOptInput > 64 || fi->nbOutput > MAX_OUTPUTS || nbBars > MAX_NB_TEST_ELEMENT )
        return 0;
    for( i = 0; i < fi->nbInput; i++ )
    {
        const TA_InputParameterInfo *ii;
        TA_GetInputParameterInfo(fi->handle, i, &ii);
        if( ii->type == TA_Input_Integer ) return 0;
    }
    for( j = 0; j <= fi->nbOptInput && !moved; j++ )
    {
        const TA_OptInputParameterInfo *oj = NULL;
        const TA_IntegerList *list = NULL;
        unsigned int nbVal = 1;
        if( j < fi->nbOptInput )
        {
            TA_GetOptInputParameterInfo(fi->handle, j, &oj);
            if( oj->type != TA_OptInput_IntegerList || !oj->dataSet ) continue;
            list = (const TA_IntegerList *)oj->dataSet;
            nbVal = list->nbElement;
        }
        for( e = 0; e < nbVal && !moved; e++ )
        {
            TA_RetCode rc[2];
            TA_Integer beg[2], nb[2];
            int v;
            for( i = 0; i < fi->nbOptInput; i++ )
            {
                const TA_OptInputParameterInfo *oi;
                TA_GetOptInputParameterInfo(fi->handle, i, &oi);
                opt[i] = oi->defaultValue;
            }
            if( list ) opt[j] = (double)list->data[e].value;
            for( v = 0; v < 2; v++ )
            {
                TA_ParamHolder *h = NULL;
                rc[v] = TA_ALLOC_ERR;
                beg[v] = nb[v] = 0;
                if( TA_ParamHolderAlloc(fi->handle, &h) != TA_SUCCESS ) continue;
                setup_inputs(h, fi, history);
                for( i = 0; i < fi->nbOptInput; i++ )
                {
                    const TA_OptInputParameterInfo *oi;
                    TA_GetOptInputParameterInfo(fi->handle, i, &oi);
                    if( oi->type == TA_OptInput_RealRange || oi->type == TA_OptInput_RealList )
                        TA_SetOptInputParamReal(h, i, opt[i]);
                    else
                        TA_SetOptInputParamInteger(h, i, (TA_Integer)opt[i]);
                }
                for( i = 0; i < fi->nbOutput; i++ )
                {
                    const TA_OutputParameterInfo *oo;
                    TA_GetOutputParameterInfo(fi->handle, i, &oo);
                    if( oo->type == TA_Output_Integer ) TA_SetOutputParamIntegerPtr(h, i, n[v][i]);
                    else                                TA_SetOutputParamRealPtr(h, i, r[v][i]);
                }
                TA_SetEMAVariation(v ? TA_EMAVariation_FIRST_BAR_SEED : TA_EMAVariation_SMA_SEED);
                rc[v] = TA_CallFunc(h, 0, nbBars - 1, &beg[v], &nb[v]);
                TA_SetEMAVariation(TA_EMAVariation_SMA_SEED);
                TA_ParamHolderFree(h);
            }
            if( rc[0] != TA_SUCCESS || rc[1] != TA_SUCCESS || nb[0] != nb[1] ) continue;
            for( i = 0; i < fi->nbOutput && !moved; i++ )
            {
                const TA_OutputParameterInfo *oo;
                TA_GetOutputParameterInfo(fi->handle, i, &oo);
                if( oo->type == TA_Output_Integer )
                    moved = memcmp(n[0][i], n[1][i], (size_t)nb[0] * sizeof(TA_Integer)) != 0;
                else
                    moved = memcmp(r[0][i], r[1][i], (size_t)nb[0] * sizeof(TA_Real)) != 0;
            }
        }
    }
    return moved;
}

/* set_ema_variation on one server; 1 when it acknowledged. */
static int codegen_set_ema_variation(CodegenPipe *cp, int value, char *respBuf)
{
    char req[96];
    snprintf(req, sizeof(req),
             "{\"method\":\"set_ema_variation\",\"params\":{\"value\":%d}}", value);
    if( codegen_pipe_call(cp, req, respBuf, JSON_BUF_SIZE) != TA_TEST_PASS )
        return 0;
    return !json_is_error(respBuf);
}

/* The in-process baseline of the current request under the default, kept to
 * count the FIRST_BAR_SEED pass's variants that differ from it. */
static TA_RetCode g_sweepEmaRc;
static TA_Integer g_sweepEmaBeg, g_sweepEmaNb;
static TA_Real    g_sweepEmaReal[MAX_OUTPUTS][MAX_NB_TEST_ELEMENT];
static TA_Integer g_sweepEmaInt[MAX_OUTPUTS][MAX_NB_TEST_ELEMENT];

static void sweep_ema_snapshot(CodegenRangeTestParam *p)
{
    unsigned int o;
    TA_SetEMAVariation(TA_EMAVariation_SMA_SEED);
    inproc_baseline(p, 0, p->nbBars - 1);
    TA_SetEMAVariation(TA_EMAVariation_FIRST_BAR_SEED);
    g_sweepEmaRc = p->lastRetCode;
    g_sweepEmaBeg = p->lastBegIdx;
    g_sweepEmaNb = p->lastNbElement;
    for( o = 0; o < p->funcInfo->nbOutput && o < MAX_OUTPUTS; o++ )
    {
        if( p->outputIsInteger[o] )
            memcpy(g_sweepEmaInt[o], p->outIntBufs[o], sizeof(g_sweepEmaInt[o]));
        else
            memcpy(g_sweepEmaReal[o], p->outRealBufs[o], sizeof(g_sweepEmaReal[o]));
    }
}

static int sweep_ema_moved(CodegenRangeTestParam *p)
{
    unsigned int o;
    inproc_baseline(p, 0, p->nbBars - 1);
    if( p->lastRetCode != TA_SUCCESS || g_sweepEmaRc != TA_SUCCESS
        || p->lastNbElement != g_sweepEmaNb || p->lastBegIdx != g_sweepEmaBeg )
        return 0;
    for( o = 0; o < p->funcInfo->nbOutput && o < MAX_OUTPUTS; o++ )
    {
        size_t bytes = (size_t)g_sweepEmaNb * (p->outputIsInteger[o] ? sizeof(TA_Integer) : sizeof(TA_Real));
        if( p->outputIsInteger[o] ? memcmp(g_sweepEmaInt[o], p->outIntBufs[o], bytes) != 0
                                  : memcmp(g_sweepEmaReal[o], p->outRealBufs[o], bytes) != 0 )
            return 1;
    }
    return 0;
}

/* Run one variant: the in-process library fills the baseline, the language
 * server is diffed against it. Mismatches land in p->codegenError. */
static void sweep_run_variant(CodegenRangeTestParam *p)
{
    build_json_request(p, 0, p->nbBars - 1);
    inproc_baseline(p, 0, p->nbBars - 1);

    if( codegen_pipe_call(p->cp, p->requestBuf, p->responseBuf,
                          JSON_BUF_SIZE) != TA_TEST_PASS )
    {
        p->codegenError = TA_CODEGEN_RETCODE_MISMATCH;
        return;
    }
    for( unsigned int o = 0; o < p->funcInfo->nbOutput; o++ )
        compare_codegen_output_generic(p, o);

    if( p->sweepFloatLeg )
        run_float_leg(p, 0);
}

static void sweep_one_function(const TA_FuncInfo *funcInfo, void *opaqueData)
{
    ForEachFuncContext *ctx = (ForEachFuncContext *)opaqueData;
    unsigned int i;

    if( ctx->error != TA_TEST_PASS )
        return;
    if( !filterMatchesName(ctx->functionFilter, funcInfo->name) )
        return;
    if( funcInfo->nbOptInput == 0 || funcInfo->nbOptInput > SWEEP_MAX_OPT )
        return;

    /* Skip functions with integer inputs (same rule as the main pass). */
    for( i = 0; i < funcInfo->nbInput; i++ )
    {
        const TA_InputParameterInfo *inputInfo;
        TA_GetInputParameterInfo(funcInfo->handle, i, &inputInfo);
        if( inputInfo->type == TA_Input_Integer )
            return;
    }

    TA_SetUnstablePeriod(TA_FUNC_UNST_ALL, 0);

    CodegenRangeTestParam params;
    memset(&params, 0, sizeof(params));
    params.funcInfo    = funcInfo;
    params.paramHolder = NULL;
    params.history     = ctx->history;
    params.nbBars      = (int)ctx->history->nbBars;
    params.unstId      = get_unst_id(funcInfo->name);
    params.cp          = ctx->cp;
    params.langName    = ctx->lang->name;
    params.langIndex   = ctx->langIndex;
    params.requestBuf  = ctx->requestBuf;
    params.responseBuf = ctx->responseBuf;
    params.codegenError = TA_TEST_PASS;
    setup_outputs(&params);

    if( strcmp(ctx->lang->name, "c") == 0 )
        params.sweepFloatLeg = 1;

    /* Seed every override with the default value. */
    double defVals[SWEEP_MAX_OPT];
    for( i = 0; i < funcInfo->nbOptInput; i++ )
    {
        const TA_OptInputParameterInfo *optInfo;
        TA_GetOptInputParameterInfo(funcInfo->handle, i, &optInfo);
        defVals[i] = optInfo->defaultValue;
        params.optOverride[i] = optInfo->defaultValue;
    }
    params.optOverrideActive = 1;

    int variants = 0;
    const char *failParam = NULL;
    double failValue = 0.0;

    /* The second pass repeats the sweep under TA_EMAVariation_FIRST_BAR_SEED,
     * on the server and in-process, for a function whose output it moves. */
    int nbEv = codegen_ema_variation_moves(funcInfo, ctx->history) ? 2 : 1;
    long long evRan = 0, evMoved = 0;
    for( int ev = 0; ev < nbEv && params.codegenError == TA_TEST_PASS; ev++ )
    {
    if( ev )
    {
        if( !codegen_set_ema_variation(params.cp, 1, params.responseBuf) )
        {
            printf("  SWEEP FAIL [TA_%s]: set_ema_variation(1) refused: %.120s\n",
                   funcInfo->name, params.responseBuf);
            params.codegenError = TA_CODEGEN_RETCODE_MISMATCH;
            break;
        }
        TA_SetEMAVariation(TA_EMAVariation_FIRST_BAR_SEED);
    }

    /* One param varied at a time, the others at their defaults. */
    for( i = 0; i < funcInfo->nbOptInput && params.codegenError == TA_TEST_PASS; i++ )
    {
        const TA_OptInputParameterInfo *optInfo;
        TA_GetOptInputParameterInfo(funcInfo->handle, i, &optInfo);

        /* Sized past the widest single-param list, MAType's. */
        double cand[24];
        int nc = 0;

        if( optInfo->type == TA_OptInput_IntegerRange )
        {
            const TA_IntegerRange *r = (const TA_IntegerRange *)optInfo->dataSet;
            int lo  = r->min;
            int hi  = (r->max > 100) ? 100 : r->max;   /* keep lookbacks < nbBars */
            int def = (int)optInfo->defaultValue;
            int base[5];
            int b, k;
            base[0] = lo; base[1] = lo + 1; base[2] = lo + 7;
            base[3] = def - 1; base[4] = def + 3;
            for( b = 0; b < 5; b++ )
            {
                int v = base[b];
                if( v < lo ) v = lo;
                if( v > hi ) v = hi;
                if( v == def ) continue;
                for( k = 0; k < nc; k++ )
                    if( (int)cand[k] == v ) break;
                if( k == nc )
                    cand[nc++] = (double)v;
            }
        }
        else if( optInfo->type == TA_OptInput_IntegerList )
        {
            const TA_IntegerList *l = (const TA_IntegerList *)optInfo->dataSet;
            unsigned int e;
            for( e = 0; e < l->nbElement; e++ )
            {
                if( l->data[e].value == (int)optInfo->defaultValue )
                    continue;
                if( nc >= (int)(sizeof(cand)/sizeof(cand[0])) )
                {
                    printf("  SWEEP CANDIDATE OVERFLOW [TA_%s]: %s has more than %d values\n",
                           funcInfo->name, optInfo->paramName, nc);
                    params.codegenError = TA_CODEGEN_OUTPUT_MISMATCH;
                    break;
                }
                cand[nc++] = (double)l->data[e].value;
            }
        }
        else if( optInfo->type == TA_OptInput_RealRange )
        {
            const TA_RealRange *r = (const TA_RealRange *)optInfo->dataSet;
            double sugg[2];
            int b;
            sugg[0] = r->suggested_start;
            sugg[1] = r->suggested_end;
            for( b = 0; b < 2; b++ )
            {
                double v = sugg[b];
                if( fabs(v) > 1e30 ) continue;             /* unbounded sentinel */
                if( v < r->min || v > r->max ) continue;
                if( v == optInfo->defaultValue ) continue;
                cand[nc++] = v;
            }
        }
        else
            continue;

        for( int c = 0; c < nc && params.codegenError == TA_TEST_PASS; c++ )
        {
            params.optOverride[i] = cand[c];
            if( ev ) sweep_ema_snapshot(&params);
            { sweep_run_variant(&params); variants++; }
            if( ev && params.codegenError == TA_TEST_PASS )
            {
                evRan++;
                evMoved += sweep_ema_moved(&params);
            }
            if( params.codegenError != TA_TEST_PASS
                || (params.transcendentalError != TA_TEST_PASS && !failParam) )
            {
                failParam = optInfo->paramName;
                failValue = cand[c];
                if( ev ) printf("  (under TA_EMAVariation_FIRST_BAR_SEED)\n");
            }
            params.optOverride[i] = defVals[i];
        }
    }

    /* Unstable-period pass at defaults (sent per-call to both servers).
     * Only genuinely recursive functions still carry TA_FUNC_FLG_UNST_PER and
     * a mapped unstId, so IMI and MFI (finite-window, reclassified stable) are
     * naturally excluded here. That also retires the former explicit IMI
     * carve-out: IMI's u>0 output diverges from the frozen ref due to fix #98,
     * but with no unstable flag this variant no longer runs for it at all. */
    if( params.codegenError == TA_TEST_PASS &&
        (funcInfo->flags & TA_FUNC_FLG_UNST_PER) &&
        params.unstId != TA_TEST_UNST_NONE )
    {
        TA_SetUnstablePeriod(params.unstId, 3);
        { sweep_run_variant(&params); variants++; }
        TA_SetUnstablePeriod(TA_FUNC_UNST_ALL, 0);
        /* The per-call unstablePeriod field is sticky server-side (each call
         * sets the server's global for that function). Send one defaults call
         * carrying 0 so the server is restored for later functions: dependents
         * like ADOSC read EMA's global without sending the field. */
        if( params.codegenError == TA_TEST_PASS )
            { sweep_run_variant(&params); variants++; }
        if( params.codegenError != TA_TEST_PASS )
        {
            failParam = ev ? "unstablePeriod (under FIRST_BAR_SEED)" : "unstablePeriod";
            failValue = 3;
        }
    }

    if( ev )
    {
        TA_SetEMAVariation(TA_EMAVariation_SMA_SEED);
        if( !codegen_set_ema_variation(params.cp, 0, params.responseBuf) )
        {
            printf("  SWEEP FAIL [TA_%s]: set_ema_variation(0) refused: %.120s\n",
                   funcInfo->name, params.responseBuf);
            params.codegenError = TA_CODEGEN_RETCODE_MISMATCH;
        }
        else if( params.codegenError == TA_TEST_PASS && evMoved == 0 )
        {
            printf("  SWEEP EMA VARIATION VACUOUS [TA_%s]: %lld variant(s) under "
                   "FIRST_BAR_SEED, none of them moved the in-process output\n",
                   funcInfo->name, evRan);
            params.codegenError = TA_CODEGEN_SWEEP_VACUOUS;
        }
    }
    }
    TA_SetEMAVariation(TA_EMAVariation_SMA_SEED);

    if( params.paramHolder != NULL )
        TA_ParamHolderFree(params.paramHolder);

    ctx->sweepVariants += variants;
    ctx->sweepFunctions++;
    ctx->sweepEmaFunctions += nbEv - 1;
    ctx->sweepEmaMoved += evMoved;

    if( params.codegenError == TA_TEST_PASS )
        params.codegenError = params.transcendentalError;
    if( params.codegenError != TA_TEST_PASS )
    {
        printf("  SWEEP FAIL [TA_%s]: %s=%g (mismatch detail above)\n",
               funcInfo->name, failParam ? failParam : "?", failValue);
        ctx->failed++;
        ctx->error = params.codegenError;
    }

    free_outputs(&params);
}

/* ---- Stream verification pass (batch-vs-stream, in-server bitwise) ----
 *
 * For each function the server sends stream_verify: it generates the input
 * series from a seed (fuzz_data.h), runs BOTH the batch function (startIdx=0)
 * and the stream trajectory (Open on a warm-up prefix, Update per remaining
 * bar, Peek spot-asserted equal to the following Update) fully in-process,
 * and compares BITWISE per bar. The driver only reads the match flags, so
 * bit-exactness never rides the lossy JSON float path. Non-streamable
 * functions (and servers without the method) answer with an error and are
 * counted as skips. See docs/streaming-api-design.md, Verification. */

/* Headroom over the widest shipped function (SAREXT, 8) so a normal-sized new
 * function cannot reach the cap. Overflow is a hard failure, never a skip. */
#define STREAM_MAX_OPT 16
/* Sized for the widest stream-vector enumeration: MACDEXT carries 3 MAType
 * params, so its count is 8*M-1 in the MAType-list length M (base 4 + 3 params *
 * (2 base-vector crosses * (M-1) non-default arms + 1 out-of-list) + the 2 *
 * (M-1) multi-enum diagonal, #181): 127 at M=16. Overflow is a hard failure,
 * never a skip. */
#define STREAM_MAX_VEC 160
#define STREAM_N       240
/* Stream-leg variants: 0 = ambient defaults, 1 = unstable period, then one per
 * data shape from MONO_UP up (FUZZ_NSHAPES - 1 of them). */
#define STREAM_NVARIANT (2 + FUZZ_NSHAPES - 1)
/* Two more passes of the unstable-period leg, one per Auto level, numbered
 * after the shape variants. */
#define STREAM_NAUTO 2

static int stream_flag(const char *resp, const char *key)
{
    const char *p = strstr(resp, key);
    if( !p ) return -1;
    return atoi(p + strlen(key));
}

#define STREAM_CANDLE_ROUNDS_MASK 0x1F

static void stream_build_request(char *buf, const TA_FuncInfo *fi,
                                 const double *optVals,
                                 int shape, int seed, int n,
                                 int unstablePeriod)
{
    int pos = codegen_appendf(buf, JSON_BUF_SIZE, 0,
        "{\"method\":\"stream_verify\",\"params\":{\"funcName\":\"TA_%s\","
        "\"gen_shape\":%d,\"gen_seed\":%d,\"gen_n\":%d,"
        "\"unstablePeriod\":%d",
        fi->name, shape, seed, n, unstablePeriod);
    /* Candle functions: ask the server for the settings-variation rounds
     * (avgPeriods bumped, then zeroed; every range type Shadows; every range
     * type the one that is neither its default nor Shadows) on top of the
     * default-settings legs. */
    if( fi->flags & TA_FUNC_FLG_CANDLESTICK )
        pos = codegen_appendf(buf, JSON_BUF_SIZE, pos, ",\"candleLegs\":1");
    unsigned int i;
    for( i = 0; i < fi->nbOptInput && i < STREAM_MAX_OPT; i++ )
    {
        const TA_OptInputParameterInfo *oi;
        TA_GetOptInputParameterInfo(fi->handle, i, &oi);
        if( oi->type == TA_OptInput_RealRange || oi->type == TA_OptInput_RealList )
            pos = codegen_appendf(buf, JSON_BUF_SIZE, pos, ",\"%s\":%.17g", oi->paramName, optVals[i]);
        else
            pos = codegen_appendf(buf, JSON_BUF_SIZE, pos, ",\"%s\":%d", oi->paramName, (int)optVals[i]);
    }
    codegen_appendf(buf, JSON_BUF_SIZE, pos, "}}");
}

static const TA_StreamEntry *xlang_stream_entry(const char *name);

/* Param vectors: defaults, integer params at their true minimum (period==1
 * territory, issues #93/#94), and min+1. Real params stay at their defaults. Then one extra
 * vector per non-default enum (MAType) list value, everything else at
 * defaults: dispatch streams (MA) select their sub-stream by these values,
 * so every arm gets its own bit-exact legs; arms without a sub-stream are
 * verified as documented Open rejects server-side ("unsupportedArm").
 * vecIsEnum marks the sweep vectors so the variant loop can add K legs (the
 * selected arm may be unstable — EMA/KAMA/T3). Last, for a function with a
 * tap that may be 0 bars deep, the range-minimum vectors (from *firstRangeMin). */
static int stream_build_vectors(const TA_FuncInfo *fi,
                                double vec[STREAM_MAX_VEC][STREAM_MAX_OPT],
                                int vecIsEnum[STREAM_MAX_VEC],
                                int vecIsMin[STREAM_MAX_VEC],
                                int *firstRangeMin,
                                int *overflow)
{
    unsigned int i, e;
    int hasMin = 0, hasMinPlus1 = 0, nvec, v, baseVecs = 0;
    for( v = 0; v < STREAM_MAX_VEC; v++ ) vecIsMin[v] = 0;
    for( i = 0; i < fi->nbOptInput && i < STREAM_MAX_OPT; i++ )
    {
        const TA_OptInputParameterInfo *oi;
        TA_GetOptInputParameterInfo(fi->handle, i, &oi);
        vec[0][i] = vec[1][i] = vec[2][i] = oi->defaultValue;
        if( oi->type == TA_OptInput_IntegerRange )
        {
            const TA_IntegerRange *r = (const TA_IntegerRange *)oi->dataSet;
            if( r )
            {
                if( (int)r->min != (int)oi->defaultValue )
                {
                    vec[1][i] = (double)(int)r->min;
                    hasMin = 1;
                }
                if( (int)r->min + 1 <= (int)r->max &&
                    (int)r->min + 1 != (int)oi->defaultValue )
                {
                    vec[2][i] = (double)((int)r->min + 1);
                    hasMinPlus1 = 1;
                }
            }
        }
    }
    if( hasMin && hasMinPlus1 ) nvec = 3;
    else if( hasMin ) nvec = 2;
    else if( hasMinPlus1 )
    {
        for( i = 0; i < fi->nbOptInput && i < STREAM_MAX_OPT; i++ )
            vec[1][i] = vec[2][i];
        nvec = 2;
    }
    else nvec = 1;
    /* The below-default boundary vectors (v>=1: range.min and min+1) carry the
     * smallest periods. For a dual-mode function (DI/DM) the min period selects
     * the degenerate arm, which IGNORES the unstable period while the general
     * arm honors it — so the K-leg (variant 1) must run on these vectors too,
     * else period=1+K (the only place the two arms can diverge) goes untested. */
    for( v = 0; v < nvec; v++ ) vecIsEnum[v] = 0;
    for( v = 1; v < nvec; v++ ) vecIsMin[v] = 1;

    /* One ABOVE-default "large window" vector (default+41, clamped to the
     * range). It exercises the general/large-period regime — a big ring/window
     * so wraparound is hit over the fixed STREAM_N history. The +41 (odd)
     * offset also FLIPS PARITY vs the default, so a parity-branched dual-mode
     * function (TRIMA odd/even) gets a non-degenerate ODD large period (its
     * default 30 is even; min=1 is odd but degenerate), locking the odd arm's
     * Open/Update/Peek continuation into CI. Without this vector,
     * stream_build_vectors hands every function only default/min small periods,
     * and no leg would reach a ring large enough to wrap. Deduped vs the
     * default; not a min/enum vector. */
    {
        int any = 0;
        if( nvec < STREAM_MAX_VEC )
        {
            for( i = 0; i < fi->nbOptInput && i < STREAM_MAX_OPT; i++ )
            {
                const TA_OptInputParameterInfo *oi;
                TA_GetOptInputParameterInfo(fi->handle, i, &oi);
                vec[nvec][i] = oi->defaultValue;
                if( oi->type == TA_OptInput_IntegerRange )
                {
                    const TA_IntegerRange *r = (const TA_IntegerRange *)oi->dataSet;
                    int def_i = (int)oi->defaultValue, big = def_i + 41;
                    if( r && big > (int)r->max ) big = (int)r->max;
                    if( big != def_i ) { vec[nvec][i] = (double)big; any = 1; }
                }
            }
            if( any ) { vecIsEnum[nvec] = 0; vecIsMin[nvec] = 0; nvec++; }
        }
    }

    /* Enum (MAType) sweep vectors: each non-default list value crossed with
     * (a) the defaults vector AND (b) the boundary vector when one exists
     * (period==1 x MAType covers the identity-beats-unsupported-arm ordering
     * — TA_MA_Open(1, MAMA) must stream — and min-period x arm covers the
     * selected sub-stream's own boundary seeding). Plus one OUT-OF-LIST
     * value per enum param: batch rejects it (the dispatch default arm), so
     * the stream must reject too — reject-parity for the default arm.
     * *overflow reports values silently dropped by the STREAM_MAX_VEC cap
     * (the caller fails the run loudly: silent truncation would quietly
     * stop testing arms). */
    {
        baseVecs = nvec;
        *overflow = 0;
        for( i = 0; i < fi->nbOptInput && i < STREAM_MAX_OPT; i++ )
        {
            const TA_OptInputParameterInfo *oi;
            TA_GetOptInputParameterInfo(fi->handle, i, &oi);
            if( oi->type == TA_OptInput_IntegerList )
            {
                const TA_IntegerList *l = (const TA_IntegerList *)oi->dataSet;
                int b, maxList = 0;
                unsigned int j;
                if( !l ) continue;
                for( b = 0; b < baseVecs && b < 2; b++ )
                {
                    for( e = 0; e < l->nbElement; e++ )
                    {
                        if( l->data[e].value == (int)oi->defaultValue ) continue;
                        if( nvec >= STREAM_MAX_VEC ) { (*overflow)++; continue; }
                        for( j = 0; j < fi->nbOptInput && j < STREAM_MAX_OPT; j++ )
                            vec[nvec][j] = vec[b][j];
                        vec[nvec][i] = (double)l->data[e].value;
                        vecIsEnum[nvec] = 1;
                        nvec++;
                    }
                }
                for( e = 0; e < l->nbElement; e++ )
                    if( l->data[e].value > maxList ) maxList = l->data[e].value;
                if( nvec >= STREAM_MAX_VEC ) { (*overflow)++; }
                else
                {
                    for( j = 0; j < fi->nbOptInput && j < STREAM_MAX_OPT; j++ )
                        vec[nvec][j] = vec[0][j];
                    vec[nvec][i] = (double)(maxList + 91); /* out of list */
                    vecIsEnum[nvec] = 1;
                    nvec++;
                }
            }
        }
    }

    /* Multi-enum DIAGONAL: every enum param moved to the SAME non-default list
     * value at once. The sweep above overwrites exactly ONE enum slot per
     * vector, so a function carrying more than one — MACDEXT (3 MATypes) and
     * STOCH (2) — never sees them non-default TOGETHER, and a specialization
     * guarded on "all of them are X" is unreachable by construction, as
     * MACDEXT's all-EMA path is. The full cross is M^N
     * (2197 vectors for MACDEXT at M=13) and is what makes this deliberately
     * uncovered; the diagonal is M-1 and reaches every "all slots equal" guard.
     *
     * Crossed with the same base vectors as the sweep above, which puts the
     * periods on BOTH sides of a guard that also tests them: MACDEXT's fast
     * path needs every period >= 2, which the defaults vector satisfies and the
     * boundary vector (signal period 1) does not — so the diagonal covers the
     * specialization and its fallback rather than only one of them. */
    {
        int nEnum = 0, firstEnum = -1;
        for( i = 0; i < fi->nbOptInput && i < STREAM_MAX_OPT; i++ )
        {
            const TA_OptInputParameterInfo *oi;
            TA_GetOptInputParameterInfo(fi->handle, i, &oi);
            if( oi->type == TA_OptInput_IntegerList && oi->dataSet )
            {
                if( firstEnum < 0 ) firstEnum = (int)i;
                nEnum++;
            }
        }
        if( nEnum >= 2 )
        {
            const TA_OptInputParameterInfo *oi0;
            const TA_IntegerList *l0;
            int b;
            TA_GetOptInputParameterInfo(fi->handle, (unsigned int)firstEnum, &oi0);
            l0 = (const TA_IntegerList *)oi0->dataSet;
            for( b = 0; b < baseVecs && b < 2; b++ )
            {
                for( e = 0; e < l0->nbElement; e++ )
                {
                    /* Take the value only when EVERY enum slot lists it (the
                     * diagonal has to be a legal vector, not a reject probe —
                     * out-of-list rejection is the sweep's job above), and only
                     * when at least one slot actually moves off its default
                     * (an all-defaults diagonal is the base vector again). */
                    int value = l0->data[e].value, shared = 1, moves = 0;
                    unsigned int j;
                    for( j = 0; j < fi->nbOptInput && j < STREAM_MAX_OPT; j++ )
                    {
                        const TA_OptInputParameterInfo *oj;
                        const TA_IntegerList *lj;
                        unsigned int k;
                        int found = 0;
                        TA_GetOptInputParameterInfo(fi->handle, j, &oj);
                        if( oj->type != TA_OptInput_IntegerList || !oj->dataSet ) continue;
                        lj = (const TA_IntegerList *)oj->dataSet;
                        for( k = 0; k < lj->nbElement; k++ )
                            if( lj->data[k].value == value ) found = 1;
                        if( !found ) { shared = 0; break; }
                        if( value != (int)oj->defaultValue ) moves = 1;
                    }
                    if( !shared || !moves ) continue;
                    if( nvec >= STREAM_MAX_VEC ) { (*overflow)++; continue; }
                    for( j = 0; j < fi->nbOptInput && j < STREAM_MAX_OPT; j++ )
                    {
                        const TA_OptInputParameterInfo *oj;
                        TA_GetOptInputParameterInfo(fi->handle, j, &oj);
                        vec[nvec][j] = ( oj->type == TA_OptInput_IntegerList && oj->dataSet )
                                     ? (double)value : vec[b][j];
                    }
                    vecIsEnum[nvec] = 1;
                    nvec++;
                }
            }
        }
    }

    /* Real-param sweep: one extra vector with every RealRange optional param
     * moved to a non-default suggested value. Without it STDDEV/VAR's
     * `optInNbDev != 1.0` scaling branch of the sqrt combine map is verified
     * VACUOUSLY (every stream leg runs the default 1.0 branch only). Kept off
     * the enum cross above so it stays a single default-shape leg
     * (vecIsEnum == 0 -> variant 0 only). Non-default value comes from the
     * abstract suggested_start/end (the same source the guarded sweep uses),
     * filtered to a finite, in-range, non-default candidate. */
    {
        unsigned int j;
        int haveReal = 0;
        double rvec[STREAM_MAX_OPT];
        for( j = 0; j < fi->nbOptInput && j < STREAM_MAX_OPT; j++ )
            rvec[j] = vec[0][j];
        for( i = 0; i < fi->nbOptInput && i < STREAM_MAX_OPT; i++ )
        {
            const TA_OptInputParameterInfo *oi;
            TA_GetOptInputParameterInfo(fi->handle, i, &oi);
            if( oi->type == TA_OptInput_RealRange )
            {
                const TA_RealRange *r = (const TA_RealRange *)oi->dataSet;
                double sugg[2];
                int b;
                if( !r ) continue;
                sugg[0] = r->suggested_start;
                sugg[1] = r->suggested_end;
                for( b = 0; b < 2; b++ )
                {
                    double vv = sugg[b];
                    if( fabs(vv) > 1e30 ) continue;          /* unbounded sentinel */
                    if( vv < r->min || vv > r->max ) continue;
                    if( vv == oi->defaultValue ) continue;
                    rvec[i] = vv;
                    haveReal = 1;
                    break;
                }
            }
        }
        if( haveReal )
        {
            if( nvec >= STREAM_MAX_VEC ) { (*overflow)++; }
            else
            {
                for( j = 0; j < fi->nbOptInput && j < STREAM_MAX_OPT; j++ )
                    vec[nvec][j] = rvec[j];
                vecIsEnum[nvec] = 0;
                nvec++;
            }
        }
    }

    /* Asymmetric real vector, for two or more RealRange params: consecutive
     * ones alternate between two fractions of their suggested ranges, so two
     * adjacent params that share a range are unequal (BBANDS' deviations take
     * their unequal arm). Keep the values
     * off powers of two: a power-of-two multiplier makes its product exact,
     * which hides whether one tier fused it into a multiply-add. */
    {
        static const double frac[2] = { 0.6, 0.85 };
        unsigned int j;
        int nReal = 0;
        double avec[STREAM_MAX_OPT];
        for( j = 0; j < fi->nbOptInput && j < STREAM_MAX_OPT; j++ )
            avec[j] = vec[0][j];
        for( i = 0; i < fi->nbOptInput && i < STREAM_MAX_OPT; i++ )
        {
            const TA_OptInputParameterInfo *oi;
            const TA_RealRange *r;
            double vv;
            TA_GetOptInputParameterInfo(fi->handle, i, &oi);
            if( oi->type != TA_OptInput_RealRange ) continue;
            r = (const TA_RealRange *)oi->dataSet;
            if( !r || fabs(r->suggested_start) > 1e30 || fabs(r->suggested_end) > 1e30 ) continue;
            vv = r->suggested_start + (r->suggested_end - r->suggested_start) * frac[nReal & 1];
            if( vv < r->min || vv > r->max ) continue;
            avec[i] = vv;
            nReal++;
        }
        if( nReal >= 2 )
        {
            if( nvec >= STREAM_MAX_VEC ) { (*overflow)++; }
            else
            {
                for( j = 0; j < fi->nbOptInput && j < STREAM_MAX_OPT; j++ )
                    vec[nvec][j] = avec[j];
                vecIsEnum[nvec] = 0;
                nvec++;
            }
        }
    }
    /* The all-EMA MACDEXT at periods short enough to leave bars to compare
     * under an Auto level, where the default ones leave too few. */
    if( strcmp(fi->name, "MACDEXT") == 0 && fi->nbOptInput == 6 && nvec >= STREAM_MAX_VEC )
        (*overflow)++;
    else if( strcmp(fi->name, "MACDEXT") == 0 && fi->nbOptInput == 6 )
    {
        static const double fit[6] = { 7, TA_MAType_EMA, 8, TA_MAType_EMA, 2, TA_MAType_EMA };
        unsigned int j;
        for( j = 0; j < 6; j++ ) vec[nvec][j] = fit[j];
        vecIsEnum[nvec] = 1;
        nvec++;
    }
    /* Each integer parameter alone at its range minimum, for a stream with a
     * delay-line tap that may be 0 bars deep. The vectors above move every
     * parameter together, so they never order two shifts the other way round
     * and never put one such tap at 0 beside a deeper one. vecIsMin gives each
     * one every data shape: the rotation alone can hand it CONSTANT, where a
     * misplaced tap reads the same value. They come last, so every vector
     * from *firstRangeMin on is one of them. */
    *firstRangeMin = nvec;
    {
        const TA_StreamEntry *se = xlang_stream_entry(fi->name);
        if( se && se->nonGe1Tap )
        {
            for( i = 0; i < fi->nbOptInput && i < STREAM_MAX_OPT; i++ )
            {
                const TA_OptInputParameterInfo *oi;
                double cand[STREAM_MAX_OPT];
                unsigned int j;
                int dup = 0;
                TA_GetOptInputParameterInfo(fi->handle, i, &oi);
                if( oi->type != TA_OptInput_IntegerRange || !oi->dataSet ) continue;
                for( j = 0; j < fi->nbOptInput && j < STREAM_MAX_OPT; j++ )
                {
                    const TA_OptInputParameterInfo *oj;
                    TA_GetOptInputParameterInfo(fi->handle, j, &oj);
                    cand[j] = oj->defaultValue;
                }
                cand[i] = (double)(int)((const TA_IntegerRange *)oi->dataSet)->min;
                for( v = 0; v < nvec && !dup; v++ )
                {
                    dup = 1;
                    for( j = 0; j < fi->nbOptInput && j < STREAM_MAX_OPT; j++ )
                        if( vec[v][j] != cand[j] ) dup = 0;
                }
                if( dup ) continue;
                if( nvec >= STREAM_MAX_VEC ) { (*overflow)++; continue; }
                for( j = 0; j < fi->nbOptInput && j < STREAM_MAX_OPT; j++ )
                    vec[nvec][j] = cand[j];
                vecIsEnum[nvec] = 0;
                vecIsMin[nvec] = 1;
                nvec++;
            }
        }
    }
    return nvec;
}

static unsigned long long xlang_parse_hash(const char *resp, const char *field, int *present);

/* A stream_verify request under FIRST_BAR_SEED reports the EMA variation its
 * round's Core held and a digest of the batch its legs were compared against;
 * both are held to the in-process library under the same setting, on the
 * inputs the server generated. Without this a round that built its Core under
 * the default compares a default stream to a default batch and passes. The
 * digest of a transcendental call is not compared on a tolerance-lane server.
 * *moved is set when the setting moves in-process C's batch on these inputs.
 * Returns 0 on a mismatch, after printing it. */
#define SV_EV_MAXN 256
static int stream_ev_round_holds(const ForEachFuncContext *ctx, const TA_FuncInfo *fi,
                                 const double *vec, int shape, int seed, int n,
                                 int *hashCompared, int *moved)
{
    static double fz[6][SV_EV_MAXN], ramp[SV_EV_MAXN];
    static TA_Real    outR[MAX_OUTPUTS][SV_EV_MAXN];
    static TA_Integer outI[MAX_OUTPUTS][SV_EV_MAXN];
    static const char *const comp[6] = { "inOpen", "inHigh", "inLow", "inClose", "inVolume", "inOpenInterest" };
    const TA_StreamEntry *se = xlang_stream_entry(fi->name);
    const char *resp = ctx->responseBuf;
    const void *bufs[MAX_OUTPUTS];
    int isInt[MAX_OUTPUTS];
    TA_ParamHolder *h = NULL;
    TA_Integer beg = 0, nb = 0;
    TA_RetCode rc;
    unsigned long long hash, got, dflt;
    unsigned int i;
    int flat = 0, generic = 0, present = 0, t, c;

    *hashCompared = 0;
    *moved = 0;
    if( !strstr(resp, "\"ema_variation\":") || json_get_int(resp, "ema_variation") != (int)TA_EMAVariation_FIRST_BAR_SEED )
    {
        printf("STREAM EMA VARIATION [TA_%s]: the round's Core did not report FIRST_BAR_SEED\n"
               "  request:  %s\n  response: %s\n", fi->name, ctx->requestBuf, resp);
        return 0;
    }
    if( n > SV_EV_MAXN || fi->nbOutput > MAX_OUTPUTS || TA_ParamHolderAlloc(fi->handle, &h) != TA_SUCCESS )
        return 0;
    fuzz_gen(shape, seed, n, fz[0], fz[1], fz[2], fz[3], fz[4], fz[5]);
    for( i = 0; i < fi->nbInput; i++ )
    {
        const TA_InputParameterInfo *ii;
        TA_GetInputParameterInfo(fi->handle, i, &ii);
        if( ii->type == TA_Input_Price )
        {
            static const TA_InputFlags flag[6] = { TA_IN_PRICE_OPEN, TA_IN_PRICE_HIGH, TA_IN_PRICE_LOW,
                                                   TA_IN_PRICE_CLOSE, TA_IN_PRICE_VOLUME, TA_IN_PRICE_OPENINTEREST };
            for( c = 0; c < 6; c++ ) flat += (ii->flags & flag[c]) != 0;
            TA_SetInputParamPricePtr(h, i, fz[0], fz[1], fz[2], fz[3], fz[4], fz[5]);
            continue;
        }
        {
            const double *a = NULL;
            for( c = 0; c < 6 && !a; c++ )
                if( strcmp(ii->paramName, comp[c]) == 0 ) a = fz[c];
            if( !a ) a = generic++ == 0 ? fz[3] : fz[4];
            if( se && se->periodRamp[0] == flat )
            {
                int lo = (int)vec[se->periodRamp[1]], hi = (int)vec[se->periodRamp[2]];
                for( t = 0; t < n; t++ ) ramp[t] = (double)(lo + (t % (hi - lo + 3)) - 1);
                a = ramp;
            }
            TA_SetInputParamRealPtr(h, i, a);
            flat++;
        }
    }
    for( i = 0; i < fi->nbOptInput; i++ )
    {
        const TA_OptInputParameterInfo *oi;
        TA_GetOptInputParameterInfo(fi->handle, i, &oi);
        if( oi->type == TA_OptInput_RealRange || oi->type == TA_OptInput_RealList )
            TA_SetOptInputParamReal(h, i, vec[i]);
        else
            TA_SetOptInputParamInteger(h, i, (TA_Integer)vec[i]);
    }
    for( i = 0; i < fi->nbOutput; i++ )
    {
        const TA_OutputParameterInfo *oo;
        TA_GetOutputParameterInfo(fi->handle, i, &oo);
        isInt[i] = oo->type == TA_Output_Integer;
        bufs[i] = isInt[i] ? (const void *)outI[i] : (const void *)outR[i];
        if( isInt[i] ) TA_SetOutputParamIntegerPtr(h, i, outI[i]);
        else           TA_SetOutputParamRealPtr(h, i, outR[i]);
    }
    rc = TA_CallFunc(h, 0, n - 1, &beg, &nb);
    dflt = codegen_output_hash(fi->nbOutput, isInt, bufs, rc == TA_SUCCESS ? nb : 0);
    TA_SetEMAVariation(TA_EMAVariation_FIRST_BAR_SEED);
    rc = TA_CallFunc(h, 0, n - 1, &beg, &nb);
    TA_SetEMAVariation(TA_EMAVariation_SMA_SEED);
    TA_ParamHolderFree(h);
    hash = codegen_output_hash(fi->nbOutput, isInt, bufs, rc == TA_SUCCESS ? nb : 0);
    *moved = hash != dflt;
    got = xlang_parse_hash(resp, "batch_hash", &present);
    if( rc != TA_SUCCESS || !present || json_get_int(resp, "batch_beg") != beg
        || json_get_int(resp, "batch_nb") != nb )
    {
        printf("STREAM EMA VARIATION [TA_%s]: the round's batch is (%d, %d), in-process C under "
               "FIRST_BAR_SEED (%d, %d) rc=%d\n  request:  %s\n  response: %s\n", fi->name,
               json_get_int(resp, "batch_beg"), json_get_int(resp, "batch_nb"), beg, nb, (int)rc,
               ctx->requestBuf, resp);
        return 0;
    }
    if( codegen_lang_transcendental_tol(ctx->lang->name) > 0.0
        && codegen_call_is_transcendental(fi->handle, vec, (int)fi->nbOptInput) )
        return 1;
    *hashCompared = 1;
    if( got != hash )
    {
        printf("STREAM EMA VARIATION [TA_%s]: the round's batch digest %016llx is not in-process "
               "C's under FIRST_BAR_SEED, %016llx\n  request:  %s\n  response: %s\n", fi->name,
               got, hash, ctx->requestBuf, resp);
        return 0;
    }
    return 1;
}

static void stream_one_function(const TA_FuncInfo *funcInfo, void *opaqueData)
{
    ForEachFuncContext *ctx = (ForEachFuncContext *)opaqueData;
    double vec[STREAM_MAX_VEC][STREAM_MAX_OPT];
    int vecIsEnum[STREAM_MAX_VEC];
    int vecIsMin[STREAM_MAX_VEC];
    int nvec, v, variant, legs = 0, rejArms = 0, vecOverflow = 0;
    int firstRangeMin;     /* vectors from here on are the range-minimum ones */
    int rangeMinLegs = 0;  /* value legs compared on one of them */
    int fillChecked = 0;   /* set once any leg reports OpenAndFill was verified */
    int stateChecked = 0;  /* set once any leg reports the state-equivalence compare */
    int stateLegs = 0;     /* how many legs actually compared handle state */
    int stateOfLegs = 0;   /* value legs in the requests that reported it */
    int rangeChecked = 0;  /* set once any leg reports the OutRange compare (#241) */
    int peekProbes = 0;    /* peeks the non-commit leg ran */
    int peekReps = 0;      /* repeat probes this request ran */
    int rangeLegs = 0;     /* how many legs actually compared a handle's OutRange */
    int rangeSites = 0;    /* OR of the range-compare sites that fired */
    int rangeSitesAll = 0; /* the set the server says it has */
    int roundMask = 0;     /* OR of the candle rounds that compared a leg */
    int cloneChecked = 0;  /* this function ran the fork leg */
    int valueChecked = 0;  /* this function probed its Value accessor */
    int valueLegs = 0;
    int cloneLegs = 0;     /* fork legs it ran */
    long long benign = 0;  /* signed-zero cases this function's legs reported */
    long long vmath = 0;   /* pairs the server held by fuzz_vmath_near */
    int isUnstable, evMoves, evLegs = 0, evHashCmp = 0, evMovedLegs = 0;
    static char evResp[JSON_BUF_SIZE];

    if( ctx->error != TA_TEST_PASS ) return;
    if( !filterMatchesName(ctx->functionFilter, funcInfo->name) ) return;
    evMoves = codegen_ema_variation_moves(funcInfo, ctx->history);

    /* K-leg eligibility: the function's own unstable flag, or an internal
     * unstable dependency (DEMA/TEMA/TRIX/MACD map to EMA in UNSTABLE_MAP —
     * their stream values depend on EMA's ambient K). */
    isUnstable = (funcInfo->flags & TA_FUNC_FLG_UNST_PER) != 0 ||
                 get_unst_id(funcInfo->name) != TA_TEST_UNST_NONE;
    nvec = stream_build_vectors(funcInfo, vec, vecIsEnum, vecIsMin, &firstRangeMin, &vecOverflow);

    /* Silent truncation would quietly stop testing params beyond the cap. */
    if( funcInfo->nbOptInput > STREAM_MAX_OPT )
    {
        printf("STREAM PARAM OVERFLOW [TA_%s]: %u opt params > STREAM_MAX_OPT\n",
               funcInfo->name, funcInfo->nbOptInput);
        ctx->failed++;
        ctx->error = TA_CODEGEN_STREAM_MISMATCH;
        return;
    }
    if( vecOverflow > 0 )
    {
        printf("STREAM VECTOR OVERFLOW [TA_%s]: %d parameter vector(s) dropped by "
               "STREAM_MAX_VEC — arms would go unverified\n",
               funcInfo->name, vecOverflow);
        ctx->failed++;
        ctx->error = TA_CODEGEN_STREAM_MISMATCH;
        return;
    }

    for( v = 0; v < nvec; v++ )
    {
        int begAtZero = -1;
        /* Variants: ambient defaults; plus (defaults vector only) one
         * unstable-period leg and the remaining data shapes so ALL fuzz
         * shapes (incl. CONSTANT, TIE_HEAVY, and FUZZ_CANDLE — the
         * pattern-rich inside-bar shape that makes the candlestick streams
         * non-vacuous) are exercised every run. */
        for( variant = 0; variant < STREAM_NVARIANT + STREAM_NAUTO + 1; variant++ )
        {
            int K = 0, shape;
            ErrorNumber pipeErr;
            int evPass = variant == STREAM_NVARIANT + STREAM_NAUTO;
            int autoPass = variant >= STREAM_NVARIANT && !evPass;
            if( evPass )
            {
                /* Under TA_EMAVariation_FIRST_BAR_SEED, which the server applies
                 * to the batch and every stream of the request: the defaults
                 * and every enum-sweep vector, for a function it moves, on
                 * RANDWALK and the monotone shapes, since no seed moves an
                 * average of a flat series. */
                if( !evMoves || !(v == 0 || vecIsEnum[v]) ) continue;
                if( !codegen_set_ema_variation(ctx->cp, 1, evResp) )
                {
                    printf("STREAM EMA VARIATION [TA_%s]: set_ema_variation(1) refused: %.120s\n",
                           funcInfo->name, evResp);
                    ctx->failed++;
                    ctx->error = TA_CODEGEN_STREAM_MISMATCH;
                    return;
                }
            }
            else if( variant == 1 || autoPass )
            {
                /* K-leg: defaults vector when the function is unstable, plus
                 * every enum-sweep vector — the selected sub-stream may be
                 * unstable (MA dispatching to EMA/KAMA/T3) even when the
                 * dispatcher itself carries no unstable flag — plus the
                 * below-default boundary vectors of an unstable function, so a
                 * dual-mode degenerate arm (DI/DM at period=1, which ignores K)
                 * is verified against batch under a warm unstable period. */
                if( !( (v == 0 && isUnstable) || vecIsEnum[v]
                       || (vecIsMin[v] && isUnstable) ) ) continue;
                K = 3;
                /* Under a level the count follows the periods, so stream and
                 * batch are held together where two legs of one function resolve
                 * different counts. Most default vectors report nothing on this
                 * series; the minimum-period ones do. */
                if( autoPass )
                    K = variant == STREAM_NVARIANT ? (int)TA_UNSTABLE_AUTO_PREC_4
                                                   : (int)TA_UNSTABLE_AUTO_PREC_8;
            }
            else if( variant >= 2 )
            {
                /* Extra shapes: defaults vector, plus the below-default
                 * boundary vectors (range.min and min+1).
                 *
                 * The v-rotation `(v + variant) % 7` only ever hands a
                 * non-default vector shape v itself, so before this the
                 * boundary periods were verified on MONO_UP/MONO_DOWN alone
                 * and every shape from CONSTANT up was verified at exactly one
                 * period — the default. That made the cross-tier signed-zero
                 * arm (#147) INERT for the family it was written for:
                 * FUZZ_WITH_ZEROS reached MIN/MAX/MINMAX only at period 30,
                 * where a window with no negative bar (and hence a +/-0
                 * extremum) does not occur in 240 bars, and reached MIDPOINT at
                 * 14, where a tie at ONE extremum cannot change the bits of
                 * (highest+lowest)/2. At range.min/min+1 the same shape carries
                 * 5-21 windows per function whose emitted bits are a tie-break
                 * choice. Costs <= 2 extra vectors per shape but RANDWALK, per
                 * function. */
                if( v != 0 && !vecIsMin[v] ) continue;
            }
            /* Variants 2.. walk the shape list from MONO_UP up, so every shape
             * but RANDWALK (which variant 0 already runs at the defaults) is
             * reached here — in EVERY language and at ambient K.
             *
             * The rotation alone does not reach them (#240). A function with
             * ONE parameter vector — every candlestick — has only v == 0, so
             * `(v + variant) % 7` yields shape 1 solely at variant 1, the
             * unstable-period leg, which a non-unstable function skips. So
             * MONO_UP was run by nobody. Not academic: 58 of
             * CDLCOUNTERATTACK's 66 firing bars in this corpus are on
             * MONO_DOWN, and the MONO_DOWN leg is the one that caught a
             * one-bar ring rotation for it. g_streamShapeSeen is the standing
             * floor on that: the mapping below must reach every shape. */
            shape = evPass ? v % 3 : autoPass ? (v + 1) % 7
                  : (variant >= 2) ? (variant - 1) : (v + variant) % 7;
            if( shape >= 0 && shape < FUZZ_NSHAPES )
                g_streamShapeSeen[shape] = 1;
            stream_build_request(ctx->requestBuf, funcInfo, vec[v],
                                 shape, 1234 + v * 7 + variant, STREAM_N,
                                 K);
            pipeErr = codegen_pipe_call(ctx->cp, ctx->requestBuf,
                                        ctx->responseBuf, JSON_BUF_SIZE);
            if( evPass && pipeErr == TA_TEST_PASS )
            {
                if( !codegen_set_ema_variation(ctx->cp, 0, evResp) )
                {
                    printf("STREAM EMA VARIATION [TA_%s]: set_ema_variation(0) refused: %.120s\n",
                           funcInfo->name, evResp);
                    ctx->failed++;
                    ctx->error = TA_CODEGEN_STREAM_MISMATCH;
                    return;
                }
                if( !json_is_error(ctx->responseBuf)
                    && stream_flag(ctx->responseBuf, "\"legs\":") > 0 )
                {
                    int compared = 0, moved = 0;
                    evLegs++;
                    if( !stream_ev_round_holds(ctx, funcInfo, vec[v], shape, 1234 + v * 7 + variant,
                                               STREAM_N, &compared, &moved) )
                    {
                        ctx->failed++;
                        ctx->error = TA_CODEGEN_STREAM_MISMATCH;
                        return;
                    }
                    evHashCmp += compared;
                    evMovedLegs += moved;
                }
            }
            if( pipeErr != TA_TEST_PASS )
            {
                /* Print the request: a dead pipe leaves no response to read,
                 * so without this there is nothing to replay by hand. */
                printf("STREAM PIPE FAIL [TA_%s]\n  request:  %s\n",
                       funcInfo->name, ctx->requestBuf);
                ctx->error = pipeErr;
                return;
            }
            if( json_is_error(ctx->responseBuf) ||
                stream_flag(ctx->responseBuf, "\"ok\":") < 0 )
            {
                /* No stream on the server side. The ta_abstract flag is the
                 * public contract: a TA_FUNC_FLG_STREAM function without a
                 * server stream (or vice versa below) is a set mismatch. */
                if( funcInfo->flags & TA_FUNC_FLG_STREAM )
                {
                    printf("STREAM SET MISMATCH [TA_%s]: TA_FUNC_FLG_STREAM is set "
                           "but the server has no stream for it\n", funcInfo->name);
                    ctx->failed++;
                    ctx->error = TA_CODEGEN_STREAM_MISMATCH;
                    return;
                }
                ctx->streamSkipped++;
                return;
            }
            if( !(funcInfo->flags & TA_FUNC_FLG_STREAM) )
            {
                printf("STREAM SET MISMATCH [TA_%s]: server streams it but "
                       "TA_FUNC_FLG_STREAM is not set in ta_abstract\n", funcInfo->name);
                ctx->failed++;
                ctx->error = TA_CODEGEN_STREAM_MISMATCH;
                return;
            }
            /* OpenAndFill leg (loop tier today): the whole filled array ==
             * batch(0,n-1) bitwise. Checked before the generic ok flag so a
             * fill-only regression reports its own message; folded into ok
             * server-side too, so it fails even if this check regresses. */
            if( stream_flag(ctx->responseBuf, "\"fill_checked\":") == 1 )
            {
                int bars = stream_flag(ctx->responseBuf, "\"fill_bars\":");
                fillChecked = 1;
                /* "nb", not "fill_bars": only the C server reports the latter. A
                 * leg the level did not move proves nothing about the level. */
                if( variant == 0 )
                    begAtZero = stream_flag(ctx->responseBuf, "\"beg\":");
                if( autoPass && begAtZero >= 0
                    && stream_flag(ctx->responseBuf, "\"beg\":") > begAtZero
                    && stream_flag(ctx->responseBuf, "\"nb\":") > 0 )
                    ctx->streamAutoFillBars[variant - STREAM_NVARIANT] +=
                        stream_flag(ctx->responseBuf, "\"nb\":");
                if( stream_flag(ctx->responseBuf, "\"fill_ok\":") != 1 )
                {
                    printf("STREAM FILL MISMATCH [TA_%s] vector=%d K=%d shape=%d "
                           "(OpenAndFill array != batch(0,n-1))\n"
                           "  request:  %s\n  response: %s\n",
                           funcInfo->name, v, K, shape,
                           ctx->requestBuf, ctx->responseBuf);
                    ctx->failed++;
                    ctx->error = TA_CODEGEN_STREAM_MISMATCH;
                    return;
                }
                /* Exactly zero, not <= 0: only the C server reports a count, and
                 * the other three leave it -1 rather than answering 0. */
                if( bars == 0 )
                {
                    printf("STREAM FILL VACUOUS [TA_%s] vector=%d K=%d shape=%d: the "
                           "OpenAndFill leg reported checked and compared 0 bar(s)\n",
                           funcInfo->name, v, K, shape);
                    ctx->failed++;
                    ctx->error = TA_CODEGEN_STREAM_MISMATCH;
                    return;
                }
            }
            /* State-equivalence leg (#240): the handle after Open(P) + (n-P)
             * updates must be bit-identical to the handle after Open(n). It
             * compares STATE, so it fires on the bar a running total first
             * diverges — independent of whether any pattern ever fires, which
             * is what the value comparison above cannot be for a candlestick
             * (a 3-valued output hides a total until it crosses a threshold).
             * Checked before the generic ok flag so the failure names the
             * field; folded into ok server-side too, so a regression here
             * still fails the run. */
            if( stream_flag(ctx->responseBuf, "\"state_checked\":") == 1 )
            {
                stateChecked = 1;
                stateLegs += stream_flag(ctx->responseBuf, "\"state_legs\":");
                stateOfLegs += stream_flag(ctx->responseBuf, "\"legs\":");
                if( stream_flag(ctx->responseBuf, "\"state_ok\":") != 1 )
                {
                    printf("STREAM STATE MISMATCH [TA_%s] vector=%d K=%d shape=%d\n"
                           "  Open(P)+updates and Open(n) left different handles\n"
                           "  request:  %s\n  response: %s\n",
                           funcInfo->name, v, K, shape,
                           ctx->requestBuf, ctx->responseBuf);
                    ctx->failed++;
                    ctx->error = TA_CODEGEN_STREAM_MISMATCH;
                    return;
                }
            }
            /* Range leg (#241): the handle's OutRange must equal what the batch
             * call reports over the same bars — for the OpenAndFill handle, for
             * Open(P) plus the updates that carry it to bar n-1, and for the
             * startIdx-anchored open. It ties the streaming tier to the batch
             * tier through one number pair, which no value leg does: every one
             * of those compares outputs, and an output is the same whether the
             * handle knows how many bars it has consumed. Checked before the
             * generic ok flag so the failure names the leg; folded into ok
             * server-side too. */
            if( stream_flag(ctx->responseBuf, "\"range_checked\":") == 1 )
            {
                rangeChecked = 1;
                rangeLegs += stream_flag(ctx->responseBuf, "\"range_legs\":");
                {
                    /* Which of THIS server's range-compare sites fired, and
                     * which it has. Reported by the server rather than held as a
                     * per-language constant here, so the two cannot drift when a
                     * language gains a site. */
                    int m = stream_flag(ctx->responseBuf, "\"range_sites\":");
                    int all = stream_flag(ctx->responseBuf, "\"range_sites_all\":");
                    if( m > 0 ) rangeSites |= m;
                    if( all > 0 ) rangeSitesAll |= all;
                }
                if( stream_flag(ctx->responseBuf, "\"range_ok\":") != 1 )
                {
                    printf("STREAM RANGE MISMATCH [TA_%s] vector=%d K=%d shape=%d\n"
                           "  a handle's OutRange != the batch range over the same bars\n"
                           "  request:  %s\n  response: %s\n",
                           funcInfo->name, v, K, shape,
                           ctx->requestBuf, ctx->responseBuf);
                    ctx->failed++;
                    ctx->error = TA_CODEGEN_STREAM_MISMATCH;
                    return;
                }
            }
            {
                int pc = stream_flag(ctx->responseBuf, "\"peek_checked\":");
                if( pc > 0 ) peekProbes += pc;
            }
            /* Repeat probe: peek(t), peek(t-1), peek(t) with no update in
             * between must answer the same bits twice. Its own flag so a
             * failure names the property, and its own counter because
             * `peek_rep_ok` reads the same whether the probe ran or was
             * dropped. Every server answers it — this is the cross-language
             * observer of a committing peek, the non-commit leg above being
             * C-only. */
            {
                int pr = stream_flag(ctx->responseBuf, "\"peek_reps\":");
                int pj = stream_flag(ctx->responseBuf, "\"peek_rejects\":");
                if( pr > 0 ) peekReps += pr;
                /* A peek is allowed to refuse a bar: the probe feeds it one the
                 * batch never visits, and a composed stream can derive a
                 * non-finite intermediate from finite inputs. A refusal is
                 * counted here rather than failed -- but it must stay the
                 * exception. More refusals than completed probes means the leg
                 * has stopped measuring and its `peek_rep_ok` is vacuous. */
                if( pj > 0 && pj > pr )
                {
                    printf("STREAM PEEK REJECT FLOOD [TA_%s] vector=%d K=%d shape=%d\n"
                           "  %d peek refusal(s) against %d completed repeat probe(s)\n"
                           "  request:  %s\n  response: %s\n",
                           funcInfo->name, v, K, shape, pj, pr,
                           ctx->requestBuf, ctx->responseBuf);
                    ctx->failed++;
                    ctx->error = TA_CODEGEN_STREAM_MISMATCH;
                    return;
                }
                if( stream_flag(ctx->responseBuf, "\"peek_rep_ok\":") == 0 )
                {
                    printf("STREAM PEEK REPEAT MISMATCH [TA_%s] vector=%d K=%d shape=%d\n"
                           "  peek(t), peek(t-1), peek(t) did not answer the same bits twice\n"
                           "  request:  %s\n  response: %s\n",
                           funcInfo->name, v, K, shape,
                           ctx->requestBuf, ctx->responseBuf);
                    ctx->failed++;
                    ctx->error = TA_CODEGEN_STREAM_MISMATCH;
                    return;
                }
            }
            /* Fork leg (#287). Its own counter: `ok` already folds `clone_ok`
             * in, so this is not about catching a failure — it is about
             * catching the leg going ABSENT, which no pass/fail flag can say. */
            {
                int cc = stream_flag(ctx->responseBuf, "\"clone_checked\":");
                int cl = stream_flag(ctx->responseBuf, "\"clone_legs\":");
                if( cc == 1 ) cloneChecked = 1;
                if( cl > 0 ) cloneLegs += cl;
                {
                    int vc = stream_flag(ctx->responseBuf, "\"value_checked\":");
                    int vl = stream_flag(ctx->responseBuf, "\"value_legs\":");
                    if( vc == 1 ) valueChecked = 1;
                    if( vl > 0 ) valueLegs += vl;
                    if( stream_flag(ctx->responseBuf, "\"value_ok\":") == 0 )
                    {
                        printf("STREAM VALUE MISMATCH [TA_%s] vector=%d K=%d shape=%d\n"
                               "  the Value accessor did not report the bar the stream is on\n"
                               "  request:  %s\n  response: %s\n",
                               funcInfo->name, v, K, shape,
                               ctx->requestBuf, ctx->responseBuf);
                        ctx->failed++;
                        ctx->error = TA_CODEGEN_STREAM_MISMATCH;
                        return;
                    }
                }
                if( stream_flag(ctx->responseBuf, "\"clone_ok\":") == 0 )
                {
                    printf("STREAM CLONE MISMATCH [TA_%s] vector=%d K=%d shape=%d\n"
                           "  a forked stream did not stay independent of its original\n"
                           "  request:  %s\n  response: %s\n",
                           funcInfo->name, v, K, shape,
                           ctx->requestBuf, ctx->responseBuf);
                    ctx->failed++;
                    ctx->error = TA_CODEGEN_STREAM_MISMATCH;
                    return;
                }
            }
            if( stream_flag(ctx->responseBuf, "\"ok\":") != 1 ||
                stream_flag(ctx->responseBuf, "\"peek_ok\":") != 1 )
            {
                printf("STREAM MISMATCH [TA_%s] vector=%d K=%d shape=%d\n"
                       "  request:  %s\n  response: %s\n",
                       funcInfo->name, v, K, shape,
                       ctx->requestBuf, ctx->responseBuf);
                ctx->failed++;
                ctx->error = TA_CODEGEN_STREAM_MISMATCH;
                return;
            }
            {
                int l = stream_flag(ctx->responseBuf, "\"legs\":");
                if( l > 0 ) legs += l;
                if( l > 0 && v >= firstRangeMin ) rangeMinLegs += l;
                {
                    int rm = stream_flag(ctx->responseBuf, "\"round_mask\":");
                    if( rm > 0 ) roundMask |= rm;
                }
                if( stream_flag(ctx->responseBuf, "\"unsupportedArm\":") == 1 )
                    rejArms++;
                /* Cross-tier +0.0/-0.0 pairs the server chose not to fail on
                 * (issue #147). Reported, never a failure — the same benign
                 * class the frozen-release fuzz carries. `-1` is a server that predates the
                 * field, which stream_flag reports as absent, not as a count. */
                {
                    int z = stream_flag(ctx->responseBuf, "\"benign\":");
                    int vm = stream_flag(ctx->responseBuf, "\"vmath\":");
                    if( z > 0 ) benign += z;
                    if( vm > 0 ) vmath += vm;
                }
            }
        }
    }
    /* Verified-leg floor: every stream-flagged function must contribute at
     * least one bit-exact leg. Expected-reject arms (unsupportedArm) answer
     * ok:1/legs:0 by design, so without this floor a plan-derivation
     * regression that marks every arm unsupported — making Open reject AND
     * the precheck bless the reject — would pass with zero comparisons. */
    if( legs <= 0 )
    {
        printf("STREAM VACUOUS [TA_%s]: 0 verified legs (%d expected-reject "
               "probes)\n", funcInfo->name, rejArms);
        ctx->failed++;
        ctx->error = TA_CODEGEN_STREAM_MISMATCH;
        return;
    }
    if( (funcInfo->flags & TA_FUNC_FLG_CANDLESTICK) && roundMask != STREAM_CANDLE_ROUNDS_MASK )
    {
        printf("STREAM CANDLE ROUND VACUOUS [TA_%s]: rounds that compared a leg = 0x%x, "
               "expected 0x%x\n", funcInfo->name, roundMask, STREAM_CANDLE_ROUNDS_MASK);
        ctx->failed++;
        ctx->error = TA_CODEGEN_STREAM_MISMATCH;
        return;
    }
    /* The run-wide range-min floor lets one function's dead range-min loop
     * hide behind another's legs. */
    {
        const TA_StreamEntry *se = xlang_stream_entry(funcInfo->name);
        if( se && se->nonGe1Tap && nvec > firstRangeMin && rangeMinLegs <= 0 )
        {
            printf("STREAM RANGE-MIN VACUOUS [TA_%s]: %d range-minimum "
                   "vector(s) built, 0 value legs compared on them\n",
                   funcInfo->name, nvec - firstRangeMin);
            ctx->failed++;
            ctx->error = TA_CODEGEN_STREAM_MISMATCH;
            return;
        }
    }
    /* A server whose batch has the kernel compares it with its own libm
     * step. Two-sided, so a listed function the server does not relax and a
     * relaxed one that is not listed both fail. */
    if( codegen_lang_has_vmath_kernel(ctx->lang->name) &&
        (vmath > 0) != (regtest_vmath_batch(funcInfo->name) != 0) )
    {
        printf("STREAM VMATH MISMATCH [TA_%s]: the server held %lld step-vs-batch "
               "pair(s) by fuzz_vmath_near, and the function is %sa kernel-batch "
               "one on this build\n", funcInfo->name, vmath,
               regtest_vmath_batch(funcInfo->name) ? "" : "not ");
        ctx->failed++;
        ctx->error = TA_CODEGEN_STREAM_MISMATCH;
        return;
    }
    /* Its step legs' zero signs go through the lane, so what is left to count
     * as benign are kernel-against-kernel legs: a zero whose sign depends on
     * another element. */
    if( codegen_lang_has_vmath_kernel(ctx->lang->name) && benign > 0 &&
        regtest_vmath_batch(funcInfo->name) )
    {
        printf("STREAM VMATH MISMATCH [TA_%s]: %lld signed-zero difference(s) between "
               "two kernel-computed values\n", funcInfo->name, (long long)benign);
        ctx->failed++;
        ctx->error = TA_CODEGEN_STREAM_MISMATCH;
        return;
    }
    ctx->streamVmath += vmath;
    ctx->streamFunctions++;
    ctx->streamLegs += legs;
    ctx->streamEmaFunctions += evMoves;
    ctx->streamEmaLegs += evLegs;
    ctx->streamEmaDigests += evHashCmp;
    if( evMoves && (evLegs == 0 || evMovedLegs == 0) && ctx->error == TA_TEST_PASS )
    {
        printf("STREAM EMA VARIATION VACUOUS [TA_%s]: FIRST_BAR_SEED moves its batch "
               "output, and of %d stream request(s) under it none ran a leg on inputs "
               "it moves\n", funcInfo->name, evLegs);
        ctx->failed++;
        ctx->error = TA_CODEGEN_STREAM_MISMATCH;
    }
    {
        const TA_StreamEntry *se = xlang_stream_entry(funcInfo->name);
        if( se && se->nonGe1Tap ) ctx->streamNonGe1Functions++;
    }
    ctx->streamRangeMinLegs += rangeMinLegs;
    ctx->streamRejectArms += rejArms;
    ctx->streamBenign += benign;
    /* Per-function, per-language, for the Java/C# equality check at the end of
     * the run — see FuncStreamCounters. */
    record_stream_counters(funcInfo->name, ctx->langIndex, legs, benign);
    if( fillChecked ) ctx->streamFillFunctions++;
    if( stateChecked ) ctx->streamStateFunctions++;
    if( rangeChecked ) ctx->streamRangeFunctions++;
    if( peekProbes > 0 ) ctx->streamPeekFunctions++;
    ctx->streamPeekProbes += peekProbes;
    if( peekReps > 0 ) ctx->streamPeekRepFunctions++;
    ctx->streamPeekRepProbes += peekReps;
    ctx->streamRangeLegs += rangeLegs;
    ctx->streamRangeSites |= rangeSites;
    ctx->streamRangeSitesAll |= rangeSitesAll;
    ctx->streamCloneLegs += cloneLegs;
    if( cloneChecked ) ctx->streamCloneFunctions++;
    ctx->streamValueLegs += valueLegs;
    if( valueChecked ) ctx->streamValueFunctions++;
    /* Per-leg, not per-function: a function counts as covered as soon as ONE of
     * its legs compares, so without this a reference open that quietly failed
     * on 15 of 16 legs would still read as full coverage. Every leg that
     * compares values also compares state, so within the requests that answered
     * the state leg at all the two counts must agree. (Requests that did not —
     * a batch that produced nothing, an expected-reject arm — are excluded from
     * both sides rather than counted as a shortfall.) */
    if( stateChecked && stateLegs != stateOfLegs )
    {
        printf("STREAM STATE PARTIAL [TA_%s]: %d of %d legs compared handle "
               "state\n", funcInfo->name, stateLegs, stateOfLegs);
        ctx->failed++;
        ctx->error = TA_CODEGEN_STREAM_MISMATCH;
        return;
    }
    ctx->streamStateLegs += stateLegs;
    /* Named per function, like the frozen-release fuzz's BENIGN line: a summary total that
     * starts moving says only that something did, not what. */
    if( benign > 0 )
        printf("  BENIGN TA_%s: %lld cross-tier signed-zero case(s) "
               "(numerically equal, +0.0 vs -0.0)\n", funcInfo->name, benign);
}

/* ---- Test orchestration (Task 9) ---- */

/* Cross-language parity for the boolean near-zero builtins (issue #107 follow-up).
 * IS_ZERO / IS_ZERO_SCALED / IS_ZERO_OR_NEG are emitted as different but
 * semantically-equal forms per backend (C two-sided macro, Rust `.abs() < eps`,
 * Java two-sided). The eval_predicate server method evaluates the SAME form the
 * indicators use; here we drive a finite boundary-input table through one
 * language server and require every 0/1 result to match the in-process C macro.
 * This is the only place IS_ZERO_SCALED's firing branch is exercised across
 * languages (MFI never fires it on the --codegen history data). */
static ErrorNumber test_predicate_parity(CodegenPipe *cp, const CodegenLanguage *lang,
                                         char *reqBuf, char *respBuf)
{
    /* Finite boundary table (NaN/inf excluded: the servers parse them
     * inconsistently and TA-Lib does not define NaN behaviour). Values are sent
     * with %.17g. The forms are semantically identical, so the goal is to catch a
     * *form* divergence (wrong epsilon, missing abs, wrong operator, un-applied
     * scale) — NOT sub-ULP JSON-transport differences. We therefore test values
     * comfortably inside/outside the band (0.5x/0.9x vs 1.1x/2x the threshold),
     * plus the exact boundary only at CLEAN values (0, +/-E, E*1.0) that strtod,
     * serde and Double.parseDouble all parse to the identical double. */
    double vals[160], scales[160];
    int n = 0;
    const double E = 1e-14;   /* TA_EPSILON */
    const double b1[] = {
        0.0, -0.0, E, -E,                        /* clean exact boundary (E is 1e-14) */
        0.5 * E, 0.9 * E, -0.5 * E, -0.9 * E,    /* inside the |v| < E band */
        1.1 * E, 2.0 * E, -1.1 * E, -2.0 * E,    /* outside */
        1.0, -1.0, 100.0, -100.0, 1e-300, -1e-300, 5e-324, -5e-324
    };
    for( unsigned k = 0; k < sizeof(b1) / sizeof(b1[0]) && n < 160; k++ )
    { vals[n] = b1[k]; scales[n] = 1.0; n++; }
    const double scaleSet[] = { 0.0, 1e-6, 1.0, 100.0, 1e6, 1e12 };
    for( unsigned k = 0; k < sizeof(scaleSet) / sizeof(scaleSet[0]); k++ )
    {
        double sc = scaleSet[k], thr = E * sc;
        /* Fractional offsets only — robust to a sub-ULP parse of the ugly E*sc
         * product; the clean scale==1 case above already exercises v==E exactly. */
        double around[] = { 0.5 * thr, 0.9 * thr, 1.1 * thr, 2.0 * thr,
                            -0.5 * thr, -1.1 * thr };
        for( unsigned j = 0; j < sizeof(around) / sizeof(around[0]) && n < 160; j++ )
        { vals[n] = around[j]; scales[n] = sc; n++; }
    }

    for( int which = 0; which <= 2; which++ )
    {
        int pos = codegen_appendf(reqBuf, JSON_BUF_SIZE, 0,
            "{\"method\":\"eval_predicate\",\"params\":{\"which\":%d,\"values\":[", which);
        for( int i = 0; i < n; i++ )
            pos = codegen_appendf(reqBuf, JSON_BUF_SIZE, pos, "%s%.17g", i ? "," : "", vals[i]);
        pos = codegen_appendf(reqBuf, JSON_BUF_SIZE, pos, "],\"scale\":[");
        for( int i = 0; i < n; i++ )
            pos = codegen_appendf(reqBuf, JSON_BUF_SIZE, pos, "%s%.17g", i ? "," : "", scales[i]);
        codegen_appendf(reqBuf, JSON_BUF_SIZE, pos, "]}}");

        if( codegen_pipe_call(cp, reqBuf, respBuf, JSON_BUF_SIZE) != TA_TEST_PASS
            || json_is_error(respBuf) )
        {
            printf("  PREDICATE PARITY [%s]: eval_predicate call failed (which=%d)\n",
                   lang->display, which);
            return TA_PREDICATE_PARITY_CALL_FAILED;
        }
        int got[160];
        int parsed = json_get_int_array(respBuf, "outInteger", got, 160);
        if( parsed != n )
        {
            printf("  PREDICATE PARITY [%s]: expected %d results, got %d (which=%d)\n",
                   lang->display, n, parsed, which);
            return TA_PREDICATE_PARITY_MISMATCH;
        }
        for( int i = 0; i < n; i++ )
        {
            double v = vals[i], s = scales[i];
            int truth = ( which == 1 ) ? ( TA_IS_ZERO_SCALED(v, s) ? 1 : 0 )
                      : ( which == 2 ) ? ( TA_IS_ZERO_OR_NEG(v)    ? 1 : 0 )
                      :                  ( TA_IS_ZERO(v)           ? 1 : 0 );
            if( got[i] != truth )
            {
                const char *pn = ( which == 1 ) ? "IS_ZERO_SCALED"
                               : ( which == 2 ) ? "IS_ZERO_OR_NEG" : "IS_ZERO";
                printf("  PREDICATE PARITY [%s]: %s(v=%.17g, scale=%.17g) = %d but C macro = %d\n",
                       lang->display, pn, v, s, got[i], truth);
                return TA_PREDICATE_PARITY_MISMATCH;
            }
        }
    }
    return TA_TEST_PASS;
}

/* TA_INDEX_MAX must bound startIdx/endIdx in EVERY backend, not just C
 * (issue #180). Without this, deleting the cap from java.rs, csharp.rs or
 * rust_lang.rs leaves every gate green: test_abstract.c's index-range gate
 * drives the in-process C library only, and no other driver sends an index
 * anywhere near the cap.
 *
 * SPANS ARE DELIBERATELY TINY. The servers size their output buffers
 * `endIdx - startIdx + 1` BEFORE dispatching, so the obvious probe
 * (startIdx=0, endIdx=TA_INDEX_MAX+1) would allocate 800MB per output on each
 * server and test the allocator rather than the guard. Every pair below spans
 * at most two elements while still being out of range.
 *
 * Two cases C covers that this cannot, by construction:
 *  - negative indices: JSON numbers reach the servers through unsigned parses,
 *    so a negative startIdx is not expressible over the wire.
 *  - endIdx == TA_INDEX_MAX accepted: proving it needs a call that gets PAST
 *    the range check, i.e. a real 800MB-per-array call. test_abstract.c reaches
 *    it in-process instead, via an out-of-range optional parameter.
 * What is left is exactly the part that can diverge silently: the two
 * rejections and the startIdx boundary.
 *
 * A backend missing the guard does not merely answer the wrong code — it
 * indexes an array of a few elements at ~1e8 and takes the server down. Both
 * outcomes fail here; only the diagnostic differs. */
typedef struct
{
    int         startIdx;
    int         endIdx;
    TA_RetCode  expected;
    const char *what;
    /* When non-NULL, appended to the request verbatim. Lets one table carry the
     * PARAMETER rejection beside the index ones: `--codegen` reached
     * TA_BAD_PARAM on no call at all in any language before this, so the one
     * code every backend routes its catch-all through was compared nowhere in
     * the default pipeline. (`--xlang-hash` does compare it, on the min-1 /
     * max+1 vector of every integer parameter — but it is not part of a plain
     * `--codegen` run, so the tier this step rerouted had no BadParam case
     * looking at it.) The census below is what made that visible. */
    const char *extraParams;
} XlangIndexRangeCase;

static ErrorNumber test_index_range_xlang(CodegenPipe *cp, const CodegenLanguage *lang,
                                          int langIndex,
                                          char *reqBuf, char *respBuf,
                                          int *nbRejectCases)
{
    static const XlangIndexRangeCase CASES[] = {
        { TA_INDEX_MAX+1, TA_INDEX_MAX+1, TA_OUT_OF_RANGE_START_INDEX,
          "startIdx > TA_INDEX_MAX", NULL },
        { TA_INDEX_MAX,   TA_INDEX_MAX+1, TA_OUT_OF_RANGE_END_INDEX,
          "endIdx > TA_INDEX_MAX", NULL },
        { 10,             9,              TA_OUT_OF_RANGE_END_INDEX,
          "endIdx < startIdx", NULL },
        { TA_INDEX_MAX,   TA_INDEX_MAX-1, TA_OUT_OF_RANGE_END_INDEX,
          "startIdx == TA_INDEX_MAX accepted", NULL },
        /* Valid indices, out-of-domain period: the catch-all, on a call every
         * backend has to reject the same way. `optInTimePeriod` is spelled
         * explicitly rather than left absent, because an absent field is a
         * different test in each server -- C and Java read 0, Rust substitutes
         * the documented default -- and this case is about the DOMAIN check, not
         * about what a missing field means. TA_AD takes no optional parameter and
         * is skipped. */
        { 0,              5,              TA_BAD_PARAM,
          "optInTimePeriod below its documented range", ",\"optInTimePeriod\":0" }
    };
    /* One per input shape: a single real array, a real array with several
     * outputs, and a full price bundle. The prologue is emitted from one
     * template, so this is about shapes, not about coverage of all 168. */
    static const char *const FUNCS[] = { "TA_SMA", "TA_BBANDS", "TA_AD" };
    static const int NB = 8;
    double data[8] = { 10.0, 11.0, 12.0, 11.5, 13.0, 12.5, 14.0, 13.5 };
    unsigned int f, c;

    for( f = 0; f < sizeof(FUNCS)/sizeof(FUNCS[0]); f++ )
    {
        for( c = 0; c < sizeof(CASES)/sizeof(CASES[0]); c++ )
        {
            const XlangIndexRangeCase *tc = &CASES[c];
            int rc, pos;

            /* A parameter case needs a parameter. TA_AD has none. */
            if( tc->extraParams != NULL && strcmp(FUNCS[f], "TA_AD") == 0 )
                continue;

            pos = codegen_appendf(reqBuf, JSON_BUF_SIZE, 0,
                    "{\"method\":\"%s\",\"params\":{\"startIdx\":%d,\"endIdx\":%d",
                    FUNCS[f], tc->startIdx, tc->endIdx);
            if( strcmp(FUNCS[f], "TA_AD") == 0 )
            {
                pos = codegen_appendf(reqBuf, JSON_BUF_SIZE, pos, ",\"inHigh\":");
                pos = json_write_double_array(reqBuf, JSON_BUF_SIZE, pos, data, NB, 0);
                pos = codegen_appendf(reqBuf, JSON_BUF_SIZE, pos, ",\"inLow\":");
                pos = json_write_double_array(reqBuf, JSON_BUF_SIZE, pos, data, NB, 0);
                pos = codegen_appendf(reqBuf, JSON_BUF_SIZE, pos, ",\"inClose\":");
                pos = json_write_double_array(reqBuf, JSON_BUF_SIZE, pos, data, NB, 0);
                pos = codegen_appendf(reqBuf, JSON_BUF_SIZE, pos, ",\"inVolume\":");
                pos = json_write_double_array(reqBuf, JSON_BUF_SIZE, pos, data, NB, 0);
            }
            else
            {
                pos = codegen_appendf(reqBuf, JSON_BUF_SIZE, pos, ",\"inReal\":");
                pos = json_write_double_array(reqBuf, JSON_BUF_SIZE, pos, data, NB, 0);
            }
            if( tc->extraParams != NULL )
            {
                pos = codegen_appendf(reqBuf, JSON_BUF_SIZE, pos, "%s", tc->extraParams);
                /* Counted because this is the one case that rejects in EVERY
                 * backend: a row that leaves the parameter absent rejects only
                 * where an absent field reads as 0, which Rust does not do. The
                 * ride's rejection floor takes its denominator from here, so
                 * deleting this case cannot quietly leave that leg with nothing
                 * to ride. */
                (*nbRejectCases)++;
            }
            codegen_appendf(reqBuf, JSON_BUF_SIZE, pos, "}}");

            if( codegen_pipe_call(cp, reqBuf, respBuf, JSON_BUF_SIZE) != TA_TEST_PASS
                || json_is_error(respBuf) )
            {
                printf("  INDEX RANGE XLANG [%s]: %s %s (startIdx=%d endIdx=%d) "
                       "call failed: %s\n",
                       lang->display, FUNCS[f], tc->what, tc->startIdx, tc->endIdx,
                       respBuf);
                return TA_INDEX_RANGE_XLANG_CALL_FAILED;
            }
            rc = json_get_int(respBuf, "retCode");
            /* This leg is where OUT_OF_RANGE_{START,END}_INDEX come from — the
             * census floor below would have nothing to stand on without it. */
            record_retcode(langIndex, rc);
            if( rc != (int)tc->expected )
            {
                printf("  INDEX RANGE XLANG [%s]: %s %s (startIdx=%d endIdx=%d) "
                       "returned %d, C returns %d\n",
                       lang->display, FUNCS[f], tc->what, tc->startIdx, tc->endIdx,
                       rc, (int)tc->expected);
                return TA_INDEX_RANGE_XLANG_MISMATCH;
            }
        }
    }
    return TA_TEST_PASS;
}

/* A request with no optInMAType asks for the function's own default. APO is
 * the probe because its default (EMA) is not the enum's zero (SMA), so a server
 * that reads an absent enum field as 0 answers with different values. */
static ErrorNumber test_absent_matype_xlang(CodegenPipe *cp, const CodegenLanguage *lang,
                                            char *reqBuf, char *respBuf)
{
    #define AM_NB   40
    #define AM_FAST 3
    #define AM_SLOW 8
    TA_Real in[AM_NB], want[AM_NB], sma[AM_NB], got[AM_NB];
    TA_Integer beg, nb, begSma, nbSma;
    int i, pos, rc, gotBeg, gotNb, parsed;

    for( i = 0; i < AM_NB; i++ )
        in[i] = 100.0 + 0.37 * (double)(i % 7) + 0.11 * (double)i;

    if( TA_APO( 0, AM_NB-1, in, AM_FAST, AM_SLOW, TA_MAType_DEFAULT, &beg, &nb, want ) != TA_SUCCESS
        || TA_APO( 0, AM_NB-1, in, AM_FAST, AM_SLOW, TA_MAType_SMA, &begSma, &nbSma, sma ) != TA_SUCCESS )
    {
        printf("  ABSENT MATYPE [%s]: in-process TA_APO failed\n", lang->display);
        return TA_ABSENT_MATYPE_CALL_FAILED;
    }
    if( nb < 1 || (beg == begSma && nb == nbSma && memcmp(want, sma, (size_t)nb * sizeof(TA_Real)) == 0) )
    {
        printf("  ABSENT MATYPE [%s]: APO's default is indistinguishable from SMA\n", lang->display);
        return TA_ABSENT_MATYPE_VACUOUS;
    }

    pos = codegen_appendf(reqBuf, JSON_BUF_SIZE, 0,
            "{\"method\":\"TA_APO\",\"params\":{\"startIdx\":0,\"endIdx\":%d,\"inReal\":", AM_NB-1);
    pos = json_write_double_array(reqBuf, JSON_BUF_SIZE, pos, in, AM_NB, 0);
    codegen_appendf(reqBuf, JSON_BUF_SIZE, pos,
            ",\"optInFastPeriod\":%d,\"optInSlowPeriod\":%d}}", AM_FAST, AM_SLOW);

    if( codegen_pipe_call(cp, reqBuf, respBuf, JSON_BUF_SIZE) != TA_TEST_PASS || json_is_error(respBuf) )
    {
        printf("  ABSENT MATYPE [%s]: call failed: %s\n", lang->display, respBuf);
        return TA_ABSENT_MATYPE_CALL_FAILED;
    }
    rc = json_get_int(respBuf, "retCode");
    gotBeg = json_get_int(respBuf, "outBegIdx");
    gotNb = json_get_int(respBuf, "outNBElement");
    parsed = json_get_double_array(respBuf, "outReal", got, AM_NB);
    if( rc != TA_SUCCESS || gotBeg != beg || gotNb != nb || parsed != nb )
    {
        printf("  ABSENT MATYPE [%s]: TA_APO without optInMAType returned rc=%d (%d,%d), "
               "not TA_MAType_DEFAULT's (%d,%d)\n",
               lang->display, rc, gotBeg, gotNb, (int)beg, (int)nb);
        return TA_ABSENT_MATYPE_MISMATCH;
    }
    for( i = 0; i < nb; i++ )
    {
        if( memcmp(&got[i], &want[i], sizeof(TA_Real)) != 0 )
        {
            printf("  ABSENT MATYPE [%s]: TA_APO without optInMAType, output %d is %.17g, "
                   "TA_MAType_DEFAULT gives %.17g\n", lang->display, i, got[i], want[i]);
            return TA_ABSENT_MATYPE_MISMATCH;
        }
    }
    return TA_TEST_PASS;
    #undef AM_NB
    #undef AM_FAST
    #undef AM_SLOW
}

/* set_unstable_period's set-all wildcard (id == TA_FUNC_UNST_ALL) must really
 * reach every function on every server (issue #144).
 *
 * Nothing proved that before: server_verify sends the wildcard exactly once, to
 * reset to *zero*, which a server that mishandles the sentinel answers
 * identically because its array is already zero. The Java server did mishandle
 * it — it sized `unstablePeriod` by the enum's length (a slot per sentinel) and
 * compared the wildcard against that length, so the id the driver sent landed in
 * an unread slot and "set all" was inert.
 *
 * ADOSC is the probe because it is the rare shape that can observe the server's
 * *stored* state: it carries no `unstablePeriod` request field of its own (so
 * the call cannot re-set what it is meant to read), yet its lookback is
 * TA_EMA_Lookback, which adds EMA's unstable period. The expected outBegIdx is
 * taken from the in-process C library under the same setting rather than
 * hardcoded, and the two legs are asserted to differ so a lookback that stopped
 * depending on the unstable period turns into a failure, not a silent pass. */
static ErrorNumber test_unstable_wildcard(CodegenPipe *cp, const CodegenLanguage *lang,
                                          char *reqBuf, char *respBuf)
{
    #define UW_NBBAR 60
    #define UW_FAST  3
    #define UW_SLOW  10
    TA_Real h[UW_NBBAR], l[UW_NBBAR], c[UW_NBBAR], v[UW_NBBAR];
    const int periods[2] = { 5, 0 };   /* non-zero first, then restore to zero */
    int expected[2];

    for( int i = 0; i < UW_NBBAR; i++ )
    {
        double base = 100.0 + (double)((i * 7) % 13);
        h[i] = base + 2.0;
        l[i] = base - 2.0;
        c[i] = base + 0.5;
        v[i] = 1000.0 + (double)((i * 3) % 17) * 10.0;
    }

    /* Non-vacuity: the probe is only meaningful if the two settings really do
     * move ADOSC's lookback in the C library. */
    for( int k = 0; k < 2; k++ )
    {
        TA_SetUnstablePeriod(TA_FUNC_UNST_ALL, (unsigned int)periods[k]);
        expected[k] = TA_ADOSC_Lookback(UW_FAST, UW_SLOW);
    }
    TA_SetUnstablePeriod(TA_FUNC_UNST_ALL, 0);
    if( expected[0] == expected[1] || expected[0] < 0 || expected[1] < 0 )
    {
        printf("  UNSTABLE WILDCARD [%s]: probe is vacuous — ADOSC lookback is %d for "
               "unstable %d and %d\n", lang->display, expected[0], periods[0], periods[1]);
        return TA_UNSTABLE_WILDCARD_VACUOUS;
    }

    for( int k = 0; k < 2; k++ )
    {
        codegen_appendf(reqBuf, JSON_BUF_SIZE, 0,
                "{\"method\":\"set_unstable_period\",\"params\":{\"id\":%d,\"period\":%d}}",
                (int)TA_FUNC_UNST_ALL, periods[k]);
        if( codegen_pipe_call(cp, reqBuf, respBuf, JSON_BUF_SIZE) != TA_TEST_PASS
            || json_is_error(respBuf) )
        {
            printf("  UNSTABLE WILDCARD [%s]: set_unstable_period(ALL, %d) failed: %s\n",
                   lang->display, periods[k], respBuf);
            return TA_UNSTABLE_WILDCARD_CALL_FAILED;
        }

        int pos = codegen_appendf(reqBuf, JSON_BUF_SIZE, 0,
                "{\"method\":\"TA_ADOSC\",\"params\":{\"startIdx\":0,\"endIdx\":%d,"
                "\"optInFastPeriod\":%d,\"optInSlowPeriod\":%d,\"inHigh\":",
                UW_NBBAR - 1, UW_FAST, UW_SLOW);
        pos = json_write_double_array(reqBuf, JSON_BUF_SIZE, pos, h, UW_NBBAR, 0);
        pos = codegen_appendf(reqBuf, JSON_BUF_SIZE, pos, ",\"inLow\":");
        pos = json_write_double_array(reqBuf, JSON_BUF_SIZE, pos, l, UW_NBBAR, 0);
        pos = codegen_appendf(reqBuf, JSON_BUF_SIZE, pos, ",\"inClose\":");
        pos = json_write_double_array(reqBuf, JSON_BUF_SIZE, pos, c, UW_NBBAR, 0);
        pos = codegen_appendf(reqBuf, JSON_BUF_SIZE, pos, ",\"inVolume\":");
        pos = json_write_double_array(reqBuf, JSON_BUF_SIZE, pos, v, UW_NBBAR, 0);
        codegen_appendf(reqBuf, JSON_BUF_SIZE, pos, "}}");

        if( codegen_pipe_call(cp, reqBuf, respBuf, JSON_BUF_SIZE) != TA_TEST_PASS
            || json_is_error(respBuf) )
        {
            printf("  UNSTABLE WILDCARD [%s]: TA_ADOSC call failed: %s\n",
                   lang->display, respBuf);
            return TA_UNSTABLE_WILDCARD_CALL_FAILED;
        }
        int rc     = json_get_int(respBuf, "retCode");
        int begIdx = json_get_int(respBuf, "outBegIdx");
        if( rc != (int)TA_SUCCESS || begIdx != expected[k] )
        {
            printf("  UNSTABLE WILDCARD [%s]: after set_unstable_period(ALL, %d), "
                   "ADOSC outBegIdx = %d (retCode %d) but C says %d — the wildcard did "
                   "not reach every function\n",
                   lang->display, periods[k], begIdx, rc, expected[k]);
            return TA_UNSTABLE_WILDCARD_MISMATCH;
        }
    }

    return TA_TEST_PASS;
    #undef UW_NBBAR
    #undef UW_FAST
    #undef UW_SLOW
}

/* The unstable period's VALUE domain, held identical on every server (#186).
 *
 * The wildcard probe above proves a legal period reaches every function; this
 * proves an illegal one reaches none of them. Until #186 the four backends
 * disagreed outright — C bounded the value, Java bounded only the low end, Rust
 * bounded nothing and took a signed parameter, C# had no setter at all — and no
 * cross-language run could see it, because every period the harness had ever
 * sent was legal.
 *
 * Three things are asserted, in the order that makes each one non-vacuous:
 *   1. TA_INDEX_MAX itself is ACCEPTED. Without this the whole check passes
 *      against a server that rejects everything, and a guard tightened by one
 *      ships unnoticed.
 *   2. TA_INDEX_MAX + 1 and 2^31-1 are REJECTED, on the single-id path and on
 *      the set-all wildcard alike.
 *   3. A rejected call WROTE NOTHING. This is the half an "it errored" check
 *      cannot see, and the half C's own test pins (test_internals.c). ADOSC is
 *      the probe for the same reason the wildcard test uses it: it carries no
 *      `unstablePeriod` request field, so the call cannot re-set what it reads,
 *      yet its lookback is TA_EMA_Lookback and so moves with EMA's period. */
static ErrorNumber test_unstable_bounds(CodegenPipe *cp, const CodegenLanguage *lang,
                                        char *reqBuf, char *respBuf)
{
    #define UB_NBBAR 60
    #define UB_FAST  3
    #define UB_SLOW  10
    TA_Real h[UB_NBBAR], l[UB_NBBAR], c[UB_NBBAR], v[UB_NBBAR];
    /* Values every backend must refuse. TA_INDEX_MAX+1 is the first one past the
     * ceiling; 2^31-1 is the value that overflowed the lookback negative; the
     * two offsets sit beside the Auto levels and name none. */
    const long long rejects[4] = { (long long)TA_INDEX_MAX + 1, 2147483647LL,
                                   (long long)TA_INDEX_MAX + 5, (long long)TA_INDEX_MAX + 9 };
    const int ids[2] = { (int)TA_FUNC_UNST_EMA, (int)TA_FUNC_UNST_ALL };
    const int marker = 4;   /* the good value a rejected call must not disturb */
    int expected, i, k, r;

    for( i = 0; i < UB_NBBAR; i++ )
    {
        double base = 100.0 + (double)((i * 7) % 13);
        h[i] = base + 2.0;
        l[i] = base - 2.0;
        c[i] = base + 0.5;
        v[i] = 1000.0 + (double)((i * 3) % 17) * 10.0;
    }

    /* (1) The ceiling is a bound, not an off-by-one: TA_INDEX_MAX is legal. */
    for( k = 0; k < 2; k++ )
    {
        codegen_appendf(reqBuf, JSON_BUF_SIZE, 0,
                "{\"method\":\"set_unstable_period\",\"params\":{\"id\":%d,\"period\":%d}}",
                ids[k], (int)TA_INDEX_MAX);
        if( codegen_pipe_call(cp, reqBuf, respBuf, JSON_BUF_SIZE) != TA_TEST_PASS
            || json_is_error(respBuf) )
        {
            printf("  UNSTABLE BOUND [%s]: id %d rejected the TA_INDEX_MAX ceiling (%d), "
                   "which C accepts: %s\n", lang->display, ids[k], (int)TA_INDEX_MAX, respBuf);
            return TA_UNSTABLE_BOUND_CEILING;
        }
    }

    /* Above the ceiling the Auto levels, and only they, are values. */
    for( k = 0; k < 2; k++ )
    {
        codegen_appendf(reqBuf, JSON_BUF_SIZE, 0,
                "{\"method\":\"set_unstable_period\",\"params\":{\"id\":%d,\"period\":%u}}",
                ids[k], k == 0 ? TA_UNSTABLE_AUTO_PREC_4 : TA_UNSTABLE_AUTO_PREC_8);
        if( codegen_pipe_call(cp, reqBuf, respBuf, JSON_BUF_SIZE) != TA_TEST_PASS
            || json_is_error(respBuf) )
        {
            printf("  UNSTABLE BOUND [%s]: id %d rejected an Auto level, which C accepts: %s\n",
                   lang->display, ids[k], respBuf);
            return TA_UNSTABLE_BOUND_CEILING;
        }
    }

    /* Park a known-good value so step (3) has something to observe. */
    codegen_appendf(reqBuf, JSON_BUF_SIZE, 0,
            "{\"method\":\"set_unstable_period\",\"params\":{\"id\":%d,\"period\":%d}}",
            (int)TA_FUNC_UNST_ALL, marker);
    if( codegen_pipe_call(cp, reqBuf, respBuf, JSON_BUF_SIZE) != TA_TEST_PASS
        || json_is_error(respBuf) )
    {
        printf("  UNSTABLE BOUND [%s]: could not park the marker period: %s\n",
               lang->display, respBuf);
        return TA_UNSTABLE_BOUND_CEILING;
    }

    TA_SetUnstablePeriod(TA_FUNC_UNST_ALL, (unsigned int)marker);
    expected = TA_ADOSC_Lookback(UB_FAST, UB_SLOW);
    TA_SetUnstablePeriod(TA_FUNC_UNST_ALL, 0);

    /* (2) and (3): each out-of-range value is refused, and leaves the marker. */
    for( r = 0; r < 4; r++ )
    {
        for( k = 0; k < 2; k++ )
        {
            codegen_appendf(reqBuf, JSON_BUF_SIZE, 0,
                    "{\"method\":\"set_unstable_period\",\"params\":{\"id\":%d,\"period\":%lld}}",
                    ids[k], rejects[r]);
            if( codegen_pipe_call(cp, reqBuf, respBuf, JSON_BUF_SIZE) != TA_TEST_PASS )
            {
                printf("  UNSTABLE BOUND [%s]: transport failed for id %d period %lld\n",
                       lang->display, ids[k], rejects[r]);
                return TA_UNSTABLE_BOUND_NOT_REJECTED;
            }
            if( !json_is_error(respBuf) )
            {
                printf("  UNSTABLE BOUND [%s]: id %d ACCEPTED period %lld, which C rejects "
                       "with TA_BAD_PARAM: %s\n",
                       lang->display, ids[k], rejects[r], respBuf);
                return TA_UNSTABLE_BOUND_NOT_REJECTED;
            }

            /* The rejected call must not have written. */
            int pos = codegen_appendf(reqBuf, JSON_BUF_SIZE, 0,
                    "{\"method\":\"TA_ADOSC\",\"params\":{\"startIdx\":0,\"endIdx\":%d,"
                    "\"optInFastPeriod\":%d,\"optInSlowPeriod\":%d,\"inHigh\":",
                    UB_NBBAR - 1, UB_FAST, UB_SLOW);
            pos = json_write_double_array(reqBuf, JSON_BUF_SIZE, pos, h, UB_NBBAR, 0);
            pos = codegen_appendf(reqBuf, JSON_BUF_SIZE, pos, ",\"inLow\":");
            pos = json_write_double_array(reqBuf, JSON_BUF_SIZE, pos, l, UB_NBBAR, 0);
            pos = codegen_appendf(reqBuf, JSON_BUF_SIZE, pos, ",\"inClose\":");
            pos = json_write_double_array(reqBuf, JSON_BUF_SIZE, pos, c, UB_NBBAR, 0);
            pos = codegen_appendf(reqBuf, JSON_BUF_SIZE, pos, ",\"inVolume\":");
            pos = json_write_double_array(reqBuf, JSON_BUF_SIZE, pos, v, UB_NBBAR, 0);
            codegen_appendf(reqBuf, JSON_BUF_SIZE, pos, "}}");

            if( codegen_pipe_call(cp, reqBuf, respBuf, JSON_BUF_SIZE) != TA_TEST_PASS
                || json_is_error(respBuf) )
            {
                printf("  UNSTABLE BOUND [%s]: TA_ADOSC call failed after a rejected "
                       "period: %s\n", lang->display, respBuf);
                return TA_UNSTABLE_BOUND_WROTE_ANYWAY;
            }
            if( json_get_int(respBuf, "outBegIdx") != expected )
            {
                printf("  UNSTABLE BOUND [%s]: id %d period %lld was refused but still "
                       "changed the stored state — ADOSC outBegIdx = %d, expected %d "
                       "(the marker %d)\n",
                       lang->display, ids[k], rejects[r],
                       json_get_int(respBuf, "outBegIdx"), expected, marker);
                return TA_UNSTABLE_BOUND_WROTE_ANYWAY;
            }
        }
    }

    /* Leave the server as we found it. */
    codegen_appendf(reqBuf, JSON_BUF_SIZE, 0,
            "{\"method\":\"set_unstable_period\",\"params\":{\"id\":%d,\"period\":0}}",
            (int)TA_FUNC_UNST_ALL);
    codegen_pipe_call(cp, reqBuf, respBuf, JSON_BUF_SIZE);

    return TA_TEST_PASS;
    #undef UB_NBBAR
    #undef UB_FAST
    #undef UB_SLOW
}

/* Fuzz-port self-check for stream-capable servers (capability-gated): a
 * server that PORTS fuzz_gen (every one but C) must reproduce the driver's
 * inputs byte-identically, or every stream leg silently exercises different
 * data. The C server compiles fuzz_data.h directly and answers no
 * fuzz_in_hash. Any other server must check every shape: one that answers
 * none is a port nothing verifies, and its stream legs stay self-consistent
 * on whatever it generates. Returns the number of failed shapes (0 = port
 * bit-identical, or the C server). */
#ifndef FUZZ_MAXN
#define FUZZ_MAXN 256   /* bars per config (kept equal to the fuzz section's define) */
#endif
static unsigned long long xlang_in_hash_local(int shape, int seed, int n);
static unsigned long long xlang_parse_hash(const char *resp, const char *field, int *present);
static int stream_fuzz_port_selfcheck(CodegenPipe *cp, const CodegenLanguage *lang,
                                      char *requestBuf, char *responseBuf)
{
    int fuzzChecked = 0, fuzzFails = 0, shape;
    int n = 240;
    if( n > FUZZ_MAXN ) n = FUZZ_MAXN;
    for( shape = 0; shape < FUZZ_NSHAPES; shape++ )
    {
        int present = 0;
        unsigned long long ih;
        codegen_appendf(requestBuf, JSON_BUF_SIZE, 0,
                "{\"method\":\"fuzz_in_hash\",\"params\":{"
                "\"gen_shape\":%d,\"gen_seed\":7,\"gen_n\":%d}}", shape, n);
        if( codegen_pipe_call(cp, requestBuf, responseBuf, JSON_BUF_SIZE) != TA_TEST_PASS )
            break;
        ih = xlang_parse_hash(responseBuf, "in_hash", &present);
        if( !present ) break;
        fuzzChecked++;
        if( ih != xlang_in_hash_local(shape, 7, n) )
        {
            printf("  STREAM FUZZ PORT MISMATCH shape=%d (server fuzz_gen != C)\n", shape);
            fuzzFails++;
        }
    }
    if( fuzzChecked > 0 )
        printf("  Fuzz-port self-check: %d/%d shapes bit-identical\n",
               fuzzChecked - fuzzFails, fuzzChecked);
    if( strcmp(lang->name, "c") != 0 && fuzzChecked < FUZZ_NSHAPES )
    {
        printf("  STREAM FUZZ PORT UNCHECKED [%s]: fuzz_in_hash answered %d of %d "
               "shapes; every stream leg would run on unverified inputs\n",
               lang->display, fuzzChecked, FUZZ_NSHAPES);
        fuzzFails += FUZZ_NSHAPES - fuzzChecked;
    }
    return fuzzFails;
}

/* Java is the one backend whose server carries its OWN copy of the shipped
 * Core -- spliced from the fragments -- so it is the only one that can measure a
 * different text than the library ships (#322). Both artifacts are stamped with
 * a digest of the generated method text at generate time; equal means the pair
 * came from a single generate. Asked over the WIRE rather than compared on disk,
 * because that is what a stale class directory is still visible through.
 *
 * Counted, not merely compared: a server that answered nothing would otherwise
 * read exactly like a server that agreed. */
static long g_gencodeDigestChecked = 0;
/* Set from the language loop, NOT from the check: a gutted check then leaves the
   floor below unsatisfied instead of quietly satisfying it. */
static int g_gencodeDigestEligible = 0;

static int codegen_json_get_string( const char *json, const char *field,
                                    char *out, int outSize )
{
   char key[64];
   const char *p, *q;
   int n;

   (void)snprintf( key, sizeof(key), "\"%s\"", field );
   p = strstr( json, key );
   if( !p ) return 0;
   p = strchr( p + strlen(key), ':' );
   if( !p ) return 0;
   p = strchr( p, '"' );
   if( !p ) return 0;
   p++;
   q = strchr( p, '"' );
   if( !q ) return 0;
   n = (int)(q - p);
   if( n >= outSize ) n = outSize - 1;
   memcpy( out, p, (size_t)n );
   out[n] = '\0';
   return 1;
}

static ErrorNumber codegen_check_gencode_digest( CodegenPipe *cp, const CodegenLanguage *lang )
{
   char req[64], resp[1024];
   char spliced[64], shipped[64];

   /* Every other server compiles or links the shipped artifact, so it has no
      second text that could drift and no stamp to answer with. */
   if( strcmp( lang->name, "java" ) != 0 ) return TA_TEST_PASS;

   (void)snprintf( req, sizeof(req), "{\"method\":\"gencode_digest\"}" );
   if( codegen_pipe_call( cp, req, resp, (int)sizeof(resp) ) != TA_TEST_PASS
       || !codegen_json_get_string( resp, "spliced", spliced, (int)sizeof(spliced) )
       || !codegen_json_get_string( resp, "shipped", shipped, (int)sizeof(shipped) ) )
   {
      printf( "\nCODEGEN FAILED: the %s server did not answer gencode_digest — it\n"
              "  predates the build-stamp gate, so nothing here can tell whether it is\n"
              "  running the shipped library or an older copy of it (#322).\n"
              "  Recover with:  scripts/build.py servers\n",
              lang->display );
      return TA_CODEGEN_GENCODE_DIGEST_SKEW;
   }

   if( strcmp( spliced, shipped ) != 0 )
   {
      printf( "\nCODEGEN FAILED: the %s server is NOT running the shipped library.\n"
              "  spliced into the server: %s\n"
              "  shipped in Core.java:    %s\n"
              "  The two came from different generate runs, so every value this\n"
              "  language reports would describe code that is not what ships (#322).\n"
              "  Recover with:  scripts/build.py generate && scripts/build.py servers\n"
              "  (a `generate --func=<NAME>` run deliberately skips the shipped\n"
              "   Core.java, which is how the two part.)\n",
              lang->display, spliced, shipped );
      return TA_CODEGEN_GENCODE_DIGEST_SKEW;
   }

   g_gencodeDigestChecked++;
   return TA_TEST_PASS;
}

/* What each language's library reports about itself, asked before any function
 * request: afterwards the C server's loops have loaded their own routines.
 *
 * A common key is asked of every server, against values stated here per
 * language. Only C has a TA_Initialize, and only C and Rust a kernel; the C server
 * is this library in another process, which has called TA_Initialize once, and
 * ta_regtest held its own kernel answer to the platform before any function ran.
 * A backend's own key is asked of that backend alone, and held to 0..max.
 */
static long g_runtimeInfoChecked = 0;

static const char *codegen_backend_name( const char *langName )
{
   return strcmp( langName, "tswasm" ) == 0 ? "ts" : langName;
}

/* 0 for a common key this check states no C value for. */
static int codegen_runtime_info_want( const char *key, const char *lang, int *want )
{
   *want = 0;
   if( strcmp( key, "vmath.transcendental" ) == 0 && codegen_lang_has_vmath_kernel( lang ) )
      return TA_GetRuntimeInfo( key, want ) == TA_SUCCESS;
   if( strcmp( lang, "c" ) != 0 ) return 1;
   if( strcmp( key, "count.initialize" ) == 0 ) { *want = 1; return 1; }
   return strcmp( key, "count.shutdown" ) == 0;
}

static ErrorNumber codegen_ask_runtime_info( CodegenPipe *cp, const CodegenLanguage *lang, const char *key,
                                             int wantCode, int minValue, int maxValue )
{
   char req[128], resp[256];
   ErrorNumber errNb;
   int value;

   (void)snprintf( req, sizeof(req), "{\"method\":\"TA_GetRuntimeInfo\",\"params\":{\"key\":\"%s\"}}", key );
   errNb = codegen_pipe_call( cp, req, resp, (int)sizeof(resp) );
   if( errNb != TA_TEST_PASS )
   {
      printf( "\nCODEGEN FAILED: the %s server did not answer TA_GetRuntimeInfo( \"%s\" )\n",
              lang->display, key );
      return errNb;
   }
   value = json_get_int( resp, "value" );
   if( !strstr( resp, "\"retCode\":" ) || !strstr( resp, "\"value\":" )
       || json_get_int( resp, "retCode" ) != wantCode
       || value < minValue || value > maxValue )
   {
      printf( "\nCODEGEN FAILED: the %s server answers TA_GetRuntimeInfo( \"%s\" ) with\n"
              "  %s\n  want retCode %d and a value in %d..%d\n",
              lang->display, key, resp, wantCode, minValue, maxValue );
      return TA_CODEGEN_RUNTIME_INFO;
   }
   return TA_TEST_PASS;
}

static ErrorNumber codegen_check_runtime_info( CodegenPipe *cp, const CodegenLanguage *lang )
{
   const char *backend = codegen_backend_name( lang->name );
   unsigned int i, j;
   ErrorNumber errNb;

   for( i = 0; i < sizeof(TA_RUNTIME_INFO_KEYS)/sizeof(TA_RUNTIME_INFO_KEYS[0]); i++ )
   {
      const RuntimeInfoKeyRow *row = &TA_RUNTIME_INFO_KEYS[i];
      int want;

      if( row->backend[0] == '\0' )
      {
         if( !codegen_runtime_info_want( row->key, lang->name, &want ) )
         {
            printf( "\nCODEGEN FAILED: no value is stated here for the common key \"%s\" in %s\n",
                    row->key, lang->display );
            return TA_CODEGEN_RUNTIME_INFO;
         }
         errNb = codegen_ask_runtime_info( cp, lang, row->key, (int)TA_SUCCESS, want, want );
      }
      else
      {
         for( j = 0; j < NUM_LANGUAGES; j++ )
            if( strcmp( codegen_backend_name( ALL_LANGUAGES[j].name ), row->backend ) == 0 ) break;
         if( j == NUM_LANGUAGES )
         {
            printf( "\nCODEGEN FAILED: the runtime info key \"%s\" belongs to \"%s\", which no server is\n",
                    row->key, row->backend );
            return TA_CODEGEN_RUNTIME_INFO;
         }
         if( strcmp( row->backend, backend ) != 0 ) continue;
         errNb = codegen_ask_runtime_info( cp, lang, row->key, (int)TA_SUCCESS, 0, row->max );
      }
      if( errNb != TA_TEST_PASS ) return errNb;
   }

   errNb = codegen_ask_runtime_info( cp, lang, "vmath", (int)TA_BAD_PARAM, 0, 0 );
   if( errNb != TA_TEST_PASS ) return errNb;

   g_runtimeInfoChecked++;
   return TA_TEST_PASS;
}

static ErrorNumber test_codegen_for_language(
    const CodegenLanguage *lang,
    int langIndex,
    const TA_History *history,
    const char *functionFilter)
{
    CodegenPipe cp;
    ErrorNumber errNb;

    printf("\n");
    printf("Codegen verification: %s\n", lang->display);
    printf("---------------------------------------------\n");

    if( strcmp(lang->name, "java") == 0 ) g_gencodeDigestEligible = 1;

    errNb = codegen_pipe_open(&cp, lang->argv);
    if( errNb != TA_TEST_PASS )
    {
        printf("FAILED: Cannot start %s server", lang->display);
        if( strcmp(lang->name, "rust") == 0 )
            printf(" (is ./ta_codegen built?)");
        else
            printf(" (run: ta_codegen build --backend=%s)", codegen_backend_name(lang->name));
        printf("\n");
        return errNb;
    }

    /* Before anything is measured: prove this server IS the shipped library. */
    errNb = codegen_check_gencode_digest(&cp, lang);
    if( errNb != TA_TEST_PASS )
    {
        codegen_pipe_close(&cp);
        return errNb;
    }

    errNb = codegen_check_runtime_info(&cp, lang);
    if( errNb != TA_TEST_PASS )
    {
        codegen_pipe_close(&cp);
        return errNb;
    }

    /* Allocate reusable JSON buffers */
    char *requestBuf = malloc(JSON_BUF_SIZE);
    char *responseBuf = malloc(JSON_BUF_SIZE);
    if( !requestBuf || !responseBuf )
    {
        free(requestBuf);
        free(responseBuf);
        codegen_pipe_close(&cp);
        return TA_CODEGEN_ALLOC_FAILED;
    }

    /* Use TA_ForEachFunc to iterate all functions */
    ForEachFuncContext ctx;
    int idxRejectCases = 0;
    memset(&ctx, 0, sizeof(ctx));
    codegen_ride_reset();
    ctx.history        = history;
    ctx.functionFilter = functionFilter;
    ctx.cp             = &cp;
    ctx.requestBuf     = requestBuf;
    ctx.responseBuf    = responseBuf;
    ctx.error          = TA_TEST_PASS;
    ctx.passed         = 0;
    ctx.failed         = 0;
    ctx.skipped        = 0;
    ctx.nbIntInputSkipNames = 0;
    ctx.langIndex      = langIndex;
    ctx.lang           = lang;

    TA_ForEachFunc(test_one_function, &ctx);

    /* Cross-language boolean-builtin parity (IS_ZERO family) vs the in-process
     * C macro. */
    if( ctx.error == TA_TEST_PASS )
    {
        ErrorNumber predErr = test_predicate_parity(&cp, lang, requestBuf, responseBuf);
        if( predErr != TA_TEST_PASS )
        {
            ctx.error = predErr;
            ctx.failed++;
        }
    }

    /* TA_INDEX_MAX bounds startIdx/endIdx in this backend too (#180); the
     * expectation comes from the in-process C contract. */
    if( ctx.error == TA_TEST_PASS )
    {
        ErrorNumber idxErr = test_index_range_xlang(&cp, lang, langIndex, requestBuf, responseBuf,
                                                    &idxRejectCases);
        if( idxErr != TA_TEST_PASS )
        {
            ctx.error = idxErr;
            ctx.failed++;
        }
    }

    if( ctx.error == TA_TEST_PASS )
    {
        ErrorNumber amErr = test_absent_matype_xlang(&cp, lang, requestBuf, responseBuf);
        if( amErr != TA_TEST_PASS )
        {
            ctx.error = amErr;
            ctx.failed++;
        }
    }

    /* set_unstable_period's set-all wildcard actually reaches every function
     * (#144). Leaves the server back at all-zeros for the passes below. */
    if( ctx.error == TA_TEST_PASS )
    {
        ErrorNumber unstErr = test_unstable_wildcard(&cp, lang, requestBuf, responseBuf);
        if( unstErr != TA_TEST_PASS )
        {
            ctx.error = unstErr;
            ctx.failed++;
        }
    }

    /* The value domain that wildcard leaves untested: TA_INDEX_MAX accepted,
     * anything above it refused with no write, on every server (#186). Also
     * leaves the server back at all-zeros. */
    if( ctx.error == TA_TEST_PASS )
    {
        ErrorNumber boundErr = test_unstable_bounds(&cp, lang, requestBuf, responseBuf);
        if( boundErr != TA_TEST_PASS )
        {
            ctx.error = boundErr;
            ctx.failed++;
        }
    }

    /* Parameter sweep: broaden the comparison beyond the default and
     * large-period points (see sweep_one_function). */
    if( ctx.error == TA_TEST_PASS )
    {
        ctx.sweepVariants  = 0;
        ctx.sweepFunctions = 0;
        ctx.sweepEmaFunctions = 0;
        ctx.sweepEmaMoved = 0;
        TA_ForEachFunc(sweep_one_function, &ctx);

        /* Vacuity floor. A sweep MISMATCH is already loud (SWEEP FAIL, nonzero
         * exit); this catches the opposite: every guard in sweep_one_function
         * `return`s without failing, so a broken enumeration would print "0
         * variants" and pass. Skipped under --function, where sweeping one
         * function, or none, is the intent. */
        if( ctx.error == TA_TEST_PASS && ctx.functionFilter == NULL
            && (ctx.sweepFunctions <= 0 || ctx.sweepVariants <= 0
                || ctx.sweepEmaFunctions <= 0 || ctx.sweepEmaMoved <= 0) )
        {
            printf("SWEEP VACUOUS: %d variants across %d functions, %d function(s) "
                   "under FIRST_BAR_SEED with %lld moved variant(s) — an unfiltered "
                   "sweep must verify something\n",
                   ctx.sweepVariants, ctx.sweepFunctions, ctx.sweepEmaFunctions,
                   ctx.sweepEmaMoved);
            ctx.error = TA_CODEGEN_SWEEP_VACUOUS;
            ctx.failed++;
        }
    }

    /* Stream verification: batch-vs-stream bitwise, computed in-server.
     * Capability probe first: only a server implementing stream_verify
     * answers an unknown-function probe with "not_streamable"; anything
     * else (unknown method, loose foreign dispatch) would misfire on the
     * real requests, so the pass is skipped for that server. */
    /* Streams are the ./js ones in both TypeScript entries; "ts" verifies them. */
    if( ctx.error == TA_TEST_PASS && strcmp(lang->name, "tswasm") == 0 )
        printf("  Stream verify: not run (the default entry's streams are ts's)\n");
    else if( ctx.error == TA_TEST_PASS )
    {
        ErrorNumber probeErr;
        codegen_appendf(requestBuf, JSON_BUF_SIZE, 0,
                "{\"method\":\"stream_verify\",\"params\":{\"funcName\":\"TA_STREAM_PROBE\","
                "\"gen_shape\":0,\"gen_seed\":1,\"gen_n\":2,\"unstablePeriod\":0}}");
        probeErr = codegen_pipe_call(&cp, requestBuf, responseBuf, JSON_BUF_SIZE);
        if( probeErr == TA_TEST_PASS && strstr(responseBuf, "not_streamable") )
        {
            if( stream_fuzz_port_selfcheck(&cp, lang, requestBuf, responseBuf) > 0 )
                ctx.error = TA_CODEGEN_OUTPUT_MISMATCH;
            ctx.streamFunctions     = 0;
            ctx.streamLegs          = 0;
            ctx.streamSkipped       = 0;
            ctx.streamRejectArms    = 0;
            ctx.streamFillFunctions = 0;
            ctx.streamAutoFillBars[0] = ctx.streamAutoFillBars[1] = 0;
            ctx.streamPeekFunctions = 0;
            ctx.streamPeekProbes = 0;
            ctx.streamPeekRepFunctions = 0;
            ctx.streamPeekRepProbes = 0;
            ctx.streamStateFunctions = 0;
            ctx.streamStateLegs     = 0;
            ctx.streamRangeFunctions = 0;
            ctx.streamRangeLegs     = 0;
            ctx.streamRangeSites    = 0;
            ctx.streamRangeSitesAll = 0;
            ctx.streamCloneFunctions = 0;
            ctx.streamCloneLegs     = 0;
            ctx.streamValueFunctions = 0;
            ctx.streamValueLegs     = 0;
            ctx.streamNonGe1Functions = 0;
            ctx.streamRangeMinLegs  = 0;
            ctx.streamBenign        = 0;
            ctx.streamVmath         = 0;
            TA_ForEachFunc(stream_one_function, &ctx);
            /* Every floor below is a ratio to streamFunctions or is skipped at
             * zero, so a server that passed the probe and then streamed nothing
             * would read green on all of them. */
            if( ctx.error == TA_TEST_PASS && ctx.functionFilter == NULL &&
                ctx.streamFunctions == 0 )
            {
                printf("STREAM VACUOUS: the %s server answered the stream probe but "
                       "streamed 0 functions on an unfiltered run\n", lang->name);
                ctx.error = TA_CODEGEN_STREAM_MISMATCH;
            }
            /* Coverage ratchet: every function with a server stream must ALSO
             * verify OpenAndFill (the emit side and this verify side both gate on
             * the same has_open_and_fill, so they cannot desync silently — but if
             * a future tier stops emitting OpenAndFill, that function still streams
             * and passes the legs floor while emitting no fill leg. This floor
             * fails loudly the moment fill coverage drops below stream coverage,
             * the OpenAndFill analogue of the legs<=0 STREAM VACUOUS floor. */
            if( ctx.error == TA_TEST_PASS &&
                ctx.streamFillFunctions != ctx.streamFunctions )
            {
                printf("STREAM FILL VACUOUS: only %d of %d streaming functions "
                       "verified OpenAndFill — every streamable function must also "
                       "gate-verify its fill array\n",
                       ctx.streamFillFunctions, ctx.streamFunctions);
                ctx.error = TA_CODEGEN_STREAM_MISMATCH;
            }
            if( ctx.error == TA_TEST_PASS && ctx.functionFilter == NULL && ctx.streamFunctions > 0
                && (ctx.streamEmaFunctions == 0 || ctx.streamEmaLegs == 0 || ctx.streamEmaDigests == 0) )
            {
                printf("STREAM EMA VARIATION VACUOUS: %d function(s), %lld request(s) under "
                       "FIRST_BAR_SEED, %lld batch digest(s) compared\n", ctx.streamEmaFunctions,
                       ctx.streamEmaLegs, ctx.streamEmaDigests);
                ctx.error = TA_CODEGEN_STREAM_MISMATCH;
            }
            /* An Auto lookback longer than the series compares nothing. */
            printf("  stream under Auto levels (#492): %lld / %lld output bar(s) compared "
                   "past a moved first bar\n",
                   ctx.streamAutoFillBars[0], ctx.streamAutoFillBars[1]);
            if( ctx.error == TA_TEST_PASS && ctx.functionFilter == NULL && ctx.streamFunctions > 0 &&
                ( ctx.streamAutoFillBars[0] < 40000 || ctx.streamAutoFillBars[1] < 30000 ) )
            {
                printf("STREAM AUTO VACUOUS: %lld / %lld output bar(s) compared under the two "
                       "Auto unstable levels\n",
                       ctx.streamAutoFillBars[0], ctx.streamAutoFillBars[1]);
                ctx.error = TA_CODEGEN_STREAM_MISMATCH;
            }
            /* Shape floor: the variant->shape mapping is three coupled
             * literals (STREAM_NVARIANT, the `variant >= N` leg, the `variant
             * - N` offset), and #240 was a drift in exactly those that left
             * MONO_UP requested by nobody with every gate green. Nothing else
             * observes a shape that is never asked for. Filtered runs cover
             * fewer functions but the mapping is per-variant, so this holds
             * there too. */
            if( ctx.error == TA_TEST_PASS && ctx.streamFunctions > 0 )
            {
                int sh;
                for( sh = 0; sh < FUZZ_NSHAPES; sh++ )
                {
                    if( !g_streamShapeSeen[sh] )
                    {
                        printf("STREAM SHAPE VACUOUS: fuzz shape %d of %d was "
                               "never requested — the variant->shape mapping "
                               "no longer covers every shape\n",
                               sh, (int)FUZZ_NSHAPES);
                        ctx.error = TA_CODEGEN_STREAM_MISMATCH;
                    }
                }
            }
            /* The same ratchet for the state-equivalence leg (#240). The
             * comparators are generated from the state struct itself and drop
             * out as a SET when a sub-handle's callee loses its own, so a
             * quietly shrinking set is the failure mode to catch; on the
             * languages that do not emit the leg the count is 0 and the floor
             * is the language's own (0 == not offered), never a partial. */
            if( ctx.error == TA_TEST_PASS &&
                ctx.streamStateFunctions != 0 &&
                ctx.streamStateFunctions != ctx.streamFunctions )
            {
                printf("STREAM STATE PARTIAL: only %d of %d streaming functions "
                       "compared handle state — the generated comparator set has "
                       "shrunk (a sub-handle callee lost its comparator, or a new "
                       "state field has no rule)\n",
                       ctx.streamStateFunctions, ctx.streamFunctions);
                ctx.error = TA_CODEGEN_STREAM_MISMATCH;
            }
            /* `streamFunctions != 0` first: a --function filter that legitimately
             * selects zero streaming functions (the hand-written PERIOD1/BOUNDARY
             * group, run alone) must read as nothing-to-check, not as the leg
             * silently not firing -- unlike the PARTIAL check above, this one has
             * no ratio to fall back on when the denominator itself is zero. */
            if( ctx.error == TA_TEST_PASS && ctx.streamFunctions != 0 &&
                ctx.streamStateFunctions == 0 &&
                codegen_lang_has_stream_state_probe(lang->name) )
            {
                printf("STREAM STATE VACUOUS: the %s server offers the "
                       "state-equivalence leg but reported it for 0 of %d "
                       "streaming functions\n", lang->name, ctx.streamFunctions);
                ctx.error = TA_CODEGEN_STREAM_MISMATCH;
            }
            if( ctx.error == TA_TEST_PASS && ctx.streamValueFunctions > 0 &&
                ctx.streamValueFunctions != ctx.streamFunctions )
            {
                printf("STREAM VALUE VACUOUS: only %d of %d streaming functions probed "
                       "their Value accessor\n",
                       ctx.streamValueFunctions, ctx.streamFunctions);
                ctx.error = TA_CODEGEN_STREAM_MISMATCH;
            }
            /* The range-minimum vectors' own floor: the vectors they are
             * appended to meet every count above whether or not one ran. */
            if( ctx.error == TA_TEST_PASS && ctx.streamNonGe1Functions > 0 &&
                ctx.streamRangeMinLegs == 0 )
            {
                printf("STREAM RANGE-MIN VACUOUS: %d streaming function(s) have a "
                       "delay-line tap that may be 0 bars deep, and no value leg "
                       "compared on a range-minimum vector\n",
                       ctx.streamNonGe1Functions);
                ctx.error = TA_CODEGEN_STREAM_MISMATCH;
            }
            /* 0 is legal here: scripts/synth_gate.py is what requires more. */
            if( ctx.streamFunctions != 0 )
                printf("  range-minimum vectors: %d function(s), %lld leg(s) compared\n",
                       ctx.streamNonGe1Functions, ctx.streamRangeMinLegs);
            /* Ride-along floors. Two numerators, one per leg: a single
             * combined floor passes while either leg is dead, which is how the
             * OpenAndFill compare stayed green across 178 functions.
             * rideResponses == 0 means the server does not offer the check at
             * all (a pre-feature build) -- that is a skip, and
             * the language table below is what makes a MISSING server loud. */
            if( ctx.error == TA_TEST_PASS && ctx.rideResponses > 0 &&
                ctx.rideOpenFunctions + ctx.rideSkipFunctions != ctx.rideEligible )
            {
                printf("RIDE VACUOUS: %d of %d streaming functions compared a bar "
                       "through Open+Update and %d declined -- the two must "
                       "account for every eligible function\n",
                       ctx.rideOpenFunctions, ctx.rideEligible, ctx.rideSkipFunctions);
                ctx.error = TA_CODEGEN_RIDE_VACUOUS;
            }
            if( ctx.error == TA_TEST_PASS && ctx.rideResponses > 0 &&
                ctx.rideFillFunctions != ctx.rideOpenFunctions )
            {
                printf("RIDE FILL VACUOUS: %d of %d functions that compared bars "
                       "through Open+Update also compared their OpenAndFill array\n",
                       ctx.rideFillFunctions, ctx.rideOpenFunctions);
                ctx.error = TA_CODEGEN_RIDE_VACUOUS;
            }
            /* A run where every eligible function declined is a gate that ran and
             * compared nothing; the ratio above is satisfied by it. */
            if( ctx.error == TA_TEST_PASS && ctx.rideEligible > 0 &&
                ctx.rideOpenFunctions == 0 )
            {
                printf("RIDE VACUOUS: the %s server offers the ride-along but "
                       "compared 0 bars across %d eligible functions\n",
                       lang->name, ctx.rideEligible);
                ctx.error = TA_CODEGEN_RIDE_VACUOUS;
            }
            /* The rejection leg's own floor (#425). It rides a different class of
             * call from the value comparison -- one the batch tier REFUSED -- so
             * every bar counter above is satisfied while it never runs. A floor,
             * not a calibration: a backend that reads an absent field as 0
             * rejects more calls than the denominator names. The denominator is
             * the driver's own rejected calls rather than a constant, so
             * deleting the probe that sends them fails the first arm instead of
             * turning the second one vacuous. */
            if( ctx.error == TA_TEST_PASS && ctx.rideResponses > 0 && idxRejectCases <= 0 )
            {
                printf("RIDE REJECT VACUOUS: the driver no longer sends a rejected "
                       "parameter, so the rejection leg has nothing to ride\n");
                ctx.error = TA_CODEGEN_RIDE_VACUOUS;
            }
            if( ctx.error == TA_TEST_PASS && ctx.rideResponses > 0 &&
                codegen_ride_rejects() < 2L * idxRejectCases )
            {
                printf("RIDE REJECT VACUOUS: the %s server compared %ld rejection "
                       "leg(s) against %d call(s) the driver had rejected, two legs "
                       "each -- batch refusing a call and a streaming tier accepting "
                       "it is invisible\n",
                       lang->name, codegen_ride_rejects(), idxRejectCases);
                ctx.error = TA_CODEGEN_RIDE_VACUOUS;
            }
            /* The verdict is now read by the transport, so a divergence found by
             * the parameter sweep or the large-period pass fails the run instead
             * of being overwritten by the next request. */
            if( ctx.error == TA_TEST_PASS && codegen_ride_mismatches() > 0 )
            {
                printf("RIDE MISMATCH: %d diverging replay(s) on the %s server\n",
                       codegen_ride_mismatches(), lang->name);
                ctx.error = TA_CODEGEN_RIDE_MISMATCH;
            }
            /* Own counter for the coverage the transport read adds: the driver
             * reads one response per function, so a transport count that never
             * exceeds it means every other call site went dark. */
            if( ctx.error == TA_TEST_PASS && ctx.rideResponses > 0 &&
                codegen_ride_verdicts() <= (long)ctx.rideResponses )
            {
                printf("RIDE VACUOUS: the transport saw %ld ride verdict(s) against "
                       "%d read per function -- every call site beyond the per-function "
                       "one is dark\n", codegen_ride_verdicts(), ctx.rideResponses);
                ctx.error = TA_CODEGEN_RIDE_VACUOUS;
            }
            /* The one number that says how much streaming the batch corpus now
             * exercises. Printed on success too: the floors above only speak when
             * something is wrong, and a silent gate is how this feature shipped
             * three backends that rode almost nothing. */
            if( ctx.rideResponses > 0 )
            {
                int i;
                printf("  ride-along: %ld verdict(s) over %d function(s), "
                       "%lld bar(s) bit-compared through Open+Update and OpenAndFill\n",
                       codegen_ride_verdicts(), ctx.rideOpenFunctions,
                       codegen_ride_bars());
                printf("  ride-along declined:");
                for( i = 1; i < CODEGEN_RIDE_SKIP_N; i++ )
                    printf(" %s=%ld", g_rideSkipName[i], codegen_ride_skips(i));
                printf("; rejection legs compared: %ld\n", codegen_ride_rejects());
            }
            if( ctx.rideBenign > 0 )
                printf("  BENIGN ride-along: %lld cross-tier signed-zero case(s)\n",
                       ctx.rideBenign);
            if( ctx.streamVmath > 0 )
                printf("  kernel lane (stream_verify): %lld step-vs-batch pair(s) within "
                       "%d representable double(s)\n",
                       ctx.streamVmath, FUZZ_VMATH_MAX_STEPS);
            /* Without this floor a server that stopped peeking reads exactly
             * like one that peeked and passed. */
            if( ctx.error == TA_TEST_PASS && ctx.streamFunctions != 0 &&
                codegen_lang_has_peek_probe(lang->name) &&
                ctx.streamPeekFunctions != ctx.streamFunctions )
            {
                printf("STREAM PEEK VACUOUS: only %d of %d streaming functions ran "
                       "the peek non-commit leg\n",
                       ctx.streamPeekFunctions, ctx.streamFunctions);
                ctx.error = TA_CODEGEN_STREAM_MISMATCH;
            }
            /* The repeat probe's floor, and it is UNCONDITIONAL: every server
             * answers it, so a language reporting none is one whose emitter was
             * missed — which is exactly how the peek probe went unwatched
             * outside C for as long as it did. A probe count floor rides along
             * because the per-function one survives a probe that fired once. */
            if( ctx.error == TA_TEST_PASS && ctx.streamFunctions != 0 &&
                ctx.streamPeekRepFunctions != ctx.streamFunctions )
            {
                printf("STREAM PEEK REPEAT VACUOUS: only %d of %d streaming functions "
                       "ran the repeat probe\n",
                       ctx.streamPeekRepFunctions, ctx.streamFunctions);
                ctx.error = TA_CODEGEN_STREAM_MISMATCH;
            }
            if( ctx.error == TA_TEST_PASS && ctx.streamFunctions != 0 &&
                ctx.streamPeekRepProbes < (long long)ctx.streamFunctions * 4 )
            {
                printf("STREAM PEEK REPEAT THIN: %lld repeat probe(s) over %d "
                       "streaming functions\n",
                       ctx.streamPeekRepProbes, ctx.streamFunctions);
                ctx.error = TA_CODEGEN_STREAM_MISMATCH;
            }
            /* The range leg's ratchet (#241). Unlike the state leg this one is
             * offered by EVERY server — the range is public API in all four
             * backends — so the floor is unconditional: any streaming function
             * that did not report it is a tier whose emitter was missed, and a
             * count of 0 is a server that stopped answering the leg entirely.
             * Both read as full coverage without this. */
            if( ctx.error == TA_TEST_PASS &&
                ctx.streamRangeFunctions != ctx.streamFunctions )
            {
                printf("STREAM RANGE VACUOUS: only %d of %d streaming functions "
                       "compared the handle's OutRange against the batch range\n",
                       ctx.streamRangeFunctions, ctx.streamFunctions);
                ctx.error = TA_CODEGEN_STREAM_MISMATCH;
            }
            /* The fork leg's own floor (#287), the same shape as the range one
             * above and for the same reason: `clone_ok` says a fork MISBEHAVED,
             * and says nothing at all when the leg stopped being emitted. Every
             * streaming function has a fork in every backend, so the floor is
             * unconditional — a function that did not report one is a tier whose
             * emitter was missed. Servers with no fork leg report 0 and are
             * skipped, so this cannot fire on a backend that has not got one. */
            if( ctx.error == TA_TEST_PASS && ctx.streamCloneFunctions > 0 &&
                ctx.streamCloneFunctions != ctx.streamFunctions )
            {
                printf("STREAM CLONE VACUOUS: only %d of %d streaming functions "
                       "drove a forked stream to the end\n",
                       ctx.streamCloneFunctions, ctx.streamFunctions);
                ctx.error = TA_CODEGEN_STREAM_MISMATCH;
            }
            /* Per-SITE, not per-total. The floor above counts functions and
             * the leg total is far above any threshold worth setting, so a whole
             * compare site going dead — the anchored open, say, or the fill —
             * stays green on both: the surviving sites carry the counts. Each
             * server reports which of its own sites fired; every one has to have
             * fired somewhere in the run. Corpus-wide rather than per function,
             * because a site can legitimately not run for a given function or
             * vector (C's anchored compare needs lb < Sidx < svN-1). */
            /* A SET, not a count. It was a count, and the ratchet demanded
             * (1 << n) - 1 — which can only be spelled while every server's
             * sites are a prefix of one list. The copy/clone site (#287) ends
             * that: it runs in Java, C# and Rust, the anchored site in C, Java
             * and C#, so C and Rust have four sites each and neither set is a
             * prefix of the other. The server now names the set it has, and
             * what fired has to equal it exactly. */
            /* Fails CLOSED on a server that stops declaring its sites.
             * `range_sites_all` is the server's own claim about itself, so
             * skipping the ratchet when it is absent would let the leg be
             * disarmed by deleting one field — the exact shape this ratchet
             * exists to catch. A server that answered the leg at all must say
             * which sites it has. */
            if( ctx.error == TA_TEST_PASS && ctx.streamRangeFunctions > 0 &&
                ctx.streamRangeSitesAll <= 0 )
            {
                printf("STREAM RANGE PARTIAL: the %s server compared ranges for "
                       "%d function(s) but never declared which compare sites "
                       "it has — the per-site ratchet cannot run\n",
                       lang->name, ctx.streamRangeFunctions);
                ctx.error = TA_CODEGEN_STREAM_MISMATCH;
            }
            if( ctx.error == TA_TEST_PASS && ctx.streamFunctions > 0 &&
                ctx.streamRangeSitesAll > 0 &&
                ctx.streamRangeSites != ctx.streamRangeSitesAll )
            {
                printf("STREAM RANGE PARTIAL: only %d of %d range compare site(s) "
                       "ever fired (fired 0x%x, declared 0x%x) — a whole site "
                       "class is dead\n",
                       codegen_popcount(ctx.streamRangeSites),
                       codegen_popcount(ctx.streamRangeSitesAll),
                       (unsigned)ctx.streamRangeSites,
                       (unsigned)ctx.streamRangeSitesAll);
                ctx.error = TA_CODEGEN_STREAM_MISMATCH;
            }
        }
        else if( probeErr == TA_TEST_PASS )
        {
            printf("STREAM PROBE FAILED: the %s server declares a streaming tier but did "
                   "not answer the stream probe: %.160s\n", lang->display, responseBuf);
            ctx.error = TA_CODEGEN_STREAM_MISMATCH;
        }
        else
        {
            ctx.error = probeErr;
        }
    }

    free(requestBuf);
    free(responseBuf);
    codegen_pipe_close(&cp);

    if( ctx.error != TA_TEST_PASS )
        return ctx.error;

    printf("\n  %s: %d passed, %d failed, %d skipped\n",
           lang->display, ctx.passed, ctx.failed, ctx.skipped);

    if( langIndex >= 0 && (unsigned int)langIndex < NUM_LANGUAGES )
        g_codegenCompared[langIndex] = ctx.passed;
    g_langRan[langIndex] = 1;

    /* Every passed function with output at its defaults reaches the
     * range-stability leg; one that did not has gone unverified. */
    if( ctx.functionFilter == NULL && ctx.rangeChecked < ctx.passed )
    {
        printf("CODEGEN FAILED: %d of %d passed function(s) reached the "
               "range-stability leg on %s\n", ctx.rangeChecked, ctx.passed, lang->name);
        return TA_CODEGEN_RANGE_VACUOUS;
    }

    /* Name the skips — an unnamed "6 skipped" reads as noise. The set is the
     * same for every language, so print it once (issue #137). */
    if( langIndex == 0 )
    {
        int s;
        if( ctx.nbIntInputSkipNames > 0 )
        {
            printf("    integer inputs (no test data): ");
            for( s = 0; s < ctx.nbIntInputSkipNames; s++ )
                printf("%s%s", ctx.intInputSkipNames[s],
                       (s + 1 < ctx.nbIntInputSkipNames) ? "," : "");
            printf("\n");
        }
    }

    return TA_TEST_PASS;
}

/* ---- Main entry point ---- */

static int language_matches_filter(const char *filter, const char *name)
{
    char filterCopy[1024];
    char *token;
    if( filter == NULL ) return 1;
    strncpy(filterCopy, filter, sizeof(filterCopy) - 1);
    filterCopy[sizeof(filterCopy) - 1] = '\0';
    token = strtok(filterCopy, ",");
    while( token != NULL )
    {
        if( strcmp(name, token) == 0 ) return 1;
        token = strtok(NULL, ",");
    }
    return 0;
}

/* The languages the sweep of --codegen holds here, bit for bit. */
static int sweeps_language(const char *filter, const char *name)
{
    return codegen_lang_served(name) && language_matches_filter(filter, name);
}

/* ---- Cross-language timing table (Task 12) ---- */

static void print_timing_table(const char *languageFilter)
{
    if( g_numTimingResults == 0 )
        return;

    /* Collect which language columns to show */
    int showLang[NUM_LANGUAGES];
    for( unsigned int li = 0; li < NUM_LANGUAGES; li++ )
        showLang[li] = sweeps_language(languageFilter, ALL_LANGUAGES[li].name);

    printf("\n");
    printf("=============================================\n");
    printf("Codegen Results + Timing (avg ns/call)\n");
    printf("=============================================\n");

    int showGuarded = !g_hideGuarded;

    /* Header */
    printf("%-20s", "Function");
    for( unsigned int li = 0; li < NUM_LANGUAGES; li++ )
    {
        if( showLang[li] )
        {
            if( showGuarded )
                printf(" %9s", ALL_LANGUAGES[li].display);
        }
    }
    printf("\n");

    for( int ri = 0; ri < g_numTimingResults; ri++ )
    {
        FuncTimingResult *r = &g_timingResults[ri];
        printf("%-20s", r->funcName);
        for( unsigned int li = 0; li < NUM_LANGUAGES; li++ )
        {
            if( !showLang[li] )
                continue;
            int st = r->langs[li].tested;
            if( st == 0 )
            {
                if( showGuarded ) printf(" %9s", "--");
            }
            else if( st == -1 )
            {
                if( showGuarded ) printf(" %9s", "FAIL");
            }
            else
            {
                if( showGuarded )
                    printf(" %9.0f", r->langs[li].avg_ns);

            }
        }
        printf("\n");
    }
}

/* ---- JSONL rolling report (Task 13) ---- */

static void write_timing_report(const char *filepath)
{
    FILE *f = fopen(filepath, "a");
    if( !f ) return;

    /* Get git SHA */
    char gitSha[64] = "unknown";
    FILE *git = popen("git rev-parse --short HEAD 2>/dev/null", "r");
    if( git ) { if( fgets(gitSha, sizeof(gitSha), git) == NULL ) strcpy(gitSha, "unknown"); pclose(git); }
    char *nl = strchr(gitSha, '\n');
    if( nl ) *nl = '\0';

    /* Get timestamp */
    time_t now = time(NULL);
    char timestamp[64];
    strftime(timestamp, sizeof(timestamp), "%Y-%m-%dT%H:%M:%SZ", gmtime(&now));

    /* Write JSONL line */
    fprintf(f, "{\"timestamp\":\"%s\",\"git_sha\":\"%s\",\"results\":{",
            timestamp, gitSha);

    int first = 1;
    for( int ri = 0; ri < g_numTimingResults; ri++ )
    {
        FuncTimingResult *r = &g_timingResults[ri];
        if( !first ) fprintf(f, ",");
        first = 0;
        fprintf(f, "\"%s\":{\"langs\":{", r->funcName);
        int firstLang = 1;
        for( unsigned int li = 0; li < NUM_LANGUAGES; li++ )
        {
            int st = r->langs[li].tested;
            if( st == 0 ) continue;   /* skip not-tested */
            if( !firstLang ) fprintf(f, ",");
            firstLang = 0;
            fprintf(f, "\"%s\":{\"status\":\"%s\",\"avg_ns\":%.0f",
                    ALL_LANGUAGES[li].name,
                    (st == 1) ? "pass" : "fail",
                    r->langs[li].avg_ns);
            fprintf(f, "}");
        }
        fprintf(f, "}}");
    }

    fprintf(f, "}}\n");
    fclose(f);
}

/* ---- Markdown report writer ---- */

static void fmt_ns(char *buf, int buf_size, double ns)
{
    if( ns <= 0 )      snprintf(buf, buf_size, "<42");
    else if( ns < 100 ) snprintf(buf, buf_size, "%.0f", ns);
    else               snprintf(buf, buf_size, "%.0f", ns);
}

static void write_markdown_report(const char *filepath, const char *languageFilter)
{
    if( g_numTimingResults == 0 ) return;

    FILE *f = fopen(filepath, "w");
    if( !f ) return;

    /* Collect which languages to include */
    int showLang[NUM_LANGUAGES];
    for( unsigned int li = 0; li < NUM_LANGUAGES; li++ ) {
        showLang[li] = sweeps_language(languageFilter, ALL_LANGUAGES[li].name);
    }

    /* Git SHA */
    char gitSha[64] = "unknown";
    FILE *git = popen("git rev-parse --short HEAD 2>/dev/null", "r");
    if( git ) { if( fgets(gitSha, sizeof(gitSha), git) == NULL ) strcpy(gitSha, "unknown"); pclose(git); }
    char *nl = strchr(gitSha, '\n');
    if( nl ) *nl = '\0';

    /* Timestamp */
    time_t now = time(NULL);
    char timestamp[64];
    strftime(timestamp, sizeof(timestamp), "%Y-%m-%d %H:%M", localtime(&now));

    /* Count pass/fail per language + averages */
    int total = g_numTimingResults;
    int langPass[NUM_LANGUAGES];
    double langSum[NUM_LANGUAGES];
    int langMeasured[NUM_LANGUAGES];
    memset(langPass, 0, sizeof(langPass));
    memset(langSum, 0, sizeof(langSum));
    memset(langMeasured, 0, sizeof(langMeasured));

    for( int ri = 0; ri < g_numTimingResults; ri++ ) {
        FuncTimingResult *r = &g_timingResults[ri];
        for( unsigned int li = 0; li < NUM_LANGUAGES; li++ ) {
            if( r->langs[li].tested == 1 ) langPass[li]++;
            if( r->langs[li].tested == 1 && r->langs[li].avg_ns > 0 ) {
                langSum[li] += r->langs[li].avg_ns;
                langMeasured[li]++;
            }
        }
    }

    /* Header */
    fprintf(f, "# ta_regtest Cross-Language Report\n\n");
    fprintf(f, "> **Date:** %s  \n", timestamp);
    fprintf(f, "> **Git:** `%s`  \n", gitSha);
    fprintf(f, "> **Indicators:** %d  \n", total);

    int allPass = 1;
    for( unsigned int li = 0; li < NUM_LANGUAGES; li++ ) {
        if( showLang[li] && langPass[li] < total ) allPass = 0;
    }
    fprintf(f, "> **Status:** %s\n\n",
            allPass ? "\xe2\x9c\x85 ALL PASSING" : "\xe2\x9d\x8c FAILURES DETECTED");

    /* Summary table */
    fprintf(f, "## Summary\n\n```\n");
    fprintf(f, "\xe2\x94\x8c\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80"
            "\xe2\x94\xac\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80"
            "\xe2\x94\xac\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80"
            "\xe2\x94\xac\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80"
            "\xe2\x94\x90\n");

    fprintf(f, "\xe2\x94\x82 %-9s\xe2\x94\x82 %-5s\xe2\x94\x82 %-5s\xe2\x94\x82 %-11s\xe2\x94\x82\n",
            "Language", "Pass", "Fail", "Avg (ns)");

    fprintf(f, "\xe2\x94\x9c\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80"
            "\xe2\x94\xbc\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80"
            "\xe2\x94\xbc\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80"
            "\xe2\x94\xbc\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80"
            "\xe2\x94\xa4\n");


    /* Per-language rows */
    for( unsigned int li = 0; li < NUM_LANGUAGES; li++ ) {
        if( !showLang[li] ) continue;
        double avg = langMeasured[li] > 0 ? langSum[li] / langMeasured[li] : 0;
        char avgStr[40];
        if( langMeasured[li] < total / 2 ) {
            char raw[32];
            fmt_ns(raw, sizeof(raw), avg);
            snprintf(avgStr, sizeof(avgStr), "~%s", raw);
        } else {
            fmt_ns(avgStr, sizeof(avgStr), avg);
        }
        int fail = total - langPass[li];
        fprintf(f, "\xe2\x94\x82 %-9s\xe2\x94\x82 %-5d\xe2\x94\x82 %-5d\xe2\x94\x82 %-11s\xe2\x94\x82\n",
                ALL_LANGUAGES[li].display, langPass[li], fail, avgStr);
    }

    fprintf(f, "\xe2\x94\x94\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80"
            "\xe2\x94\xb4\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80"
            "\xe2\x94\xb4\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80"
            "\xe2\x94\xb4\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80"
            "\xe2\x94\x98\n");
    fprintf(f, "```\n\n");

    /* Detailed per-function table */
    fprintf(f, "## Results (ns/call)\n\n");
    fprintf(f, "| Function |");
    for( unsigned int li = 0; li < NUM_LANGUAGES; li++ ) {
        if( showLang[li] ) {
            fprintf(f, " %s |", ALL_LANGUAGES[li].display);
        }
    }
    fprintf(f, "\n|----------|");
    for( unsigned int li = 0; li < NUM_LANGUAGES; li++ ) {
        if( showLang[li] ) {
            fprintf(f, "--------|");
        }
    }
    fprintf(f, "\n");

    for( int ri = 0; ri < g_numTimingResults; ri++ ) {
        FuncTimingResult *r = &g_timingResults[ri];
        fprintf(f, "| %-8s |", r->funcName);
        for( unsigned int li = 0; li < NUM_LANGUAGES; li++ ) {
            if( !showLang[li] ) continue;
            if( r->langs[li].tested == -1 ) {
                fprintf(f, " FAIL   |");
            } else if( r->langs[li].tested == 1 ) {
                char t[32]; fmt_ns(t, sizeof(t), r->langs[li].avg_ns);
                fprintf(f, " %6s |", t);
            } else {
                fprintf(f, "     \xe2\x80\x94 |");
            }
        }
        fprintf(f, "\n");
    }

    fprintf(f, "\n*Generated by ta_regtest — %s*\n", timestamp);
    fclose(f);
}

/* --ref=<X_Y_Z>: differential fuzz of the current library vs a frozen release,
 * served by bin/ta_ref_<X_Y_Z>_serve. Seed-generated inputs (fuzz_data.h),
 * outputs compared by hash. Everything specific to the release -- tolerance
 * rows, waivers, adapters, exclusions, the period floor -- comes from the
 * serve, which compiles the member ta_ref/ta_ref_<X_Y_Z>.c.
 * Full spec: src/tools/ta_regtest/CLAUDE.md (--ref). */

#define FUZZ_MAXN     256   /* bars per config (<= MAX_NB_TEST_ELEMENT) */
#define FUZZ_MAX_OPT  16
#define FUZZ_MAX_CAND 24    /* candidate values per single param. Only the MAType
                             * list can approach it: 12 values today (#93 added
                             * DISABLED, #182 DEFAULT) => 11 non-default. Overflow here is
                             * counted into *overflow so it fails the run LOUDLY —
                             * without this the MAType sweep would truncate
                             * silently (it never reaches the FUZZ_MAX_VEC guard). */
#define FUZZ_MAX_VEC  160   /* parameter vectors per function: each integer range
                             * takes <= 8 candidates + 2 reject + 1 sentinel, each
                             * MAType list M-1 values + 1 sentinel (#162), plus the
                             * defaults vector. Keep it within STREAM_MAX_VEC.
                             * fuzz_build_vectors reports any overflow (this cap or
                             * the cand cap) and the caller fails the run loudly. */
#define FUZZ_LARGE_OFFSET 50
#define FUZZ_REF_UNST     3 /* the --ref unstable pass */
typedef char fuzz_maxn_fits_output_bufs[FUZZ_MAXN <= MAX_NB_TEST_ELEMENT ? 1 : -1];

/* Static scratch (one function at a time; TA_ForEachFunc is serial). */
static double     g_fzBuf[6][FUZZ_MAXN];              /* O,H,L,C,V,OI          */
static TA_Real    g_fzRefReal[MAX_OUTPUTS][MAX_NB_TEST_ELEMENT];
static TA_Integer g_fzRefInt[MAX_OUTPUTS][MAX_NB_TEST_ELEMENT];

#define REF_MAX_TOL      64
#define REF_MAX_WAIVERS  16
#define REF_MAX_ADAPTERS 8
#define REF_MAX_EXCLUDED 16

/* Same order as ta_ref.h's TaRefTolMode; the wire carries the names. */
enum { TOL_ABS = 0, TOL_REL_IN, TOL_REL_OUT, TOL_REL_OUT_INFLOOR, TOL_REL_OUT_FLOOR1, TOL_NAN_TO };

typedef struct {
    char      func[32];
    int       mode;
    double    tol, cap;
    double    maxSeen;    /* largest divergence absorbed, in the row's own units */
    long long cases, funcCases;
} RefTol;

typedef struct {
    char      id[48];
    char      why[256];
    double    maxFraction;
    long long cases, funcCases;
} RefWaiver;

typedef struct {
    char      id[48];
    char      why[256];
    long long elements, cases, funcElements;
} RefAdapter;

typedef struct {
    char      version[16];
    char      commit[48];
    char      libVersion[32];
    int       nbFunctions, intFloor, maTypeMax, metastock;
    char      excluded[REF_MAX_EXCLUDED][32];
    int       nbExcluded;
    RefTol    tol[REF_MAX_TOL];
    int       nbTol;
    RefWaiver waiver[REF_MAX_WAIVERS];
    int       nbWaivers;
    RefAdapter adapter[REF_MAX_ADAPTERS];
    int       nbAdapters;
} RefMember;

typedef struct {
    const char  *functionFilter;
    const char  *const *argv;
    CodegenPipe *cp;
    char        *reqBuf;
    char        *respBuf;
    const char  *funcList;   /* the release's list_functions payload (subset gate) */
    RefMember   *m;
    long long    comparisons, matches, benign, tolerated, waived, failures;
    long long    vmath;             /* cases fuzz_vmath_near alone absorbed */
    int          reportedThisFunc;
    int          funcsWithFailures, funcsBenign, funcsAbsent, funcsExcluded;
    int          funcsUncompared;   /* every case waived: the function went untested */
    int          funcsLargeEligible, funcsLargeOutput;
    int          serverRestarts;
    int          msOracleCompared[16], msExcludedDiverged[16];
    long long    msCases;
    ErrorNumber  error;
} FuzzContext;

/* Send ctx->reqBuf, read ctx->respBuf. Reopen the oracle once if it died;
 * an unrecoverable oracle fails the run (never a false green). */
static int fuzz_call(FuzzContext *ctx)
{
    if( codegen_pipe_call(ctx->cp, ctx->reqBuf, ctx->respBuf, JSON_BUF_SIZE) == TA_TEST_PASS )
        return 1;
    ctx->serverRestarts++;
    codegen_pipe_close(ctx->cp);
    if( codegen_pipe_open(ctx->cp, ctx->argv) != TA_TEST_PASS )
    {
        ctx->error = TA_CODEGEN_ALLOC_FAILED;
        return 0;
    }
    if( codegen_pipe_call(ctx->cp, ctx->reqBuf, ctx->respBuf, JSON_BUF_SIZE) == TA_TEST_PASS )
        return 1;
    ctx->error = TA_CODEGEN_PIPE_READ_FAILED;   /* died on reopen+retry — never a false green */
    return 0;
}

/* ---- Shared "in-process C <=> server, bit-for-bit" core (issue #115) ---------
 * codegen_output_hash / codegen_hash_compare / codegen_hash_report back BOTH the
 * --xlang-hash gate and server_verify (declared in test_codegen.h). Same
 * operation, different input source: a seed vs the hard-coded test arrays. */

/* Golden output hash in logical order — byte-identical to every server's
 * out_hash. Reuses the shared fuzz_hash_* FNV primitives (fuzz_data.h). */
unsigned long long codegen_output_hash(unsigned int nbOutput,
                                       const int *outIsInteger,
                                       const void *const *outBufs, int nb)
{
    unsigned long long h = fuzz_hash_init();
    if( nb > 0 )
        for( unsigned int o = 0; o < nbOutput && o < MAX_OUTPUTS; o++ )
            h = fuzz_hash_bytes(h, outBufs[o],
                                (unsigned long)nb *
                                (outIsInteger[o] ? sizeof(int) : sizeof(double)));
    return fuzz_hash_fin(h);
}

/* Hash the in-process outputs in logical output order (matches the server). */
static unsigned long long fuzz_hash_local(const CodegenRangeTestParam *p, int nb)
{
    const void *bufs[MAX_OUTPUTS];
    unsigned int o;
    for( o = 0; o < p->funcInfo->nbOutput && o < MAX_OUTPUTS; o++ )
        bufs[o] = p->outputIsInteger[o] ? (const void *)p->outIntBufs[o]
                                        : (const void *)p->outRealBufs[o];
    return codegen_output_hash(p->funcInfo->nbOutput, p->outputIsInteger, bufs, nb);
}

/* Set while the --ref MetaStock pass runs: every abstract_call asks the frozen
 * serve to switch TA_SetCompatibility to TA_COMPATIBILITY_METASTOCK. */
static int g_fuzzMetastock;

/* Build an abstract_call request that generates its inputs from (shape,seed,n).
 * hash mode unless fullOutput. */
static void fuzz_build_request(char *buf, const TA_FuncInfo *fi,
                               int s, int e, int shape, int seed, int n,
                               const double *optVals, int fullOutput, int unst)
{
    int pos = codegen_appendf(buf, JSON_BUF_SIZE, 0,
        "{\"method\":\"abstract_call\",\"params\":{\"funcName\":\"%s\","
        "\"startIdx\":%d,\"endIdx\":%d,"
        "\"gen_present\":1,\"gen_shape\":%d,\"gen_seed\":%d,\"gen_n\":%d",
        fi->name, s, e, shape, seed, n);
    if( fullOutput )
        pos = codegen_appendf(buf, JSON_BUF_SIZE, pos, ",\"full_output\":1");
    for( unsigned int i = 0; i < fi->nbOptInput; i++ )
    {
        const TA_OptInputParameterInfo *oi;
        TA_GetOptInputParameterInfo(fi->handle, i, &oi);
        if( oi->type == TA_OptInput_RealRange || oi->type == TA_OptInput_RealList )
            pos = codegen_appendf(buf, JSON_BUF_SIZE, pos, ",\"%s\":%.17g", oi->paramName, optVals[i]);
        else
            pos = codegen_appendf(buf, JSON_BUF_SIZE, pos, ",\"%s\":%d", oi->paramName, (int)optVals[i]);
    }
    if( fi->flags & TA_FUNC_FLG_UNST_PER )
        pos = codegen_appendf(buf, JSON_BUF_SIZE, pos, ",\"unstablePeriod\":%d", unst);
    if( g_fuzzMetastock )
        pos = codegen_appendf(buf, JSON_BUF_SIZE, pos, ",\"metastock\":1");
    codegen_appendf(buf, JSON_BUF_SIZE, pos, "}}");
}

static unsigned long long fuzz_parse_hash(const char *resp)
{
    int len;
    const char *h = json_find_field(resp, "out_hash", &len);
    if( !h ) return 0;
    if( *h == '"' ) h++;
    return strtoull(h, NULL, 16);
}

/* Parameter-contract vector classes (issue #148). */
#define FUZZ_VEC_NORMAL   0
#define FUZZ_VEC_REJECT   1  /* below-min / above-max: must be REJECTED          */
#define FUZZ_VEC_SENTINEL 2  /* TA_*_DEFAULT: must resolve to the declared default */

/* Below-min / above-max for one bounded optional parameter — the only candidates
 * this builder emits that a correct implementation must REJECT; every other one
 * is deliberately pulled inside the range, which is how #148 (the Rust backend
 * emitting no validation at all for `real` params) survived every gate in this
 * file. Every real bound is finite and checked, so both sides always have a
 * rejection to compare; an integer side is skipped only when the probe would
 * leave TA_INTEGER_MIN/MAX. Lists have no bound to exceed; their out-of-list arm
 * lives in the stream vector builder. */
static void fuzz_add_out_of_range(const TA_OptInputParameterInfo *oi,
                                  double cand[FUZZ_MAX_CAND],
                                  char candKind[FUZZ_MAX_CAND],
                                  int *nc, int *overflow)
{
    double oor[2];
    int    noor = 0;

    if( oi->type == TA_OptInput_IntegerRange )
    {
        const TA_IntegerRange *r = (const TA_IntegerRange *)oi->dataSet;
        if( !r ) return;
        if( (long long)r->min - 1 >= (long long)TA_INTEGER_MIN )
            oor[noor++] = (double)((long long)r->min - 1);
        if( (long long)r->max + 1 <= (long long)TA_INTEGER_MAX )
            oor[noor++] = (double)((long long)r->max + 1);
    }
    else if( oi->type == TA_OptInput_RealRange )
    {
        const TA_RealRange *r = (const TA_RealRange *)oi->dataSet;
        if( !r ) return;
        /* +/-1.0 is absorbed at sentinel magnitude, so fall back to a multiple of
         * the widest legal bound. Neither can collide with TA_REAL_DEFAULT. */
        oor[noor++] = (r->min - 1.0 < r->min) ? r->min - 1.0 : 2.0 * TA_REAL_MIN;
        oor[noor++] = (r->max + 1.0 > r->max) ? r->max + 1.0 : 2.0 * TA_REAL_MAX;
    }
    else
        return;

    for( int b = 0; b < noor; b++ )
    {
        /* Same loud-overflow contract as the in-range candidates: a dropped
         * candidate silently un-gates a parameter. */
        if( *nc >= FUZZ_MAX_CAND ) { (*overflow)++; continue; }
        candKind[*nc] = FUZZ_VEC_REJECT;
        cand[(*nc)++] = oor[b];
    }
}

/* The "use the default" sentinel for one optional parameter: t3(x, 5, -4e37) must
 * give exactly t3(x, 5, 0.7), as TA_T3 always has. Emitted for EVERY optional
 * domain, with no exemption — range params bounded or not (the five
 * [TA_REAL_MIN, TA_REAL_MAX] reals get no range check, so this is their only
 * contract) and choice lists alike. Excluding IntegerList here is what hid #162.
 * Java cannot take the choice-list vector at all; it is exempted per SERVER
 * instead — see codegen_lang_can_pass_enum_sentinel. */
static void fuzz_add_default_sentinel(const TA_OptInputParameterInfo *oi,
                                      double cand[FUZZ_MAX_CAND],
                                      char candKind[FUZZ_MAX_CAND],
                                      int *nc, int *overflow)
{
    double sentinel;

    if( oi->type == TA_OptInput_IntegerRange || oi->type == TA_OptInput_IntegerList )
        sentinel = (double)TA_INTEGER_DEFAULT;
    else
        sentinel = TA_REAL_DEFAULT;   /* RealRange + RealList (none shipped yet) */

    if( *nc >= FUZZ_MAX_CAND ) { (*overflow)++; return; }
    candKind[*nc] = FUZZ_VEC_SENTINEL;
    cand[(*nc)++] = sentinel;
}

/* Parameter vectors: defaults + one-param-varied boundary/list sweeps, plus the
 * two contract classes (see the !frozenOracle guard below).
 *
 * frozenOracle: 1 when the vectors feed a frozen release (--ref), which then
 * gets no contract candidates and no MAType value above maTypeMax.
 * intFloor: the lowest IntegerRange value swept; 0 keeps each declared minimum.
 * kind: one FUZZ_VEC_* class per returned vector, or NULL if not needed. */
static int fuzz_build_vectors(const TA_FuncInfo *fi,
                              double vec[FUZZ_MAX_VEC][FUZZ_MAX_OPT],
                              int *overflow,
                              int frozenOracle,
                              int intFloor,
                              int maTypeMax,
                              char kind[FUZZ_MAX_VEC])
{
    *overflow = 0;
    double def[FUZZ_MAX_OPT];
    unsigned int i;
    for( i = 0; i < fi->nbOptInput && i < FUZZ_MAX_OPT; i++ )
    {
        const TA_OptInputParameterInfo *oi;
        TA_GetOptInputParameterInfo(fi->handle, i, &oi);
        def[i] = (oi->type == TA_OptInput_RealRange || oi->type == TA_OptInput_RealList)
                 ? oi->defaultValue : (double)(int)oi->defaultValue;
    }

    int nvec = 0;
    for( i = 0; i < fi->nbOptInput && i < FUZZ_MAX_OPT; i++ ) vec[0][i] = def[i];
    if( kind ) kind[0] = FUZZ_VEC_NORMAL;
    nvec = 1;

    for( i = 0; i < fi->nbOptInput && i < FUZZ_MAX_OPT; i++ )
    {
        const TA_OptInputParameterInfo *oi;
        TA_GetOptInputParameterInfo(fi->handle, i, &oi);
        double cand[FUZZ_MAX_CAND]; int nc = 0, c;
        char candKind[FUZZ_MAX_CAND];
        memset(candKind, FUZZ_VEC_NORMAL, sizeof(candKind));

        if( oi->type == TA_OptInput_IntegerRange )
        {
            const TA_IntegerRange *r = (const TA_IntegerRange *)oi->dataSet;
            int def_i = (int)oi->defaultValue;
            int lo = r ? (int)r->min : intFloor;
            if( lo < intFloor ) lo = intFloor;
            /* min / min+1 / min+7 boundary, the tight neighbourhood around the
             * default (default-1, default+1), one a bit further out (default+3),
             * and default+50/+51, past the period-sized static buffers, one of
             * each parity. vec[0] already carries the default itself. */
            int base[8]; base[0]=lo; base[1]=lo+1; base[2]=lo+7;
            base[3]=def_i-1; base[4]=def_i+1; base[5]=def_i+3;
            base[6]=def_i+FUZZ_LARGE_OFFSET; base[7]=def_i+FUZZ_LARGE_OFFSET+1;
            for( int b = 0; b < 8; b++ )
            {
                int v = base[b];
                if( v < lo ) v = lo;
                if( r && v > (int)r->max ) v = (int)r->max;
                if( v == def_i ) continue;
                int dup = 0; for( c = 0; c < nc; c++ ) if( (int)cand[c] == v ) dup = 1;
                if( !dup && nc < FUZZ_MAX_CAND ) cand[nc++] = (double)v;  /* <= 8, cannot overflow */
            }
        }
        else if( oi->type == TA_OptInput_IntegerList )
        {
            const TA_IntegerList *l = (const TA_IntegerList *)oi->dataSet;
            for( unsigned int e2 = 0; l && e2 < l->nbElement; e2++ )
            {
                if( l->data[e2].value == (int)oi->defaultValue ) continue;
                if( frozenOracle && frozen_excludes_enum_value( oi, l->data[e2].value, maTypeMax ) )
                    continue;
                /* A MAType list longer than cand[] would otherwise truncate
                 * SILENTLY here (this loop never reaches the FUZZ_MAX_VEC guard
                 * below), quietly dropping arms from the sweep. Count it so the
                 * run fails loudly instead. #93 and #182 took the list to 12 (11
                 * non-default); FUZZ_MAX_CAND keeps headroom above that. */
                if( nc >= FUZZ_MAX_CAND ) { (*overflow)++; continue; }
                cand[nc++] = (double)l->data[e2].value;
            }
        }
        else if( oi->type == TA_OptInput_RealRange )
        {
            const TA_RealRange *r = (const TA_RealRange *)oi->dataSet;
            double s2[2]; s2[0] = r ? r->suggested_start : 0; s2[1] = r ? r->suggested_end : 0;
            for( int b = 0; b < 2; b++ )
            {
                double v = s2[b];
                if( fabs(v) > 1e30 ) continue;
                if( r && (v < r->min || v > r->max) ) continue;
                if( v == def[i] ) continue;
                if( nc < FUZZ_MAX_CAND ) cand[nc++] = v;  /* <= 2, cannot overflow */
            }
        }

        /* The two contract legs (current-vs-current only). */
        if( !frozenOracle )
        {
            fuzz_add_out_of_range(oi, cand, candKind, &nc, overflow);
            fuzz_add_default_sentinel(oi, cand, candKind, &nc, overflow);
        }

        for( c = 0; c < nc; c++ )
        {
            /* Silent truncation would quietly stop comparing parameter values —
             * count drops so the caller fails the run loudly. */
            if( nvec >= FUZZ_MAX_VEC ) { (*overflow)++; continue; }
            for( unsigned int j = 0; j < fi->nbOptInput && j < FUZZ_MAX_OPT; j++ )
                vec[nvec][j] = def[j];
            vec[nvec][i] = cand[c];
            if( kind ) kind[nvec] = candKind[c];
            nvec++;
        }
    }
    return nvec;
}

/* String field `field` of a flat JSON response, unescaped into out. */
static int ref_get_string(const char *resp, const char *field, char *out, int size)
{
    int len, n = 0;
    const char *p = json_find_field(resp, field, &len);
    if( !p || *p != '"' ) return 0;
    for( p++; *p && *p != '"'; p++ )
    {
        if( *p == '\\' && p[1] ) p++;
        if( n < size - 1 ) out[n++] = *p;
    }
    out[n] = '\0';
    return *p == '"';
}

static double ref_get_double(const char *resp, const char *field)
{
    int len;
    const char *p = json_find_field(resp, field, &len);
    return p ? strtod(p, NULL) : 0.0;
}

/* One ref_* request with an index; 0 on a transport failure or an error answer. */
static int ref_query(CodegenPipe *cp, char *req, char *resp, const char *method, int index)
{
    snprintf(req, JSON_BUF_SIZE, "{\"method\":\"%s\",\"params\":{\"index\":%d}}", method, index);
    return codegen_pipe_call(cp, req, resp, JSON_BUF_SIZE) == TA_TEST_PASS
           && !json_is_error(resp);
}

/* Loads the member the serve was built from. Refuses a serve that is not the
 * requested release, or whose tables do not fit. */
static int ref_load(CodegenPipe *cp, char *req, char *resp, const char *version, RefMember *m)
{
    static const char *const modes[] = { "abs", "rel_in", "rel_out", "rel_out_infloor", "rel_out_floor1", "nan_to" };
    char expectLib[32];
    int i;

    memset(m, 0, sizeof(*m));
    if( !ref_query(cp, req, resp, "ref_info", 0) )
    {
        printf("FAILED: the serve answered no ref_info (%.160s)\n", resp);
        return 0;
    }
    ref_get_string(resp, "version", m->version, sizeof(m->version));
    ref_get_string(resp, "commit", m->commit, sizeof(m->commit));
    ref_get_string(resp, "libVersion", m->libVersion, sizeof(m->libVersion));
    m->nbFunctions = json_get_int(resp, "nbFunctions");
    m->intFloor    = json_get_int(resp, "intFloor");
    m->maTypeMax   = json_get_int(resp, "maTypeMax");
    m->nbExcluded  = json_get_int(resp, "nbExcluded");
    m->nbTol       = json_get_int(resp, "nbTol");
    m->nbWaivers   = json_get_int(resp, "nbWaivers");
    m->nbAdapters  = json_get_int(resp, "nbAdapters");
    m->metastock   = json_get_int(resp, "metastock");

    snprintf(expectLib, sizeof(expectLib), "%s", version);
    for( i = 0; expectLib[i]; i++ ) if( expectLib[i] == '_' ) expectLib[i] = '.';
    if( strcmp(m->version, version) != 0 || strcmp(m->libVersion, expectLib) != 0 )
    {
        printf("FAILED: asked for %s, the serve is member %s over libta-lib %s\n",
               version, m->version, m->libVersion);
        return 0;
    }
    if( m->nbExcluded < 0 || m->nbExcluded > REF_MAX_EXCLUDED
        || m->nbTol < 0 || m->nbTol > REF_MAX_TOL
        || m->nbWaivers < 0 || m->nbWaivers > REF_MAX_WAIVERS
        || m->nbAdapters < 0 || m->nbAdapters > REF_MAX_ADAPTERS
        || m->nbFunctions <= 0 )
    {
        printf("FAILED: member %s's tables exceed the driver's (%d excluded, %d rows, "
               "%d waivers, %d adapters, %d functions)\n", version, m->nbExcluded, m->nbTol,
               m->nbWaivers, m->nbAdapters, m->nbFunctions);
        return 0;
    }
    for( i = 0; i < m->nbExcluded; i++ )
        if( !ref_query(cp, req, resp, "ref_excluded", i)
            || !ref_get_string(resp, "name", m->excluded[i], sizeof(m->excluded[i])) )
            return 0;
    for( i = 0; i < m->nbTol; i++ )
    {
        char mode[24];
        int k;
        if( !ref_query(cp, req, resp, "ref_tol", i)
            || !ref_get_string(resp, "func", m->tol[i].func, sizeof(m->tol[i].func))
            || !ref_get_string(resp, "mode", mode, sizeof(mode)) )
            return 0;
        for( k = 0; k < (int)(sizeof(modes) / sizeof(modes[0])); k++ )
            if( strcmp(mode, modes[k]) == 0 ) break;
        if( k == (int)(sizeof(modes) / sizeof(modes[0])) )
        {
            printf("FAILED: member %s row %s has unknown mode '%s'\n", version, m->tol[i].func, mode);
            return 0;
        }
        m->tol[i].mode = k;
        m->tol[i].tol  = ref_get_double(resp, "tol");
        m->tol[i].cap  = ref_get_double(resp, "cap");
    }
    for( i = 0; i < m->nbWaivers; i++ )
    {
        if( !ref_query(cp, req, resp, "ref_waiver", i)
            || !ref_get_string(resp, "id", m->waiver[i].id, sizeof(m->waiver[i].id)) )
            return 0;
        ref_get_string(resp, "why", m->waiver[i].why, sizeof(m->waiver[i].why));
        m->waiver[i].maxFraction = ref_get_double(resp, "maxFraction");
    }
    for( i = 0; i < m->nbAdapters; i++ )
    {
        if( !ref_query(cp, req, resp, "ref_adapter", i)
            || !ref_get_string(resp, "id", m->adapter[i].id, sizeof(m->adapter[i].id)) )
            return 0;
        ref_get_string(resp, "why", m->adapter[i].why, sizeof(m->adapter[i].why));
    }
    return 1;
}

/* The row bounding `name`: its own, else the member's "*" row, else NULL. */
static RefTol *ref_tol_for(RefMember *m, const char *name)
{
    RefTol *any = NULL;
    for( int i = 0; i < m->nbTol; i++ )
    {
        if( strcmp(m->tol[i].func, name) == 0 ) return &m->tol[i];
        if( strcmp(m->tol[i].func, "*") == 0 ) any = &m->tol[i];
    }
    return any;
}

static int ref_excludes(const RefMember *m, const char *name)
{
    for( int i = 0; i < m->nbExcluded; i++ )
        if( strcmp(m->excluded[i], name) == 0 ) return 1;
    return 0;
}

/* Returns 0 if a REAL divergence, 1 if benign (+0.0 vs -0.0), 2 if tolerated
 * by a member row, 3 if a kernel-batch function within fuzz_vmath_near of the
 * release's libm. Prints detail, capped per func. inScale = max |close| over
 * the case (TOL_REL_IN, TOL_REL_OUT_INFLOOR). */
static int fuzz_classify_and_report(FuzzContext *ctx, const TA_FuncInfo *fi,
                                    CodegenRangeTestParam *p, int shape, int seed, int n,
                                    int s, int e, const double *optVals, int unst, double inScale,
                                    int curRc, int curBeg, int curNb,
                                    int refRc, int refBeg, int refNb)
{
    const char *ver = ctx->m->libVersion;
    int report = (ctx->reportedThisFunc < 3);
    if( curRc != refRc || curBeg != refBeg || curNb != refNb )
    {
        if( report )
        {
            ctx->reportedThisFunc++;
            printf("  MISMATCH TA_%s%s shape=%d seed=%d n=%d range=[%d,%d] unst=%d: "
                   "rc %d/%d begIdx %d/%d nbElem %d/%d (current/%s)\n",
                   fi->name, g_fuzzMetastock ? " [FIRST_BAR_SEED vs MetaStock]" : "",
                   shape, seed, n, s, e, unst, curRc, refRc, curBeg, refBeg, curNb, refNb, ver);
        }
        return 0;
    }

    /* Values differ: re-issue with full_output to inspect elements. */
    fuzz_build_request(ctx->reqBuf, fi, s, e, shape, seed, n, optVals, 1, unst);
    if( !fuzz_call(ctx) || json_is_error(ctx->respBuf) )
        return 0;   /* treat as real; a pipe failure is also counted */

    int realDiff = 0, benignDiff = 0, tolDiff = 0, vmathDiff = 0;
    int vm = regtest_vmath_batch(fi->name);
    RefTol *row = ref_tol_for(ctx->m, fi->name);
    double inBound = 0.0;
    if( row && row->mode == TOL_REL_IN )
    {
        inBound = row->tol * inScale;
        if( row->cap > 0.0 && inBound > row->cap ) inBound = row->cap;
    }
    int firstO = -1, firstJ = -1;
    for( unsigned int o = 0; o < fi->nbOutput && o < MAX_OUTPUTS; o++ )
    {
        char field[32];
        codegen_output_field(field, sizeof(field), p->outputIsInteger, o);
        if( p->outputIsInteger[o] )
        {
            json_get_int_array(ctx->respBuf, field, g_fzRefInt[o], MAX_NB_TEST_ELEMENT);
            for( int j = 0; j < curNb; j++ )
                if( p->outIntBufs[o][j] != g_fzRefInt[o][j] )
                { realDiff = 1; if( firstO < 0 ) { firstO = (int)o; firstJ = j; } }
            continue;
        }
        json_get_double_array(ctx->respBuf, field, g_fzRefReal[o], MAX_NB_TEST_ELEMENT);
        for( int j = 0; j < curNb; j++ )
        {
            double a = p->outRealBufs[o][j], b = g_fzRefReal[o][j];
            if( memcmp(&a, &b, sizeof(double)) == 0 ) continue;
            /* Ahead of every row and of the signed-zero test: no member bound
             * may stand in for this one. Not a row itself, and not floored: it
             * absorbs nothing on a build without the kernel, or against a
             * release that has it. */
            if( vm )
            {
                if( fuzz_vmath_near(a, b) ) vmathDiff = 1;
                else { realDiff = 1; if( firstO < 0 ) { firstO = (int)o; firstJ = j; } }
                continue;
            }
            /* Before the signed-zero test: tolerated ONLY when the release is NaN
             * (b != b catches -nan too) AND current is exactly the row's value. */
            if( row && row->mode == TOL_NAN_TO )
            {
                if( (b != b) && a == row->tol ) tolDiff = 1;
                else { realDiff = 1; if( firstO < 0 ) { firstO = (int)o; firstJ = j; } }
                continue;
            }
            if( a == b ) { benignDiff = 1; continue; }   /* numerically equal => signed zero */
            /* A relative bound grows with |a| and |b|: at an infinity it accepts
             * anything, so a non-finite difference is never tolerated. */
            if( !isfinite(a) || !isfinite(b) )
            { realDiff = 1; if( firstO < 0 ) { firstO = (int)o; firstJ = j; } continue; }

            double d = fabs(a - b), bound = 0.0, unit = 1.0;
            double mag = fabs(a) > fabs(b) ? fabs(a) : fabs(b);
            if( row ) switch( row->mode )
            {
            case TOL_ABS:     bound = row->tol; break;
            case TOL_REL_IN:  bound = inBound; unit = inScale; break;
            case TOL_REL_OUT: bound = row->tol * mag; unit = mag; break;
            case TOL_REL_OUT_INFLOOR:
                if( inScale > mag ) mag = inScale;
                bound = row->tol * mag; unit = mag; break;
            case TOL_REL_OUT_FLOOR1:
                if( mag < 1.0 ) mag = 1.0;
                bound = row->tol * mag; unit = mag; break;
            }
            if( row && unit > 0.0 && d <= bound )
            {
                tolDiff = 1;
                if( d / unit > row->maxSeen ) row->maxSeen = d / unit;
            }
            else { realDiff = 1; if( firstO < 0 ) { firstO = (int)o; firstJ = j; } }
        }
    }

    if( !realDiff && vmathDiff )
        return 3;
    if( !realDiff && (benignDiff || tolDiff) )
    {
        if( tolDiff ) { row->cases++; row->funcCases++; }
        return tolDiff ? 2 : 1;
    }

    if( report )
    {
        ctx->reportedThisFunc++;
        printf("  MISMATCH TA_%s%s shape=%d seed=%d n=%d range=[%d,%d] unst=%d  params:",
               fi->name, g_fuzzMetastock ? " [FIRST_BAR_SEED vs MetaStock]" : "",
               shape, seed, n, s, e, unst);
        for( unsigned int i = 0; i < fi->nbOptInput; i++ )
        {
            const TA_OptInputParameterInfo *oi;
            TA_GetOptInputParameterInfo(fi->handle, i, &oi);
            printf(" %s=%.15g", oi->paramName, optVals[i]);
        }
        if( !realDiff )
            printf("\n    hash differs but elements match (nbElem %d) — investigate\n", curNb);
        else if( p->outputIsInteger[firstO] )
            printf("\n    out%d[%d]: current=%d  %s=%d\n",
                   firstO, firstJ, p->outIntBufs[firstO][firstJ], ver, g_fzRefInt[firstO][firstJ]);
        else
            printf("\n    out%d[%d]: current=%.17g (%a)  %s=%.17g (%a)\n",
                   firstO, firstJ, p->outRealBufs[firstO][firstJ], p->outRealBufs[firstO][firstJ],
                   ver, g_fzRefReal[firstO][firstJ], g_fzRefReal[firstO][firstJ]);
    }
    return 0;
}

static void fuzz_print_bound(const RefTol *r)
{
    switch( r->mode )
    {
    case TOL_ABS:             printf("%g", r->tol); break;
    case TOL_REL_IN:          printf("%g * max|input|%s", r->tol, r->cap > 0.0 ? " (capped)" : ""); break;
    case TOL_REL_OUT:         printf("%g relative", r->tol); break;
    case TOL_REL_OUT_INFLOOR: printf("%g relative, floored at max|input|", r->tol); break;
    case TOL_REL_OUT_FLOOR1:  printf("%g relative, floored at 1", r->tol); break;
    case TOL_NAN_TO:          printf("NaN -> %g", r->tol); break;
    }
}

/* A member whose release had TA_COMPATIBILITY_METASTOCK (ref_info's
 * "metastock") is the oracle for TA_EMAVariation_FIRST_BAR_SEED on these:
 * each case is run again with the serve switched to MetaStock and the current
 * library to FIRST_BAR_SEED, under the member's own rows and waivers. */
static const char *const REF_MS_ORACLE[] = {
    "EMA", "DEMA", "TEMA", "TRIX", "MACD", "MACDFIX", "MA", "MAVP", "MACDEXT",
    "APO", "PPO", "BBANDS", "STOCH", "STOCHF"
};
/* Moved by the release's MetaStock mode and not by FIRST_BAR_SEED. Run in the
 * same pass, and each must still diverge: one that matches has lost its
 * reason and belongs in REF_MS_ORACLE or nowhere. */
static const struct { const char *func; const char *why; } REF_MS_EXCLUDED[] = {
    { "RSI", "its MetaStock variant (one bar shorter, seeded on the first change) was removed by #388 and stays removed" },
    { "CMO", "the same MetaStock variant as RSI, removed by #388" },
};
#define REF_MS_NB_ORACLE   ((int)(sizeof(REF_MS_ORACLE)/sizeof(REF_MS_ORACLE[0])))
#define REF_MS_NB_EXCLUDED ((int)(sizeof(REF_MS_EXCLUDED)/sizeof(REF_MS_EXCLUDED[0])))

static int ref_ms_index(const char *name, int *excluded)
{
    int i;
    for( i = 0; i < REF_MS_NB_ORACLE; i++ )
        if( strcmp(REF_MS_ORACLE[i], name) == 0 ) { *excluded = 0; return i; }
    for( i = 0; i < REF_MS_NB_EXCLUDED; i++ )
        if( strcmp(REF_MS_EXCLUDED[i].func, name) == 0 ) { *excluded = 1; return i; }
    return -1;
}

static void fuzz_one_function(const TA_FuncInfo *funcInfo, void *opaqueData)
{
    FuzzContext *ctx = (FuzzContext *)opaqueData;
    RefMember *m = ctx->m;
    unsigned int i;
    int w;

    if( ctx->error != TA_TEST_PASS ) return;
    if( !filterMatchesName(ctx->functionFilter, funcInfo->name) ) return;

    /* Overflowing the cap must FAIL, not skip. A silent return here would drop
     * the function from the differential entirely — no message, no counter — so
     * the run stays green while testing nothing. Same treatment as the
     * STREAM_MAX_OPT guard above. */
    if( funcInfo->nbOptInput > FUZZ_MAX_OPT )
    {
        printf("FUZZ PARAM OVERFLOW [TA_%s]: %u opt params > FUZZ_MAX_OPT (%d) — "
               "raise the cap; skipping would make this function's gate vacuous\n",
               funcInfo->name, funcInfo->nbOptInput, FUZZ_MAX_OPT);
        ctx->failures++;
        ctx->funcsWithFailures++;
        ctx->error = TA_CODEGEN_OUTPUT_MISMATCH;
        return;
    }

    {
        char needle[80];
        snprintf(needle, sizeof(needle), "\"TA_%s\"", funcInfo->name);
        if( !strstr(ctx->funcList, needle) ) { ctx->funcsAbsent++; return; }
    }
    if( ref_excludes(m, funcInfo->name) ) { ctx->funcsExcluded++; return; }

    for( i = 0; i < funcInfo->nbInput; i++ )
    {
        const TA_InputParameterInfo *ii;
        TA_GetInputParameterInfo(funcInfo->handle, i, &ii);
        if( ii->type == TA_Input_Integer ) return;   /* no test data for these */
    }

    TA_ParamHolder *paramHolder = NULL;
    if( TA_ParamHolderAlloc(funcInfo->handle, &paramHolder) != TA_SUCCESS ) return;

    TA_History hist;
    memset(&hist, 0, sizeof(hist));
    hist.open = g_fzBuf[0]; hist.high = g_fzBuf[1]; hist.low = g_fzBuf[2];
    hist.close = g_fzBuf[3]; hist.volume = g_fzBuf[4]; hist.openInterest = g_fzBuf[5];

    CodegenRangeTestParam p;
    memset(&p, 0, sizeof(p));
    p.funcInfo = funcInfo;
    p.paramHolder = paramHolder;
    p.history = &hist;
    setup_inputs(paramHolder, funcInfo, &hist);
    setup_outputs(&p);

    double vec[FUZZ_MAX_VEC][FUZZ_MAX_OPT];
    int vecOverflow = 0;
    /* No contract candidates: a release certifies numbers, not the current
     * parameter contract. */
    int nvec = fuzz_build_vectors(funcInfo, vec, &vecOverflow, 1,
                                  m->intFloor, m->maTypeMax, NULL);
    if( vecOverflow > 0 )
    {
        printf("FUZZ VECTOR OVERFLOW [TA_%s]: %d parameter value(s) dropped by "
               "the FUZZ_MAX_VEC/FUZZ_MAX_CAND caps — they would go uncompared vs %s\n",
               funcInfo->name, vecOverflow, m->libVersion);
        ctx->failures++;
        TA_ParamHolderFree(paramHolder);
        return;
    }

    static const int sizes[]  = {40, 120, 240};
    static const int seeds[]  = {1, 2, 3};
    ctx->reportedThisFunc = 0;
    long long failBefore = ctx->failures;
    long long benignBefore = ctx->benign;
    long long vmathBefore = ctx->vmath;
    long long cases = 0, compared = 0, unstCompared = 0, unstMoved = 0;
    long long fullWithOutput = 0, clampWithOutput = 0, largeWithOutput = 0;
    TA_FuncUnstId unstIds[TA_MAX_SWEPT_UNST];
    int nbUnstIds = (funcInfo->flags & TA_FUNC_FLG_UNST_PER)
                    ? get_unst_ids(funcInfo->name, unstIds, TA_MAX_SWEPT_UNST) : 0;
    int hasIntRange = 0;
    for( i = 0; i < (unsigned int)m->nbTol; i++ ) m->tol[i].funcCases = 0;
    for( w = 0; w < m->nbWaivers; w++ ) m->waiver[w].funcCases = 0;
    for( w = 0; w < m->nbAdapters; w++ ) m->adapter[w].funcElements = 0;
    for( i = 0; i < funcInfo->nbOptInput; i++ )
    {
        const TA_OptInputParameterInfo *oi;
        TA_GetOptInputParameterInfo(funcInfo->handle, i, &oi);
        if( oi->type == TA_OptInput_IntegerRange ) hasIntRange = 1;
    }

    /* The second pass repeats every case at a non-zero unstable period; on a
     * MetaStock member, an oracle or excluded function repeats both under it. */
    int msExcluded = 0;
    int msIdx = m->metastock ? ref_ms_index(funcInfo->name, &msExcluded) : -1;
    int nbBase = nbUnstIds > 0 ? 2 : 1;
    long long msCompared = 0, msMoved = 0, msDiverged = 0;
    for( int pass = 0; pass < nbBase * (msIdx >= 0 ? 2 : 1); pass++ )
    for( int shape = 0; shape < FUZZ_NSHAPES; shape++ )
    for( int si = 0; si < (int)(sizeof(seeds)/sizeof(seeds[0])); si++ )
    for( int zi = 0; zi < (int)(sizeof(sizes)/sizeof(sizes[0])); zi++ )
    {
        int unstPass = pass % nbBase, msPass = pass >= nbBase;
        int unst = unstPass ? FUZZ_REF_UNST : 0;
        int n = sizes[zi]; if( n > FUZZ_MAXN ) n = FUZZ_MAXN;
        fuzz_gen(shape, seeds[si], n,
                 g_fzBuf[0], g_fzBuf[1], g_fzBuf[2], g_fzBuf[3], g_fzBuf[4], g_fzBuf[5]);
        hist.nbBars = (unsigned int)n;
        p.nbBars = n;
        /* Data scale for the input-relative rows (max |close|; close is the
         * first real input). Floored at 1. */
        double inScale = 1.0;
        for( int z = 0; z < n; z++ )
            if( fabs(g_fzBuf[3][z]) > inScale ) inScale = fabs(g_fzBuf[3][z]);

        for( int k = 0; k < nvec; k++ )
        {
            int large = 0;
            for( i = 0; i < funcInfo->nbOptInput && i < FUZZ_MAX_OPT; i++ )
            {
                const TA_OptInputParameterInfo *oi;
                TA_GetOptInputParameterInfo(funcInfo->handle, i, &oi);
                if( oi->type == TA_OptInput_RealRange || oi->type == TA_OptInput_RealList )
                    TA_SetOptInputParamReal(paramHolder, i, vec[k][i]);
                else
                    TA_SetOptInputParamInteger(paramHolder, i, (int)vec[k][i]);
                if( oi->type == TA_OptInput_IntegerRange
                    && vec[k][i] >= oi->defaultValue + FUZZ_LARGE_OFFSET )
                    large = 1;
            }

            /* The lookback at unstable 0, and at this pass's period: the clamp
             * ranges sit on the latter, and the release must report it too. */
            TA_Integer lb0 = 0, lb = 0;
            TA_SetUnstablePeriod(TA_FUNC_UNST_ALL, 0);
            TA_GetLookback(paramHolder, &lb0);
            for( int u = 0; u < nbUnstIds; u++ )
                TA_SetUnstablePeriod(unstIds[u], (unsigned int)unst);
            TA_GetLookback(paramHolder, &lb);

            /* subranges: full, two deterministic random windows, then startIdx
             * just below, at and just above the lookback clamp */
            unsigned long long rs = 0xF0F0ULL ^ ((unsigned long long)shape<<8)
                                    ^ ((unsigned long long)seeds[si]<<16) ^ ((unsigned long long)k<<24);
            int ranges[6][2], nr = 3;
            ranges[0][0] = 0; ranges[0][1] = n - 1;
            for( int rr = 1; rr < 3; rr++ )
            {
                int rsS = (int)(fuzz_sm_unit(&rs) * n);
                int rsE = rsS + (int)(fuzz_sm_unit(&rs) * (n - rsS));
                if( rsS > n - 1 ) rsS = n - 1;
                if( rsE > n - 1 ) rsE = n - 1;
                if( rsE < rsS ) rsE = rsS;
                ranges[rr][0] = rsS; ranges[rr][1] = rsE;
            }
            for( int c = -1; c <= 1; c++ )
                if( lb + c >= 1 && lb + c <= n - 1 )
                { ranges[nr][0] = (int)lb + c; ranges[nr][1] = n - 1; nr++; }

            for( int ri = 0; ri < nr; ri++ )
            {
                int s = ranges[ri][0], e = ranges[ri][1];
                TA_SetUnstablePeriod(TA_FUNC_UNST_ALL, 0);
                for( int u = 0; u < nbUnstIds; u++ )
                    TA_SetUnstablePeriod(unstIds[u], (unsigned int)unst);

                g_fuzzMetastock = msPass;
                fuzz_build_request(ctx->reqBuf, funcInfo, s, e, shape, seeds[si], n, vec[k], 0, unst);
                if( !fuzz_call(ctx) ) { g_fuzzMetastock = 0; if( ctx->error != TA_TEST_PASS ) return; continue; }
                cases++;
                int len;
                if( json_find_field(ctx->respBuf, "waived", &len) )
                {
                    w = json_get_int(ctx->respBuf, "waived");
                    if( w < 0 || w >= m->nbWaivers )
                    {
                        printf("  BAD WAIVER TA_%s: the serve answered waiver %d of %d\n",
                               funcInfo->name, w, m->nbWaivers);
                        ctx->failures++;
                        continue;
                    }
                    m->waiver[w].cases++;
                    m->waiver[w].funcCases++;
                    ctx->waived++;
                    continue;
                }
                if( json_is_error(ctx->respBuf) )
                {
                    printf("  SERVE ERROR TA_%s shape=%d seed=%d n=%d range=[%d,%d] unst=%d: %.160s\n",
                           funcInfo->name, shape, seeds[si], n, s, e, unst, ctx->respBuf);
                    ctx->failures++;
                    continue;
                }
                int refRc  = json_get_int(ctx->respBuf, "retCode");
                int refBeg = json_get_int(ctx->respBuf, "outBegIdx");
                int refNb  = json_get_int(ctx->respBuf, "outNBElement");
                int refLb  = json_get_int(ctx->respBuf, "lookback");
                unsigned long long refHash = fuzz_parse_hash(ctx->respBuf);
                for( w = 0; w < m->nbAdapters; w++ )
                {
                    char key[24];
                    snprintf(key, sizeof(key), "adapted%d", w);
                    int adapted = json_get_int(ctx->respBuf, key);
                    if( adapted <= 0 ) continue;
                    m->adapter[w].elements += adapted;
                    m->adapter[w].funcElements += adapted;
                    m->adapter[w].cases++;
                }

                TA_Integer curBeg = 0, curNb = 0;
                for( unsigned int o = 0; o < funcInfo->nbOutput; o++ )
                {
                    if( p.outputIsInteger[o] )
                        TA_SetOutputParamIntegerPtr(paramHolder, o, p.outIntBufs[o]);
                    else
                        TA_SetOutputParamRealPtr(paramHolder, o, p.outRealBufs[o]);
                }
                unsigned long long smaHash = 0;
                if( msPass )
                {
                    TA_RetCode smaRc = TA_CallFunc(paramHolder, s, e, &curBeg, &curNb);
                    smaHash = fuzz_hash_local(&p, (smaRc == TA_SUCCESS) ? curNb : 0);
                    TA_SetEMAVariation(TA_EMAVariation_FIRST_BAR_SEED);
                }
                TA_RetCode curRc = TA_CallFunc(paramHolder, s, e, &curBeg, &curNb);
                TA_SetEMAVariation(TA_EMAVariation_SMA_SEED);
                unsigned long long curHash =
                    fuzz_hash_local(&p, (curRc == TA_SUCCESS) ? curNb : 0);

                if( msPass && msExcluded )
                {
                    /* Their MetaStock variant is one bar shorter: a range that
                     * differs is the divergence, not the rounding the rows hold. */
                    if( (int)curRc != refRc
                        || (curRc == TA_SUCCESS && (curBeg != refBeg || curNb != refNb)) )
                        msDiverged++;
                    g_fuzzMetastock = 0;
                    continue;
                }
                if( msPass )
                {
                    msCompared++;
                    ctx->msCases++;
                    if( curRc == TA_SUCCESS && curNb > 0 && curHash != smaHash ) msMoved++;
                }

                ctx->comparisons++;
                compared++;
                if( unstPass )
                {
                    unstCompared++;
                    if( refLb > lb0 ) unstMoved++;
                }
                if( refRc == TA_SUCCESS && refNb > 0 )
                {
                    if( ri == 0 ) fullWithOutput++;
                    if( ri >= 3 ) clampWithOutput++;
                    if( large )   largeWithOutput++;
                }
                int mismatch = 0;
                if( (int)curRc != refRc ) mismatch = 1;
                else if( curRc == TA_SUCCESS )
                {
                    if( curBeg != refBeg || curNb != refNb ) mismatch = 1;
                    else if( curHash != refHash ) mismatch = 1;
                }
                if( !mismatch ) { ctx->matches++; g_fuzzMetastock = 0; continue; }

                int cls = fuzz_classify_and_report(ctx, funcInfo, &p, shape, seeds[si], n, s, e,
                                             vec[k], unst, inScale, (int)curRc, curBeg, curNb,
                                             refRc, refBeg, refNb);
                g_fuzzMetastock = 0;
                if( cls != 0 && cls != 3 && regtest_vmath_batch(funcInfo->name) )
                {
                    /* A member row or the signed-zero rule absorbed what only
                     * the kernel lane may: the lane was bypassed. */
                    printf("  KERNEL LANE BYPASSED TA_%s: a case was classed %d\n",
                           funcInfo->name, cls);
                    cls = 0;
                }
                if( cls == 0 )      ctx->failures++;
                else if( cls == 2 ) ctx->tolerated++;
                else if( cls == 3 ) ctx->vmath++;
                else                ctx->benign++;
            }
        }
    }
    TA_SetUnstablePeriod(TA_FUNC_UNST_ALL, 0);
    g_fuzzMetastock = 0;

    if( msIdx >= 0 && msExcluded )
    {
        ctx->msExcludedDiverged[msIdx] += msDiverged > 0;
        if( msDiverged == 0 )
        {
            printf("  METASTOCK EXCLUSION DEAD TA_%s: every case matched %s's MetaStock "
                   "mode under FIRST_BAR_SEED; the row's reason (%s) no longer holds\n",
                   funcInfo->name, m->libVersion, REF_MS_EXCLUDED[msIdx].why);
            ctx->failures++;
        }
    }
    else if( msIdx >= 0 )
    {
        ctx->msOracleCompared[msIdx] += msCompared > 0;
        if( msCompared == 0 || msMoved == 0 )
        {
            printf("  METASTOCK VACUOUS TA_%s: %lld case(s) compared under MetaStock, %lld "
                   "of them moved by FIRST_BAR_SEED\n", funcInfo->name, msCompared, msMoved);
            ctx->failures++;
        }
    }

    /* A waiver that swallows the function untests it; one that grows past its
     * member's ceiling is a predicate that has started to over-fire. Each axis
     * must also reach the release: an unstable period that moves no lookback
     * there, or clamp ranges that never produce output, compare nothing new. */
    if( compared == 0 )
    {
        printf("  UNCOMPARED TA_%s: every one of its %lld case(s) was waived\n", funcInfo->name, cases);
        ctx->funcsUncompared++;
        ctx->failures++;
    }
    if( nbUnstIds > 0 && compared > 0 && unstMoved == 0 )
    {
        printf("  UNSTABLE INERT TA_%s: %lld case(s) at unstable period %d, none moved "
               "the release's lookback\n", funcInfo->name, unstCompared, FUZZ_REF_UNST);
        ctx->failures++;
    }
    if( fullWithOutput > 0 && clampWithOutput == 0 )
    {
        printf("  CLAMP VACUOUS TA_%s: no range starting at the lookback produced output\n",
               funcInfo->name);
        ctx->failures++;
    }
    if( hasIntRange )
    {
        ctx->funcsLargeEligible++;
        if( largeWithOutput > 0 ) ctx->funcsLargeOutput++;
    }
    for( w = 0; w < m->nbWaivers; w++ )
        if( cases > 0 && (double)m->waiver[w].funcCases > m->waiver[w].maxFraction * (double)cases )
        {
            printf("  WAIVER CEILING TA_%s: %s waived %lld of %lld case(s), above its %.2f ceiling\n",
                   funcInfo->name, m->waiver[w].id, m->waiver[w].funcCases, cases,
                   m->waiver[w].maxFraction);
            ctx->failures++;
        }

    if( ctx->failures > failBefore ) ctx->funcsWithFailures++;
    for( i = 0; i < (unsigned int)m->nbTol; i++ )
        if( m->tol[i].funcCases > 0 )
        {
            printf("  TOLERATED TA_%s: %lld case(s) within ", funcInfo->name, m->tol[i].funcCases);
            fuzz_print_bound(&m->tol[i]);
            printf(" of %s (row %s)\n", m->libVersion, m->tol[i].func);
        }
    for( w = 0; w < m->nbAdapters; w++ )
        if( m->adapter[w].funcElements > 0 )
            printf("  ADAPTED TA_%s: %lld element(s) of %s by %s\n", funcInfo->name,
                   m->adapter[w].funcElements, m->libVersion, m->adapter[w].id);
    if( ctx->benign > benignBefore )
    {
        ctx->funcsBenign++;
        printf("  BENIGN TA_%s: %lld signed-zero case(s) (numerically equal, +0.0 vs -0.0)\n",
               funcInfo->name, ctx->benign - benignBefore);
    }
    if( ctx->vmath > vmathBefore )
        printf("  KERNEL TA_%s: %lld case(s) within %d representable double(s) of %s's libm\n",
               funcInfo->name, ctx->vmath - vmathBefore, FUZZ_VMATH_MAX_STEPS, m->libVersion);
    free_outputs(&p);
    TA_ParamHolderFree(paramHolder);
}

/* Every name the member's tables use must be a function of the release. */
static int ref_names_are_functions(const RefMember *m, const char *funcList)
{
    char needle[80];
    int i, ok = 1;
    for( i = 0; i < m->nbExcluded; i++ )
    {
        snprintf(needle, sizeof(needle), "\"TA_%s\"", m->excluded[i]);
        if( !strstr(funcList, needle) )
        { printf("FAILED: member %s excludes %s, which it lacks\n", m->version, m->excluded[i]); ok = 0; }
    }
    for( i = 0; i < m->nbTol; i++ )
    {
        if( strcmp(m->tol[i].func, "*") == 0 ) continue;
        snprintf(needle, sizeof(needle), "\"TA_%s\"", m->tol[i].func);
        if( !strstr(funcList, needle) )
        { printf("FAILED: member %s has a row for %s, which it lacks\n", m->version, m->tol[i].func); ok = 0; }
    }
    return ok;
}

ErrorNumber fuzz_ref(const char *version, const char *functionFilter)
{
    char serve[64], memberFile[96];
    static const char *argv[2];
    RefMember member;
    FILE *fp;
    int i, nbListed = 0;
    const char *q;

    printf("\n=============================================\n");
    printf("Differential fuzz vs frozen release %s\n", version);
    printf("=============================================\n");

    /* bin/ keeps whatever it was ever given: a member whose file is gone must
     * be refused here, not answered by a stale serve. */
    snprintf(memberFile, sizeof(memberFile), "../ta_ref/ta_ref_%s.c", version);
    fp = fopen(memberFile, "r");
    if( !fp )
    {
        printf("FAILED: no member ta_ref/ta_ref_%s.c\n", version);
        return TA_REGTEST_BAD_USER_PARAM;
    }
    fclose(fp);

    snprintf(serve, sizeof(serve), "./ta_ref_%s_serve", version);
    argv[0] = serve;
    argv[1] = NULL;
    CodegenPipe cp;
    if( codegen_pipe_open(&cp, argv) != TA_TEST_PASS )
    {
        printf("FAILED: cannot start %s. Build it first: scripts/build.py ref --versions=%s\n",
               serve + 2, version);
        return TA_CODEGEN_ALLOC_FAILED;
    }

    FuzzContext ctx;
    memset(&ctx, 0, sizeof(ctx));
    ctx.functionFilter = functionFilter;
    ctx.argv = argv;
    ctx.cp = &cp;
    ctx.m = &member;
    ctx.reqBuf = malloc(JSON_BUF_SIZE);
    ctx.respBuf = malloc(JSON_BUF_SIZE);
    char *funcList = malloc(JSON_BUF_SIZE);
    ctx.error = TA_TEST_PASS;
    if( !ctx.reqBuf || !ctx.respBuf || !funcList )
    { free(ctx.reqBuf); free(ctx.respBuf); free(funcList);
        codegen_pipe_close(&cp); return TA_CODEGEN_ALLOC_FAILED; }

    if( !ref_load(&cp, ctx.reqBuf, ctx.respBuf, version, &member) )
    { free(ctx.reqBuf); free(ctx.respBuf); free(funcList);
        codegen_pipe_close(&cp); return TA_CODEGEN_SUBSET_GATE_UNAVAILABLE; }
    printf("Oracle: %s (pid=%d), libta-lib %s at %.12s\n\n",
           serve + 2, cp.child_pid, member.libVersion, member.commit);

    /* Subset gate: functions added since the release are skipped (no
     * baseline). The listed count is pinned by the member, so an over-filtered
     * list cannot shrink the comparison with it. */
    if( codegen_pipe_call(&cp, "{\"method\":\"list_functions\",\"params\":{}}",
                          funcList, JSON_BUF_SIZE) != TA_TEST_PASS
        || !strstr(funcList, "\"functions\"") )
    {
        printf("FAILED: list_functions failed, so the subset gate has nothing to go on\n");
        free(ctx.reqBuf); free(ctx.respBuf); free(funcList);
        codegen_pipe_close(&cp);
        return TA_CODEGEN_SUBSET_GATE_UNAVAILABLE;
    }
    for( q = strstr(funcList, "\"TA_"); q; q = strstr(q + 1, "\"TA_") ) nbListed++;
    if( nbListed != member.nbFunctions || !ref_names_are_functions(&member, funcList) )
    {
        if( nbListed != member.nbFunctions )
            printf("FAILED: the serve lists %d functions, member %s pins %d\n",
                   nbListed, version, member.nbFunctions);
        free(ctx.reqBuf); free(ctx.respBuf); free(funcList);
        codegen_pipe_close(&cp);
        return TA_CODEGEN_SUBSET_GATE_UNAVAILABLE;
    }
    ctx.funcList = funcList;

    g_frozenEnumSkips = 0;
    TA_ForEachFunc(fuzz_one_function, &ctx);

    free(ctx.reqBuf); free(ctx.respBuf); free(funcList);
    codegen_pipe_close(&cp);

    printf("\n---------------------------------------------\n");
    printf("comparisons: %lld   matches: %lld   benign(signed-zero): %lld   "
           "tolerated: %lld   waived: %lld   failures: %lld\n",
           ctx.comparisons, ctx.matches, ctx.benign, ctx.tolerated, ctx.waived, ctx.failures);
    printf("functions: %d absent from %s, %d excluded, %d with benign-only diffs, "
           "%d with real failures\n",
           ctx.funcsAbsent, member.libVersion, ctx.funcsExcluded, ctx.funcsBenign, ctx.funcsWithFailures);
    for( i = 0; i < member.nbExcluded; i++ )
        printf("excluded: %s\n", member.excluded[i]);
    for( i = 0; i < member.nbWaivers; i++ )
        printf("waived %s: %lld case(s): %s\n",
               member.waiver[i].id, member.waiver[i].cases, member.waiver[i].why);
    for( i = 0; i < member.nbAdapters; i++ )
        printf("adapted %s: %lld element(s) in %lld case(s): %s\n", member.adapter[i].id,
               member.adapter[i].elements, member.adapter[i].cases, member.adapter[i].why);
    for( i = 0; i < member.nbTol; i++ )
        if( member.tol[i].cases > 0 )
            printf("row %s: %lld case(s), max observed %.3g\n",
                   member.tol[i].func, member.tol[i].cases, member.tol[i].maxSeen);
    if( ctx.vmath > 0 )
        printf("kernel lane: %lld case(s) within %d representable double(s) of %s's libm\n",
               ctx.vmath, FUZZ_VMATH_MAX_STEPS, member.libVersion);
    if( g_frozenEnumSkips > 0 )
        printf("enums: %lld MAType value(s) above %s's %d excluded\n",
               g_frozenEnumSkips, member.libVersion, member.maTypeMax);
    if( ctx.serverRestarts )
        printf("oracle restarts (recovered crashes): %d\n", ctx.serverRestarts);

    /* Dead rows, waivers and adapters are refused only on a full run: a filter
     * narrows the functions they apply to. The fuzz is deterministic, so zero is
     * exact. */
    if( !functionFilter || !*functionFilter )
    {
        /* default+50/+51 outruns the shortest series by design, and a function
         * like T3 multiplies its period; but most must reach output there. */
        if( ctx.funcsLargeOutput * 2 < ctx.funcsLargeEligible )
        {
            printf("FAIL: only %d of %d functions with a period produced output at "
                   "default+%d\n", ctx.funcsLargeOutput, ctx.funcsLargeEligible, FUZZ_LARGE_OFFSET);
            ctx.failures++;
        }
        for( i = 0; i < member.nbTol; i++ )
            if( member.tol[i].cases == 0 )
            {
                printf("FAIL: member %s's row %s absorbed nothing; delete it\n",
                       version, member.tol[i].func);
                ctx.failures++;
            }
        for( i = 0; i < member.nbWaivers; i++ )
            if( member.waiver[i].cases == 0 )
            {
                printf("FAIL: member %s's waiver %s waived nothing; delete it\n",
                       version, member.waiver[i].id);
                ctx.failures++;
            }
        for( i = 0; i < member.nbAdapters; i++ )
            if( member.adapter[i].elements == 0 )
            {
                printf("FAIL: member %s's adapter %s rewrote nothing; delete it\n",
                       version, member.adapter[i].id);
                ctx.failures++;
            }
        for( i = 0; member.metastock && i < REF_MS_NB_ORACLE; i++ )
            if( !ctx.msOracleCompared[i] )
            {
                printf("FAIL: %s is a MetaStock oracle function and compared nothing "
                       "under it\n", REF_MS_ORACLE[i]);
                ctx.failures++;
            }
        for( i = 0; member.metastock && i < REF_MS_NB_EXCLUDED; i++ )
            if( !ctx.msExcludedDiverged[i] )
            {
                printf("FAIL: the MetaStock exclusion %s never diverged\n", REF_MS_EXCLUDED[i].func);
                ctx.failures++;
            }
    }
    if( member.metastock )
    {
        int msRan = 0;
        for( i = 0; i < REF_MS_NB_ORACLE; i++ )
            msRan += ctx.msOracleCompared[i] > 0;
        printf("MetaStock: %lld case(s) against %s's TA_COMPATIBILITY_METASTOCK under "
               "TA_EMAVariation_FIRST_BAR_SEED, over %d function(s); %d excluded\n",
               ctx.msCases, member.libVersion, msRan, REF_MS_NB_EXCLUDED);
    }
    if( ctx.comparisons == 0 )
    {
        printf("FAIL: zero comparisons (broken %s or over-narrow filter?)\n", serve + 2);
        return TA_CODEGEN_OUTPUT_MISMATCH;
    }
    if( ctx.failures == 0 && ctx.error == TA_TEST_PASS )
    {
        printf("PASS: the current library matches %s, apart from signed zeros and the "
               "member's rows, waivers and adapters.\n", member.libVersion);
        return TA_TEST_PASS;
    }
    printf("FAIL: %lld failure(s) across %d function(s).\n",
           ctx.failures, ctx.funcsWithFailures);
    return ctx.error != TA_TEST_PASS ? ctx.error : TA_CODEGEN_OUTPUT_MISMATCH;
}

/* ======================================================================== *
 * --xlang-hash: cross-language BITWISE parity gate (issue #113).
 *
 * Proves the generated language servers compute BIT-IDENTICAL outputs to the
 * shipped in-process C library, with NO tolerance. The one carve-out is the
 * transcendental calls of Java and C# (below), the same rule --codegen applies
 * to its fixed series. It closes the two precision losses that would make a
 * %.15g cross-language comparison unable to see ~1e-10 FMA drift: (a)
 * inputs cross full-precision — a seed both sides regenerate, or lossless
 * hex-of-IEEE-bits — so no JSON float-parse rounding; (b) outputs are compared
 * by a full-precision FNV-1a hash of the raw bytes — never %.15g-serialized.
 * Since PR #96 every backend fuses the identical a*b+c sites (shared detector in
 * backends/fma.rs) and builds with -ffp-contract=off, so this gate is expected
 * GREEN; any mismatch is a real fusion-site / codegen divergence to fix.
 *
 * The C library is linked IN-PROCESS in ta_regtest, so there is no JSON-RPC
 * boundary on the C side and no precision to reconcile — it is the GOLDEN
 * reference (exactly as --ref uses the in-process current library). Each
 * language server crosses the boundary and is diffed against it, per its
 * transport (XlangServer.usesSeed):
 *   - Rust and Go: the seed transport (gen_present + fuzz_in_hash self-check).
 *   - Java, C# and TypeScript: no in-server fuzz_gen port, so the driver sends
 *     the seed-generated arrays losslessly (hex-of-IEEE-bits, the server_verify
 *     transport) and requests want_hash.
 * Every server but Rust takes the tolerance lane on a call that reaches a
 * transcendental: an element compare at its language's bound
 * (codegen_lang_transcendental_tol), since none of their math libraries is
 * the C libm. HT_DCPHASE/HT_SINE/HT_TRENDMODE on the constant shape are
 * skipped for those servers (xlang_illcond).
 * Current-vs-current, so no release's carve-outs apply: every other case is
 * bitwise. See fuzz_data.h and src/tools/ta_regtest/CLAUDE.md.
 * ======================================================================== */

/* The non-zero unstable period this gate sweeps (#116). Small on purpose: the
 * value only has to move the lookback for the leg to bite, and every extra bar
 * of unstable period is a bar of output the comparison no longer covers. The
 * ref differential sweep it replaces used 3 as well. */
#define XLANG_UNST_PERIOD 3

typedef struct {
    const char        *name;      /* "rust", "java", "csharp" — --language= tokens */
    const char        *display;   /* "Rust", "Java", "C#"                     */
    const char *const *argv;      /* server launch command                   */
    int                usesSeed;  /* transport: 1 = seed (gen_present + fuzz_in_hash
                                   * self-check: Rust, Go), 0 = lossless hex-bits
                                   * inputs (no fuzz_gen port: Java, C#, TS)  */
    double             tolTranscendental; /* > 0: calls reaching a transcendental
                                   * drop to an element compare at this bound;
                                   * 0 = every call is bitwise. DELIBERATELY independent
                                   * of the transport: inheriting the tolerance
                                   * with usesSeed=0 would silently untest 20
                                   * functions at bit level.
                                   *
                                   * Java: fdlibm != the C libm, known since
                                   * #113. C#: .NET does NOT guarantee `Math.*`
                                   * defers to the platform libm, and on some
                                   * hosts it does not — dev-nightly run
                                   * 30776189041 hit 25 TA_LN mismatches on
                                   * ubuntu-latest x86-64 while the SAME commit
                                   * was bitwise-clean on ubuntu-24.04-arm and
                                   * on a glibc-2.39 + .NET-10.0.10 dev box.
                                   * Not special values: C and C# agree
                                   * bit-for-bit on 0.0/-0.0/negatives incl. the
                                   * NaN payload — it is a normal-value 1 ULP
                                   * difference. A bitwise claim verified on one
                                   * machine is a claim about that machine.  */
    int                enumSentinel; /* 1 = this language's optional-param surface
                                   * can CARRY the integer default sentinel on a
                                   * choice-list parameter, so the #162 sentinel
                                   * leg is a real assertion there. 0 = it cannot
                                   * — see codegen_lang_can_pass_enum_sentinel. */
    CodegenPipe        cp;
    int                open;      /* 1 once the subprocess is up              */
    long long          cases;     /* cases compared against the golden        */
    long long          mism;      /* real bitwise/tolerance mismatches        */
    long long          ordInRangeFunc; /* this function's in-range order rejects */
    long long          tolCases;  /* of cases, those compared at tolTranscendental
                                   * instead of bitwise: floored and capped below */
    long long          laneEligible; /* cases the lane could have taken: accepted
                                   * vectors; the cap's base */
    int                restarts;  /* recovered subprocess crashes             */
} XlangServer;

/* 1 when this parameter vector puts the default sentinel on a CHOICE-LIST
 * parameter. Only one parameter is varied per vector and the all-defaults vector
 * never holds a sentinel, so scanning the vector is exact — and it keeps the
 * FUZZ_VEC_SENTINEL class single, rather than splitting it into two that every
 * existing `kind[k] == FUZZ_VEC_SENTINEL` test would have to be taught. */
static int xlang_sentinel_on_choice_list(const TA_FuncInfo *fi, const double *vals)
{
    for( unsigned int i = 0; i < fi->nbOptInput && i < FUZZ_MAX_OPT; i++ )
    {
        const TA_OptInputParameterInfo *oi;
        TA_GetOptInputParameterInfo(fi->handle, i, &oi);
        if( oi->type == TA_OptInput_IntegerList
            && (int)vals[i] == TA_INTEGER_DEFAULT )
            return 1;
    }
    return 0;
}

typedef struct {
    const char  *functionFilter;
    /* Only the array-transport leg reads this: every other leg gets a
     * pre-filtered sv[] (a row the filter excluded is never opened), but that
     * leg opens a C row of its own and has to apply the filter itself. */
    const char  *languageFilter;
    XlangServer *sv;
    int          nsv;
    /* C's own in-process tier check (issue #256's L2 for C, and the golden
     * half of L3) -- NOT part of `sv[]`/`nsv`: those drive the main
     * per-language hash comparison and its reporting table, and folding C
     * into that array would make it compare against itself there too. No
     * server, no spawn, no staleness risk: Batch runs via paramHolder/
     * TA_CallFunc exactly like this leg's own Lookback golden already does,
     * and Open/OpenAndFill run through ta_stream_frame.h's generated
     * TA_StreamTable, compiled straight into ta_regtest (xlang_tier_native_check). */
    long long    cNativeCases;
    long long    cNativeMism;
    char        *reqBuf;
    char        *respBuf;
    /* Dedicated buffers for the tier-agreement leg (#256) below — NEVER
     * reqBuf/respBuf: those hold the lookback request for the whole `sIdx`
     * loop (built once per vector, outside it), and a batch/Open/OpenAndFill
     * call sharing them would overwrite it mid-loop, corrupting every server
     * visited afterward for that vector. */
    char        *tierReqBuf;
    char        *tierRespBuf;
    long long    comparisons;        /* golden cases evaluated                 */
    long long    funcsSwept;         /* functions past the --function filter — printed
                                      * in the PASS line so a caller can assert the
                                      * sweep was not vacuous (synth_gate.py does)   */
    long long    nonEmpty;           /* cases with a non-empty successful output
                                      * (non-vacuity: an empty output hashes the
                                      * same on both sides, so a healthy fraction
                                      * must be non-empty for the gate to bite)   */
    long long    tolCases;           /* calls routed to a server's transcendental
                                      * tolerance path (the rest are bitwise)     */
    long long    illcondSkipped;     /* HT_DCPHASE/HT_SINE/HT_TRENDMODE calls skipped on
                                      * the zero-variance constant shape (phase of
                                      * a null signal — see xlang_illcond)    */
    long long    oorCases;           /* per-server comparisons on an out-of-range
                                      * parameter vector — the retCode-parity leg
                                      * (batch tier)                               */
    long long    oorNotRejected;     /* out-of-range vectors the in-process C
                                      * library ACCEPTED — the candidate was not
                                      * out of range, so its parity assertion was
                                      * vacuous. Fails the run.                    */
    long long    sentCases;          /* per-server comparisons on a sentinel vector */
    long long    sentEnumCases;      /* ... of which on a CHOICE-LIST sentinel. Kept
                                      * apart from sentCases because the range params
                                      * keep that total large whether this leg runs
                                      * or not (#162)                               */
    long long    lbSentEnumCases;    /* ... the same, on the lookback tier          */
    long long    sentEnumSkipped;    /* choice-list sentinel vectors skipped for a
                                      * server whose typed enum cannot carry the
                                      * sentinel (Java) — counted, not silent     */
    long long    sentNotDefault;     /* sentinel vectors where the in-process C
                                      * library did NOT reproduce the explicit
                                      * default's result. Fails the run.           */
    long long    unstCases;          /* per-server comparisons run at a NON-ZERO
                                      * unstable period (#116). Zero here means
                                      * the axis is not being exercised at all —
                                      * printed so it cannot go quiet unnoticed  */
    long long    unstFuncs;          /* functions that carried an unstable leg     */
    long long    evFuncs;            /* functions that carried a FIRST_BAR_SEED leg */
    long long    evCases;            /* server comparisons under FIRST_BAR_SEED     */
    long long    evMoved;            /* golden calls it moved off the default's     */
    long long    lbCases;            /* per-server lookback-tier comparisons       */
    long long    autoLbCases;        /* ... of which under an Auto level           */
    long long    autoLbMoved;        /* ... whose lookback the level lengthened    */
    long long    lbOorCases;         /* ... of which on an out-of-range vector     */
    long long    lbSentCases;        /* ... of which on a default-sentinel vector  */

    /* Same-server tier agreement (issue #256's B3+S5), riding THIS leg's
     * limit-case vector battery rather than a fresh one — see
     * xlang_lookback_leg's doc comment. Lookback (`srv`, above) is the
     * reference; these four count how many (vector, server) pairs actually
     * reached each additional tier. */
    long long    tierBatchCases;     /* lookback vs batch retCode compared         */
    long long    tierOpenCases;      /* ... vs Open retCode (streaming funcs only) */
    long long    tierOAFCases;       /* ... vs OpenAndFill retCode (ditto)         */
    long long    tierDataCases;      /* batch vs OpenAndFill output DATA compared
                                      * (both tiers accepted the same vector)      */
    /* Opener order (docs/spec-conformance.md, footnote [4]): the exact code of
     * Open and OpenAndFill at a short history, empty included, against the
     * lookback's verdict. A rejected parameter outranks the short history. */
    long long    ordRejectShort;     /* lookback-rejected vector, short history   */
    long long    ordInRangeReject;   /* ... of which every parameter in its range */
    long long    ordInsufficient;    /* accepted vector, one bar short or empty   */
    long long    ordAtBoundary;      /* accepted vector, exactly lookback + 1     */
    long long    ordMism;
    long long    ordInRangeNativeFunc; /* C's in-range rejects, this function   */
    int          ordInRangeFuncs;      /* functions C saw one for              */
    long long    tierBenign;         /* of tierDataCases, elements that differed
                                      * only in the sign of zero (issue #147) or
                                      * carried a differing NaN payload (#258)     */

    /* Golden Check (issue #256's L3): does a real server's batch/Open/
     * OpenAndFill retCode -- and, where both accepted, the batch output DATA
     * -- match what C's native in-process call produces for the SAME vector
     * (xlang_tier_native_check)? Compared at that server's transcendental
     * tolerance (Java/C#), same rule server_verify()/--xlang-hash already use
     * elsewhere. */
    long long    l3BatchCases;
    long long    l3OpenCases;
    long long    l3OAFCases;
    long long    l3DataCases;
    long long    l3Benign;           /* same two benign classes as tierBenign */
    int          reportedThisFunc;
    int          funcsWithFailures;
    ErrorNumber  error;
} XlangCtx;

/* Count the functions the gate will actually visit, so the banner cannot drift
 * from reality the way a hardcoded literal does (it read 162 against 165). */
static void codegen_count_cb(const TA_FuncInfo *funcInfo, void *opaqueData)
{
    (void)funcInfo;
    (*(int *)opaqueData)++;
}

static int codegen_function_count(void)
{
    int n = 0;
    TA_ForEachFunc(codegen_count_cb, &n);
    return n;
}

/* Parse a hex hash string field; *present=0 if the field is absent (which for a
 * gen_present request means the server does not speak the out_hash protocol). */
static unsigned long long xlang_parse_hash(const char *resp, const char *field, int *present)
{
    int len;
    const char *h = json_find_field(resp, field, &len);
    if( !h ) { if( present ) *present = 0; return 0; }
    if( present ) *present = 1;
    if( *h == '"' ) h++;
    return strtoull(h, NULL, 16);
}

/* Shared per-server compare: parse a server's hash-mode response and diff it
 * against the in-process C golden. Pure — no I/O. See test_codegen.h. */
XHashVerdict codegen_hash_compare(const char *resp,
                                  TA_RetCode goldRc, int goldBeg, int goldNb,
                                  unsigned long long goldHash, XHashParsed *parsed)
{
    XHashParsed local;
    int present = 0;
    if( !parsed ) parsed = &local;
    parsed->rc        = json_get_int(resp, "retCode");
    parsed->begIdx    = json_get_int(resp, "outBegIdx");
    parsed->nbElement = json_get_int(resp, "outNBElement");
    parsed->hash      = xlang_parse_hash(resp, "out_hash", &present);
    if( !present )                    return XHASH_NO_HASH;
    if( parsed->rc != (int)goldRc )   return XHASH_RETCODE;
    if( goldRc != TA_SUCCESS )        return XHASH_MATCH;  /* matching error code */
    if( parsed->begIdx != goldBeg || parsed->nbElement != goldNb )
                                      return XHASH_SHAPE;
    if( parsed->hash != goldHash )    return XHASH_BITS;
    return XHASH_MATCH;
}

/* Shared diagnostic tail (the prefix — seed/scenario — is the caller's). */
void codegen_hash_report(const char *who, TA_RetCode goldRc, int goldBeg,
                         int goldNb, unsigned long long goldHash,
                         const XHashParsed *parsed)
{
    printf("    retCode %d/%d  begIdx %d/%d  nbElem %d/%d  hash %016llx/%016llx (golden/%s)\n",
           (int)goldRc, parsed->rc, goldBeg, parsed->begIdx, goldNb, parsed->nbElement,
           goldHash, parsed->hash, who);
}

/* ---- Java-transcendental tolerance path (shared with server_verify, #113/#115)
 * Which CALLS reach a transcendental C math routine (atan/sin/cos/exp/log/...) —
 * the only ones whose Java (fdlibm) output can differ from the C libm (a few ULP),
 * hence the only ones --xlang-hash and server_verify relax from bitwise to
 * the language's codegen_lang_transcendental_tol. Every other function — including
 * sqrt/ceil/floor users (IEEE correctly-rounded) — stays bit-identical across
 * languages. ---- */

/* The MA-dispatch functions (MA, MAVP, BBANDS, MACDEXT, APO, PPO, STOCH*) route
 * to a transcendental average when a MAType optional parameter selects it, so
 * transcendental-ness is a per-CALL property (MAType params are the only
 * optInputs whose paramName contains "MAType"). */
int codegen_call_is_transcendental(const TA_FuncHandle *handle,
                                   const double optVals[], int nbOpt)
{
    const TA_FuncInfo *fi;
    if( TA_GetFuncInfo(handle, &fi) != TA_SUCCESS )
        return 0;
    if( fi->flags & TA_FUNC_FLG_USES_TRANSCENDENTAL )
        return 1;
    for( unsigned int i = 0; i < fi->nbOptInput; i++ )
    {
        const TA_OptInputParameterInfo *oi;
        TA_GetOptInputParameterInfo(handle, i, &oi);
        /* One optVals slot per optInput (default assumed beyond nbOpt). */
        double val = (optVals && (int)i < nbOpt) ? optVals[i] : oi->defaultValue;
        if( oi->paramName && strstr(oi->paramName, "MAType") &&
            ((int)val == TA_MAType_MAMA || (int)val == TA_MAType_ALMA
             || (int)val == TA_MAType_SSF || (int)val == TA_MAType_USF) )
            return 1;
    }
    return 0;
}

/* Shared tolerance element-compare (the Java transcendental path). Parallels
 * codegen_hash_compare's retCode/shape gating, then compares each output's
 * elements: reals at `tol` (relative for |v|>1, absolute otherwise), integers
 * exact. A non-finite value must match in kind, any NaN or the same infinity:
 * a bound scaled by an infinite golden accepts every value. Output field keys come from
 * `codegen_output_field`, which ranks per type. A longer output is truncated
 * and fails as a count mismatch, so keep this above the longest call either
 * gate makes. */
#define CODEGEN_TOL_MAX_OUT 32768
CTolVerdict codegen_compare_tol(const char *resp,
                                unsigned int nbOutput, const int *outIsInteger,
                                const void *const *outBufs,
                                TA_RetCode goldRc, int goldBeg, int goldNb,
                                double tol, CTolDetail *detail)
{
    CTolDetail local;
    if( !detail ) detail = &local;
    memset(detail, 0, sizeof(*detail));
    /* -1 equals no TA_RetCode, so such a reply is a retCode mismatch. */
    detail->rc        = json_lacks_retcode(resp) ? -1 : json_get_int(resp, "retCode");
    detail->begIdx    = json_get_int(resp, "outBegIdx");
    detail->nbElement = json_get_int(resp, "outNBElement");
    if( detail->rc != (int)goldRc )   return CTOL_RETCODE;
    if( goldRc != TA_SUCCESS )        return CTOL_MATCH;   /* matching error code */
    if( detail->begIdx != goldBeg || detail->nbElement != goldNb )
                                      return CTOL_SHAPE;
    if( goldNb <= 0 )                 return CTOL_MATCH;

    CTolVerdict verdict = CTOL_MATCH;
    for( unsigned int o = 0; o < nbOutput && o < MAX_OUTPUTS; o++ )
    {
        char field[32];
        codegen_output_field(field, sizeof(field), outIsInteger, o);
        if( outIsInteger[o] )
        {
            static TA_Integer srv[CODEGEN_TOL_MAX_OUT];
            int cnt = json_get_int_array(resp, field, srv, CODEGEN_TOL_MAX_OUT);
            if( cnt != goldNb )
            { detail->output = (int)o; detail->isInt = 1; detail->srvCount = cnt; return CTOL_COUNT; }
            const TA_Integer *gold = (const TA_Integer *)outBufs[o];
            for( int j = 0; j < goldNb && verdict == CTOL_MATCH; j++ )
                if( gold[j] != srv[j] )
                {
                    detail->output = (int)o; detail->element = j; detail->isInt = 1;
                    detail->cInt = gold[j]; detail->sInt = srv[j];
                    verdict = CTOL_VALUE;
                }
            if( verdict != CTOL_MATCH && tol <= 0.0 ) return verdict;
        }
        else
        {
            static TA_Real srv[CODEGEN_TOL_MAX_OUT];
            int cnt = json_get_double_array(resp, field, srv, CODEGEN_TOL_MAX_OUT);
            if( cnt != goldNb )
            { detail->output = (int)o; detail->isInt = 0; detail->srvCount = cnt; return CTOL_COUNT; }
            const TA_Real *gold = (const TA_Real *)outBufs[o];
            for( int j = 0; j < goldNb; j++ )
            {
                double c = gold[j], sv = srv[j];
                double diff = fabs(c - sv);
                double t = (fabs(c) > 1.0) ? tol * fabs(c) : tol;
                int bad;
                if( tol < 0.0 )
                    bad = memcmp(&c, &sv, sizeof(double)) != 0;
                else
                {
                    double dev = codegen_scaled_dev(c, sv);
                    if( dev > detail->maxDev ) detail->maxDev = dev;
                    if( !isfinite(c) || !isfinite(sv) )
                        bad = dev > 0.0;
                    else
                        bad = diff > t;
                }
                if( bad && verdict == CTOL_MATCH )
                {
                    detail->output = (int)o; detail->element = j; detail->isInt = 0;
                    detail->cReal = c; detail->sReal = sv;
                    verdict = CTOL_VALUE;
                }
                if( verdict != CTOL_MATCH && tol <= 0.0 ) return verdict;
            }
        }
    }
    return verdict;
}

/* Send req to one server; reopen once if it died (a dead server that cannot be
 * recovered marks itself closed so the run fails loudly — never a false green). */
static int xlang_call(XlangServer *s, const char *req, char *resp)
{
    if( !s->open ) return 0;
    if( codegen_pipe_call(&s->cp, req, resp, JSON_BUF_SIZE) == TA_TEST_PASS ) return 1;
    s->restarts++;
    codegen_pipe_close(&s->cp);
    if( codegen_pipe_open(&s->cp, s->argv) != TA_TEST_PASS ) { s->open = 0; return 0; }
    if( codegen_pipe_call(&s->cp, req, resp, JSON_BUF_SIZE) == TA_TEST_PASS ) return 1;
    s->open = 0;
    return 0;
}

/* Golden input hash: hash the seed-generated O,H,L,C,V,OI arrays in order —
 * byte-identical to each server's fuzz_in_hash handler. */
static unsigned long long xlang_in_hash_local(int shape, int seed, int n)
{
    fuzz_gen(shape, seed, n,
             g_fzBuf[0], g_fzBuf[1], g_fzBuf[2], g_fzBuf[3], g_fzBuf[4], g_fzBuf[5]);
    unsigned long long h = fuzz_hash_init();
    for( int a = 0; a < 6; a++ )
        h = fuzz_hash_bytes(h, g_fzBuf[a], (unsigned long)n * sizeof(double));
    return fuzz_hash_fin(h);
}

/* Phase 1: prove every SEED-transport server's ported fuzz_gen reproduces the C
 * inputs exactly. A divergence here would surface below as an output mismatch,
 * but reporting it as an INPUT mismatch isolates a generator-port bug from a real
 * indicator bug. Hex-transport servers (Java) receive the driver's exact arrays,
 * so they have no fuzz_gen port to self-check — they are skipped here. Returns
 * the number of input-port mismatches (0 = all seed ports bit-identical). */
static int xlang_selfcheck_inputs(XlangCtx *ctx)
{
    static const int sizes[] = {40, 120, 240};
    static const int seeds[] = {1, 2, 3};
    int fails = 0;
    printf("Input-port self-check (fuzz_gen parity)...\n");
    for( int shape = 0; shape < FUZZ_NSHAPES; shape++ )
    for( int si = 0; si < (int)(sizeof(seeds)/sizeof(seeds[0])); si++ )
    for( int zi = 0; zi < (int)(sizeof(sizes)/sizeof(sizes[0])); zi++ )
    {
        int n = sizes[zi]; if( n > FUZZ_MAXN ) n = FUZZ_MAXN;
        unsigned long long gold = xlang_in_hash_local(shape, seeds[si], n);
        snprintf(ctx->reqBuf, JSON_BUF_SIZE,
                 "{\"method\":\"fuzz_in_hash\",\"params\":{"
                 "\"gen_shape\":%d,\"gen_seed\":%d,\"gen_n\":%d}}", shape, seeds[si], n);
        for( int s = 0; s < ctx->nsv; s++ )
        {
            XlangServer *sv = &ctx->sv[s];
            if( !sv->open || !sv->usesSeed ) continue;   /* hex servers send inputs */
            if( !xlang_call(sv, ctx->reqBuf, ctx->respBuf) )
            {
                printf("  INPUT PIPE FAIL [%s] shape=%d seed=%d n=%d\n",
                       sv->display, shape, seeds[si], n);
                fails++; ctx->error = TA_CODEGEN_PIPE_READ_FAILED; continue;
            }
            int present = 0;
            unsigned long long ih = xlang_parse_hash(ctx->respBuf, "in_hash", &present);
            if( !present )
            {
                printf("  INPUT PROTOCOL MISSING [%s]: no fuzz_in_hash support "
                       "(server out of date?)\n", sv->display);
                fails++; ctx->error = TA_CODEGEN_OUTPUT_MISMATCH; continue;
            }
            if( ih != gold )
            {
                printf("  INPUT PORT MISMATCH [%s] shape=%d seed=%d n=%d: "
                       "server=%016llx golden=%016llx — the ported fuzz_gen "
                       "diverges from fuzz_data.h (fix before trusting outputs)\n",
                       sv->display, shape, seeds[si], n, ih, gold);
                fails++;
            }
        }
    }
    if( !fails ) printf("  input-port parity: OK (all seed servers reproduce fuzz_gen bit-for-bit)\n");
    return fails;
}

/* HT_DCPHASE and HT_SINE derive their output from atan2 of the Hilbert
 * transform's in-phase/quadrature components. On a zero-variance signal
 * (FUZZ_CONSTANT: flat O=H=L=C) those components are floating-point noise (~0),
 * so the phase is atan2(≈0,≈0) — chaotically sensitive to the last bit of every
 * transcendental step. C and Rust share the system libm and stay BIT-IDENTICAL
 * there (0 mismatches), but Java's fdlibm differs by a few ULP and this
 * ill-conditioning amplifies that to whole degrees. It is not a codegen
 * divergence — every non-degenerate shape agrees within the 1e-9 tolerance, and
 * atan2 of a null signal is mathematically undefined — so no fixed tolerance can
 * separate it from fdlibm noise. HT_TRENDMODE branches on the same phase, so
 * there the difference is its integer output flipping. The tolerance-lane legs
 * skip exactly these three functions on exactly the constant shape (reported as
 * a skip count for transparency); every other shape, function, and language
 * stays fully gated. */
static int xlang_illcond(const char *name, int shape)
{
    return shape == FUZZ_CONSTANT &&
           (strcmp(name, "HT_DCPHASE") == 0 || strcmp(name, "HT_SINE") == 0 ||
            strcmp(name, "HT_TRENDMODE") == 0);
}

/* STC over a straight line: its MACD settles on a constant, and the %K of a
 * range that is rounding alone answers 0, 50 or 100. */
static int xlang_illcond_unfused(const char *name, int shape)
{
    return shape == FUZZ_MONO_UP && strcmp(name, "STC") == 0;
}

/* A tolerance-lane call is held to its language's bound unless a row names its
 * language, function and shape: no wildcard, and a call matching no row is not
 * loosened. A bound is about 3x the largest deviation measured, and a row that
 * held nothing on an unfiltered run is deleted. A row belongs to the C library
 * it was measured against, since the golden's libm decides whether a call needs
 * it: on any other host it neither loosens nor counts as dead. */
#if defined(__GLIBC__) && defined(__x86_64__)
#define XLANG_HOST_GLIBC_X86_64 1
#else
#define XLANG_HOST_GLIBC_X86_64 0
#endif

typedef struct
{
    int         host;    /* an XLANG_HOST_* value: non-zero on the row's host */
    const char *lang;
    const char *func;
    int         shape;
    double      tol;
    long long   held;    /* calls over the language's bound, within the row's */
    double      maxDev;  /* largest deviation among the row's calls */
} XlangTolRow;

static XlangTolRow g_xlangTolRows[] = {
    /* A ROC of +/-3e37 bars cancels to 1e-16 of its operands, so the 1 ULP by
     * which Go's exp differs from glibc on some ALMA weights moves the output. */
    { XLANG_HOST_GLIBC_X86_64, "go", "KSTEXT", FUZZ_DOMAIN_MAX, 4e-3, 0, 0.0 }, /* measured 1.296e-3 */
#ifndef TA_REGTEST_UNFUSED
    /* What is left once the operands cancel is rounding, which one fused step
     * and two plain ones do differently. */
#define TS_ROW(func, shape, tol) { 1, "ts", func, shape, tol, 0, 0.0 }, { 1, "tswasm", func, shape, tol, 0, 0.0 }
    TS_ROW("DEMA",        FUZZ_EXTREME,    1e-7),  /* measured 2.980e-8 */
    TS_ROW("KVO",         FUZZ_EXTREME,    5e-10), /* measured 1.674e-10 */
    TS_ROW("ROOFING",     FUZZ_EXTREME,    3e-10), /* measured 1.051e-10 */
    TS_ROW("WAVETREND",   FUZZ_CANDLE,     1e-9),  /* measured 3.050e-10 */
    TS_ROW("KST",         FUZZ_DOMAIN_MAX, 50.0),  /* measured 16 */
    TS_ROW("KSTEXT",      FUZZ_DOMAIN_MAX, 50.0),  /* measured 16 */
    TS_ROW("PPO",         FUZZ_DOMAIN_MAX, 6e-10), /* measured 2.076e-10 */
    TS_ROW("SWAK_BUTTER", FUZZ_DOMAIN_MAX, 5e-10), /* measured 1.659e-10 */
#endif
};
#define NB_XLANG_TOL_ROWS ((int)(sizeof(g_xlangTolRows)/sizeof(g_xlangTolRows[0])))

static XlangTolRow *xlang_tol_row(const char *lang, const char *func, int shape)
{
    for( int i = 0; i < NB_XLANG_TOL_ROWS; i++ )
        if( g_xlangTolRows[i].host && g_xlangTolRows[i].shape == shape &&
            strcmp(g_xlangTolRows[i].lang, lang) == 0 &&
            strcmp(g_xlangTolRows[i].func, func) == 0 )
            return &g_xlangTolRows[i];
    return NULL;
}

/* 0 when every row has a key of its own and loosens its language's bound. */
static int xlang_tol_rows_invalid(void)
{
    int bad = 0;
    for( int i = 0; i < NB_XLANG_TOL_ROWS; i++ )
    {
        const XlangTolRow *r = &g_xlangTolRows[i];
        if( !r->host ) continue;
        double bound = codegen_lang_transcendental_tol(r->lang);
        if( !(bound > 0.0) || !(r->tol > bound) )
        {
            printf("FAIL — TOL ROW [%s] TA_%s shape %d: bound %g does not loosen the "
                   "language's %g.\n", r->lang, r->func, r->shape, r->tol, bound);
            bad++;
        }
        if( xlang_tol_row(r->lang, r->func, r->shape) != r )
        {
            printf("FAIL — TOL ROW [%s] TA_%s shape %d is listed twice.\n",
                   r->lang, r->func, r->shape);
            bad++;
        }
    }
    return bad;
}

/* Build a per-function TA_<name> request with LOSSLESS hex-bits inputs (the
 * server_verify transport, #115) for servers without a fuzz_gen port (Java,
 * #114): the driver already holds the exact seed-generated arrays, so it
 * serializes them directly rather than asking the server to regenerate. When
 * wantHash, the request carries want_hash so the server returns out_hash for the
 * bitwise path; otherwise it returns the arrays themselves (the
 * Java-transcendental tolerance path) — lossless either way since #257/#258.
 * Inputs map exactly as setup_inputs / build_json_request:
 * single or real0 = close, real1 = volume, price = OHLCV per flags. */
static void xlang_build_hex_request(char *buf, const TA_FuncInfo *fi,
                                    const TA_History *hist, int nbBars,
                                    int s, int e, const double *optVals,
                                    int unstPeriod, int wantHash)
{
    int pos = codegen_appendf(buf, JSON_BUF_SIZE, 0,
        "{\"method\":\"TA_%s\",\"params\":{\"startIdx\":%d,\"endIdx\":%d",
        fi->name, s, e);

    int totalRealInputs = 0;
    for( unsigned int i = 0; i < fi->nbInput; i++ )
    {
        const TA_InputParameterInfo *ii;
        TA_GetInputParameterInfo(fi->handle, i, &ii);
        if( ii->type == TA_Input_Real ) totalRealInputs++;
    }

    int realCount = 0;
    for( unsigned int i = 0; i < fi->nbInput; i++ )
    {
        const TA_InputParameterInfo *ii;
        TA_GetInputParameterInfo(fi->handle, i, &ii);
        if( ii->type == TA_Input_Price )
        {
            const struct { TA_InputFlags flag; const char *key; const TA_Real *data; } comp[] = {
                { TA_IN_PRICE_OPEN,         "inOpen",         hist->open },
                { TA_IN_PRICE_HIGH,         "inHigh",         hist->high },
                { TA_IN_PRICE_LOW,          "inLow",          hist->low },
                { TA_IN_PRICE_CLOSE,        "inClose",        hist->close },
                { TA_IN_PRICE_VOLUME,       "inVolume",       hist->volume },
                { TA_IN_PRICE_OPENINTEREST, "inOpenInterest", hist->openInterest },
            };
            for( int c = 0; c < 6; c++ )
                if( ii->flags & comp[c].flag )
                {
                    pos = codegen_appendf(buf, JSON_BUF_SIZE, pos, ",\"%s\":", comp[c].key);
                    pos = codegen_write_hexbits_array(buf, JSON_BUF_SIZE, pos,
                                                       comp[c].data, nbBars);
                }
        }
        else if( ii->type == TA_Input_Real )
        {
            const TA_Real *data = (realCount == 0) ? hist->close
                                : (realCount == 1) ? hist->volume : hist->close;
            if( totalRealInputs == 1 )
                pos = codegen_appendf(buf, JSON_BUF_SIZE, pos, ",\"inReal\":");
            else
                pos = codegen_appendf(buf, JSON_BUF_SIZE, pos, ",\"inReal%d\":", realCount);
            pos = codegen_write_hexbits_array(buf, JSON_BUF_SIZE, pos, data, nbBars);
            realCount++;
        }
    }

    for( unsigned int i = 0; i < fi->nbOptInput; i++ )
    {
        const TA_OptInputParameterInfo *oi;
        TA_GetOptInputParameterInfo(fi->handle, i, &oi);
        if( oi->type == TA_OptInput_RealRange || oi->type == TA_OptInput_RealList )
            pos = codegen_appendf(buf, JSON_BUF_SIZE, pos, ",\"%s\":%.17g", oi->paramName, optVals[i]);
        else
            pos = codegen_appendf(buf, JSON_BUF_SIZE, pos, ",\"%s\":%d", oi->paramName, (int)optVals[i]);
    }

    if( fi->flags & TA_FUNC_FLG_UNST_PER )
        pos = codegen_appendf(buf, JSON_BUF_SIZE, pos, ",\"unstablePeriod\":%d", unstPeriod);
    if( wantHash )
        pos = codegen_appendf(buf, JSON_BUF_SIZE, pos, ",\"want_hash\":1");
    codegen_appendf(buf, JSON_BUF_SIZE, pos, "}}");
}

/* Load one parameter vector into the ta_abstract holder (shared by the batch
 * leg, the sentinel's explicit-default re-run, and the lookback leg). */
static void xlang_set_opt_params(TA_ParamHolder *paramHolder, const TA_FuncInfo *fi,
                                 const double *vals)
{
    for( unsigned int i = 0; i < fi->nbOptInput && i < FUZZ_MAX_OPT; i++ )
    {
        const TA_OptInputParameterInfo *oi;
        TA_GetOptInputParameterInfo(fi->handle, i, &oi);
        if( oi->type == TA_OptInput_RealRange || oi->type == TA_OptInput_RealList )
            TA_SetOptInputParamReal(paramHolder, i, vals[i]);
        else
            TA_SetOptInputParamInteger(paramHolder, i, (int)vals[i]);
    }
}

/* Print one parameter vector for a diagnostic line. */
static void xlang_print_params(const TA_FuncInfo *fi, const double *vals)
{
    for( unsigned int q = 0; q < fi->nbOptInput; q++ )
    {
        const TA_OptInputParameterInfo *oi;
        TA_GetOptInputParameterInfo(fi->handle, q, &oi);
        printf(" %s=%.15g", oi->paramName, vals[q]);
    }
}

/* ---- Lookback tier (issue #148) --------------------------------------------
 * The lookback entry point validates the same optional parameters as the batch
 * call, from its own copy of the check, and a backend can therefore diverge at
 * one tier and not the other. #148 was missing at BOTH: the Rust backend's
 * single validation helper feeds lookback, batch and stream, so an absent arm
 * silently un-gated all of them. This leg compares the lookback each language
 * reports for the SAME parameter vector, including the out-of-range vectors —
 * where the answer must be "rejected", not a number.
 *
 * Lookback is a pure function of the optional parameters, so it is swept once
 * per parameter vector rather than once per (shape, seed, size, subrange).
 * `abstract_get_lookback` is the RPC every generated server already implements
 * (test_abstract.c drives it at default parameters). */
static void xlang_build_lookback_request(char *buf, const TA_FuncInfo *fi,
                                         const double *optVals)
{
    int pos = codegen_appendf(buf, JSON_BUF_SIZE, 0,
        "{\"method\":\"abstract_get_lookback\",\"params\":{\"funcName\":\"%s\"", fi->name);
    for( unsigned int i = 0; i < fi->nbOptInput; i++ )
    {
        const TA_OptInputParameterInfo *oi;
        TA_GetOptInputParameterInfo(fi->handle, i, &oi);
        if( oi->type == TA_OptInput_RealRange || oi->type == TA_OptInput_RealList )
            pos = codegen_appendf(buf, JSON_BUF_SIZE, pos, ",\"%s\":%.17g", oi->paramName, optVals[i]);
        else
            pos = codegen_appendf(buf, JSON_BUF_SIZE, pos, ",\"%s\":%d", oi->paramName, (int)optVals[i]);
    }
    codegen_appendf(buf, JSON_BUF_SIZE, pos, "}}");
}

/* Normalize a server's `lookback` reply to the C convention: >= 0 is a real
 * lookback, -1 means "parameters rejected". All four servers now emit that
 * convention on the wire directly — the Rust crate's `<fn>_lookback` returns
 * `Result<usize, RetCode>`, and its server maps `Err` to the JSON literal -1
 * at the response boundary, same as C/Java/C# — so a plain signed parse is
 * enough; no backend needs a width-dependent sentinel test here.
 * *present = 0 when the field is absent (server error / unknown method). */
static long long xlang_lookback_norm(const char *resp, int *present)
{
    int len;
    const char *v = json_find_field(resp, "lookback", &len);
    if( !v ) { if( present ) *present = 0; return -1; }
    if( present ) *present = 1;
    if( *v == '"' ) v++;
    return strtoll(v, NULL, 10);
}

/* ---- Same-server tier agreement: Lookback vs Batch vs Open vs OpenAndFill
 * (issue #256, completing L2's B3+S5) ---------------------------------------
 *
 * A fixed history, built ONCE and read-only afterward. FUZZ_RANDWALK is real,
 * price-shaped, finite data, already trusted everywhere else in this gate.
 * A vector whose lookback reaches LB_TIER_N produces no output here, so its
 * tier compares see return codes only and the array-transport leg compares
 * nothing for it.
 */
#define LB_TIER_N 256
typedef char lb_tier_n_fits_fuzz_buf[LB_TIER_N <= FUZZ_MAXN ? 1 : -1];
static double g_lbTierO[LB_TIER_N], g_lbTierH[LB_TIER_N], g_lbTierL[LB_TIER_N],
              g_lbTierC[LB_TIER_N], g_lbTierV[LB_TIER_N], g_lbTierOI[LB_TIER_N];
static int    g_lbTierInit = 0;

static void lb_tier_buf_init(void)
{
    if( g_lbTierInit ) return;
    fuzz_gen(FUZZ_RANDWALK, 7, LB_TIER_N,
             g_lbTierO, g_lbTierH, g_lbTierL, g_lbTierC, g_lbTierV, g_lbTierOI);
    g_lbTierInit = 1;
}

/* Half, not all, of the series: the vectors around the default need more
 * history than the default itself. */
static void tier_series_check(const TA_FuncInfo *fi, void *opaque)
{
    TA_ParamHolder *ph = NULL;
    TA_Integer lb = -1;
    if( TA_ParamHolderAlloc(fi->handle, &ph) != TA_SUCCESS
        || TA_GetLookback(ph, &lb) != TA_SUCCESS || lb > LB_TIER_N / 2 )
    {
        printf("FAIL - TA_%s: default lookback %d needs more than half of the %d-bar\n"
               "       tier series. Raise LB_TIER_N in test_codegen.c.\n",
               fi->name, (int)lb, LB_TIER_N);
        (*(int *)opaque)++;
    }
    if( ph ) TA_ParamHolderFree(ph);
}

static int xlang_tier_series_fits(void)
{
    int tooLong = 0;
    TA_ForEachFunc(tier_series_check, &tooLong);
    return tooLong == 0;
}

/* Which fixed LB_TIER_N buffer feeds a given flattened input array slot --
 * the SINGLE definition xlang_build_tier_request's JSON payload and
 * xlang_tier_native_check's direct TA_StreamTable call both draw from, so the
 * two can never end up feeding a "same vector" comparison from different
 * data (issue #256's L3 depends on this: a drift here would manufacture a
 * value mismatch that is really a data mismatch, not a real divergence). */
static const TA_Real *xlang_tier_price_buf(TA_InputFlags flag)
{
    switch( flag )
    {
        case TA_IN_PRICE_OPEN:         return g_lbTierO;
        case TA_IN_PRICE_HIGH:         return g_lbTierH;
        case TA_IN_PRICE_LOW:          return g_lbTierL;
        case TA_IN_PRICE_CLOSE:        return g_lbTierC;
        case TA_IN_PRICE_VOLUME:       return g_lbTierV;
        case TA_IN_PRICE_OPENINTEREST: return g_lbTierOI;
        default:                       return g_lbTierC;
    }
}

/* A genuinely distinct buffer per plain-real slot -- MULT/ADD/SUB/DIV need at
 * least 2, and this stays correct for any future function with more instead
 * of quietly repeating the same array past slot 1. MAVP's `inPeriods` rides
 * this arm too: it is TA_Input_Real like any other (ta_codegen's CLAUDE.md —
 * "the server names real inputs positionally, not by the ta_abstract input
 * name"), not a distinct ta_abstract input type. */
static const TA_Real *xlang_tier_real_buf(int realIndex)
{
    static const TA_Real *const realSlots[] = {
        g_lbTierC, g_lbTierV, g_lbTierO, g_lbTierH, g_lbTierL, g_lbTierOI
    };
    return realSlots[realIndex % 6];
}

/* Build one tier-agreement request: the plain TA_<name> method over the fixed
 * LB_TIER_N-bar buffer, always full-array (never want_hash — the values
 * themselves are what gets compared, same-server). benchMode: 0 = batch,
 * 1 = Open, 2 = OpenAndFill (the `bench_mode` field every server's plain
 * handler already answers — see server_gen.rs's emit_c/java/rust/csharp
 * warmup arms). Mirrors xlang_build_hex_request's input serialization. */
static void xlang_build_tier_request(char *buf, const TA_FuncInfo *fi,
                                     const double *optVals, int benchMode, int histLen)
{
    int nArr = histLen < 0 ? 0 : histLen;
    int pos = codegen_appendf(buf, JSON_BUF_SIZE, 0,
        "{\"method\":\"TA_%s\",\"params\":{\"startIdx\":0,\"endIdx\":%d",
        fi->name, histLen - 1);

    int totalRealInputs = 0;
    for( unsigned int i = 0; i < fi->nbInput; i++ )
    {
        const TA_InputParameterInfo *ii;
        TA_GetInputParameterInfo(fi->handle, i, &ii);
        if( ii->type == TA_Input_Real ) totalRealInputs++;
    }
    int realCount = 0;
    for( unsigned int i = 0; i < fi->nbInput; i++ )
    {
        const TA_InputParameterInfo *ii;
        TA_GetInputParameterInfo(fi->handle, i, &ii);
        if( ii->type == TA_Input_Price )
        {
            static const struct { TA_InputFlags flag; const char *key; } comp[] = {
                { TA_IN_PRICE_OPEN,         "inOpen"         },
                { TA_IN_PRICE_HIGH,         "inHigh"         },
                { TA_IN_PRICE_LOW,          "inLow"          },
                { TA_IN_PRICE_CLOSE,        "inClose"        },
                { TA_IN_PRICE_VOLUME,       "inVolume"       },
                { TA_IN_PRICE_OPENINTEREST, "inOpenInterest" },
            };
            for( int c = 0; c < 6; c++ )
                if( ii->flags & comp[c].flag )
                {
                    pos = codegen_appendf(buf, JSON_BUF_SIZE, pos, ",\"%s\":", comp[c].key);
                    pos = codegen_write_hexbits_array(buf, JSON_BUF_SIZE, pos,
                                                       xlang_tier_price_buf(comp[c].flag), nArr);
                }
        }
        else if( ii->type == TA_Input_Real )
        {
            if( totalRealInputs == 1 )
                pos = codegen_appendf(buf, JSON_BUF_SIZE, pos, ",\"inReal\":");
            else
                pos = codegen_appendf(buf, JSON_BUF_SIZE, pos, ",\"inReal%d\":", realCount);
            pos = codegen_write_hexbits_array(buf, JSON_BUF_SIZE, pos,
                                              xlang_tier_real_buf(realCount), nArr);
            realCount++;
        }
    }

    for( unsigned int i = 0; i < fi->nbOptInput; i++ )
    {
        const TA_OptInputParameterInfo *oi;
        TA_GetOptInputParameterInfo(fi->handle, i, &oi);
        if( oi->type == TA_OptInput_RealRange || oi->type == TA_OptInput_RealList )
            pos = codegen_appendf(buf, JSON_BUF_SIZE, pos, ",\"%s\":%.17g", oi->paramName, optVals[i]);
        else
            pos = codegen_appendf(buf, JSON_BUF_SIZE, pos, ",\"%s\":%d", oi->paramName, (int)optVals[i]);
    }

    /* Ambient unstable period is pinned to 0 for the whole leg (see
     * xlang_lookback_leg) — send that explicitly rather than let a server
     * default to whatever it was last told for a DIFFERENT function. */
    if( fi->flags & TA_FUNC_FLG_UNST_PER )
        pos = codegen_appendf(buf, JSON_BUF_SIZE, pos, ",\"unstablePeriod\":0");
    if( benchMode != 0 )
        pos = codegen_appendf(buf, JSON_BUF_SIZE, pos, ",\"bench_mode\":%d", benchMode);

    codegen_appendf(buf, JSON_BUF_SIZE, pos, "}}");
}

#define LB_TIER_MAX_OUT MAX_OUTPUTS

typedef struct {
    int       rc, begIdx, nbElement;
    int       isInt[LB_TIER_MAX_OUT];
    double    real[LB_TIER_MAX_OUT][LB_TIER_N];
    TA_Integer intg[LB_TIER_MAX_OUT][LB_TIER_N];
} LbTierResp;

/* Parse a plain-batch-shaped response (retCode/outBegIdx/outNBElement plus one
 * array field per output, in ta_abstract's logical order) — shared by the
 * batch and OpenAndFill legs below; Open's response carries no array (its
 * value is never wired to a JSON field — see the doc comment on the rS5 leg
 * below), so only its retCode is read, directly, by the caller. */
static void xlang_tier_parse(const TA_FuncInfo *fi, const char *resp, LbTierResp *out)
{
    out->rc        = json_get_int(resp, "retCode");
    out->begIdx    = json_get_int(resp, "outBegIdx");
    out->nbElement = json_get_int(resp, "outNBElement");
    for( unsigned int o = 0; o < fi->nbOutput && o < LB_TIER_MAX_OUT; o++ )
    {
        const TA_OutputParameterInfo *oi;
        TA_GetOutputParameterInfo(fi->handle, o, &oi);
        out->isInt[o] = (oi->type == TA_Output_Integer);
    }
    for( unsigned int o = 0; o < fi->nbOutput && o < LB_TIER_MAX_OUT; o++ )
    {
        char field[24];
        /* `isInt` is filled for every output first: the key depends on how many
         * SAME-typed outputs precede this one, which the one-pass form could
         * only know by carrying its own counters — a second copy of the rule. */
        codegen_output_field(field, sizeof(field), out->isInt, o);
        if( out->isInt[o] )
            json_get_int_array(resp, field, out->intg[o], LB_TIER_N);
        else
            json_get_double_array(resp, field, out->real[o], LB_TIER_N);
    }
}

/* Compare two full responses on the SAME accepted vector. `a` is always the
 * reference side (this same backend's own batch, for `tol == 0.0`; C's
 * native golden, for `tol > 0`) and `b` the side under test — load-bearing,
 * because the tolerance below scales by `a`'s magnitude only, exactly
 * matching `codegen_compare_tol`'s `t = (fabs(c) > 1.0) ? tol * fabs(c) :
 * tol` (scaling by `max(|a|,|b|)` instead would let a real bug in `b` widen
 * its own tolerance window). `tol == 0.0` is the SAME-SERVER contract (batch
 * vs its own OpenAndFill — same params, same data, so any bit difference is
 * real except the one documented exception: a batch rescan and a stream fill
 * may legitimately keep the opposite sign of zero, issue #147, "Signed zero:
 * a value contract, not a bit contract" — stream_verify counts exactly this
 * same OpenAndFill-vs-batch case as benign). `tol > 0` is the CROSS-LANGUAGE
 * contract (issue #256's L3, a server vs C's golden): a call reaching a
 * transcendental may land on a different libm (Java's fdlibm, .NET's or a JS
 * engine's unguaranteed Math.*), the same per-language bound
 * server_verify()/--xlang-hash already tolerate there — relative for |v|>1,
 * absolute otherwise. A NaN carries no bit contract either way: two NaNs of
 * any payload are a match, at any `tol`, as in `codegen_compare_tol`; an
 * infinity matches only the same infinity. That is a statement about the LIBMS, not about the
 * wire any more: the transport reproduces a payload exactly since #258, but
 * which payload fdlibm or .NET hands back for the same input was never
 * specified.
 * Returns 1 on a real divergence, 0 otherwise; *benign counts the
 * signed-zero-only and NaN-payload-only elements. At `tol > 0` every element
 * is scanned and *maxDev gets the largest codegen_scaled_dev. */
static int xlang_tier_data_diff(const TA_FuncInfo *fi, const LbTierResp *a,
                                const LbTierResp *b, double tol, long long *benign,
                                double *maxDev)
{
    if( a->begIdx != b->begIdx || a->nbElement != b->nbElement ) return 1;
    int n = a->nbElement;
    int bad = 0;
    for( unsigned int o = 0; o < fi->nbOutput && o < LB_TIER_MAX_OUT; o++ )
    {
        if( a->isInt[o] )
        {
            for( int j = 0; j < n; j++ )
                if( a->intg[o][j] != b->intg[o][j] )
                {
                    if( tol <= 0.0 ) return 1;
                    bad = 1;
                    break;
                }
        }
        else
        {
            for( int j = 0; j < n; j++ )
            {
                double x = a->real[o][j], y = b->real[o][j];
                if( memcmp(&x, &y, sizeof(double)) == 0 ) continue;
                if( isnan(x) && isnan(y) ) { (*benign)++; continue; }
                if( x == y ) { (*benign)++; continue; }   /* +0.0 vs -0.0 */
                if( tol <= 0.0 ) return 1;
                double dev = codegen_scaled_dev(x, y);
                if( maxDev && dev > *maxDev ) *maxDev = dev;
                if( isnan(x) != isnan(y) || !isfinite(x) || !isfinite(y) )
                    bad = 1;
                else
                {
                    double t = (fabs(x) > 1.0) ? tol * fabs(x) : tol;
                    if( !(fabs(x - y) <= t) ) bad = 1;
                }
            }
        }
    }
    return bad;
}

/* Raw results of one same-server tier probe (batch + Open + OpenAndFill),
 * returned so the caller can do more with them: xlang_tier_self_check's own
 * same-backend consistency check, and xlang_tier_gold_check's cross-language
 * one right after it. */
typedef struct {
    LbTierResp batchR;
    int        haveBatch;
    int        openRc;
    int        haveOpen;
    LbTierResp oafR;
    int        haveOaf;
} XlangTierResults;

static int xlang_tier_reply_ok(XlangCtx *ctx, const TA_FuncInfo *funcInfo,
                               const double *optVals, XlangServer *sv, const char *leg)
{
    if( !json_lacks_retcode(ctx->tierRespBuf) ) return 1;
    sv->mism++;
    if( ctx->reportedThisFunc < 3 )
    {
        ctx->reportedThisFunc++;
        printf("  XLANG TIER NO RETCODE TA_%s  %s on %s: %.160s  params:",
               funcInfo->name, leg, sv->display, ctx->tierRespBuf);
        xlang_print_params(funcInfo, optVals);
        printf("\n");
    }
    return 0;
}

/* Same-backend tier agreement (issue #256's L2, B3+S5): calls batch/Open/
 * OpenAndFill on `sv` for `optVals`, and checks each retCode against
 * `lookbackVerdict` — THIS SAME backend's own lookback-tier answer (>= 0
 * accepted, < 0 rejected). For a real (Rust/Java/C#) server: the property is
 * "does this backend agree with itself across tiers", so it needs no golden.
 * C runs the analogous check natively instead — xlang_tier_native_check,
 * below — since there is no C server to call here (see that function's own
 * doc comment). Returns the raw responses in *out so the caller can also run
 * the cross-language Golden Check (xlang_tier_gold_check) against them. */
static void xlang_tier_self_check(XlangCtx *ctx, const TA_FuncInfo *funcInfo,
                                  const double *optVals, XlangServer *sv,
                                  long long lookbackVerdict, XlangTierResults *out)
{
    memset(out, 0, sizeof(*out));
    int rejected = (lookbackVerdict < 0);
    /* Streaming carries an extra rejection axis batch/lookback do NOT share:
     * rS7 (https://ta-lib.org/spec/streaming/#rs7): Open and OpenAndFill
     * reject outright (TA_INSUFFICIENT_HISTORY) when the fixed LB_TIER_N-bar
     * buffer holds fewer than lookback + 1 bars, where batch just returns a
     * coherent EMPTY success. A lookback the params accept but the buffer
     * cannot cover is therefore an EXPECTED streaming reject, not a divergence. */
    int streamRejected = rejected || (lookbackVerdict >= LB_TIER_N);

    xlang_build_tier_request(ctx->tierReqBuf, funcInfo, optVals, 0, LB_TIER_N);
    int called = xlang_call(sv, ctx->tierReqBuf, ctx->tierRespBuf);
    if( called && xlang_tier_reply_ok(ctx, funcInfo, optVals, sv, "BATCH") )
    {
        xlang_tier_parse(funcInfo, ctx->tierRespBuf, &out->batchR);
        out->haveBatch = 1;
        sv->cases++;
        ctx->tierBatchCases++;
        int batchRejected = (out->batchR.rc != TA_SUCCESS);
        if( batchRejected != rejected )
        {
            sv->mism++;
            if( ctx->reportedThisFunc < 3 )
            {
                ctx->reportedThisFunc++;
                printf("  XLANG TIER MISMATCH TA_%s  lookback vs BATCH on %s: "
                       "lookback %s, batch retCode=%d (%s)  params:",
                       funcInfo->name, sv->display,
                       rejected ? "rejected" : "accepted", out->batchR.rc,
                       batchRejected ? "rejected" : "accepted");
                xlang_print_params(funcInfo, optVals);
                printf("\n");
            }
        }
    }
    else if( !called && ctx->error == TA_TEST_PASS ) ctx->error = TA_CODEGEN_PIPE_READ_FAILED;

    /* Open/OpenAndFill exist only for streamable functions — every function
     * today, but read from the metadata rather than assume it, since it is a
     * declared flag (streaming: true), not a library-wide constant. */
    if( funcInfo->flags & TA_FUNC_FLG_STREAM )
    {
        xlang_build_tier_request(ctx->tierReqBuf, funcInfo, optVals, 1, LB_TIER_N);
        called = xlang_call(sv, ctx->tierReqBuf, ctx->tierRespBuf);
        if( called && xlang_tier_reply_ok(ctx, funcInfo, optVals, sv, "OPEN") )
        {
            /* Open's own value never reaches a JSON field (every backend's
             * bench_mode==1 arm computes it and discards it — server_gen.rs's
             * warm-up-arm emitters), so only its accept/reject decision is
             * checkable here. */
            out->openRc = json_get_int(ctx->tierRespBuf, "retCode");
            out->haveOpen = 1;
            sv->cases++;
            ctx->tierOpenCases++;
            int openRejected = (out->openRc != TA_SUCCESS);
            if( openRejected != streamRejected )
            {
                sv->mism++;
                if( ctx->reportedThisFunc < 3 )
                {
                    ctx->reportedThisFunc++;
                    printf("  XLANG TIER MISMATCH TA_%s  lookback vs OPEN on %s: "
                           "lookback %s (streaming: %s), Open retCode=%d (%s)  params:",
                           funcInfo->name, sv->display,
                           rejected ? "rejected" : "accepted",
                           streamRejected ? "rejected" : "accepted", out->openRc,
                           openRejected ? "rejected" : "accepted");
                    xlang_print_params(funcInfo, optVals);
                    printf("\n");
                }
            }
        }
        else if( !called && ctx->error == TA_TEST_PASS ) ctx->error = TA_CODEGEN_PIPE_READ_FAILED;

        xlang_build_tier_request(ctx->tierReqBuf, funcInfo, optVals, 2, LB_TIER_N);
        called = xlang_call(sv, ctx->tierReqBuf, ctx->tierRespBuf);
        if( called && xlang_tier_reply_ok(ctx, funcInfo, optVals, sv, "OPENANDFILL") )
        {
            xlang_tier_parse(funcInfo, ctx->tierRespBuf, &out->oafR);
            out->haveOaf = 1;
            sv->cases++;
            ctx->tierOAFCases++;
            int oafRejected = (out->oafR.rc != TA_SUCCESS);
            if( oafRejected != streamRejected )
            {
                sv->mism++;
                if( ctx->reportedThisFunc < 3 )
                {
                    ctx->reportedThisFunc++;
                    printf("  XLANG TIER MISMATCH TA_%s  lookback vs OPENANDFILL on "
                           "%s: lookback %s (streaming: %s), OpenAndFill retCode=%d "
                           "(%s)  params:",
                           funcInfo->name, sv->display,
                           rejected ? "rejected" : "accepted",
                           streamRejected ? "rejected" : "accepted", out->oafR.rc,
                           oafRejected ? "rejected" : "accepted");
                    xlang_print_params(funcInfo, optVals);
                    printf("\n");
                }
            }
        }
        else if( !called && ctx->error == TA_TEST_PASS ) ctx->error = TA_CODEGEN_PIPE_READ_FAILED;

        /* Data-match bonus: whenever this vector was ACCEPTED, batch and
         * OpenAndFill both produced a real array over the same fixed buffer —
         * compare them bit-exact (issue #147's benign signed-zero exception
         * aside). The boundary/limit-case vectors here are rarely exercised
         * by the ordinary success-focused batch/hash comparisons. */
        if( out->haveBatch && out->haveOaf &&
            out->batchR.rc == TA_SUCCESS && out->oafR.rc == TA_SUCCESS )
        {
            long long benignHere = 0;
            sv->cases++;
            ctx->tierDataCases++;
            if( xlang_tier_data_diff(funcInfo, &out->batchR, &out->oafR, 0.0, &benignHere, NULL) )
            {
                sv->mism++;
                if( ctx->reportedThisFunc < 3 )
                {
                    ctx->reportedThisFunc++;
                    printf("  XLANG TIER DATA MISMATCH TA_%s  BATCH vs OPENANDFILL "
                           "on %s (begIdx %d/%d nbElem %d/%d)  params:",
                           funcInfo->name, sv->display, out->batchR.begIdx, out->oafR.begIdx,
                           out->batchR.nbElement, out->oafR.nbElement);
                    xlang_print_params(funcInfo, optVals);
                    printf("\n");
                }
            }
            ctx->tierBenign += benignHere;
        }
    }
}

/* Max flattened input array count any function needs here (the widest today
 * is 4 — the OHLC candlesticks); generous headroom over that so a future
 * function cannot silently overflow `in[]` below. */
#define NATIVE_TIER_MAX_IN 8

/* Native counterpart of xlang_build_tier_request's input walk: same order
 * (TA_GetInputParameterInfo's declaration order, price bundles expanded),
 * same xlang_tier_price_buf/xlang_tier_real_buf assignment — but collecting
 * raw pointers for a direct TA_StreamTable call instead of writing JSON, so
 * xlang_tier_native_check's Open/OpenAndFill run over the IDENTICAL data
 * every server's JSON request carries for the same vector. Returns the
 * flattened input count, or -1 on overflow (see NATIVE_TIER_MAX_IN). */
static int xlang_native_tier_inputs(const TA_FuncInfo *fi, const double *in[], int maxIn)
{
    static const TA_InputFlags priceFlags[] = {
        TA_IN_PRICE_OPEN, TA_IN_PRICE_HIGH, TA_IN_PRICE_LOW,
        TA_IN_PRICE_CLOSE, TA_IN_PRICE_VOLUME, TA_IN_PRICE_OPENINTEREST
    };
    int realCount = 0, n = 0;
    for( unsigned int i = 0; i < fi->nbInput; i++ )
    {
        const TA_InputParameterInfo *ii;
        TA_GetInputParameterInfo(fi->handle, i, &ii);
        if( ii->type == TA_Input_Price )
        {
            for( int c = 0; c < 6; c++ )
                if( ii->flags & priceFlags[c] )
                {
                    if( n >= maxIn ) return -1;
                    in[n++] = xlang_tier_price_buf(priceFlags[c]);
                }
        }
        else if( ii->type == TA_Input_Real )
        {
            if( n >= maxIn ) return -1;
            in[n++] = xlang_tier_real_buf(realCount);
            realCount++;
        }
    }
    return n;
}

/* The streaming functions whose lookback refuses a combination of in-range
 * values: FRAMA, SQZMOM and MAVP. */
#define XLANG_ORDER_INRANGE_FUNCS 3

/* Opener order (docs/spec-conformance.md, footnote [4]): a vector the lookback
 * rejects is TA_BAD_PARAM at every history, an empty or negative one included;
 * an accepted one is TA_INSUFFICIENT_HISTORY below lookback + 1 bars and a
 * success at exactly lookback + 1. The 256-bar tier check above sees only
 * accept/reject at a history long enough for most vectors. */
static int xlang_order_histories(long long verdict, int withNegative, int hist[4])
{
    int n = 0;
    if( withNegative ) hist[n++] = -1;
    hist[n++] = 0;
    if( verdict >= 1 && verdict < LB_TIER_N ) hist[n++] = (int)verdict;
    if( verdict >= 0 && verdict < LB_TIER_N ) hist[n++] = (int)verdict + 1;
    return n;
}

static void xlang_order_judge(XlangCtx *ctx, const TA_FuncInfo *fi, const double *optVals,
                              const char *where, const char *entry, long long verdict,
                              int inRange, int h, int rc, long long *mism,
                              long long *armInRange)
{
    int want = verdict < 0 ? TA_BAD_PARAM
             : h < verdict + 1 ? TA_INSUFFICIENT_HISTORY : TA_SUCCESS;
    if( rc != want )
    {
        (*mism)++;
        ctx->ordMism++;
        if( ctx->reportedThisFunc < 3 )
        {
            ctx->reportedThisFunc++;
            printf("  XLANG OPENER ORDER TA_%s %s on %s: history %d, lookback %lld, "
                   "retCode=%d, expected %d  params:",
                   fi->name, entry, where, h, verdict, rc, want);
            xlang_print_params(fi, optVals);
            printf("\n");
        }
        return;
    }
    if( verdict < 0 )
    {
        ctx->ordRejectShort++;
        if( inRange )
        {
            ctx->ordInRangeReject++;
            (*armInRange)++;
        }
    }
    else if( h < verdict + 1 )
        ctx->ordInsufficient++;
    else
        ctx->ordAtBoundary++;
}

static void xlang_order_server(XlangCtx *ctx, const TA_FuncInfo *fi, const double *optVals,
                               XlangServer *sv, long long verdict, int inRange)
{
    int hist[4];
    int nh;
    if( !(fi->flags & TA_FUNC_FLG_STREAM) ) return;
    nh = xlang_order_histories(verdict, 0, hist);
    for( int i = 0; i < nh; i++ )
    for( int mode = 1; mode <= 2; mode++ )
    {
        xlang_build_tier_request(ctx->tierReqBuf, fi, optVals, mode, hist[i]);
        int called = xlang_call(sv, ctx->tierReqBuf, ctx->tierRespBuf);
        if( !called )
        {
            if( ctx->error == TA_TEST_PASS ) ctx->error = TA_CODEGEN_PIPE_READ_FAILED;
            return;
        }
        if( !xlang_tier_reply_ok(ctx, fi, optVals, sv, mode == 1 ? "OPEN" : "OPENANDFILL") )
            continue;
        sv->cases++;
        xlang_order_judge(ctx, fi, optVals, sv->display, mode == 1 ? "Open" : "OpenAndFill",
                          verdict, inRange, hist[i],
                          json_get_int(ctx->tierRespBuf, "retCode"), &sv->mism,
                          &sv->ordInRangeFunc);
    }
}

/* Linear scan of the generated TA_StreamTable (176 entries today) by name.
 * Called at most once per (function, vector) pair here — utterly negligible
 * next to the pipe round-trips the same loop already makes for every real
 * server. NULL for a function that declares no streaming API (none exist
 * today, but this is read from the metadata, not assumed — see
 * xlang_tier_self_check's identical note on TA_FUNC_FLG_STREAM). */
static const TA_StreamEntry *xlang_stream_entry(const char *name)
{
    for( int i = 0; i < TA_STREAM_TABLE_SIZE; i++ )
        if( strcmp(TA_StreamTable[i].name, name) == 0 )
            return &TA_StreamTable[i];
    return NULL;
}

static void xlang_order_native(XlangCtx *ctx, const TA_FuncInfo *fi, const double *optVals,
                               long long verdict, int inRange)
{
    static double fillReal[LB_TIER_MAX_OUT][LB_TIER_N];
    static TA_Integer fillInt[LB_TIER_MAX_OUT][LB_TIER_N];
    const double *in[NATIVE_TIER_MAX_IN];
    double optArr[FUZZ_MAX_OPT];
    double scalarReal[LB_TIER_MAX_OUT];
    TA_Integer scalarInt[LB_TIER_MAX_OUT];
    double *openReal[LB_TIER_MAX_OUT], *fillRealP[LB_TIER_MAX_OUT];
    TA_Integer *openInt[LB_TIER_MAX_OUT], *fillIntP[LB_TIER_MAX_OUT];
    int hist[4];
    int nh;

    if( !(fi->flags & TA_FUNC_FLG_STREAM) ) return;
    const TA_StreamEntry *entry = xlang_stream_entry(fi->name);
    if( !entry ) return;
    if( xlang_native_tier_inputs(fi, in, NATIVE_TIER_MAX_IN) < 0 ) return;
    for( unsigned int i = 0; i < fi->nbOptInput && i < FUZZ_MAX_OPT; i++ )
        optArr[i] = optVals[i];
    for( int o = 0; o < LB_TIER_MAX_OUT; o++ )
    {
        openReal[o] = &scalarReal[o]; openInt[o] = &scalarInt[o];
        fillRealP[o] = fillReal[o];   fillIntP[o] = fillInt[o];
    }

    nh = xlang_order_histories(verdict, 1, hist);
    for( int i = 0; i < nh; i++ )
    {
        void *stream = NULL;
        TA_Integer beg = 0, nb = 0;
        TA_RetCode rc = entry->open(&stream, in, hist[i], optArr, openReal, openInt);
        if( stream ) entry->close(stream);
        ctx->cNativeCases++;
        xlang_order_judge(ctx, fi, optVals, "C (native)", "Open", verdict, inRange,
                          hist[i], rc, &ctx->cNativeMism, &ctx->ordInRangeNativeFunc);
        stream = NULL;
        rc = entry->openAndFill(&stream, in, hist[i], optArr, &beg, &nb, fillRealP, fillIntP);
        if( stream ) entry->close(stream);
        ctx->cNativeCases++;
        xlang_order_judge(ctx, fi, optVals, "C (native)", "OpenAndFill", verdict, inRange,
                          hist[i], rc, &ctx->cNativeMism, &ctx->ordInRangeNativeFunc);
    }
}

/* Native, in-process equivalent of xlang_tier_self_check, for C itself
 * (issue #256's L2 for C, and the golden half of L3). There is no "C server"
 * to spawn and compare against here: unlike Rust/Java/C#, C never rides the
 * JSON-RPC transport at all in this gate, so it needs no XlangServer and no
 * xlang_call. Batch runs via paramHolder/TA_CallFunc — exactly like this
 * leg's own Lookback golden already does, a few lines up in
 * xlang_lookback_leg. Open/OpenAndFill run through ta_stream_frame.h's
 * generated TA_StreamTable, compiled straight into ta_regtest: never a
 * spawned server, so — unlike the cGold-server design this replaced — it can
 * never go stale against the library this very binary is linked against.
 * Fills the same XlangTierResults shape xlang_tier_self_check does, over the
 * exact same LB_TIER_N data every server's JSON request uses
 * (xlang_native_tier_inputs), so xlang_tier_gold_check can compare either one
 * against it unmodified. */
static void xlang_tier_native_check(XlangCtx *ctx, const TA_FuncInfo *funcInfo,
                                    TA_ParamHolder *paramHolder, const double *optVals,
                                    long long lookbackVerdict, XlangTierResults *out)
{
    memset(out, 0, sizeof(*out));
    int rejected = (lookbackVerdict < 0);
    int streamRejected = rejected || (lookbackVerdict >= LB_TIER_N);

    /* ---- Batch ---- */
    double batchReal[LB_TIER_MAX_OUT][LB_TIER_N];
    TA_Integer batchInt[LB_TIER_MAX_OUT][LB_TIER_N];
    /* Rebind INPUTS to the same LB_TIER_N buffers Open/OpenAndFill use below
     * (via setup_inputs, whose own price/real assignment coincides with
     * xlang_tier_price_buf/xlang_tier_real_buf for every input count that
     * exists today) -- paramHolder otherwise still carries whatever
     * setup_inputs bound it to at function entry (ctx->history's much larger
     * corpus), which would silently make this Batch call read completely
     * different data than the OpenAndFill call it is about to be compared
     * against. */
    TA_History lbHist;
    memset(&lbHist, 0, sizeof(lbHist));
    lbHist.open = g_lbTierO; lbHist.high = g_lbTierH; lbHist.low = g_lbTierL;
    lbHist.close = g_lbTierC; lbHist.volume = g_lbTierV; lbHist.openInterest = g_lbTierOI;
    lbHist.nbBars = LB_TIER_N;
    setup_inputs(paramHolder, funcInfo, &lbHist);
    xlang_set_opt_params(paramHolder, funcInfo, optVals);
    for( unsigned int o = 0; o < funcInfo->nbOutput && o < LB_TIER_MAX_OUT; o++ )
    {
        const TA_OutputParameterInfo *oi;
        TA_GetOutputParameterInfo(funcInfo->handle, o, &oi);
        out->batchR.isInt[o] = (oi->type == TA_Output_Integer);
        if( out->batchR.isInt[o] )
            TA_SetOutputParamIntegerPtr(paramHolder, o, batchInt[o]);
        else
            TA_SetOutputParamRealPtr(paramHolder, o, batchReal[o]);
    }
    TA_Integer begB = 0, nbB = 0;
    out->batchR.rc = TA_CallFunc(paramHolder, 0, LB_TIER_N - 1, &begB, &nbB);
    out->batchR.begIdx = begB;
    out->batchR.nbElement = nbB;
    for( unsigned int o = 0; o < funcInfo->nbOutput && o < LB_TIER_MAX_OUT; o++ )
    {
        if( out->batchR.isInt[o] )
            memcpy(out->batchR.intg[o], batchInt[o], sizeof(batchInt[o]));
        else
            memcpy(out->batchR.real[o], batchReal[o], sizeof(batchReal[o]));
    }
    out->haveBatch = 1;
    ctx->cNativeCases++;
    ctx->tierBatchCases++;
    {
        int batchRejected = (out->batchR.rc != TA_SUCCESS);
        if( batchRejected != rejected )
        {
            ctx->cNativeMism++;
            if( ctx->reportedThisFunc < 3 )
            {
                ctx->reportedThisFunc++;
                printf("  XLANG TIER MISMATCH TA_%s  lookback vs BATCH on C (native): "
                       "lookback %s, batch retCode=%d (%s)  params:",
                       funcInfo->name, rejected ? "rejected" : "accepted", out->batchR.rc,
                       batchRejected ? "rejected" : "accepted");
                xlang_print_params(funcInfo, optVals);
                printf("\n");
            }
        }
    }

    if( !(funcInfo->flags & TA_FUNC_FLG_STREAM) ) return;
    const TA_StreamEntry *entry = xlang_stream_entry(funcInfo->name);
    if( !entry ) return;

    const double *in[NATIVE_TIER_MAX_IN];
    if( xlang_native_tier_inputs(funcInfo, in, NATIVE_TIER_MAX_IN) < 0 ) return;

    double optArr[FUZZ_MAX_OPT];
    for( unsigned int i = 0; i < funcInfo->nbOptInput && i < FUZZ_MAX_OPT; i++ )
        optArr[i] = optVals[i];

    /* ---- Open: only its accept/reject decision is checkable — same reason
     * as xlang_tier_self_check's Open leg (its value never reaches a JSON
     * field there either; here there is simply nowhere to put it beyond a
     * scalar this function immediately discards). ---- */
    {
        void *stream = NULL;
        double scalarReal[LB_TIER_MAX_OUT];
        TA_Integer scalarInt[LB_TIER_MAX_OUT];
        double *outReal[LB_TIER_MAX_OUT];
        TA_Integer *outIntg[LB_TIER_MAX_OUT];
        for( int o = 0; o < LB_TIER_MAX_OUT; o++ ) { outReal[o] = &scalarReal[o]; outIntg[o] = &scalarInt[o]; }
        /* Both lists, always: a mixed-type function's thunk dereferences a slot
         * in each, and a homogeneous one `(void)`s the list it does not use. */
        TA_RetCode openRc = entry->open(&stream, in, LB_TIER_N, optArr,
                                        outReal, outIntg);
        if( stream ) entry->close(stream);
        out->openRc = openRc;
        out->haveOpen = 1;
        ctx->cNativeCases++;
        ctx->tierOpenCases++;
        int openRejected = (openRc != TA_SUCCESS);
        if( openRejected != streamRejected )
        {
            ctx->cNativeMism++;
            if( ctx->reportedThisFunc < 3 )
            {
                ctx->reportedThisFunc++;
                printf("  XLANG TIER MISMATCH TA_%s  lookback vs OPEN on C (native): "
                       "lookback %s (streaming: %s), Open retCode=%d (%s)  params:",
                       funcInfo->name, rejected ? "rejected" : "accepted",
                       streamRejected ? "rejected" : "accepted", openRc,
                       openRejected ? "rejected" : "accepted");
                xlang_print_params(funcInfo, optVals);
                printf("\n");
            }
        }
    }

    /* ---- OpenAndFill, plus the batch-vs-OpenAndFill data-match bonus ---- */
    {
        void *stream = NULL;
        double oafReal[LB_TIER_MAX_OUT][LB_TIER_N];
        TA_Integer oafInt[LB_TIER_MAX_OUT][LB_TIER_N];
        double *outReal[LB_TIER_MAX_OUT];
        TA_Integer *outIntg[LB_TIER_MAX_OUT];
        for( int o = 0; o < LB_TIER_MAX_OUT; o++ ) { outReal[o] = oafReal[o]; outIntg[o] = oafInt[o]; }
        TA_Integer oafBeg = 0, oafNb = 0;
        TA_RetCode oafRc = entry->openAndFill(&stream, in, LB_TIER_N, optArr, &oafBeg, &oafNb,
                                              outReal, outIntg);
        if( stream ) entry->close(stream);
        out->oafR.rc = oafRc;
        out->oafR.begIdx = oafBeg;
        out->oafR.nbElement = oafNb;
        for( unsigned int o = 0; o < funcInfo->nbOutput && o < LB_TIER_MAX_OUT; o++ )
        {
            out->oafR.isInt[o] = entry->outIsInt[o];
            if( entry->outIsInt[o] )
                memcpy(out->oafR.intg[o], oafInt[o], sizeof(oafInt[o]));
            else
                memcpy(out->oafR.real[o], oafReal[o], sizeof(oafReal[o]));
        }
        out->haveOaf = 1;
        ctx->cNativeCases++;
        ctx->tierOAFCases++;
        int oafRejected = (oafRc != TA_SUCCESS);
        if( oafRejected != streamRejected )
        {
            ctx->cNativeMism++;
            if( ctx->reportedThisFunc < 3 )
            {
                ctx->reportedThisFunc++;
                printf("  XLANG TIER MISMATCH TA_%s  lookback vs OPENANDFILL on C "
                       "(native): lookback %s (streaming: %s), OpenAndFill retCode=%d "
                       "(%s)  params:",
                       funcInfo->name, rejected ? "rejected" : "accepted",
                       streamRejected ? "rejected" : "accepted", oafRc,
                       oafRejected ? "rejected" : "accepted");
                xlang_print_params(funcInfo, optVals);
                printf("\n");
            }
        }

        if( out->haveBatch && out->batchR.rc == TA_SUCCESS && oafRc == TA_SUCCESS )
        {
            long long benignHere = 0;
            ctx->cNativeCases++;
            ctx->tierDataCases++;
            if( xlang_tier_data_diff(funcInfo, &out->batchR, &out->oafR, 0.0, &benignHere, NULL) )
            {
                ctx->cNativeMism++;
                if( ctx->reportedThisFunc < 3 )
                {
                    ctx->reportedThisFunc++;
                    printf("  XLANG TIER DATA MISMATCH TA_%s  BATCH vs OPENANDFILL on C "
                           "(native) (begIdx %d/%d nbElem %d/%d)  params:",
                           funcInfo->name, out->batchR.begIdx, out->oafR.begIdx,
                           out->batchR.nbElement, out->oafR.nbElement);
                    xlang_print_params(funcInfo, optVals);
                    printf("\n");
                }
            }
            ctx->tierBenign += benignHere;
        }
    }
}

/* Cross-language Golden Check (issue #256's L3): does `sv`'s batch/Open/
 * OpenAndFill retCode — and, where both accepted, the batch/OpenAndFill
 * output data — match what C's own native in-process call
 * (`g`, from xlang_tier_native_check) produced for the SAME vector? Data is
 * compared at `sv`'s transcendental bound (Java's fdlibm, C#'s and a JS
 * engine's unguaranteed Math.*), the same rule server_verify()/--xlang-hash already
 * use elsewhere — never for Open, which carries no data to compare (see
 * xlang_tier_self_check). */
static void xlang_tier_gold_check(XlangCtx *ctx, const TA_FuncInfo *funcInfo,
                                  const double *optVals, XlangServer *sv,
                                  const XlangTierResults *g, const XlangTierResults *r)
{
    if( FUSES_APART(sv->name) )
        return;
    double tol = ( sv->tolTranscendental > 0.0 &&
                   codegen_call_is_transcendental(funcInfo->handle, optVals,
                                                  (int)funcInfo->nbOptInput) )
                 ? sv->tolTranscendental : 0.0;

    if( g->haveBatch && r->haveBatch )
    {
        int goldRejected = (g->batchR.rc != TA_SUCCESS);
        int srvRejected  = (r->batchR.rc != TA_SUCCESS);
        sv->cases++;
        ctx->l3BatchCases++;
        if( goldRejected != srvRejected )
        {
            sv->mism++;
            if( ctx->reportedThisFunc < 3 )
            {
                ctx->reportedThisFunc++;
                printf("  XLANG GOLDEN CHECK MISMATCH TA_%s  BATCH C(golden) vs %s: "
                       "retCode %d/%d (%s/%s)  params:",
                       funcInfo->name, sv->display, g->batchR.rc, r->batchR.rc,
                       goldRejected ? "rejected" : "accepted",
                       srvRejected ? "rejected" : "accepted");
                xlang_print_params(funcInfo, optVals);
                printf("\n");
            }
        }
        else if( !goldRejected )
        {
            long long benignHere = 0;
            sv->cases++;
            ctx->l3DataCases++;
            double maxDev = 0.0;
            int diverged = xlang_tier_data_diff(funcInfo, &g->batchR, &r->batchR, tol,
                                                &benignHere, &maxDev);
            if( tol > 0.0 && g->batchR.nbElement > 0 )
                codegen_transcendental_note(sv->name, funcInfo->name, maxDev);
            if( diverged )
            {
                sv->mism++;
                if( ctx->reportedThisFunc < 3 )
                {
                    ctx->reportedThisFunc++;
                    printf("  XLANG GOLDEN CHECK DATA MISMATCH TA_%s  BATCH C(golden) vs %s "
                           "(begIdx %d/%d nbElem %d/%d)  params:",
                           funcInfo->name, sv->display, g->batchR.begIdx, r->batchR.begIdx,
                           g->batchR.nbElement, r->batchR.nbElement);
                    xlang_print_params(funcInfo, optVals);
                    printf("\n");
                }
            }
            ctx->l3Benign += benignHere;
        }
    }

    if( g->haveOpen && r->haveOpen )
    {
        int goldRejected = (g->openRc != TA_SUCCESS);
        int srvRejected  = (r->openRc != TA_SUCCESS);
        sv->cases++;
        ctx->l3OpenCases++;
        if( goldRejected != srvRejected )
        {
            sv->mism++;
            if( ctx->reportedThisFunc < 3 )
            {
                ctx->reportedThisFunc++;
                printf("  XLANG GOLDEN CHECK MISMATCH TA_%s  OPEN C(golden) vs %s: "
                       "retCode %d/%d (%s/%s)  params:",
                       funcInfo->name, sv->display, g->openRc, r->openRc,
                       goldRejected ? "rejected" : "accepted",
                       srvRejected ? "rejected" : "accepted");
                xlang_print_params(funcInfo, optVals);
                printf("\n");
            }
        }
    }

    if( g->haveOaf && r->haveOaf )
    {
        int goldRejected = (g->oafR.rc != TA_SUCCESS);
        int srvRejected  = (r->oafR.rc != TA_SUCCESS);
        sv->cases++;
        ctx->l3OAFCases++;
        if( goldRejected != srvRejected )
        {
            sv->mism++;
            if( ctx->reportedThisFunc < 3 )
            {
                ctx->reportedThisFunc++;
                printf("  XLANG GOLDEN CHECK MISMATCH TA_%s  OPENANDFILL C(golden) vs %s: "
                       "retCode %d/%d (%s/%s)  params:",
                       funcInfo->name, sv->display, g->oafR.rc, r->oafR.rc,
                       goldRejected ? "rejected" : "accepted",
                       srvRejected ? "rejected" : "accepted");
                xlang_print_params(funcInfo, optVals);
                printf("\n");
            }
        }
        else if( !goldRejected )
        {
            long long benignHere = 0;
            sv->cases++;
            ctx->l3DataCases++;
            double maxDev = 0.0;
            int diverged = xlang_tier_data_diff(funcInfo, &g->oafR, &r->oafR, tol,
                                                &benignHere, &maxDev);
            if( tol > 0.0 && g->oafR.nbElement > 0 )
                codegen_transcendental_note(sv->name, funcInfo->name, maxDev);
            if( diverged )
            {
                sv->mism++;
                if( ctx->reportedThisFunc < 3 )
                {
                    ctx->reportedThisFunc++;
                    printf("  XLANG GOLDEN CHECK DATA MISMATCH TA_%s  OPENANDFILL C(golden) vs "
                           "%s (begIdx %d/%d nbElem %d/%d)  params:",
                           funcInfo->name, sv->display, g->oafR.begIdx, r->oafR.begIdx,
                           g->oafR.nbElement, r->oafR.nbElement);
                    xlang_print_params(funcInfo, optVals);
                    printf("\n");
                }
            }
            ctx->l3Benign += benignHere;
        }
    }
}

/* Array-transport self-check (found 2026-08-25 via the tier-agreement leg
 * above): does a server's PLAIN (non-hash) array response round-trip
 * losslessly enough to reproduce a LOCALLY-COMPUTED hash of those SAME
 * parsed-back values matching the SAME call's own server-reported out_hash?
 * Purely self-contained per server — no golden, no cross-language, so a
 * stale server binary cannot make this read green when it should not: the
 * worst a stale server can do here is fail for an unrelated reason, never
 * silently pass. If it does not round-trip, ANY comparison built on plain
 * arrays instead of the hash (including the tier-agreement leg above) reads
 * a false divergence that is really the wire format losing precision, not
 * the numerics: a %.15g writer silently costs ~1 ULP.
 *
 * Every backend now writes real output arrays as hex-of-IEEE-bits (#257 for
 * C's %.15g, #258 for Java's NaN token, both landing on ONE lossless format
 * rather than four native formatters that happened to agree), so this leg is
 * expected green and asserts on every value a call produces — a NaN payload
 * and an infinity included, neither of which decimal text could carry.
 *
 * One default-parameter call per function is enough: this is a transport
 * property, not a data-dependent one — it fires whenever a value's 16th+
 * significant digit is non-zero, which ordinary price data almost always
 * has. */
typedef struct {
    XlangCtx   *ctx;
    int         fails;
    int         checks; /* (server, function) pairs actually compared -- printed so
                         * a caller can see the leg was not vacuous */
    XlangServer cSv;    /* this leg's own C row -- see xlang_selfcheck_array_transport */
} XlangArrayTransportCtx;

static void xlang_array_transport_check_one(XlangArrayTransportCtx *actx,
                                            const TA_FuncInfo *fi, XlangServer *sv,
                                            const TA_History *hist, int n,
                                            const double *optVals)
{
    XlangCtx *ctx = actx->ctx;
    int *fails = &actx->fails;
    if( !sv->open ) return;
    int endIdx = n - 1;

    xlang_build_hex_request(ctx->tierReqBuf, fi, hist, n, 0, endIdx, optVals, 0, 1);
    if( !xlang_call(sv, ctx->tierReqBuf, ctx->tierRespBuf) )
    {
        (*fails)++;
        if( ctx->error == TA_TEST_PASS ) ctx->error = TA_CODEGEN_PIPE_READ_FAILED;
        return;
    }
    int hashPresent = 0;
    unsigned long long serverHash = xlang_parse_hash(ctx->tierRespBuf, "out_hash", &hashPresent);
    if( !hashPresent )
    {
        printf("  ARRAY TRANSPORT PROTOCOL MISSING [%s] TA_%s: hash-mode response has "
               "no out_hash (%.120s)\n", sv->display, fi->name, ctx->tierRespBuf);
        (*fails)++;
        return;
    }

    xlang_build_hex_request(ctx->tierReqBuf, fi, hist, n, 0, endIdx, optVals, 0, 0);
    if( !xlang_call(sv, ctx->tierReqBuf, ctx->tierRespBuf) )
    {
        (*fails)++;
        if( ctx->error == TA_TEST_PASS ) ctx->error = TA_CODEGEN_PIPE_READ_FAILED;
        return;
    }
    LbTierResp arr;
    memset(&arr, 0, sizeof(arr));
    xlang_tier_parse(fi, ctx->tierRespBuf, &arr);
    if( arr.rc != TA_SUCCESS || arr.nbElement <= 0 )
        return;   /* nothing to hash; the boundary vectors elsewhere cover reject/empty */
    if( arr.nbElement > LB_TIER_N )
    {
        /* Never silently truncate/overread: N is capped at LB_TIER_N above
         * specifically so this cannot happen -- a server reporting MORE
         * elements than the request could have produced is its own bug,
         * distinct from (and worth not confusing with) a transport mismatch. */
        printf("  ARRAY TRANSPORT OVERFLOW [%s] TA_%s: server reported %d elements "
               "for a %d-bar request\n", sv->display, fi->name, arr.nbElement, n);
        (*fails)++;
        return;
    }

    const void *outBufs[LB_TIER_MAX_OUT];
    int outIsInt[LB_TIER_MAX_OUT];
    for( unsigned int o = 0; o < fi->nbOutput && o < LB_TIER_MAX_OUT; o++ )
    {
        outIsInt[o] = arr.isInt[o];
        outBufs[o] = arr.isInt[o] ? (const void *)arr.intg[o] : (const void *)arr.real[o];
    }
    unsigned long long arrayHash = codegen_output_hash(fi->nbOutput, outIsInt, outBufs, arr.nbElement);
    actx->checks++;

    if( arrayHash != serverHash )
    {
        (*fails)++;
        printf("  ARRAY TRANSPORT MISMATCH [%s] TA_%s: array response re-hashes to "
               "%016llx, server's own hash-mode call for the IDENTICAL vector reported "
               "%016llx — the plain-array wire format is losing precision on the way out\n",
               sv->display, fi->name, arrayHash, serverHash);
    }
}

static void xlang_array_transport_one(const TA_FuncInfo *fi, void *opaqueData)
{
    XlangArrayTransportCtx *actx = (XlangArrayTransportCtx *)opaqueData;
    XlangCtx *ctx = actx->ctx;

    if( !filterMatchesName(ctx->functionFilter, fi->name) ) return;

    for( unsigned int i = 0; i < fi->nbInput; i++ )
    {
        const TA_InputParameterInfo *ii;
        TA_GetInputParameterInfo(fi->handle, i, &ii);
        if( ii->type == TA_Input_Integer ) return;   /* no fuzz data source */
    }

    /* Capped at LB_TIER_N, NOT a free choice: LbTierResp (reused here from the
     * tier-agreement leg above) sizes its arrays to that constant, and a
     * larger N would parse past it into uninitialized stack memory, which
     * hashes the same garbage for every language and so still matches. */
    enum { N = LB_TIER_N };
    fuzz_gen(FUZZ_RANDWALK, 1, N, g_fzBuf[0], g_fzBuf[1], g_fzBuf[2], g_fzBuf[3], g_fzBuf[4], g_fzBuf[5]);
    TA_History hist;
    memset(&hist, 0, sizeof(hist));
    hist.open = g_fzBuf[0]; hist.high = g_fzBuf[1]; hist.low = g_fzBuf[2];
    hist.close = g_fzBuf[3]; hist.volume = g_fzBuf[4]; hist.openInterest = g_fzBuf[5];
    hist.nbBars = N;

    double optVals[FUZZ_MAX_OPT];
    for( unsigned int i = 0; i < fi->nbOptInput && i < FUZZ_MAX_OPT; i++ )
    {
        const TA_OptInputParameterInfo *oi;
        TA_GetOptInputParameterInfo(fi->handle, i, &oi);
        optVals[i] = (oi->type == TA_OptInput_RealRange || oi->type == TA_OptInput_RealList)
                     ? oi->defaultValue : (double)(int)oi->defaultValue;
    }

    for( int s = 0; s < ctx->nsv; s++ )
        xlang_array_transport_check_one(actx, fi, &ctx->sv[s], &hist, N, optVals);
    xlang_array_transport_check_one(actx, fi, &actx->cSv, &hist, N, optVals);
}

static int xlang_selfcheck_array_transport(XlangCtx *ctx)
{
    XlangArrayTransportCtx actx;
    memset(&actx, 0, sizeof(actx));
    actx.ctx = ctx;

    /* C is a server ROW here, uniquely in this gate. Everywhere else in
     * --xlang-hash it is the in-process golden and deliberately not in sv[]
     * (it would be compared against itself). This leg is the exception because
     * it asserts a property of a SERVER'S WIRE FORMAT, not of the library's
     * numerics -- and C's writer is precisely the one that was lossy (#257),
     * which stayed invisible for as long as nothing asked the C server for an
     * array. Spawned and closed here, so sv[]/nsv and the per-language
     * reporting table below stay untouched.
     *
     * A stale bin/ta_codegen_serve_c cannot make this read green: the check is
     * self-contained per server (its own array response re-hashed against its
     * own out_hash for the same call), so the worst a stale binary can do is
     * fail for an unrelated reason. */
    actx.cSv.name = "c";
    actx.cSv.display = "C";
    actx.cSv.argv = argv_c;

    printf("Array-transport self-check (plain array vs out_hash, per server)...\n");
    if( !ctx->languageFilter || language_matches_filter(ctx->languageFilter, "c") )
    {
        if( codegen_pipe_open(&actx.cSv.cp, actx.cSv.argv) == TA_TEST_PASS )
            actx.cSv.open = 1;
        else
        {
            /* NOT counted as a transport mismatch: the two want opposite
             * fixes, and the whole point of splitting this leg's counter from
             * the input-port one was that naming the wrong cause costs a
             * debugging cycle. `ctx->error` alone stops the gate and is what
             * the final verdict returns. */
            printf("  FAILED to start C server (%s) for the array-transport "
                   "self-check. Build the servers first (scripts/build.py "
                   "xlang-hash).\n", actx.cSv.argv[0]);
            if( ctx->error == TA_TEST_PASS ) ctx->error = TA_CODEGEN_ALLOC_FAILED;
            return 0;
        }
    }

    TA_ForEachFunc(xlang_array_transport_one, &actx);
    /* The other rows report a recovered crash in the per-server table below;
     * this one is not in that table, so it would otherwise be swallowed --
     * xlang_call restarts a dead server and retries, and a call that then
     * succeeds leaves no trace at all. */
    if( actx.cSv.restarts )
        printf("  (C server restarted %d time(s) during this leg)\n", actx.cSv.restarts);
    if( actx.cSv.open ) codegen_pipe_close(&actx.cSv.cp);
    /* Zero comparisons is a FAILURE, not an OK with a zero in it. Every early
     * return in this leg is silent by design -- a function with an integer
     * input has no fuzz source, and a default-parameter call that rejects or
     * produces no elements has nothing to hash -- so a filter selecting only
     * such functions would otherwise print OK having asserted nothing. The
     * main sweep's own non-vacuity guard does not cover this: it counts the
     * gate's cases, which stay healthy while this leg sits idle. */
    if( actx.checks == 0 )
    {
        printf("  ARRAY TRANSPORT VACUOUS: zero (server, function) pair(s) compared "
               "— every function reaching this leg was skipped (integer input, or a "
               "default-parameter call that rejected or produced no elements). "
               "Widen --function/--language.\n");
        return 1;
    }
    if( !actx.fails )
        printf("  array transport: OK (%d (server, function) pair(s); every open "
               "server's plain-array response re-hashes to its own out_hash)\n",
               actx.checks);
    return actx.fails;
}

/* One lookback-tier sweep for a function: every parameter vector, every
 * server — cross-language against the in-process C golden (issue #148), plus
 * two more properties per vector, riding the SAME limit-case-heavy battery
 * (`vec`/`kind` already carry min/min+1/min+7/default±1/default+3 boundary
 * values from fuzz_build_vectors, every out-of-range vector, and every
 * default-sentinel vector — the ordinary --xlang-hash batch comparison barely
 * reaches this shape; it is weighted toward successful calls at seeded
 * shapes/sizes):
 *
 *  - L2 (same-backend): does EACH backend — including C itself, checked
 *    in-process via xlang_tier_native_check — agree with itself across
 *    Lookback/Batch/Open/OpenAndFill (issue #256's B3+S5).
 *  - L3 ("Golden Check", cross-language): does each of Rust/Java/C#'s Batch/
 *    Open/OpenAndFill result match what C's native in-process call produced
 *    for the SAME vector.
 */
static void xlang_lookback_leg(const TA_FuncInfo *funcInfo, XlangCtx *ctx,
                               TA_ParamHolder *paramHolder,
                               const double vec[FUZZ_MAX_VEC][FUZZ_MAX_OPT],
                               const char *kind, int nvec)
{
    /* Match the batch leg's ambient state so the two tiers are comparable and
     * the servers' unstable period (0 at spawn) agrees with ours. */
    TA_SetUnstablePeriod(TA_FUNC_UNST_ALL, 0);

    /* vec[0] is the all-defaults vector by construction — the value a sentinel
     * must resolve to. */
    xlang_set_opt_params(paramHolder, funcInfo, vec[0]);
    TA_Integer defRaw = -1;
    if( TA_GetLookback(paramHolder, &defRaw) != TA_SUCCESS ) defRaw = -1;
    long long defLb = (defRaw < 0) ? -1 : (long long)defRaw;

    ctx->ordInRangeNativeFunc = 0;
    for( int s = 0; s < ctx->nsv; s++ ) ctx->sv[s].ordInRangeFunc = 0;

    for( int k = 0; k < nvec; k++ )
    {
        xlang_set_opt_params(paramHolder, funcInfo, vec[k]);

        TA_Integer goldRaw = -1;
        if( TA_GetLookback(paramHolder, &goldRaw) != TA_SUCCESS ) goldRaw = -1;
        long long gold = (goldRaw < 0) ? -1 : (long long)goldRaw;

        /* Self-check, same contract as the batch leg: an out-of-range vector the
         * C lookback ACCEPTS is not out of range, and any parity we assert on it
         * is vacuous. */
        if( kind[k] == FUZZ_VEC_REJECT && gold >= 0 )
        {
            ctx->oorNotRejected++;
            if( ctx->reportedThisFunc < 3 )
            {
                ctx->reportedThisFunc++;
                printf("  XLANG OUT-OF-RANGE ACCEPTED BY C (lookback) TA_%s: lookback=%lld  params:",
                       funcInfo->name, gold);
                xlang_print_params(funcInfo, vec[k]);
                printf("\n");
            }
        }
        /* Sentinel self-check: `<param> = TA_*_DEFAULT` must give the SAME
         * lookback as the explicit default. If C ever stopped substituting, the
         * cross-language comparison below would still pass (both sides equally
         * wrong), so this is what keeps the sentinel leg honest. */
        if( kind[k] == FUZZ_VEC_SENTINEL && gold != defLb )
        {
            ctx->sentNotDefault++;
            if( ctx->reportedThisFunc < 3 )
            {
                ctx->reportedThisFunc++;
                printf("  XLANG SENTINEL != DEFAULT IN C (lookback) TA_%s: lookback %lld "
                       "with the sentinel vs %lld with the explicit default  params:",
                       funcInfo->name, gold, defLb);
                xlang_print_params(funcInfo, vec[k]);
                printf("\n");
            }
        }

        xlang_build_lookback_request(ctx->reqBuf, funcInfo, vec[k]);

        /* Derived once per vector, not per server (issue #162). */
        int enumSent = ( kind[k] == FUZZ_VEC_SENTINEL )
                       && xlang_sentinel_on_choice_list(funcInfo, vec[k]);

        lb_tier_buf_init();

        /* C's own in-process check (issue #256): its own Lookback/Batch/
         * Open/OpenAndFill agreement (L2) closes the one gap the per-server
         * loop below cannot reach on its own — C never rides a server pipe
         * here — and its Batch/Open/OpenAndFill results become the reference
         * every OTHER server is checked against (L3), below. Always
         * available (no spawn, so no failure mode to gate on). */
        XlangTierResults goldResults;
        xlang_tier_native_check(ctx, funcInfo, paramHolder, vec[k], gold, &goldResults);
        xlang_order_native(ctx, funcInfo, vec[k], gold, kind[k] != FUZZ_VEC_REJECT);

        for( int sIdx = 0; sIdx < ctx->nsv; sIdx++ )
        {
            XlangServer *sv = &ctx->sv[sIdx];
            if( !sv->open ) continue;
            /* The request is never SENT to a server that cannot represent the
             * value: Java's MAType.values()[Integer.MIN_VALUE] throws out of an
             * uncaught handler and takes the subprocess with it. */
            if( enumSent && !sv->enumSentinel ) { ctx->sentEnumSkipped++; continue; }
            if( !xlang_call(sv, ctx->reqBuf, ctx->respBuf) )
            {
                if( ctx->error == TA_TEST_PASS ) ctx->error = TA_CODEGEN_PIPE_READ_FAILED;
                sv->mism++;
                continue;
            }
            int present = 0;
            long long srv = xlang_lookback_norm(ctx->respBuf, &present);
            sv->cases++;
            ctx->lbCases++;
            if( kind[k] == FUZZ_VEC_REJECT )   ctx->lbOorCases++;
            if( kind[k] == FUZZ_VEC_SENTINEL ) ctx->lbSentCases++;
            if( enumSent )                     ctx->lbSentEnumCases++;

            if( !present )
            {
                printf("  XLANG LOOKBACK PROTOCOL MISSING [%s] TA_%s: response has no "
                       "lookback field (%.120s)\n", sv->display, funcInfo->name, ctx->respBuf);
                if( ctx->error == TA_TEST_PASS ) ctx->error = TA_CODEGEN_OUTPUT_MISMATCH;
                sv->mism++;
                continue;
            }
            if( srv != gold )
            {
                sv->mism++;
                if( ctx->reportedThisFunc < 3 )
                {
                    ctx->reportedThisFunc++;
                    printf("  XLANG LOOKBACK MISMATCH TA_%s  C(golden) vs %s%s  params:",
                           funcInfo->name, sv->display,
                           kind[k] == FUZZ_VEC_REJECT
                               ? "  [out-of-range vector: both tiers must REJECT]"
                           : kind[k] == FUZZ_VEC_SENTINEL
                               ? "  [sentinel vector: both tiers must resolve it to the default]"
                               : "");
                    xlang_print_params(funcInfo, vec[k]);
                    printf("\n    lookback %lld/%lld (golden/%s; -1 = parameters rejected)\n",
                           gold, srv, sv->display);
                }
            }

            /* ---- Same-backend tier agreement (issue #256's L2) ----
             * `srv` (this server's OWN lookback verdict, just parsed above) is
             * the reference here, not `gold`. No cross-language comparison in
             * this half: a backend validating its own params differently from
             * C is server_verify()'s explicitly-declined question
             * (server_verify.c), not this one. */
            XlangTierResults r;
            xlang_tier_self_check(ctx, funcInfo, vec[k], sv, srv, &r);
            xlang_order_server(ctx, funcInfo, vec[k], sv, srv, kind[k] != FUZZ_VEC_REJECT);

            /* ---- Cross-language Golden Check (issue #256's L3) ---- */
            xlang_tier_gold_check(ctx, funcInfo, vec[k], sv, &goldResults, &r);
        }
    }

    /* A vector C's lookback refuses with every value in range must reach
     * every streaming server's openers too. */
    if( ctx->ordInRangeNativeFunc > 0 && (funcInfo->flags & TA_FUNC_FLG_STREAM) )
    {
        ctx->ordInRangeFuncs++;
        for( int s = 0; s < ctx->nsv; s++ )
        {
            if( !ctx->sv[s].open || ctx->sv[s].ordInRangeFunc > 0 ) continue;
            ctx->sv[s].mism++;
            ctx->ordMism++;
            printf("  XLANG OPENER ORDER TA_%s on %s: none of C's %lld in-range refusals "
                   "reached its openers\n", funcInfo->name, ctx->sv[s].display,
                   ctx->ordInRangeNativeFunc);
        }
    }
}

/* The lookback under each Auto level of the unstable period, every server
 * against C, on every accepted vector plus one with every integer period at its
 * maximum (the only way into VIDYA's saturating arm). An Auto count depends on
 * the parameters, so this is the one check that the four renderings of every
 * rule agree: the leg above pins every id at 0.
 */
static void xlang_auto_lookback_leg(const TA_FuncInfo *funcInfo, XlangCtx *ctx,
                                    TA_ParamHolder *paramHolder,
                                    const double vec[FUZZ_MAX_VEC][FUZZ_MAX_OPT],
                                    const char *kind, int nvec)
{
    static const unsigned int level[2] = { TA_UNSTABLE_AUTO_PREC_4, TA_UNSTABLE_AUTO_PREC_8 };
    double atMax[FUZZ_MAX_OPT];

    for( unsigned int i = 0; i < funcInfo->nbOptInput && i < FUZZ_MAX_OPT; i++ )
    {
        const TA_OptInputParameterInfo *oi;
        TA_GetOptInputParameterInfo(funcInfo->handle, i, &oi);
        atMax[i] = vec[0][i];
        if( oi->type == TA_OptInput_IntegerRange )
            atMax[i] = (double)((const TA_IntegerRange *)oi->dataSet)->max;
    }

    for( int l = 0; l <= 2; l++ )
    {
        /* The third pass puts every server back at 0, as the legs below expect. */
        unsigned int setting = l < 2 ? level[l] : 0;
        TA_SetUnstablePeriod(TA_FUNC_UNST_ALL, setting);
        codegen_appendf(ctx->reqBuf, JSON_BUF_SIZE, 0,
            "{\"method\":\"set_unstable_period\",\"params\":{\"id\":%d,\"period\":%u}}",
            (int)TA_FUNC_UNST_ALL, setting);
        for( int sIdx = 0; sIdx < ctx->nsv; sIdx++ )
        {
            XlangServer *sv = &ctx->sv[sIdx];
            if( !sv->open ) continue;
            if( !xlang_call(sv, ctx->reqBuf, ctx->respBuf) || json_is_error(ctx->respBuf) )
            {
                printf("  XLANG AUTO LOOKBACK [%s] TA_%s: set_unstable_period(%u) refused: %.120s\n",
                       sv->display, funcInfo->name, setting, ctx->respBuf);
                if( ctx->error == TA_TEST_PASS ) ctx->error = TA_CODEGEN_OUTPUT_MISMATCH;
                sv->mism++;
            }
        }
        if( l == 2 ) break;

        for( int k = 0; k <= nvec; k++ )
        {
            const double *v = k < nvec ? vec[k] : atMax;
            if( k < nvec && kind[k] != FUZZ_VEC_NORMAL ) continue;

            xlang_set_opt_params(paramHolder, funcInfo, v);
            TA_Integer goldRaw = -1;
            if( TA_GetLookback(paramHolder, &goldRaw) != TA_SUCCESS ) continue;
            long long gold = (long long)goldRaw;

            TA_SetUnstablePeriod(TA_FUNC_UNST_ALL, 0);
            TA_Integer at0 = -1;
            if( TA_GetLookback(paramHolder, &at0) != TA_SUCCESS ) at0 = goldRaw;
            TA_SetUnstablePeriod(TA_FUNC_UNST_ALL, setting);

            xlang_build_lookback_request(ctx->reqBuf, funcInfo, v);
            for( int sIdx = 0; sIdx < ctx->nsv; sIdx++ )
            {
                XlangServer *sv = &ctx->sv[sIdx];
                if( !sv->open ) continue;
                if( !xlang_call(sv, ctx->reqBuf, ctx->respBuf) )
                {
                    if( ctx->error == TA_TEST_PASS ) ctx->error = TA_CODEGEN_PIPE_READ_FAILED;
                    sv->mism++;
                    continue;
                }
                int present = 0;
                long long srv = xlang_lookback_norm(ctx->respBuf, &present);
                sv->cases++;
                ctx->autoLbCases++;
                if( goldRaw != at0 ) ctx->autoLbMoved++;
                if( !present || srv != gold )
                {
                    sv->mism++;
                    if( ctx->error == TA_TEST_PASS ) ctx->error = TA_CODEGEN_OUTPUT_MISMATCH;
                    if( ctx->reportedThisFunc < 3 )
                    {
                        ctx->reportedThisFunc++;
                        printf("  XLANG AUTO LOOKBACK MISMATCH TA_%s at TA_INDEX_MAX+%u  C %lld vs %s %lld  params:",
                               funcInfo->name, setting - (unsigned int)TA_INDEX_MAX, gold, sv->display,
                               present ? srv : -2LL);
                        xlang_print_params(funcInfo, v);
                        printf("\n");
                    }
                }
            }
        }
    }
}

static int xlang_period_selector(const TA_FuncInfo *fi)
{
    int realIndex = 0;
    for( unsigned int i = 0; i < fi->nbInput; i++ )
    {
        const TA_InputParameterInfo *ii;
        TA_GetInputParameterInfo(fi->handle, i, &ii);
        if( ii->type != TA_Input_Real ) continue;
        if( ii->paramName && strcmp(ii->paramName, "inPeriods") == 0 )
            return realIndex == 1 ? 1 : -1;
        realIndex++;
    }
    return 0;
}

/* Issue ONE hash-mode call for `optVals` against `sv` and parse the reply
 * (retCode / outBegIdx / outNBElement / out_hash). Returns 0 on a pipe failure
 * or a reply with no out_hash (the caller reports and fails). */
static int xlang_hash_call(XlangCtx *ctx, XlangServer *sv, const TA_FuncInfo *fi,
                           const TA_History *hist, int n, int s, int e,
                           int shape, int seed, const double *optVals,
                           int unstPeriod, XHashParsed *out)
{
    /* A non-zero unstable period cannot ride the seed transport: abstract_call
     * carries no FuncUnstId, and no driver has ever sent one, so the Rust
     * handler ignores the field outright and the C one would apply it to id 0
     * (TA_FUNC_UNST_ADX) whatever function was called. The per-function method
     * hardcodes the right id in its generated handler, so the unstable legs
     * take the hex transport on every server. */
    if( sv->usesSeed && unstPeriod == 0 && xlang_period_selector(fi) == 0 )
        fuzz_build_request(ctx->reqBuf, fi, s, e, shape, seed, n, optVals, 0, 0);
    else
        xlang_build_hex_request(ctx->reqBuf, fi, hist, n, s, e, optVals, unstPeriod, 1);

    if( !xlang_call(sv, ctx->reqBuf, ctx->respBuf) )
    {
        if( ctx->error == TA_TEST_PASS ) ctx->error = TA_CODEGEN_PIPE_READ_FAILED;
        return 0;
    }
    int present = 0;
    out->rc        = json_get_int(ctx->respBuf, "retCode");
    out->begIdx    = json_get_int(ctx->respBuf, "outBegIdx");
    out->nbElement = json_get_int(ctx->respBuf, "outNBElement");
    out->hash      = xlang_parse_hash(ctx->respBuf, "out_hash", &present);
    return present;
}

/* Per-function bitwise comparison: golden in-process C vs each server. */
static void xlang_one_function(const TA_FuncInfo *funcInfo, void *opaqueData)
{
    XlangCtx *ctx = (XlangCtx *)opaqueData;
    unsigned int i;

    if( ctx->error != TA_TEST_PASS ) return;
    if( !filterMatchesName(ctx->functionFilter, funcInfo->name) ) return;
    ctx->funcsSwept++;

    /* See fuzz_one_function: a silent skip would remove this function from the
     * cross-language bitwise gate with no trace. Fail loudly instead. */
    if( funcInfo->nbOptInput > FUZZ_MAX_OPT )
    {
        printf("XLANG PARAM OVERFLOW [TA_%s]: %u opt params > FUZZ_MAX_OPT (%d) — "
               "raise the cap; skipping would make this function's gate vacuous\n",
               funcInfo->name, funcInfo->nbOptInput, FUZZ_MAX_OPT);
        ctx->funcsWithFailures++;
        ctx->error = TA_CODEGEN_OUTPUT_MISMATCH;
        return;
    }

    for( i = 0; i < funcInfo->nbInput; i++ )
    {
        const TA_InputParameterInfo *ii;
        TA_GetInputParameterInfo(funcInfo->handle, i, &ii);
        if( ii->type == TA_Input_Integer ) return;   /* no test data */
    }

    const int rampPeriods = xlang_period_selector(funcInfo);
    if( rampPeriods < 0 )
    {
        printf("XLANG [TA_%s]: inPeriods is not the second real input, so the "
               "period ramp cannot reach it\n", funcInfo->name);
        ctx->funcsWithFailures++;
        ctx->error = TA_CODEGEN_OUTPUT_MISMATCH;
        return;
    }

    TA_ParamHolder *paramHolder = NULL;
    if( TA_ParamHolderAlloc(funcInfo->handle, &paramHolder) != TA_SUCCESS ) return;

    TA_History hist;
    memset(&hist, 0, sizeof(hist));
    hist.open = g_fzBuf[0]; hist.high = g_fzBuf[1]; hist.low = g_fzBuf[2];
    hist.close = g_fzBuf[3]; hist.volume = g_fzBuf[4]; hist.openInterest = g_fzBuf[5];

    CodegenRangeTestParam p;
    memset(&p, 0, sizeof(p));
    p.funcInfo = funcInfo;
    p.paramHolder = paramHolder;
    p.history = &hist;
    setup_inputs(paramHolder, funcInfo, &hist);
    setup_outputs(&p);

    double vec[FUZZ_MAX_VEC][FUZZ_MAX_OPT];
    char kind[FUZZ_MAX_VEC];
    int vecOverflow = 0;
    /* frozenOracle=0: the current-vs-current path, so the sweep also carries the
     * two contract classes flagged in `kind` (issue #148). */
    memset(kind, FUZZ_VEC_NORMAL, sizeof(kind));
    int nvec = fuzz_build_vectors(funcInfo, vec, &vecOverflow, 0, 0, 0, kind);
    if( vecOverflow > 0 )
    {
        printf("XLANG VECTOR OVERFLOW [TA_%s]: %d parameter value(s) dropped\n",
               funcInfo->name, vecOverflow);
        for( int s = 0; s < ctx->nsv; s++ ) ctx->sv[s].mism++;   /* fail the run */
        ctx->funcsWithFailures++;
        free_outputs(&p);
        TA_ParamHolderFree(paramHolder);
        return;
    }

    /* ---- Unstable-period axis (#116) ----
     * The parameter sweep above holds the unstable period at 0. XLANG_UNST_PERIOD
     * runs FIRST and 0 LAST so every function leaves the servers at the value
     * the next one expects. */
    int unstVals[3] = { 0, 0, 0 };
    int evVals[3] = { 0, 0, 0 };
    int nUnst = 1;
    TA_FuncUnstId unstId = get_unst_id(funcInfo->name);
    if( (funcInfo->flags & TA_FUNC_FLG_UNST_PER) && unstId != TA_TEST_UNST_NONE )
    {
        /* Non-vacuity: the leg only asserts something if the unstable period
         * actually reaches this function. Lookback is the cheap observable —
         * it is what the period feeds, and a flat lookback means the flag is
         * lying, so fail loudly rather than bank a leg that compares nothing. */
        TA_Integer lbZero = -1, lbUnst = -1;
        xlang_set_opt_params(paramHolder, funcInfo, vec[0]);
        TA_SetUnstablePeriod(TA_FUNC_UNST_ALL, 0);
        if( TA_GetLookback(paramHolder, &lbZero) != TA_SUCCESS ) lbZero = -1;
        TA_SetUnstablePeriod(unstId, (unsigned int)XLANG_UNST_PERIOD);
        if( TA_GetLookback(paramHolder, &lbUnst) != TA_SUCCESS ) lbUnst = -1;
        TA_SetUnstablePeriod(TA_FUNC_UNST_ALL, 0);

        if( lbZero < 0 || lbUnst <= lbZero )
        {
            printf("  XLANG UNSTABLE PROBE VACUOUS [TA_%s]: lookback %d at unstable 0 vs "
                   "%d at %d — TA_FUNC_FLG_UNST_PER says the period reaches this function "
                   "and it does not, so its unstable leg would assert nothing\n",
                   funcInfo->name, (int)lbZero, (int)lbUnst, XLANG_UNST_PERIOD);
            for( int s = 0; s < ctx->nsv; s++ ) ctx->sv[s].mism++;
            ctx->funcsWithFailures++;
            ctx->error = TA_CODEGEN_OUTPUT_MISMATCH;
            free_outputs(&p);
            TA_ParamHolderFree(paramHolder);
            return;
        }
        unstVals[0] = XLANG_UNST_PERIOD;
        unstVals[1] = 0;
        nUnst = 2;
        ctx->unstFuncs++;
    }

    /* ---- EMA variation axis ----
     * Last, at unstable 0, for a function whose output FIRST_BAR_SEED moves on
     * one corpus; the servers are put back to SMA_SEED after the loop. */
    long long evMovedHere = 0;
    {
        fuzz_gen(0, 1, 240, g_fzBuf[0], g_fzBuf[1], g_fzBuf[2], g_fzBuf[3], g_fzBuf[4], g_fzBuf[5]);
        hist.nbBars = 240;
        if( codegen_ema_variation_moves(funcInfo, &hist) )
        {
            evVals[nUnst] = 1;
            nUnst++;
            ctx->evFuncs++;
        }
    }
    int serverEv = 0;

    static const int sizes[] = {40, 120, 240};
    static const int seeds[] = {1, 2, 3};
    ctx->reportedThisFunc = 0;
    long long mismBefore = 0;
    for( int s = 0; s < ctx->nsv; s++ ) mismBefore += ctx->sv[s].mism;

    /* Lookback tier first — same vectors, no data needed (issue #148). */
    xlang_lookback_leg(funcInfo, ctx, paramHolder, (const double (*)[FUZZ_MAX_OPT])vec,
                       kind, nvec);
    xlang_auto_lookback_leg(funcInfo, ctx, paramHolder, (const double (*)[FUZZ_MAX_OPT])vec,
                            kind, nvec);
    /* xlang_lookback_leg's native Batch check (xlang_tier_native_check, #256)
     * rebinds paramHolder's INPUT pointers to the tier buffers
     * for the duration of that check. Restore them to `hist` (g_fzBuf) before
     * the main loop below, which assumes the ONE setup_inputs() call above
     * still holds — it never re-binds inputs itself, only outputs (per call,
     * inside the `ri` loop), so left unrestored every comparison after the
     * lookback leg would silently run over the tier data instead of
     * each iteration's freshly generated corpus. */
    setup_inputs(paramHolder, funcInfo, &hist);

    for( int ui = 0; ui < nUnst; ui++ )
    for( int shape = 0; shape < FUZZ_NSHAPES; shape++ )
    for( int si = 0; si < (int)(sizeof(seeds)/sizeof(seeds[0])); si++ )
    for( int zi = 0; zi < (int)(sizeof(sizes)/sizeof(sizes[0])); zi++ )
    {
        const int curUnst = unstVals[ui];
        const int curEv = evVals[ui];
        int n = sizes[zi]; if( n > FUZZ_MAXN ) n = FUZZ_MAXN;
        if( curEv != serverEv )
        {
            for( int sIdx = 0; sIdx < ctx->nsv; sIdx++ )
                if( ctx->sv[sIdx].open
                    && !codegen_set_ema_variation(&ctx->sv[sIdx].cp, curEv, ctx->respBuf) )
                {
                    printf("  XLANG EMA VARIATION [%s] TA_%s: set_ema_variation(%d) refused: %.120s\n",
                           ctx->sv[sIdx].display, funcInfo->name, curEv, ctx->respBuf);
                    ctx->sv[sIdx].mism++;
                    if( ctx->error == TA_TEST_PASS ) ctx->error = TA_CODEGEN_OUTPUT_MISMATCH;
                }
            serverEv = curEv;
        }
        TA_SetEMAVariation(curEv ? TA_EMAVariation_FIRST_BAR_SEED : TA_EMAVariation_SMA_SEED);
        fuzz_gen(shape, seeds[si], n,
                 g_fzBuf[0], g_fzBuf[1], g_fzBuf[2], g_fzBuf[3], g_fzBuf[4], g_fzBuf[5]);
        /* On the fuzz volume (>= 1000) every inPeriods bar clamps to
         * optInMaxPeriod; the ramp spans both clamps of the default [2, 30]. */
        if( rampPeriods )
            for( int b = 0; b < n; b++ ) g_fzBuf[4][b] = (double)(b % 42 - 1);
        hist.nbBars = (unsigned int)n;
        p.nbBars = n;

        for( int k = 0; k < nvec; k++ )
        {
            /* A rejected vector's verdict comes from the parameter values alone —
             * one dataset is all the discrimination it has. The sentinel class is
             * NOT pruned: its assertion compares outputs, which only diverge on
             * data where the wrong substituted value changes them. */
            if( kind[k] == FUZZ_VEC_REJECT && (shape || si || zi) ) continue;
            /* Same argument for the unstable axis: both contract classes assert
             * parameter VALIDATION, which runs before any unstable-period logic,
             * so repeating them at a non-zero period adds no discrimination. */
            if( kind[k] != FUZZ_VEC_NORMAL && (curUnst != 0 || curEv) ) continue;

            xlang_set_opt_params(paramHolder, funcInfo, vec[k]);

            /* subranges: full + two deterministic random windows (as --ref),
             * plus -- once per (function, parameter vector) -- every ordered pair
             * drawn from {0,1,2,3}.
             *
             * Those ten tight ranges are where an off-by-one in a lookback clamp
             * shows up: (0,0) asks for a single output at bar 0, and the rest walk
             * the first few bars in both endpoints. Each is a VALID call. A function
             * whose lookback is 0 must answer with endIdx-startIdx+1 values starting
             * at startIdx; one with a lookback above the range must answer SUCCESS
             * WITH NO VALUES. Never an error, never a trap, and identically in every
             * language.
             *
             * They are pinned rather than left to the two random windows, which draw
             * rsS from fuzz_sm_unit()*n and rsE above it: landing on a range this
             * tight is a coincidence, so coverage was luck-dependent and uneven.
             * Measured with a deliberate count==0 fault injected into the Rust
             * wrapper: the random windows caught it on 119 of the 174 functions,
             * these ranges on all 144 that can produce an empty result.
             *
             * Pinned to the first unstable/shape/seed/size so the cost is
             * 174 x vectors x 10 rather than a multiplier on the whole sweep --
             * these probe the clamp arithmetic, which does not vary with the data.
             * The e < s permutations are deliberately absent: that rejection is
             * emitted from one prologue template and is already gated
             * deterministically by the #180 index-range probe. */
            unsigned long long rs = 0xF0F0ULL ^ ((unsigned long long)shape<<8)
                                    ^ ((unsigned long long)seeds[si]<<16) ^ ((unsigned long long)k<<24);
            static const int TIGHT[10][2] = {
                {0,0},{0,1},{0,2},{0,3},{1,1},{1,2},{1,3},{2,2},{2,3},{3,3}
            };
            int ranges[3+10][2];
            int nranges = 3;
            ranges[0][0] = 0; ranges[0][1] = n - 1;
            for( int rr = 1; rr < 3; rr++ )
            {
                int rsS = (int)(fuzz_sm_unit(&rs) * n);
                int rsE = rsS + (int)(fuzz_sm_unit(&rs) * (n - rsS));
                if( rsS > n - 1 ) rsS = n - 1;
                if( rsE > n - 1 ) rsE = n - 1;
                if( rsE < rsS ) rsE = rsS;
                ranges[rr][0] = rsS; ranges[rr][1] = rsE;
            }
            if( ui == 0 && shape == 0 && si == 0 && zi == 0 && n >= 4 )
            {
                for( int t = 0; t < 10; t++ )
                {
                    ranges[nranges][0] = TIGHT[t][0];
                    ranges[nranges][1] = TIGHT[t][1];
                    nranges++;
                }
            }

            for( int ri = 0; ri < nranges; ri++ )
            {
                int s = ranges[ri][0], e = ranges[ri][1];
                /* Same reason: validation runs before any startIdx/endIdx logic, so
                 * the contract is subrange-independent too. */
                if( kind[k] != FUZZ_VEC_NORMAL && ri != 0 ) continue;
                TA_SetUnstablePeriod(TA_FUNC_UNST_ALL, 0);
                if( curUnst ) TA_SetUnstablePeriod(unstId, (unsigned int)curUnst);

                TA_Integer curBeg = 0, curNb = 0;
                for( unsigned int o = 0; o < funcInfo->nbOutput; o++ )
                {
                    if( p.outputIsInteger[o] )
                        TA_SetOutputParamIntegerPtr(paramHolder, o, p.outIntBufs[o]);
                    else
                        TA_SetOutputParamRealPtr(paramHolder, o, p.outRealBufs[o]);
                }
                /* Sentinel leg (issue #148): the same call with the parameter set
                 * explicitly to its default, so "the sentinel selects the default"
                 * is asserted rather than inferred. Shares the output buffers, so
                 * it must run BEFORE the real call. */
                unsigned long long defHash = 0;
                TA_RetCode defRc = TA_SUCCESS;
                TA_Integer defBeg = 0, defNb = 0;
                if( kind[k] == FUZZ_VEC_SENTINEL )
                {
                    xlang_set_opt_params(paramHolder, funcInfo, vec[0]);
                    defRc = TA_CallFunc(paramHolder, s, e, &defBeg, &defNb);
                    defHash = fuzz_hash_local(&p, (defRc == TA_SUCCESS) ? defNb : 0);
                    xlang_set_opt_params(paramHolder, funcInfo, vec[k]);
                }

                unsigned long long smaHash = 0;
                TA_RetCode smaRc = TA_SUCCESS;
                if( curEv )
                {
                    TA_Integer smaBeg = 0, smaNb = 0;
                    TA_SetEMAVariation(TA_EMAVariation_SMA_SEED);
                    smaRc = TA_CallFunc(paramHolder, s, e, &smaBeg, &smaNb);
                    smaHash = fuzz_hash_local(&p, (smaRc == TA_SUCCESS) ? smaNb : 0);
                    TA_SetEMAVariation(TA_EMAVariation_FIRST_BAR_SEED);
                }
                TA_RetCode curRc = TA_CallFunc(paramHolder, s, e, &curBeg, &curNb);
                unsigned long long curHash =
                    fuzz_hash_local(&p, (curRc == TA_SUCCESS) ? curNb : 0);
                if( curRc == TA_SUCCESS && curNb > 0 ) ctx->nonEmpty++;
                if( curEv && curRc == TA_SUCCESS && smaRc == TA_SUCCESS && curNb > 0
                    && curHash != smaHash )
                    evMovedHere++;

                if( kind[k] == FUZZ_VEC_SENTINEL )
                {
                    if( curRc != defRc || curBeg != defBeg || curNb != defNb ||
                        curHash != defHash )
                    {
                        ctx->sentNotDefault++;
                        if( ctx->reportedThisFunc < 3 )
                        {
                            ctx->reportedThisFunc++;
                            printf("  XLANG SENTINEL != DEFAULT IN C TA_%s  shape=%d seed=%d "
                                   "n=%d range=[%d,%d]  params:",
                                   funcInfo->name, shape, seeds[si], n, s, e);
                            xlang_print_params(funcInfo, vec[k]);
                            printf("\n    sentinel retCode %d begIdx %d nbElem %d hash %016llx"
                                   "  vs explicit default retCode %d begIdx %d nbElem %d hash %016llx\n",
                                   (int)curRc, curBeg, curNb, curHash,
                                   (int)defRc, defBeg, defNb, defHash);
                        }
                    }
                }

                /* An out-of-range vector C ACCEPTS is not out of range, and the
                 * retCode parity below is then vacuous — fail loudly.
                 * codegen_hash_compare and codegen_compare_tol both diff retCode
                 * first, so Success where C returns TA_BAD_PARAM is a hard mismatch. */
                if( kind[k] == FUZZ_VEC_REJECT && curRc != TA_BAD_PARAM )
                {
                    ctx->oorNotRejected++;
                    if( ctx->reportedThisFunc < 3 )
                    {
                        ctx->reportedThisFunc++;
                        printf("  XLANG OUT-OF-RANGE ACCEPTED BY C TA_%s: retCode=%d "
                               "(expected TA_BAD_PARAM)  params:", funcInfo->name, (int)curRc);
                        xlang_print_params(funcInfo, vec[k]);
                        printf("\n");
                    }
                }

                /* C golden output buffers in logical order — the tolerance path
                 * (Java transcendentals) element-compares against these; the
                 * bitwise path compares curHash. */
                const void *goldBufs[MAX_OUTPUTS];
                for( unsigned int o = 0; o < funcInfo->nbOutput && o < MAX_OUTPUTS; o++ )
                    goldBufs[o] = p.outputIsInteger[o] ? (const void *)p.outIntBufs[o]
                                                       : (const void *)p.outRealBufs[o];

                ctx->comparisons++;

                /* Derived once per vector, not per server (issue #162). */
                int enumSent = ( kind[k] == FUZZ_VEC_SENTINEL )
                               && xlang_sentinel_on_choice_list(funcInfo, vec[k]);

                for( int sIdx = 0; sIdx < ctx->nsv; sIdx++ )
                {
                    XlangServer *sv = &ctx->sv[sIdx];
                    if( !sv->open ) continue;

                    /* Sentinel leg (issue #148). "TA_*_DEFAULT selects the declared
                     * default" is a property of one implementation, so assert it
                     * inside each server: sentinel vs explicit default, bit-for-bit,
                     * no tolerance needed. vec[0] already ties the default's result
                     * back to the C golden, so the chain closes. */
                    if( kind[k] == FUZZ_VEC_SENTINEL )
                    {
                        XHashParsed sent, dflt;
                        /* Not sent to a server whose typed enum cannot carry it
                         * (issue #162) — the request would kill the subprocess,
                         * and a server-side substitution would only fake it. */
                        if( enumSent && !sv->enumSentinel )
                        {
                            ctx->sentEnumSkipped++;
                            continue;
                        }
                        int okS = xlang_hash_call(ctx, sv, funcInfo, &hist, n, s, e,
                                                  shape, seeds[si], vec[k], curUnst, &sent);
                        int okD = okS && xlang_hash_call(ctx, sv, funcInfo, &hist, n, s, e,
                                                         shape, seeds[si], vec[0], curUnst, &dflt);
                        if( !okS || !okD )
                        {
                            sv->mism++;
                            if( ctx->error == TA_TEST_PASS ) ctx->error = TA_CODEGEN_OUTPUT_MISMATCH;
                            continue;
                        }
                        sv->cases++;
                        ctx->sentCases++;
                        if( enumSent ) ctx->sentEnumCases++;
                        if( sent.rc != dflt.rc || sent.begIdx != dflt.begIdx ||
                            sent.nbElement != dflt.nbElement || sent.hash != dflt.hash )
                        {
                            sv->mism++;
                            if( ctx->reportedThisFunc < 3 )
                            {
                                ctx->reportedThisFunc++;
                                printf("  XLANG SENTINEL MISMATCH TA_%s [%s]: the default "
                                       "sentinel does not select the declared default  "
                                       "shape=%d seed=%d n=%d range=[%d,%d]  params:",
                                       funcInfo->name, sv->display, shape, seeds[si], n, s, e);
                                xlang_print_params(funcInfo, vec[k]);
                                printf("\n    sentinel retCode %d begIdx %d nbElem %d hash %016llx\n"
                                       "    default  retCode %d begIdx %d nbElem %d hash %016llx\n",
                                       sent.rc, sent.begIdx, sent.nbElement, sent.hash,
                                       dflt.rc, dflt.begIdx, dflt.nbElement, dflt.hash);
                            }
                        }
                        continue;
                    }

                    /* Each server's request follows its transport. Seed servers
                     * (Rust, Go) regenerate inputs from (shape,seed,n) via
                     * gen_present; hex servers (Java, C# — no fuzz_gen port) get
                     * the driver's exact arrays losslessly. The tolerance lane is
                     * a SEPARATE per-server flag, not implied by the transport:
                     * every server but Rust (tolTranscendental) drops a
                     * transcendental-using call to the element compare. */
                    /* A rejected vector stays on the hash path even on a
                     * transcendental: want_hash returns right after the call,
                     * whereas the tolerance path serialises the outputs, and
                     * sending a rejected vector down that path killed the Java
                     * server. */
                    int apart = FUSES_APART(sv->name);
                    int tolPath = sv->tolTranscendental > 0.0 &&
                                  kind[k] != FUZZ_VEC_REJECT &&
                                  (apart || codegen_call_is_transcendental(funcInfo->handle, vec[k],
                                                                           (int)funcInfo->nbOptInput));
                    /* Chaotic phase of a null signal — not comparable across
                     * libms. Gated on tolPath, so exactly the servers that
                     * cannot be held bitwise on transcendentals skip it
                     * (Java, and C# since run 30776189041). Rust and the C
                     * golden stay bitwise there. */
                    if( tolPath && xlang_illcond(funcInfo->name, shape) )
                    { ctx->illcondSkipped++; continue; }
                    if( apart && xlang_illcond_unfused(funcInfo->name, shape) )
                        continue;
                    /* curUnst != 0 forces the hex transport even for a seed
                     * server — see xlang_hash_call for why abstract_call cannot
                     * carry an unstable period. */
                    if( sv->usesSeed && curUnst == 0 && !rampPeriods && !tolPath )
                        fuzz_build_request(ctx->reqBuf, funcInfo, s, e, shape, seeds[si], n, vec[k], 0, 0);
                    else
                        xlang_build_hex_request(ctx->reqBuf, funcInfo, &hist, n, s, e, vec[k],
                                                curUnst, !tolPath);

                    if( !xlang_call(sv, ctx->reqBuf, ctx->respBuf) )
                    {
                        if( ctx->error == TA_TEST_PASS ) ctx->error = TA_CODEGEN_PIPE_READ_FAILED;
                        sv->mism++;
                        continue;
                    }
                    sv->cases++;
                    if( kind[k] != FUZZ_VEC_REJECT ) sv->laneEligible++;
                    if( tolPath ) { ctx->tolCases++; sv->tolCases++; }
                    if( curUnst )  ctx->unstCases++;
                    if( curEv )    ctx->evCases++;
                    if( kind[k] == FUZZ_VEC_REJECT ) ctx->oorCases++;

                    if( tolPath )
                    {
                        CTolDetail d;
                        XlangTolRow *row = xlang_tol_row(sv->name, funcInfo->name, shape);
                        double callTol = row ? row->tol
                                       : apart ? CODEGEN_UNFUSED_TOL : sv->tolTranscendental;
                        CTolVerdict cv = codegen_compare_tol(ctx->respBuf, funcInfo->nbOutput,
                                                             p.outputIsInteger, goldBufs,
                                                             curRc, curBeg, curNb, callTol, &d);
                        if( cv != CTOL_RETCODE && cv != CTOL_SHAPE && cv != CTOL_COUNT
                            && curRc == TA_SUCCESS && curNb > 0 )
                        {
                            /* A row's excess stays out of the function's maximum,
                             * which is held to the language's bound. */
                            if( row && !(d.maxDev <= sv->tolTranscendental) )
                            {
                                row->held++;
                                if( !(d.maxDev <= row->maxDev) ) row->maxDev = d.maxDev;
                            }
                            else if( !apart )
                                codegen_transcendental_note(sv->name, funcInfo->name, d.maxDev);
                        }
                        if( cv != CTOL_MATCH )
                        {
                            sv->mism++;
                            if( ctx->reportedThisFunc < 3 )
                            {
                                ctx->reportedThisFunc++;
                                printf("  XLANG TOL MISMATCH TA_%s  C(golden) vs %s  "
                                       "shape=%d seed=%d n=%d range=[%d,%d]  params:",
                                       funcInfo->name, sv->display, shape, seeds[si], n, s, e);
                                xlang_print_params(funcInfo, vec[k]);
                                printf("\n    retCode %d/%d  begIdx %d/%d  nbElem %d/%d",
                                       (int)curRc, d.rc, curBeg, d.begIdx, curNb, d.nbElement);
                                if( cv == CTOL_VALUE && !d.isInt )
                                    printf("  out%d[%d] C=%.17g (%a) server=%.17g (%a) "
                                           "scaled diff=%.3g (tol %g)",
                                           d.output, d.element, d.cReal, d.cReal,
                                           d.sReal, d.sReal,
                                           codegen_scaled_dev(d.cReal, d.sReal), callTol);
                                else if( cv == CTOL_VALUE )
                                    printf("  int out%d[%d] C=%d server=%d",
                                           d.output, d.element, d.cInt, d.sInt);
                                else if( cv == CTOL_COUNT )
                                    printf("  out%d count %d/%d", d.output, curNb, d.srvCount);
                                printf("\n");
                            }
                        }
                    }
                    else
                    {
                        XHashParsed hp;
                        XHashVerdict v = codegen_hash_compare(ctx->respBuf, curRc, curBeg,
                                                              curNb, curHash, &hp);
                        if( v == XHASH_NO_HASH )
                        {
                            printf("  XLANG PROTOCOL MISSING [%s] TA_%s: response has no out_hash "
                                   "(server lacks gen_present/want_hash support?)\n", sv->display, funcInfo->name);
                            if( ctx->error == TA_TEST_PASS ) ctx->error = TA_CODEGEN_OUTPUT_MISMATCH;
                        }
                        if( v != XHASH_MATCH )
                        {
                            sv->mism++;
                            if( ctx->reportedThisFunc < 3 )
                            {
                                ctx->reportedThisFunc++;
                                printf("  XLANG MISMATCH TA_%s  C(golden) vs %s%s  "
                                       "shape=%d seed=%d n=%d range=[%d,%d]  params:",
                                       funcInfo->name, sv->display,
                                       kind[k] == FUZZ_VEC_REJECT
                                           ? "  [out-of-range vector: both must REJECT]" : "",
                                       shape, seeds[si], n, s, e);
                                xlang_print_params(funcInfo, vec[k]);
                                printf("\n");
                                codegen_hash_report(sv->display, curRc, curBeg, curNb, curHash, &hp);
                            }
                        }
                    }
                }
            }
        }
    }

    TA_SetEMAVariation(TA_EMAVariation_SMA_SEED);
    if( serverEv )
        for( int sIdx = 0; sIdx < ctx->nsv; sIdx++ )
            if( ctx->sv[sIdx].open && !codegen_set_ema_variation(&ctx->sv[sIdx].cp, 0, ctx->respBuf) )
            {
                ctx->sv[sIdx].mism++;
                if( ctx->error == TA_TEST_PASS ) ctx->error = TA_CODEGEN_OUTPUT_MISMATCH;
            }
    ctx->evMoved += evMovedHere;
    if( evVals[nUnst - 1] && evMovedHere == 0 )
    {
        printf("  XLANG EMA VARIATION VACUOUS [TA_%s]: no golden call under FIRST_BAR_SEED "
               "differed from SMA_SEED\n", funcInfo->name);
        for( int sIdx = 0; sIdx < ctx->nsv; sIdx++ ) ctx->sv[sIdx].mism++;
        if( ctx->error == TA_TEST_PASS ) ctx->error = TA_CODEGEN_OUTPUT_MISMATCH;
    }

    long long mismAfter = 0;
    for( int s = 0; s < ctx->nsv; s++ ) mismAfter += ctx->sv[s].mism;
    if( mismAfter > mismBefore ) ctx->funcsWithFailures++;

    free_outputs(&p);
    TA_ParamHolderFree(paramHolder);
}

ErrorNumber xlang_hash(const char *functionFilter, const char *languageFilter)
{
    printf("\n=============================================\n");
    printf("Cross-language BITWISE parity gate (--xlang-hash)\n");
    printf("=============================================\n");

    if( !xlang_tier_series_fits() )
        return TA_CODEGEN_TIER_SERIES_TOO_SHORT;
    if( xlang_tol_rows_invalid() )
        return TA_CODEGEN_OUTPUT_MISMATCH;

    /* Each generated language server, diffed against the in-process C golden (C
     * is the golden, not a server row). Rust and Go use the seed transport
     * (gen_present + fuzz_in_hash); Java, the managed C# and TS use the
     * lossless hex-bits transport (usesSeed=0). Java, C#, TS and Go relax their transcendental-using calls to an element
     * compare at their language's bound: none of their math libraries is guaranteed
     * to be the platform libm. Every non-transcendental call stays bitwise. */
    static XlangServer servers[] = {
        {"rust",   "Rust",       argv_rust,   1, 0, 0, {0}, 0, 0, 0, 0, 0, 0},
        {"java",   "Java",       argv_java,   0, 0, 0, {0}, 0, 0, 0, 0, 0, 0},
        {"csharp", "C#",         argv_csharp, 0, 0, 0, {0}, 0, 0, 0, 0, 0, 0},
        {"ts",     "TypeScript", argv_ts,     0, 0, 0, {0}, 0, 0, 0, 0, 0, 0},
        {"tswasm", "TS-WASM",    argv_tswasm, 0, 0, 0, {0}, 0, 0, 0, 0, 0, 0},
        {"go",     "Go",         argv_go,     1, 0, 0, {0}, 0, 0, 0, 0, 0, 0},
    };
    int nsv = (int)(sizeof(servers)/sizeof(servers[0]));

    /* tolTranscendental is FILLED IN from the shared predicate rather than
     * written per row above: server_verify.c applies the same rule on its own
     * path, and when the two were separate literals they disagreed — C# was
     * bitwise here and Java-only there. One definition, both gates.
     * enumSentinel comes from its own predicate for the same reason. */
    for( int s = 0; s < nsv; s++ )
    {
        servers[s].tolTranscendental =
            codegen_lang_transcendental_tol(servers[s].name);
        servers[s].enumSentinel =
            codegen_lang_can_pass_enum_sentinel(servers[s].name);
    }

    XlangCtx ctx;
    memset(&ctx, 0, sizeof(ctx));
    ctx.functionFilter = functionFilter;
    ctx.languageFilter = languageFilter;
    ctx.sv = servers;
    ctx.nsv = nsv;
    ctx.reqBuf = malloc(JSON_BUF_SIZE);
    ctx.respBuf = malloc(JSON_BUF_SIZE);
    ctx.tierReqBuf = malloc(JSON_BUF_SIZE);
    ctx.tierRespBuf = malloc(JSON_BUF_SIZE);
    ctx.error = TA_TEST_PASS;
    if( !ctx.reqBuf || !ctx.respBuf || !ctx.tierReqBuf || !ctx.tierRespBuf )
    {
        free(ctx.reqBuf); free(ctx.respBuf);
        free(ctx.tierReqBuf); free(ctx.tierRespBuf);
        return TA_CODEGEN_ALLOC_FAILED;
    }

    int nrequested = 0;
    for( int s = 0; s < nsv; s++ )
    {
        XlangServer *sv = &servers[s];
        if( languageFilter && !language_matches_filter(languageFilter, sv->name) )
        { sv->open = 0; continue; }
        nrequested++;
        if( codegen_pipe_open(&sv->cp, sv->argv) == TA_TEST_PASS )
        { sv->open = 1; printf("server up: %-4s (pid=%d)\n", sv->display, sv->cp.child_pid); }
        else
        {
            printf("FAILED to start %s server (%s). Build the servers first "
                   "(scripts/build.py servers / xlang-hash).\n", sv->display, sv->argv[0]);
            sv->open = 0;
            ctx.error = TA_CODEGEN_ALLOC_FAILED;
        }
    }
    printf("\n");

    if( nrequested == 0 )
    {
        printf("FAIL — no language server matched --language=%s "
               "(valid: rust, java, csharp, ts, tswasm, go; C is the in-process golden).\n",
               languageFilter ? languageFilter : "");
        free(ctx.reqBuf); free(ctx.respBuf);
        free(ctx.tierReqBuf); free(ctx.tierRespBuf);
        return TA_CODEGEN_OUTPUT_MISMATCH;
    }

    int inFails = 0, transportFails = 0;
    if( ctx.error == TA_TEST_PASS )
        inFails = xlang_selfcheck_inputs(&ctx);
    /* Same treatment as the input-port check above, for the same reason: a
     * mismatch here means plain-array output cannot be trusted, so anything
     * built on it downstream would be reading noise. The hash-only main sweep
     * below is not actually affected by this specific leg, but failing fast
     * here is simpler than threading a second, narrower skip condition
     * through the rest of this function for a check that -- once the
     * underlying transport is fixed -- should never fire again.
     *
     * Counted apart from inFails so the skip line names the leg that actually
     * failed: the two want opposite fixes (a drifted fuzz_gen port vs a lossy
     * array writer), and pointing at the wrong one costs a debugging cycle. */
    if( inFails == 0 && ctx.error == TA_TEST_PASS )
        transportFails = xlang_selfcheck_array_transport(&ctx);

    int preFails = inFails + transportFails;
    if( preFails == 0 && ctx.error == TA_TEST_PASS )
    {
        printf("\nOutput parity gate (%d function(s) x shapes x seeds x sizes x params x subranges)...\n",
               codegen_function_count());
        TA_ForEachFunc(xlang_one_function, &ctx);
    }
    else if( inFails > 0 )
        printf("\nSkipping the output gate: %d input-port mismatch(es) make output "
               "hashes meaningless — fix the ported fuzz_gen first.\n", inFails);
    else if( transportFails > 0 )
        printf("\nSkipping the output gate: the array-transport self-check failed "
               "(%d) — the line(s) just above name the server and the reason "
               "(a lossy wire format, or a leg that compared nothing). Nothing read "
               "through a plain array can be trusted until it is fixed.\n",
               transportFails);
    else
        printf("\nSkipping the output gate: a pre-check could not run (see above).\n");

    for( int s = 0; s < nsv; s++ )
        if( servers[s].open ) codegen_pipe_close(&servers[s].cp);

    /* C's own native-check cases/mism (issue #256's L2 for C, plus L3's
     * golden half) seed the totals -- NOT added after printing the
     * per-server rows below, or a Golden Check mismatch would print loudly
     * and then vanish from the PASS/FAIL verdict at the bottom of this
     * function, which reads totalMism alone. */
    long long totalMism = ctx.cNativeMism, totalCases = ctx.cNativeCases;
    int transcOver;
    printf("\n---------------------------------------------\n");
    printf("golden cases: %lld   (in-process C library; %lld with non-empty output = %.0f%% non-vacuous)\n",
           ctx.comparisons, ctx.nonEmpty,
           ctx.comparisons ? 100.0 * (double)ctx.nonEmpty / (double)ctx.comparisons : 0.0);
    if( ctx.cNativeCases > 0 )
        printf("C   : %lld cases, %lld mismatch(es)  [native in-process, issue #256]\n",
               ctx.cNativeCases, ctx.cNativeMism);
    for( int s = 0; s < nsv; s++ )
    {
        if( servers[s].cases == 0 && !servers[s].open && !languageFilter ) continue;
        if( servers[s].cases == 0 && languageFilter
            && !language_matches_filter(languageFilter, servers[s].name) ) continue;
        printf("%-4s: %lld cases, %lld mismatch(es)%s\n",
               servers[s].display, servers[s].cases, servers[s].mism,
               servers[s].restarts ? " (server restarted)" : "");
        totalMism += servers[s].mism;
        totalCases += servers[s].cases;
    }
    if( ctx.tolCases > 0 )
        printf("  (%lld tolerance-lane call(s) compared at their language's "
               "transcendental bound)\n", ctx.tolCases);
    transcOver = codegen_transcendental_report();
    if( ctx.illcondSkipped > 0 )
        printf("  (%lld HT_DCPHASE/HT_SINE/HT_TRENDMODE call(s) skipped on the constant shape "
               "across the tolerance-lane servers: atan2 phase of a null signal, "
               "ill-conditioned across libms — C and Rust bitwise there)\n",
               ctx.illcondSkipped);
    for( int i = 0; i < NB_XLANG_TOL_ROWS; i++ )
        if( g_xlangTolRows[i].held > 0 )
            printf("TOL ROW [%s] TA_%s shape %d: %lld call(s) over the language's bound, "
                   "max %.3e of %g\n", g_xlangTolRows[i].lang, g_xlangTolRows[i].func,
                   g_xlangTolRows[i].shape, g_xlangTolRows[i].held,
                   g_xlangTolRows[i].maxDev, g_xlangTolRows[i].tol);
    printf("unstable period (#116): %lld case(s) at unstable %d across %lld function(s)\n",
           ctx.unstCases, XLANG_UNST_PERIOD, ctx.unstFuncs);
    printf("EMA variation: %lld case(s) under FIRST_BAR_SEED across %lld function(s), "
           "%lld golden call(s) it moved\n", ctx.evCases, ctx.evFuncs, ctx.evMoved);
    printf("param contract (#148): reject %lld batch + %lld lookback, sentinel %lld batch "
           "+ %lld lookback; %lld lookback case(s) total\n",
           ctx.oorCases, ctx.lbOorCases, ctx.sentCases, ctx.lbSentCases, ctx.lbCases);
    printf("  of the sentinel cases, %lld batch + %lld lookback put it on a CHOICE-LIST "
           "parameter (#162)%s\n",
           ctx.sentEnumCases, ctx.lbSentEnumCases,
           ctx.sentEnumSkipped ? "" : " — none skipped");
    if( ctx.sentEnumSkipped > 0 )
        printf("  (%lld more NOT asked of a server whose typed enum cannot carry the "
               "sentinel — Java: MAType is a real enum and Core takes MAType, so "
               "(MAType)Integer.MIN_VALUE cannot be constructed. Type safety discharges "
               "#162 there rather than a check.)\n", ctx.sentEnumSkipped);
    printf("tier agreement (#256's L2): lookback vs %lld batch / %lld Open / %lld "
           "OpenAndFill retCode, %lld batch/OpenAndFill data compare(s) (%lld benign "
           "signed-zero/NaN-payload) — every backend including C's own server\n",
           ctx.tierBatchCases, ctx.tierOpenCases, ctx.tierOAFCases,
           ctx.tierDataCases, ctx.tierBenign);
    printf("golden check (#256's L3): %lld batch / %lld Open / %lld OpenAndFill retCode "
           "vs C's own server, %lld data compare(s) (%lld benign signed-zero/NaN-payload)\n",
           ctx.l3BatchCases, ctx.l3OpenCases, ctx.l3OAFCases,
           ctx.l3DataCases, ctx.l3Benign);

    free(ctx.reqBuf); free(ctx.respBuf);
    free(ctx.tierReqBuf); free(ctx.tierRespBuf);

    if( totalCases == 0 && preFails == 0 )
    {
        printf("FAIL — zero comparisons (over-narrow filter or servers down?).\n");
        return TA_CODEGEN_OUTPUT_MISMATCH;
    }
    /* Non-vacuity: an empty output (outNBElement==0) hashes identically on both
     * sides, so a run where NOTHING produced output would pass vacuously. Fail if
     * so — the seed shapes/sizes are chosen to always yield real output. */
    if( ctx.comparisons > 0 && ctx.nonEmpty == 0 )
    {
        printf("FAIL — VACUOUS: every golden case had empty output; the gate would "
               "match all-empty==all-empty. Check the fuzz sizes/params.\n");
        return TA_CODEGEN_OUTPUT_MISMATCH;
    }
    /* Contract-leg integrity (issue #148). An out-of-range candidate the C
     * library accepts proves the candidate — not the implementation — is wrong,
     * and every parity assertion made on it was vacuous. */
    if( ctx.oorNotRejected > 0 )
    {
        printf("FAIL — %lld out-of-range parameter vector(s) were ACCEPTED by the "
               "in-process C library. The candidates fuzz_add_out_of_range derives "
               "from the ta_abstract range no longer match what the generated code "
               "validates; the rejection-parity leg is vacuous until they agree.\n",
               ctx.oorNotRejected);
        return TA_CODEGEN_OUTPUT_MISMATCH;
    }
    /* Likewise for the sentinel: if C itself stopped resolving TA_*_DEFAULT to
     * the declared default, "both languages agree" would no longer mean the
     * contract holds. */
    if( ctx.sentNotDefault > 0 )
    {
        printf("FAIL — %lld sentinel vector(s) did not reproduce the explicit default's "
               "result in the in-process C library. TA_REAL_DEFAULT / TA_INTEGER_DEFAULT "
               "must select the declared default (src/ta_func/ta_T3.c:76-77); until it "
               "does, the sentinel-parity leg is vacuous.\n", ctx.sentNotDefault);
        return TA_CODEGEN_OUTPUT_MISMATCH;
    }
    /* Non-vacuity: with no rejected and no sentinel vector this gate is back to
     * what it was before #148 — asserting only that VALUES agree. Unfiltered runs
     * only; --function= can select functions with no range-typed param at all. */
    if( !functionFilter && ctx.comparisons > 0 &&
        (ctx.oorCases == 0 || ctx.lbOorCases == 0 ||
         ctx.sentCases == 0 || ctx.lbSentCases == 0) )
    {
        printf("FAIL — VACUOUS CONTRACT LEG: reject %lld batch / %lld lookback, sentinel "
               "%lld batch / %lld lookback — no vector any language had to reject or "
               "resolve, so the parameter contract is not gated at all.\n",
               ctx.oorCases, ctx.lbOorCases, ctx.sentCases, ctx.lbSentCases);
        return TA_CODEGEN_OUTPUT_MISMATCH;
    }
    printf("auto levels (#492): %lld lookback case(s), %lld of them lengthened by the level\n",
           ctx.autoLbCases, ctx.autoLbMoved);
    if( !functionFilter && ctx.comparisons > 0 && ctx.autoLbMoved < 1000 )
    {
        printf("FAIL — VACUOUS AUTO LOOKBACK LEG: %lld case(s), %lld lengthened by a level.\n",
               ctx.autoLbCases, ctx.autoLbMoved);
        return TA_CODEGEN_OUTPUT_MISMATCH;
    }
    /* The unstable-period axis needs a floor of its own for the same reason: it
     * is a strict subset of the case total, which the 148 other functions keep
     * large whether this leg runs or not. Unfiltered runs only — --function=
     * can legitimately select nothing that carries TA_FUNC_FLG_UNST_PER. */
    if( !functionFilter && ctx.comparisons > 0
        && (ctx.evFuncs == 0 || ctx.evCases == 0 || ctx.evMoved == 0) )
    {
        printf("FAIL — VACUOUS EMA VARIATION LEG: %lld function(s), %lld case(s), %lld "
               "moved golden call(s) under FIRST_BAR_SEED\n",
               ctx.evFuncs, ctx.evCases, ctx.evMoved);
        return TA_CODEGEN_OUTPUT_MISMATCH;
    }
    if( !functionFilter && ctx.comparisons > 0 && ctx.unstCases == 0 )
    {
        printf("FAIL — VACUOUS UNSTABLE LEG: not one case ran at a non-zero unstable "
               "period, so nothing here gates it. %lld function(s) carry "
               "TA_FUNC_FLG_UNST_PER; if that is now zero the flag or the sweep "
               "stopped enumerating them (#116).\n", ctx.unstFuncs);
        return TA_CODEGEN_OUTPUT_MISMATCH;
    }
    /* The transcendental lane needs a floor and a ceiling per server. The floor,
     * because a lane that compares nothing leaves every transcendental function
     * ungated on that server; the ceiling, because a classifier that routes every
     * call through the lane turns this bitwise gate into a tolerance compare and
     * nothing else here would notice. The base is the cases the lane could take
     * (rejected vectors stay on the hash path whatever the function), else a
     * classifier answering 1 everywhere would still sit under the total.
     * Unfiltered runs only: --function= can select nothing transcendental, or
     * nothing else. */
    for( int s = 0; s < nsv; s++ )
    {
        if( functionFilter || FUSES_APART(servers[s].name) || servers[s].tolTranscendental <= 0.0 || servers[s].laneEligible == 0 )
            continue;
        if( servers[s].tolCases == 0 || servers[s].tolCases >= servers[s].laneEligible )
        {
            printf("FAIL — TRANSCENDENTAL LANE: %s compared %lld of its %lld eligible case(s) "
                   "at its bound instead of bitwise; the lane must carry some, never all.\n",
                   servers[s].display, servers[s].tolCases, servers[s].laneEligible);
            return TA_CODEGEN_OUTPUT_MISMATCH;
        }
    }
    for( int i = 0; i < NB_XLANG_TOL_ROWS && !functionFilter; i++ )
    {
        int ran = 0;
        for( int s = 0; s < nsv; s++ )
            if( servers[s].open && strcmp(servers[s].name, g_xlangTolRows[i].lang) == 0 ) ran = 1;
        if( ran && g_xlangTolRows[i].host && g_xlangTolRows[i].held == 0 )
        {
            printf("FAIL — DEAD TOL ROW [%s] TA_%s shape %d: no call went over the "
                   "language's bound; delete the row.\n", g_xlangTolRows[i].lang,
                   g_xlangTolRows[i].func, g_xlangTolRows[i].shape);
            return TA_CODEGEN_OUTPUT_MISMATCH;
        }
    }
    /* Same-server tier agreement (#256) needs its own floor: it is driven by
     * the same per-vector loop as the checks above but is a distinct property
     * (a server vs itself, not vs C), so nothing else here would notice it
     * silently stopped firing. tierDataCases (batch vs OpenAndFill values) is
     * a strict subset of tierOAFCases — an accepted vector is required — so it
     * is checked only when at least one server is open (the same reasoning as
     * the enum-capable floor below applies: --language= can legitimately open
     * none of the streaming-capable servers, though today all four are). */
    if( !functionFilter && ctx.comparisons > 0 &&
        (ctx.tierBatchCases == 0 || ctx.tierOpenCases == 0 || ctx.tierOAFCases == 0 ||
         ctx.tierDataCases == 0) )
    {
        printf("FAIL — VACUOUS TIER LEG: batch %lld / Open %lld / OpenAndFill %lld / "
               "data-compare %lld — same-server lookback/batch/Open/OpenAndFill agreement "
               "(#256) is not being gated at all.\n",
               ctx.tierBatchCases, ctx.tierOpenCases, ctx.tierOAFCases, ctx.tierDataCases);
        return TA_CODEGEN_OUTPUT_MISMATCH;
    }
    /* Opener order: a vector the lookback rejects at a short history, one
     * whose every parameter is in range (a combination only the lookback
     * refuses), and an accepted one short and at its boundary. */
    if( !functionFilter && ctx.comparisons > 0 &&
        (ctx.ordRejectShort == 0 || ctx.ordInRangeFuncs < XLANG_ORDER_INRANGE_FUNCS ||
         ctx.ordInsufficient == 0 || ctx.ordAtBoundary == 0) )
    {
        printf("FAIL — VACUOUS OPENER ORDER LEG: rejected %lld (in range %lld, over %d of %d "
               "functions) / short %lld / boundary %lld\n", ctx.ordRejectShort,
               ctx.ordInRangeReject, ctx.ordInRangeFuncs, XLANG_ORDER_INRANGE_FUNCS,
               ctx.ordInsufficient, ctx.ordAtBoundary);
        return TA_CODEGEN_OUTPUT_MISMATCH;
    }
    if( ctx.ordMism > 0 )
    {
        printf("FAIL — OPENER ORDER: %lld call(s) answered another code than the order "
               "docs/spec-conformance.md fixes\n", ctx.ordMism);
        return TA_CODEGEN_OUTPUT_MISMATCH;
    }
    /* The cross-language Golden Check (#256's L3) needs its own floor for the
     * same reason: it rides the same per-vector loop, and nothing above
     * checks it separately. */
    int goldChecked = 0;
    for( int s = 0; s < nsv; s++ )
        if( !FUSES_APART(servers[s].name) && servers[s].cases > 0 )
            goldChecked = 1;
    if( !functionFilter && goldChecked && ctx.comparisons > 0 &&
        (ctx.l3BatchCases == 0 || ctx.l3OpenCases == 0 || ctx.l3OAFCases == 0 ||
         ctx.l3DataCases == 0) )
    {
        printf("FAIL — VACUOUS GOLDEN CHECK: batch %lld / Open %lld / OpenAndFill %lld / "
               "data-compare %lld — the cross-language Batch/Open/OpenAndFill comparison "
               "against C's own server (#256's L3) is not being gated at all.\n",
               ctx.l3BatchCases, ctx.l3OpenCases, ctx.l3OAFCases, ctx.l3DataCases);
        return TA_CODEGEN_OUTPUT_MISMATCH;
    }
    /* The choice-list sentinel needs a floor of its OWN. It is a strict subset of
     * sentCases and the range params alone keep that in the thousands, so with
     * this leg excluded the guard above stays green — which is how #162 survived.
     * Requiring an enum-capable server to be open keeps `--language=java`, whose
     * skip is legitimate, from tripping it. */
    int enumCapableOpen = 0;
    for( int s = 0; s < nsv; s++ )
        if( servers[s].open && servers[s].enumSentinel ) enumCapableOpen = 1;
    if( !functionFilter && enumCapableOpen && ctx.comparisons > 0 &&
        (ctx.sentEnumCases == 0 || ctx.lbSentEnumCases == 0) )
    {
        printf("FAIL — VACUOUS CHOICE-LIST SENTINEL LEG: %lld batch / %lld lookback case(s) "
               "put TA_INTEGER_DEFAULT on an enum:MAType parameter. That leg is what gates "
               "issue #162; with none of it running, a backend can stop substituting the "
               "declared default and every other count here stays healthy.\n",
               ctx.sentEnumCases, ctx.lbSentEnumCases);
        return TA_CODEGEN_OUTPUT_MISMATCH;
    }
    if( totalMism == 0 && transcOver == 0 && preFails == 0 && ctx.error == TA_TEST_PASS )
    {
        printf("PASS — %lld function(s) swept: every server matches the in-process C "
               "library: BIT-IDENTICAL (zero tolerance), transcendentals within "
               "their language's bound (current-vs-current, all shapes).\n",
               ctx.funcsSwept);
        return TA_TEST_PASS;
    }
    printf("FAIL — %lld output mismatch(es) + %d input-port mismatch(es) + %d "
           "array-transport failure(s) across %d function(s).\n",
           totalMism, inFails, transportFails, ctx.funcsWithFailures);
    return ctx.error != TA_TEST_PASS ? ctx.error : TA_CODEGEN_OUTPUT_MISMATCH;
}

/* ------------------------------------------------------------------------ *
 * Non-vacuity guard for candlestick pattern coverage (issue #109).
 *
 * A candlestick differential/stream test passes VACUOUSLY when the input data
 * never triggers the pattern: every output is 0, and all-zero == all-zero holds
 * regardless of the implementation. Both the frozen-release fuzz (--ref) and
 * stream_verify (stream vs batch) draw their inputs from fuzz_gen()
 * shapes, so a pattern that fires on NO shape has its bit-exactness asserted
 * against all-zero output — its real decision logic goes unverified.
 *
 * This guard asserts that EVERY candlestick fires at least one non-zero output
 * on the shapes the candlestick sweeps actually run — the "stream shape set"
 * {RANDWALK, CONSTANT, TIE_HEAVY, EXTREME, WITH_ZEROS, CANDLE, ZEROSUM} — at
 * BOTH the stream size (240) and the guard's larger size (512). MONO_UP /
 * MONO_DOWN are excluded because the candlestick stream legs skip them, so a
 * pattern firing only there would still be stream-vacuous. The pattern-rich
 * FUZZ_CANDLE shape (fuzz_data.h) is grown with deterministic per-family windows
 * so the rarer multi-candle patterns fire; this guard fails loudly if any
 * non-exempt pattern's coverage is (or becomes) vacuous.
 *
 * cdl_pending[] lists patterns not yet covered by a deterministic window
 * (tracked in issue #109); they are exempt from the assertion and the list
 * shrinks to empty as each family's window lands. The Hikkake pair additionally
 * keeps the stronger 4-output-class check (detection AND +/-200 confirmation,
 * both directions); the MC/DC gate in test_candlestick.c is the independent
 * backstop for the pattern logic itself. */

/* Shapes the candlestick stream/fuzz sweeps actually run for a pattern. */
static const int CDL_STREAM_SHAPES[] =
    { FUZZ_RANDWALK, FUZZ_CONSTANT, FUZZ_TIE_HEAVY, FUZZ_EXTREME,
      FUZZ_WITH_ZEROS, FUZZ_CANDLE, FUZZ_ZEROSUM, FUZZ_DOMAIN_MAX };
#define CDL_NSTREAM_SHAPES ((int)(sizeof(CDL_STREAM_SHAPES)/sizeof(int)))

/* Patterns not yet covered by a deterministic FUZZ_CANDLE window (issue #109).
 * Exempt from the assertion until their family's window lands. The allowlist is
 * now EMPTY — every candlestick fires on a stream-run shape (the whole catalog
 * of once-vacuous families has landed). The lone NULL keeps the table valid ISO
 * C; re-add a name here (with a #109-tracked reason) only if a pattern is ever
 * found that deterministic geometry genuinely cannot trigger. */
static const char * const cdl_pending[] = {
    NULL
};
#define CDL_NPENDING ((int)(sizeof(cdl_pending)/sizeof(cdl_pending[0])))

static int cdl_is_pending(const char *name)
{
    int i;
    for( i = 0; i < CDL_NPENDING; i++ )
        if( cdl_pending[i] && strcmp(name, cdl_pending[i]) == 0 ) return 1;
    return 0;
}

/* Patterns with a deterministic FUZZ_CANDLE window (fuzz_data.h, issue #109).
 * These are held to a STRONGER standard: they must fire on FUZZ_CANDLE (shape 7)
 * specifically, not merely on some stream-run shape. That way a window that rots
 * (an edit to fuzz_data.h that stops producing the pattern) is caught even for
 * patterns that also happen to fire on the random shapes — otherwise the random
 * firing would mask the broken window. Grows as each family's window lands. */
static const char * const cdl_catalog[] = {
    "CDL2CROWS", "CDL3BLACKCROWS", "CDL3WHITESOLDIERS", "CDL3STARSINSOUTH",
    "CDL3LINESTRIKE", "CDLCONCEALBABYSWALL", "CDLMATHOLD", "CDLRISEFALL3METHODS",
    "CDLADVANCEBLOCK", "CDLINNECK", "CDLUNIQUE3RIVER",
    "CDLKICKING",
    "CDLKICKINGBYLENGTH",
    "CDLDARKCLOUDCOVER",
    "CDLPIERCING",
    "CDLTHRUSTING",
    "CDLHOMINGPIGEON",
    "CDL3INSIDE",
    "CDLIDENTICAL3CROWS",
    "CDLSTALLEDPATTERN",
    "CDLUPSIDEGAP2CROWS",
    "CDLBREAKAWAY",
    "CDLLADDERBOTTOM",
    "CDLXSIDEGAP3METHODS"
};
#define CDL_NCATALOG ((int)(sizeof(cdl_catalog)/sizeof(cdl_catalog[0])))

static int cdl_in_catalog(const char *name)
{
    int i;
    for( i = 0; i < CDL_NCATALOG; i++ )
        if( strcmp(name, cdl_catalog[i]) == 0 ) return 1;
    return 0;
}

/* Count non-zero outputs of a candlestick on one (shape,seed,n) fuzz case. */
static int cdl_fire_on(const TA_FuncHandle *handle, int shape, int seed, int n)
{
    static double o[512], h[512], l[512], c[512], vv[512], oi[512];
    static int out[512];
    TA_ParamHolder *ph; int beg = 0, nb = 0, k, cnt = 0;
    if( n > 512 ) n = 512;
    fuzz_gen(shape, seed, n, o, h, l, c, vv, oi);
    if( TA_ParamHolderAlloc(handle, &ph) != TA_SUCCESS ) return -1;
    TA_SetInputParamPricePtr(ph, 0, o, h, l, c, vv, oi);
    TA_SetOutputParamIntegerPtr(ph, 0, out);
    if( TA_CallFunc(ph, 0, n - 1, &beg, &nb) == TA_SUCCESS )
        for( k = 0; k < nb; k++ ) if( out[k] ) cnt++;
    TA_ParamHolderFree(ph);
    return cnt;
}

/* Fires on at least one stream-run shape at size n (seeds 1..6)? */
static int cdl_fires_at_size(const TA_FuncHandle *handle, int n)
{
    int si, seed;
    for( si = 0; si < CDL_NSTREAM_SHAPES; si++ )
        for( seed = 1; seed <= 6; seed++ )
            if( cdl_fire_on(handle, CDL_STREAM_SHAPES[si], seed, n) > 0 ) return 1;
    return 0;
}

/* Fires on FUZZ_CANDLE specifically at size n (seeds 1..6)? */
static int cdl_fires_candle_at_size(const TA_FuncHandle *handle, int n)
{
    int seed;
    for( seed = 1; seed <= 6; seed++ )
        if( cdl_fire_on(handle, FUZZ_CANDLE, seed, n) > 0 ) return 1;
    return 0;
}

/* Collector for TA_ForEachFunc: gather candlestick handles + names. */
typedef struct { const TA_FuncHandle *h[128]; const char *nm[128]; int n; } CdlList;
static void cdl_collect(const TA_FuncInfo *fi, void *opaque)
{
    CdlList *L = (CdlList *)opaque;
    if( (fi->flags & TA_FUNC_FLG_CANDLESTICK) && L->n < 128 )
    { L->h[L->n] = fi->handle; L->nm[L->n] = fi->name; L->n++; }
}

/* ---- Output-arity cap guard (issue #352) ----
 * CODEGEN_MAX_OUTPUTS is a hand-written cap over hand-written buffers; nothing
 * else checks it. Every comparison loop in this file clamps at it, so a wider
 * function would report PASS with outputs 3+ never compared, and
 * CodegenRangeTestParam's buffer arrays are sized with it, so the unclamped
 * loops would read past the struct. Fail loudly at startup instead — called
 * from main() ahead of every run mode, because --ref and --xlang-hash are
 * self-contained early returns that never reach test_codegen(), and their
 * buffers and clamped loops live in this file too. The library must be
 * initialized when this runs (TA_ForEachFunc walks the registered table). */
static void arity_cap_check(const TA_FuncInfo *funcInfo, void *opaqueData)
{
    if( funcInfo->nbOutput > MAX_OUTPUTS )
    {
        printf("\nFAIL - %s has %u outputs but CODEGEN_MAX_OUTPUTS is %d.\n"
               "       Raise it in test_codegen.h; the harness buffers and\n"
               "       clamped loops size from it.\n",
               funcInfo->name, (unsigned int)funcInfo->nbOutput, MAX_OUTPUTS);
        (*(int *)opaqueData)++;
    }
}

ErrorNumber codegen_output_arity_within_cap(void)
{
    int wide = 0;
    TA_ForEachFunc(arity_cap_check, &wide);
    if( wide != 0 )
        return TA_CODEGEN_OUTPUT_ARITY_EXCEEDS_CAP;
    return TA_TEST_PASS;
}

static ErrorNumber verify_fuzz_candle_nonvacuous(void)
{
    CdlList L; int i, failed = 0;
    L.n = 0;
    TA_ForEachFunc(cdl_collect, &L);
    for( i = 0; i < L.n; i++ )
    {
        int f240 = cdl_fires_at_size(L.h[i], 240);
        int f512 = cdl_fires_at_size(L.h[i], 512);
        if( cdl_is_pending(L.nm[i]) )
        {
            if( f240 && f512 )
                printf("NOTE: pending candlestick %s now fires on the stream "
                       "shapes — promote it out of cdl_pending[] (issue #109).\n",
                       L.nm[i]);
            continue;
        }
        if( !(f240 && f512) )
        {
            printf("CANDLE VACUOUS: %s fires on no stream-run shape "
                   "(N=240:%d N=512:%d) — its frozen-release/stream coverage is "
                   "all-zero==all-zero. Add a deterministic FUZZ_CANDLE window "
                   "(issue #109) or list it in cdl_pending[].\n",
                   L.nm[i], f240, f512);
            failed++;
        }
        else if( cdl_in_catalog(L.nm[i]) )
        {
            /* Held to the stronger FUZZ_CANDLE-specific standard. */
            int c240 = cdl_fires_candle_at_size(L.h[i], 240);
            int c512 = cdl_fires_candle_at_size(L.h[i], 512);
            if( !(c240 && c512) )
            {
                printf("CANDLE WINDOW BROKEN: %s is listed in cdl_catalog[] but no "
                       "longer fires on FUZZ_CANDLE (N=240:%d N=512:%d) — its "
                       "deterministic window in fuzz_data.h regressed (issue #109).\n",
                       L.nm[i], c240, c512);
                failed++;
            }
        }
    }
    if( failed )
        return TA_TSTCDL_PREDICATE_VACUOUS;

    /* Stronger check for the Hikkake pair: the pattern shape must fire ALL FOUR
     * output classes (detection AND +/-200 confirmation, both directions). */
    {
        static double o[512], h[512], l[512], c[512], vv[512], oi[512];
        static int out[512];
        struct { const char *nm;
                 TA_RetCode (*fn)(int,int,const double*,const double*,const double*,const double*,int*,int*,int*); }
            F[2] = { { "CDLHIKKAKE", TA_CDLHIKKAKE }, { "CDLHIKKAKEMOD", TA_CDLHIKKAKEMOD } };
        int fi;
        for( fi = 0; fi < 2; fi++ )
        {
            int p100=0, n100=0, p200=0, n200=0, seed;
            for( seed = 1; seed <= 6; seed++ )
            {
                int bi=0, nb=0, k;
                fuzz_gen(FUZZ_CANDLE, seed, 512, o, h, l, c, vv, oi);
                if( F[fi].fn(0, 511, o, h, l, c, &bi, &nb, out) != TA_SUCCESS ) continue;
                for( k = 0; k < nb; k++ ) { int val=out[k];
                    if(val==100)p100++; else if(val==-100)n100++; else if(val==200)p200++; else if(val==-200)n200++; }
            }
            if( !(p100 && n100 && p200 && n200) )
            {
                printf("FUZZ_CANDLE VACUOUS for %s: +100=%d -100=%d +200=%d -200=%d "
                       "(the pattern shape must fire detection AND confirmation)\n",
                       F[fi].nm, p100, n100, p200, n200);
                return TA_TSTCDL_PREDICATE_VACUOUS;
            }
        }
    }
    return TA_TEST_PASS;
}

/* Guard the FUZZ_ZEROSUM data shape (fuzz_data.h) that makes the ACCBANDS
 * degenerate else branch (TA_IS_ZERO(high+low) -> upper=high, lower=low)
 * non-vacuous in the frozen-release fuzz and in stream_verify. It must (a) actually produce bars
 * with high+low == 0, and (b) keep ACCBANDS FINITE on them: if the else branch
 * were skipped, 4*(high-low)/(high+low) divides by zero -> inf/nan propagates
 * into every band whose window covers that bar, so the finiteness check BITES
 * (proven by neutering the else branch). Without this guard a future edit to the
 * generator could silently stop landing high+low in the 1e-14 band and the
 * differential/stream coverage of that branch would go vacuous. */
static ErrorNumber verify_fuzz_zerosum_nonvacuous(void)
{
    static double o[512], h[512], l[512], c[512], vv[512], oi[512];
    static double up[512], mid[512], low[512];
    int seed, zeroBars = 0, outBars = 0;
    for( seed = 1; seed <= 6; seed++ )
    {
        int bi = 0, nb = 0, k;
        fuzz_gen(FUZZ_ZEROSUM, seed, 512, o, h, l, c, vv, oi);
        for( k = 0; k < 512; k++ )
            if( h[k] + l[k] == 0.0 ) zeroBars++;
        if( TA_ACCBANDS(0, 511, h, l, c, 20, &bi, &nb, up, mid, low) != TA_SUCCESS )
        {
            printf("FUZZ_ZEROSUM: ACCBANDS call failed\n");
            return TA_TSTCDL_PREDICATE_VACUOUS;
        }
        for( k = 0; k < nb; k++ )
        {
            outBars++;
            if( !isfinite(up[k]) || !isfinite(mid[k]) || !isfinite(low[k]) )
            {
                printf("FUZZ_ZEROSUM: ACCBANDS non-finite band at bar %d "
                       "(the high+low==0 else branch is broken)\n", k);
                return TA_TSTCDL_PREDICATE_VACUOUS;
            }
        }
    }
    if( zeroBars == 0 || outBars == 0 )
    {
        printf("FUZZ_ZEROSUM VACUOUS: high+low==0 bars=%d, output bars=%d "
               "(the shape must land high+low in the TA_IS_ZERO band)\n",
               zeroBars, outBars);
        return TA_TSTCDL_PREDICATE_VACUOUS;
    }
    return TA_TEST_PASS;
}

/* Non-vacuity guard for FUZZ_DOMAIN_MAX: a generator that drifted to an
 * all-positive or all-ordinary series would leave every gate green while
 * testing nothing at the bound. */
static ErrorNumber verify_fuzz_domain_max_nonvacuous(void)
{
    enum { DN = 512 };
    static double o[DN], h[DN], l[DN], c[DN], vv[DN], oi[DN];
    const double edge = TA_REAL_MAX * 0.9;
    int seed, k, nearMax = 0, nearMin = 0, ordinary = 0, flips = 0, bigVol = 0;
    if( FUZZ_DOMAIN_BOUND != TA_REAL_MAX )
    {
        printf("FUZZ_DOMAIN_MAX: FUZZ_DOMAIN_BOUND (%g) is not TA_REAL_MAX (%g)\n",
               (double)FUZZ_DOMAIN_BOUND, (double)TA_REAL_MAX);
        return TA_TSTCDL_PREDICATE_VACUOUS;
    }
    for( seed = 1; seed <= 6; seed++ )
    {
        fuzz_gen(FUZZ_DOMAIN_MAX, seed, DN, o, h, l, c, vv, oi);
        for( k = 0; k < DN; k++ )
        {
            const double bar[6] = { o[k], h[k], l[k], c[k], vv[k], oi[k] };
            int f;
            for( f = 0; f < 6; f++ )
            {
                if( !isfinite(bar[f]) || bar[f] > TA_REAL_MAX || bar[f] < TA_REAL_MIN )
                {
                    printf("FUZZ_DOMAIN_MAX: seed %d bar %d field %d = %g is outside "
                           "TA_REAL_MIN..TA_REAL_MAX\n", seed, k, f, bar[f]);
                    return TA_TSTCDL_PREDICATE_VACUOUS;
                }
            }
            if( h[k] < o[k] || h[k] < c[k] || l[k] > o[k] || l[k] > c[k] || vv[k] < 1000.0 )
            {
                printf("FUZZ_DOMAIN_MAX: seed %d bar %d is not a valid bar\n", seed, k);
                return TA_TSTCDL_PREDICATE_VACUOUS;
            }
            if( h[k] >= edge ) nearMax++;
            else if( l[k] <= -edge ) nearMin++;
            else ordinary++;
            if( vv[k] >= edge ) bigVol++;
            if( k > 0 && (c[k] < 0.0) != (c[k - 1] < 0.0) ) flips++;
        }
    }
    if( nearMax == 0 || nearMin == 0 || ordinary == 0 || flips == 0 || bigVol == 0 )
    {
        printf("FUZZ_DOMAIN_MAX VACUOUS: bars near +bound=%d, near -bound=%d, "
               "ordinary=%d, sign flips=%d, volume near bound=%d\n",
               nearMax, nearMin, ordinary, flips, bigVol);
        return TA_TSTCDL_PREDICATE_VACUOUS;
    }
    return TA_TEST_PASS;
}

/* ACCBANDS supports input==output aliasing: the fused single-loop rewrite reads
 * every current and trailing bar BEFORE it writes any band for that output
 * index, so an output buffer that aliases an input buffer is only overwritten
 * after its last read. No generic gate exercises input==output, so verify it
 * directly — each of the 3 outputs aliased onto each of the 3 inputs must
 * reproduce the separate-buffer result BIT-FOR-BIT (all 3 bands, to catch an
 * aliased write corrupting a still-needed read of another band's input). */
static ErrorNumber verify_accbands_inplace_aliasing(void)
{
    enum { AN = 300, AP = 14 };
    static double o[AN], h[AN], l[AN], c[AN], vv[AN], oi[AN];
    static double refU[AN], refM[AN], refL[AN];
    static double bh[AN], bl[AN], bc[AN], s1[AN], s2[AN];
    int bi, nb, refNb, k, op, ip;
    fuzz_gen(FUZZ_ZEROSUM, 2, AN, o, h, l, c, vv, oi);  /* mix of degenerate + normal bars */
    if( TA_ACCBANDS(0, AN - 1, h, l, c, AP, &bi, &refNb, refU, refM, refL) != TA_SUCCESS )
    {
        printf("ACCBANDS aliasing: reference call failed\n");
        return TA_TSTCDL_PREDICATE_VACUOUS;
    }
    for( op = 0; op < 3; op++ )       /* which output band aliases an input */
    for( ip = 0; ip < 3; ip++ )       /* which input it aliases */
    {
        double *in[3], *bandbuf[3], *scratch[2];
        double *ref[3];
        int si = 0;
        ref[0] = refU; ref[1] = refM; ref[2] = refL;
        for( k = 0; k < AN; k++ ) { bh[k] = h[k]; bl[k] = l[k]; bc[k] = c[k]; }
        in[0] = bh; in[1] = bl; in[2] = bc;
        scratch[0] = s1; scratch[1] = s2;
        for( k = 0; k < 3; k++ )
            bandbuf[k] = (k == op) ? in[ip] : scratch[si++];
        if( TA_ACCBANDS(0, AN - 1, in[0], in[1], in[2], AP,
                        &bi, &nb, bandbuf[0], bandbuf[1], bandbuf[2]) != TA_SUCCESS )
        {
            printf("ACCBANDS aliasing[out=%d,in=%d]: call failed\n", op, ip);
            return TA_TSTCDL_PREDICATE_VACUOUS;
        }
        for( k = 0; k < nb; k++ )
        {
            int band;
            for( band = 0; band < 3; band++ )
                if( memcmp(&bandbuf[band][k], &ref[band][k], sizeof(double)) != 0 )
                {
                    printf("ACCBANDS aliasing[out=%d,in=%d]: band %d bar %d "
                           "differs from separate-buffer result (in-place unsafe)\n",
                           op, ip, band, k);
                    return TA_TSTCDL_PREDICATE_VACUOUS;
                }
        }
    }
    return TA_TEST_PASS;
}

ErrorNumber test_codegen(const TA_History *history,
                         const char *languageFilter,
                         const char *functionFilter)
{
    ErrorNumber errNb;
    int langsTested = 0;

    printf("\n");
    printf("=============================================\n");
    printf("Codegen Multi-Language Verification\n");
    printf("=============================================\n");

    /* Reject unknown --language= tokens. The langsTested==0 check below only
     * fires when EVERY token misses, so "c,csharpp" would silently test C alone
     * and report green for a language nobody ran. */
    if( languageFilter )
    {
        char filterCopy[1024];
        char *token;
        strncpy(filterCopy, languageFilter, sizeof(filterCopy) - 1);
        filterCopy[sizeof(filterCopy) - 1] = '\0';
        token = strtok(filterCopy, ",");
        while( token != NULL )
        {
            unsigned int li;
            for( li = 0; li < NUM_LANGUAGES; li++ )
                if( strcmp(token, ALL_LANGUAGES[li].name) == 0 ) break;
            if( li == NUM_LANGUAGES )
            {
                printf("\nFAIL - unknown --language token '%s' (valid:", token);
                for( li = 0; li < NUM_LANGUAGES; li++ )
                    printf(" %s", ALL_LANGUAGES[li].name);
                printf(").\n");
                return TA_REGTEST_BAD_USER_PARAM;
            }
            token = strtok(NULL, ",");
        }
    }

    /* Non-vacuity guard for the candlestick pattern data shape. */
    errNb = verify_fuzz_candle_nonvacuous();
    if( errNb != TA_TEST_PASS )
        return errNb;

    /* Non-vacuity guard for the ACCBANDS high+low==0 degenerate branch, plus a
     * direct input==output aliasing check for the fused single-loop rewrite. */
    errNb = verify_fuzz_zerosum_nonvacuous();
    if( errNb != TA_TEST_PASS )
        return errNb;
    errNb = verify_accbands_inplace_aliasing();
    if( errNb != TA_TEST_PASS )
        return errNb;

    /* Non-vacuity guard for the shape at the edges of the input domain. */
    errNb = verify_fuzz_domain_max_nonvacuous();
    if( errNb != TA_TEST_PASS )
        return errNb;

    for( unsigned int i = 0; i < NUM_LANGUAGES; i++ )
    {
        if( !sweeps_language(languageFilter, ALL_LANGUAGES[i].name) )
            continue;

        errNb = test_codegen_for_language(&ALL_LANGUAGES[i], (int)i, history,
                                          functionFilter);
        if( errNb != TA_TEST_PASS )
            return errNb;

        langsTested++;
    }

    if( langsTested == 0 && !codegen_lang_served("ts") && language_matches_filter(languageFilter, "ts") )
    {
        if( server_verify_comparisons() == 0 )
        {
            printf("\nFAIL: nothing here compared TypeScript with C\n");
            return TA_REGTEST_BAD_USER_PARAM;
        }
        printf("\nThe hand-written cases held TypeScript to C. ta_regtest_unfused --codegen "
               "sweeps it, bit for bit.\n");
        return TA_TEST_PASS;
    }
    if( langsTested == 0 )
    {
        printf("\nNo languages matched filter '%s'%s\n",
               languageFilter ? languageFilter : "(none)",
               codegen_lang_served("tswasm") ? "" : " (tswasm: ta_regtest_unfused --codegen, or --xlang-hash)");
        return TA_REGTEST_BAD_USER_PARAM;
    }

    print_timing_table(languageFilter);

    /* Non-vacuity for the build-stamp gate. Java reaching the sweep with no
     * digest comparison means the check stopped running, which reads exactly
     * like the two artifacts agreeing (#322). */
    if( g_gencodeDigestEligible && g_gencodeDigestChecked == 0 )
    {
        printf("\nCODEGEN FAILED: the Java build-stamp gate compared nothing — the\n"
               "  server was never asked whether it is running the shipped library\n");
        return TA_CODEGEN_GENCODE_DIGEST_VACUOUS;
    }

    if( g_runtimeInfoChecked != langsTested )
    {
        printf("\nCODEGEN FAILED: TA_GetRuntimeInfo was checked on %ld of %d language server(s)\n",
               g_runtimeInfoChecked, (int)langsTested);
        return TA_CODEGEN_RUNTIME_INFO;
    }

    /* Non-vacuity for the float leg: it compares a language's single-precision
     * entry point against its own double one, and a server that silently ignored
     * "use_float" would compare the double result with itself and pass. The
     * acknowledgment is checked per call; this is the run-level floor. */
    if( g_floatCapableLangTested && g_floatLegCompared == 0 )
    {
        printf("\nCODEGEN FAILED: the float leg compared nothing — no server "
               "acknowledged use_float on any function\n");
        return TA_CODEGEN_OUTPUT_MISMATCH;
    }

    /* Non-vacuity for the default-sentinel pass (#170), PER LANGUAGE. A total
     * would stay green while one server answered every sentinel request with an
     * error and compared nothing, because the others keep it non-zero — and one
     * server silently opting out is exactly the shape of the hole this closes.
     * `eligible` (functions that reached the pass with a sentinel-able
     * parameter) rather than a bare count, so a --function= filter naming only
     * parameterless functions is a legitimate zero rather than a failure. */
    {
        long sentinelEligible = 0;
        for( unsigned int li = 0; li < NUM_LANGUAGES; li++ )
        {
            if( g_floatSentinelEligible[li] > 0 && g_floatSentinelWithOutput[li] == 0 )
            {
                printf("\nCODEGEN FAILED: the default-sentinel float leg compared "
                       "no output for %s — %ld function(s) reached it, %ld produced an "
                       "acknowledged comparison, none of them any output element\n",
                       ALL_LANGUAGES[li].display, g_floatSentinelEligible[li],
                       g_floatSentinelCompared[li]);
                return TA_CODEGEN_OUTPUT_MISMATCH;
            }
            sentinelEligible += g_floatSentinelEligible[li];
        }

        /* Non-vacuity for the startIdx axis (#236 step 2), on the same terms.
         * It is not gated on `functionFilter`: every shipped function reaches
         * `run_edge_range_sweep`, and every one of them has at least one legal
         * (startIdx > 0, endIdx) pair in a 252-bar series, so a language line
         * reading zero means the pairs stopped being sent — not that the filter
         * chose badly. `withOutput` rather than `compared`, so a server that
         * answered every one of them "success, zero elements" is not counted as
         * having verified anything. */
        for( unsigned int li = 0; li < NUM_LANGUAGES; li++ )
        {
            if( g_startSweepCompared[li] > 0 && g_startSweepWithOutput[li] == 0 )
            {
                printf("\nCODEGEN FAILED: the startIdx-axis sweep compared no "
                       "output element for %s — %ld range(s) reached it and every "
                       "one produced nothing\n",
                       ALL_LANGUAGES[li].display, g_startSweepCompared[li]);
                return TA_CODEGEN_OUTPUT_MISMATCH;
            }
        }
        {
            long startSweepTotal = 0, valuesCompared = 0;
            for( unsigned int li = 0; li < NUM_LANGUAGES; li++ )
            {
                startSweepTotal += g_startSweepWithOutput[li];
                valuesCompared  += g_codegenCompared[li];
            }
            /* Non-vacuity for the zero-produced-count compare, DIFFERENTIALLY
             * rather than against a literal floor. Whether a run reaches a
             * zero-count call at all is a property of the corpus — a
             * --function= filter naming only lookback-0 functions legitimately
             * never does — so the assertion is that no language sits at zero
             * while another, on the same corpus, is answering them. That is
             * the shape the counter is for: one server dropping out of a check
             * every other server is taking. */
            {
                long zeroSeen = 0;
                for( unsigned int li = 0; li < NUM_LANGUAGES; li++ )
                    zeroSeen += g_zeroCountCompared[li];
                if( zeroSeen > 0 )
                    for( unsigned int li = 0; li < NUM_LANGUAGES; li++ )
                        if( g_codegenCompared[li] > 0 && g_zeroCountCompared[li] == 0 )
                        {
                            printf("\nCODEGEN FAILED: no produced-count-of-zero "
                                   "comparison reached %s, on a run where the other "
                                   "server(s) took %ld of them — the same corpus "
                                   "reached them and not it\n",
                                   ALL_LANGUAGES[li].display, zeroSeen);
                            return TA_CODEGEN_OUTPUT_MISMATCH;
                        }
            }
            if( valuesCompared > 0 && startSweepTotal == 0 )
            {
                printf("\nCODEGEN FAILED: the startIdx-axis sweep compared "
                       "nothing anywhere, on a run that did compare values — "
                       "every server-facing call is back at startIdx 0\n");
                return TA_CODEGEN_OUTPUT_MISMATCH;
            }
        /* ---- Return-code census (#236 step 4) ----
         * Printed per language, and floored on the codes this corpus is known to
         * reach. The floor is a LIST, not a total: a server that stopped
         * answering one of them entirely is invisible in a sum the others keep
         * non-zero, and that is precisely the shape of a normalisation layer
         * that has quietly collapsed onto one code.
         *
         * AllocErr, InternalError and InsufficientHistory are NOT floored here
         * and are named rather than silently omitted: the first two are
         * unreachable from the managed batch tier (only C returns AllocErr, and
         * no internal-error guard is reachable), and the third is streaming-only, which
         * this leg does not drive. `other` must stay ZERO — a code outside the
         * documented function-tier set reaching the wire is a defect however
         * often it happens. */
        {
            static const int FLOORED[] = { 0, 2, 12, 13 };   /* Success, BadParam, both index codes */
            unsigned int li, b, fi;
            for( li = 0; li < NUM_LANGUAGES; li++ )
            {
                long total = 0;
                for( b = 0; b < RC_BUCKETS; b++ ) total += g_retCodeSeen[li][b];
                if( total == 0 )
                    continue;               /* language not run */
                if( g_retCodeSeen[li][RC_BUCKETS - 1] > 0 )
                {
                    printf("\nCODEGEN FAILED: %s answered %ld call(s) with a code outside "
                           "the documented function-tier set\n",
                           ALL_LANGUAGES[li].display,
                           g_retCodeSeen[li][RC_BUCKETS - 1]);
                    return TA_CODEGEN_RETCODE_MISMATCH;
                }
                for( fi = 0; fi < sizeof(FLOORED)/sizeof(FLOORED[0]); fi++ )
                {
                    /* Success comes from the VALUE comparison, which a filter
                     * naming no function legitimately never reaches. The other
                     * three come from test_index_range_xlang, which runs
                     * whatever the filter says, so they are floored
                     * unconditionally. */
                    if( FLOORED[fi] == 0 && g_codegenCompared[li] == 0 )
                        continue;
                    for( b = 0; b < RC_BUCKETS; b++ )
                    {
                        if( RC_CODE[b] != FLOORED[fi] ) continue;
                        if( g_retCodeSeen[li][b] == 0 )
                        {
                            printf("\nCODEGEN FAILED: %s never answered %s (%d) — a code this "
                                   "corpus reaches on every other language stopped being "
                                   "produced, so whatever maps codes on this one is no longer "
                                   "being exercised across its range\n",
                                   ALL_LANGUAGES[li].display, RC_NAME[b], RC_CODE[b]);
                            return TA_CODEGEN_RETCODE_MISMATCH;
                        }
                    }
                }
            }
            /* The guard this replaces asked whether the census counted
             * nothing ANYWHERE, and could not fire: a language only reaches
             * the census after its own pass completed clean, and that pass
             * includes the index-range leg, which records unconditionally --
             * so "compared something" already implied "counted something".
             *
             * The reachable hole is per-language, and it is the shape every
             * other floor in this file is written per-language to avoid: one
             * server's row going empty is read as "language not run" by the
             * skip above and absorbed, because the other three keep the total
             * non-zero. A language that RAN must have answered something. */
            for( li = 0; li < NUM_LANGUAGES; li++ )
            {
                long total = 0;
                if( !g_langRan[li] )
                    continue;
                for( b = 0; b < RC_BUCKETS; b++ ) total += g_retCodeSeen[li][b];
                if( total == 0 )
                {
                    printf("\nCODEGEN FAILED: %s ran but its retCode census is "
                           "EMPTY -- the census stopped observing this one "
                           "language, which the per-language floors below "
                           "cannot see because they skip an empty row as "
                           "\"language not run\"\n", ALL_LANGUAGES[li].display);
                    return TA_CODEGEN_RETCODE_MISMATCH;
                }
            }
        }

            /* The other half of the bound: it is a MINIMUM. Every leg above
             * asks for exactly the produced count, so without this the harness
             * would prove only that the minimum is accepted — never that a
             * caller re-using a bigger pre-allocated buffer still is. */
            for( unsigned int li = 0; li < NUM_LANGUAGES; li++ )
            {
                if( g_codegenCompared[li] > 0 && g_slackCalls[li] == 0 )
                {
                    printf("\nCODEGEN FAILED: %s never once REPORTED an output "
                           "buffer larger than the count it produced — either the "
                           "out_pad request field stopped being honoured, or the "
                           "harness is asserting the bound is an equality, which "
                           "it is not\n",
                           ALL_LANGUAGES[li].display);
                    return TA_CODEGEN_OUTPUT_MISMATCH;
                }
                if( g_codegenCompared[li] > 0 && g_slackCalls[li] > 0
                    && g_tailChecked[li] == 0
                    && strcmp(ALL_LANGUAGES[li].name, "c") != 0 )
                {
                    printf("\nCODEGEN FAILED: %s never once reported checking "
                           "the output slots past outNBElement (out_tail_dirty) "
                           "on a padded call\n",
                           ALL_LANGUAGES[li].display);
                    return TA_CODEGEN_OUTPUT_MISMATCH;
                }
                if( g_codegenCompared[li] > 0 && g_edgeTailChecked[li] == 0
                    && lang_drops_oob_stores(ALL_LANGUAGES[li].name) )
                {
                    printf("\nCODEGEN FAILED: %s never once reported checking "
                           "the output slots past outNBElement on a padded "
                           "edge-sweep call\n",
                           ALL_LANGUAGES[li].display);
                    return TA_CODEGEN_OUTPUT_MISMATCH;
                }
            }


        }

        /* The per-language floor above is silent when NOTHING is eligible
         * anywhere — which is what a bug making float_leg_set_sentinels always
         * return 0 would look like. On an unfiltered run that is impossible on
         * its face: 79 of the shipped functions carry an optional parameter. So
         * assert it, and only there, since --function= may legitimately select
         * none. */
        if( functionFilter == NULL && g_floatCapableLangTested
            && sentinelEligible == 0 )
        {
            printf("\nCODEGEN FAILED: the default-sentinel float leg found no "
                   "eligible function in an unfiltered run — every shipped "
                   "function appeared to have no optional parameter, so the leg "
                   "asserted nothing anywhere\n");
            return TA_CODEGEN_OUTPUT_MISMATCH;
        }

        /* What the banner is allowed to claim. See g_codegenCompared. */
        {
            long comparedTotal = 0;
            unsigned int li;

            for( li = 0; li < NUM_LANGUAGES; li++ )
                comparedTotal += g_codegenCompared[li];

            if( comparedTotal == 0 )
            {
                printf("\n=============================================\n");
                if( functionFilter == NULL )
                {
                    printf("CODEGEN FAILED: the sweep value-compared NOTHING in an "
                           "unfiltered run — %d language server(s) started and every "
                           "shipped function was skipped, so this run asserted no "
                           "output value anywhere\n", langsTested);
                    printf("=============================================\n");
                    return TA_CODEGEN_OUTPUT_MISMATCH;
                }
                printf("NO VALUE COMPARISON: %d language server(s) started and ran "
                       "the structural legs, but --function=%s selected no function "
                       "this sweep can value-compare, so it asserted no output "
                       "value.\n",
                       langsTested, functionFilter);
                printf("=============================================\n");
                write_timing_report("ta_regtest_timing.jsonl");
                write_markdown_report("ta_regtest_report.md", languageFilter);
                return TA_TEST_PASS;
            }
        }

        /* Managed stream counter equality — the only observer for a
         * signed-zero-only divergence (see FuncStreamCounters). Runs before
         * the pass banner so a mismatch cannot print underneath it. */
        if( check_stream_counter_parity() > 0 )
        {
            printf("\n=============================================\n");
            printf("FAILED: two servers disagree on stream leg/benign counts.\n");
            printf("  They break ties of zeros alike, so these are the same\n"
                   "  deterministic integers over the same inputs. A difference\n"
                   "  means one of them computes a different value somewhere the\n"
                   "  bitwise legs let through -- in practice a +0.0/-0.0 split,\n"
                   "  which svXtierNe counts as benign and never fails on.\n");
            printf("=============================================\n");
            write_timing_report("ta_regtest_timing.jsonl");
            write_markdown_report("ta_regtest_report.md", languageFilter);
            return TA_CODEGEN_OUTPUT_MISMATCH;
        }

        {
            int lo;
            printf("large-period offsets:");
            for( lo = 0; lo < NB_LARGE_INT_OFFSETS; lo++ )
                printf(" +%d=%ld compare(s)", LARGE_INT_OFFSETS[lo],
                       g_largePeriodCompared[lo]);
            printf("\n");
            /* Not floored under a --function filter: such a run legitimately
             * reaches nothing here when every function it selected has a
             * stressed lookback outrunning the test history (T3 is one). A
             * --language filter is different and IS floored, scaled by
             * langsTested.
             *
             * Per-offset and literal, NOT a symmetry check between offsets:
             * +51 sets a strictly longer lookback than +50, so a function may
             * honestly produce output at one and not the other, and requiring
             * the two counts to agree would fail on that. */
            if( functionFilter == NULL )
            {
                const long largePeriodFloor =
                    (long)LARGE_PERIOD_FLOOR_PER_LANG * (long)langsTested;
                if( NB_LARGE_INT_OFFSETS != LARGE_INT_OFFSETS_EXPECTED )
                {
                    printf("Fail: LARGE_INT_OFFSETS holds %d offset(s), expected %d\n",
                           NB_LARGE_INT_OFFSETS, LARGE_INT_OFFSETS_EXPECTED);
                    write_markdown_report("ta_regtest_report.md", languageFilter);
                    return TA_CODEGEN_OUTPUT_MISMATCH;
                }
                for( lo = 0; lo < NB_LARGE_INT_OFFSETS; lo++ )
                    if( g_largePeriodCompared[lo] < largePeriodFloor )
                    {
                        printf("Fail: large-period offset +%d reached %ld output(s)"
                               " over %d language(s), floor is %ld\n",
                               LARGE_INT_OFFSETS[lo], g_largePeriodCompared[lo],
                               langsTested, largePeriodFloor);
                        write_markdown_report("ta_regtest_report.md", languageFilter);
                        return TA_CODEGEN_OUTPUT_MISMATCH;
                    }
            }
        }

        printf("\n=============================================\n");
        if( g_floatCapableLangTested )
        {
            printf("All %d language(s) passed codegen verification (float leg: %ld "
                   "acknowledged comparison(s))\n", langsTested, g_floatLegCompared);
        }
        else
            printf("All %d language(s) passed codegen verification (no float leg: "
                   "no language with a single-precision surface ran)\n", langsTested);
        printf("=============================================\n");
    }

    /* Write report files */
    write_timing_report("ta_regtest_timing.jsonl");
    write_markdown_report("ta_regtest_report.md", languageFilter);

    /* Print absolute paths */
    {
        /* The allocating form: GNU Hurd defines no PATH_MAX. */
        char *jsonl_path = realpath("ta_regtest_timing.jsonl", NULL);
        char *md_path = realpath("ta_regtest_report.md", NULL);
        printf("\nJSONL: %s\n", jsonl_path ? jsonl_path : "ta_regtest_timing.jsonl");
        printf("Report: %s\n", md_path ? md_path : "ta_regtest_report.md");
        free(jsonl_path);
        free(md_path);
    }

    /* Print summary chart to stdout */
    {
        int total = g_numTimingResults;
        int langPass[NUM_LANGUAGES];
        double langSum[NUM_LANGUAGES];
        int langMeasured[NUM_LANGUAGES];
        memset(langPass, 0, sizeof(langPass));
        memset(langSum, 0, sizeof(langSum));
        memset(langMeasured, 0, sizeof(langMeasured));

        for( int ri = 0; ri < g_numTimingResults; ri++ ) {
            FuncTimingResult *r = &g_timingResults[ri];
            for( unsigned int li = 0; li < NUM_LANGUAGES; li++ ) {
                if( r->langs[li].tested == 1 ) langPass[li]++;
                if( r->langs[li].tested == 1 && r->langs[li].avg_ns > 0 ) {
                    langSum[li] += r->langs[li].avg_ns;
                    langMeasured[li]++;
                }
            }
        }

        printf("\n\xe2\x94\x8c\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80"
               "\xe2\x94\xac\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80"
               "\xe2\x94\xac\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80"
               "\xe2\x94\xac\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80"
               "\xe2\x94\x90\n");
        printf("\xe2\x94\x82 %-9s\xe2\x94\x82 %-5s\xe2\x94\x82 %-5s\xe2\x94\x82 %-11s\xe2\x94\x82\n",
               "Language", "Pass", "Fail", "Avg (ns)");
        printf("\xe2\x94\x9c\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80"
               "\xe2\x94\xbc\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80"
               "\xe2\x94\xbc\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80"
               "\xe2\x94\xbc\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80"
               "\xe2\x94\xa4\n");


        for( unsigned int li = 0; li < NUM_LANGUAGES; li++ ) {
            if( !sweeps_language(languageFilter, ALL_LANGUAGES[li].name) )
                continue;
            double avg = langMeasured[li] > 0 ? langSum[li] / langMeasured[li] : 0;
            char avgStr[40];
            if( langMeasured[li] < total / 2 ) {
                char raw[32];
                fmt_ns(raw, sizeof(raw), avg);
                snprintf(avgStr, sizeof(avgStr), "~%s", raw);
            } else {
                fmt_ns(avgStr, sizeof(avgStr), avg);
            }
            int fail = total - langPass[li];
            printf("\xe2\x94\x82 %-9s\xe2\x94\x82 %-5d\xe2\x94\x82 %-5d\xe2\x94\x82 %-11s\xe2\x94\x82\n",
                   ALL_LANGUAGES[li].display, langPass[li], fail, avgStr);
        }

        printf("\xe2\x94\x94\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80"
               "\xe2\x94\xb4\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80"
               "\xe2\x94\xb4\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80"
               "\xe2\x94\xb4\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80"
               "\xe2\x94\x98\n");
    }

    return TA_TEST_PASS;
}

/* Abstract codegen tests are integrated into test_abstract.c via
 * test_abstract_set_server(). */

