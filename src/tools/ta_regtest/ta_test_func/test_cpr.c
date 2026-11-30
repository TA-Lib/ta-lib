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
 *  MF       Mario Fortier
 *  CC       Claude Code (AI assistant)
 *
 * Change history:
 *
 *  MMDDYY BY     Description
 *  -------------------------------------------------------------------
 *  112826 MF,CC  First version (#626).
 */

/* Description:
 *
 *   Test TA_CPR (Central Pivot Range). Every comparison is bitwise.
 *
 *   Legs, over three bar sets (the 252-bar corpus, the 10000-bar gData,
 *   hand-built bars):
 *     A. EXTERNAL ORACLE: every output row (corpus, hand bars).
 *     B. EXTERNAL ORACLE: the hash of every output (all three sets).
 *     C. ARMS: which outer line is BC at each bar, against the oracle's own
 *        answer per row (corpus, hand bars); each arm occurs (all three sets).
 *     D. DIFFERENTIAL: Middle is TYPPRICE of the previous bar, and
 *        Lower <= Middle <= Upper.
 *     E. Cross-language on the hand bars.
 *     F. Edges: lookback, one bar, a one-output range, a sub-range.
 *     G. In-place aliasing (each output over each input) and the
 *        output-distinctness rejection.
 */

/**** Headers ****/
#include <stdio.h>
#include <string.h>

#include "ta_test_priv.h"
#include "ta_test_func.h"
#include "ta_utility.h"
#include "server_verify.h"
#include "test_codegen.h"

/**** Local declarations. ****/
#define CPR_GD_NB 10000
#define CPR_CORPUS_NB 252

extern double gDataHigh[];
extern double gDataLow[];
extern double gDataClose[];

/* Golden values from pandas-ta-classic 0.6.52 (pandas 3.0.3, numpy 2.5.1,
 * CPython 3.12.3): cpr(open, high, low, close, method="classic",
 * timeframe="daily", levels="basic", width_analysis=False,
 * price_position=False), columns CPR_TC, CPR_PIVOT, CPR_BC, captured by
 * ta-lib-oracles capture_626_cpr.py. cpr() requires an open that these columns
 * never read; the close was passed.
 *
 * Upper and Lower are the per-bar maximum and minimum of CPR_TC and CPR_BC:
 * TA_CPR orders the outer lines at each bar, pandas does not. A selection, no
 * arithmetic. kind is which pandas column is the upper one: 't' CPR_TC,
 * 'b' CPR_BC, 'e' when the two are one double.
 *
 * Tolerance: zero. Values printed at %.17g round-trip. bar is the absolute
 * bar index.
 */
typedef struct { int bar; double upper; double middle; double lower; char kind; } CprRow;

static const CprRow cprCorpusGold[] =
{
   {   1, 92                    , 91.833333333333329    , 91.666666666666657    , 'b' },
   {   2, 94.26749999999997     , 93.719999999999985    , 93.172499999999999    , 't' },
   {   3, 95.3125               , 95                    , 94.6875               , 'b' },
   {   4, 95.011666666666656    , 94.928333333333327    , 94.844999999999999    , 't' },
   {   5, 94.407499999999999    , 94.198333333333338    , 93.989166666666677    , 'b' },
   {   6, 94.453333333333362    , 94.28166666666668     , 94.109999999999999    , 't' },
   {   7, 93.5                  , 93.176666666666662    , 92.853333333333325    , 'b' },
   {   8, 92.411666666666676    , 92.073333333333338    , 91.734999999999999    , 't' },
   {   9, 90.954999999999998    , 90.741666666666674    , 90.52833333333335     , 'b' },
   {  10, 92.209166666666675    , 91.948333333333338    , 91.6875               , 't' },
   {  11, 95.583333333333343    , 95.041666666666671    , 94.5                  , 't' },
   {  12, 97.969999999999999    , 97.730000000000004    , 97.490000000000009    , 'b' },
   {  13, 98.192499999999981    , 97.884999999999991    , 97.577500000000001    , 't' },
   {  14, 90.782499999999999    , 90.480000000000004    , 90.177500000000009    , 'b' },
   {  15, 90.344166666666666    , 89.688333333333333    , 89.032499999999999    , 't' },
   {  16, 92.574999999999989    , 92.334999999999994    , 92.094999999999999    , 't' },
   {  17, 91.155000000000001    , 90.488333333333344    , 89.821666666666687    , 'b' },
   {  18, 89.717500000000001    , 89.59333333333332     , 89.469166666666638    , 'b' },
   {  19, 91.286666666666676    , 90.948333333333338    , 90.609999999999999    , 't' },
   {  20, 91                    , 90.625                , 90.25                 , 'b' },
   {  21, 88.922499999999999    , 88.740000000000009    , 88.557500000000019    , 'b' },
   {  22, 87.588333333333324    , 87.551666666666662    , 87.515000000000001    , 't' },
   {  23, 86.4375               , 85.884999999999991    , 85.332499999999982    , 'b' },
   {  24, 83.890000000000001    , 83.593333333333334    , 83.296666666666667    , 'b' },
   {  25, 83.334166666666675    , 83.168333333333337    , 83.002499999999998    , 't' },
   {  26, 82.8125               , 82.333333333333329    , 81.854166666666657    , 'b' },
   {  27, 83.908333333333331    , 83.376666666666665    , 82.844999999999999    , 't' },
   {  28, 88.411666666666676    , 87.573333333333338    , 86.734999999999999    , 't' },
   {  29, 86.859999999999999    , 86.698333333333338    , 86.536666666666676    , 'b' },
   {  30, 87.547499999999999    , 87.115000000000009    , 86.682500000000019    , 'b' },
   {  31, 85.780000000000001    , 85.603333333333339    , 85.426666666666677    , 'b' },
   {  32, 86.807500000000019    , 86.490000000000009    , 86.172499999999999    , 't' },
   {  33, 86.4375               , 86.230000000000004    , 86.022500000000008    , 'b' },
   {  34, 88.396666666666675    , 87.823333333333338    , 87.25                 , 't' },
   {  35, 88.9375               , 88.78166666666668     , 88.625833333333361    , 'b' },
   {  36, 88.204999999999998    , 87.761666666666656    , 87.318333333333314    , 'b' },
   {  37, 86.480833333333322    , 86.146666666666661    , 85.8125               , 't' },
   {  38, 84.781666666666666    , 84.688333333333333    , 84.594999999999999    , 't' },
   {  39, 84.012499999999989    , 83.834999999999994    , 83.657499999999999    , 't' },
   {  40, 84.454999999999998    , 84.26166666666667     , 84.068333333333342    , 'b' },
   {  41, 83.5                  , 83.458333333333329    , 83.416666666666657    , 'b' },
   {  42, 86.782499999999999    , 86.355000000000004    , 85.927500000000009    , 'b' },
   {  43, 88.850833333333313    , 88.511666666666656    , 88.172499999999999    , 't' },
   {  44, 89.381666666666675    , 89.323333333333338    , 89.265000000000001    , 't' },
   {  45, 91.016666666666666    , 90.938333333333333    , 90.859999999999999    , 't' },
   {  46, 90.782499999999999    , 90.771666666666661    , 90.760833333333323    , 'b' },
   {  47, 91.859999999999999    , 91.719999999999985    , 91.57999999999997     , 'b' },
   {  48, 90.359999999999999    , 89.90666666666668     , 89.453333333333362    , 'b' },
   {  49, 90.620000000000019    , 90.240000000000009    , 89.859999999999999    , 't' },
   {  50, 90.922499999999999    , 90.78166666666668     , 90.640833333333362    , 'b' },
   {  51, 89.5                  , 89.34333333333332     , 89.186666666666639    , 'b' },
   {  52, 88.434166666666655    , 88.053333333333327    , 87.672499999999999    , 't' },
   {  53, 86.5                  , 85.759999999999991    , 85.019999999999982    , 'b' },
   {  54, 84.282499999999999    , 84.021666666666661    , 83.760833333333323    , 'b' },
   {  55, 82.907499999999999    , 82.834999999999994    , 82.762499999999989    , 'b' },
   {  56, 84.583333333333343    , 84.416666666666671    , 84.25                 , 't' },
   {  57, 85.6875               , 85.676666666666662    , 85.665833333333325    , 'b' },
   {  58, 86.609999999999999    , 86.469999999999985    , 86.32999999999997     , 'b' },
   {  59, 88.720833333333331    , 88.501666666666665    , 88.282499999999999    , 't' },
   {  60, 89.532499999999999    , 89.448333333333338    , 89.364166666666677    , 'b' },
   {  61, 89.5                  , 89.208333333333329    , 88.916666666666657    , 'b' },
   {  62, 88.365000000000009    , 88.230000000000004    , 88.094999999999999    , 't' },
   {  63, 91.521666666666675    , 91.073333333333338    , 90.625                , 't' },
   {  64, 92.234999999999999    , 91.990000000000009    , 91.745000000000019    , 'b' },
   {  65, 92.724166666666676    , 92.198333333333338    , 91.672499999999999    , 't' },
   {  66, 93.197499999999991    , 92.894999999999996    , 92.592500000000001    , 't' },
   {  67, 93.108333333333334    , 93.061666666666667    , 93.015000000000001    , 't' },
   {  68, 91.537500000000009    , 91.355000000000004    , 91.172499999999999    , 't' },
   {  69, 90.984999999999999    , 90.65666666666668     , 90.328333333333362    , 'b' },
   {  70, 90.377499999999998    , 90.148333333333326    , 89.919166666666655    , 'b' },
   {  71, 88.666666666666657    , 88.458333333333329    , 88.25                 , 't' },
   {  72, 86.907499999999999    , 86.334999999999994    , 85.762499999999989    , 'b' },
   {  73, 84.092500000000001    , 83.853333333333339    , 83.614166666666677    , 'b' },
   {  74, 84.3125               , 83.75                 , 83.1875               , 't' },
   {  75, 85.377499999999998    , 84.814999999999998    , 84.252499999999998    , 't' },
   {  76, 97.859999999999999    , 97.65666666666668     , 97.453333333333362    , 'b' },
   {  77, 99.875                , 99.875                , 99.875                , 'e' },
   {  78, 104.38166666666667    , 103.82333333333334    , 103.265               , 't' },
   {  79, 105.97916666666666    , 105.95833333333333    , 105.9375              , 't' },
   {  80, 103.5                 , 103.16666666666667    , 102.83333333333334    , 'b' },
   {  81, 103.11                , 102.875               , 102.64                , 'b' },
   {  82, 104.26666666666667    , 103.93833333333333    , 103.61                , 't' },
   {  83, 105.62999999999998    , 105.13499999999999    , 104.64                , 't' },
   {  84, 106.815               , 106.54333333333334    , 106.27166666666668    , 'b' },
   {  85, 105.69416666666667    , 105.32333333333334    , 104.9525              , 't' },
   {  86, 105.5                 , 105.20833333333333    , 104.91666666666666    , 'b' },
   {  87, 108.12999999999998    , 107.63499999999999    , 107.14                , 't' },
   {  88, 109.735               , 109.59499999999998    , 109.45499999999997    , 'b' },
   {  89, 110.28166666666667    , 110.06333333333333    , 109.845               , 't' },
   {  90, 112.16166666666668    , 111.57333333333334    , 110.985               , 't' },
   {  91, 122                   , 121                   , 120                   , 't' },
   {  92, 119.875               , 119.79166666666667    , 119.70833333333334    , 'b' },
   {  93, 118.46916666666667    , 118.18833333333333    , 117.9075              , 't' },
   {  94, 119.4075              , 119.355               , 119.30250000000001    , 'b' },
   {  95, 117.9525              , 117.94833333333334    , 117.94416666666667    , 'b' },
   {  96, 117.22                , 116.95999999999999    , 116.69999999999999    , 'b' },
   {  97, 115.6425              , 115.49166666666667    , 115.34083333333335    , 'b' },
   {  98, 113.11                , 112.69833333333334    , 112.28666666666668    , 'b' },
   {  99, 111.75                , 111.36500000000001    , 110.98000000000002    , 'b' },
   { 100, 116.92249999999997    , 115.71999999999998    , 114.5175              , 't' },
   { 101, 115.58166666666668    , 115.16333333333334    , 114.745               , 't' },
   { 102, 115.82333333333332    , 115.64666666666666    , 115.47                , 't' },
   { 103, 112.53                , 112.35333333333334    , 112.17666666666668    , 'b' },
   { 104, 113.17666666666668    , 112.60333333333334    , 112.03                , 't' },
   { 105, 113.435               , 113.27                , 113.10499999999999    , 'b' },
   { 106, 115.40666666666667    , 114.81333333333333    , 114.22                , 't' },
   { 107, 120.19833333333332    , 119.89666666666666    , 119.595               , 't' },
   { 108, 117.965               , 117.51666666666667    , 117.06833333333333    , 'b' },
   { 109, 118.715               , 118.14333333333333    , 117.57166666666666    , 'b' },
   { 110, 115.17666666666668    , 115.10333333333334    , 115.03                , 't' },
   { 111, 114.53                , 114.45666666666666    , 114.38333333333333    , 'b' },
   { 112, 115.33333333333334    , 115.16666666666667    , 115                   , 't' },
   { 113, 116.53                , 116.31                , 116.09                , 'b' },
   { 114, 120.52166666666668    , 120.35333333333334    , 120.185               , 't' },
   { 115, 120.5                 , 120.39666666666666    , 120.29333333333332    , 'b' },
   { 116, 120.69833333333332    , 120.64666666666666    , 120.595               , 't' },
   { 117, 124.56166666666667    , 124.37333333333333    , 124.185               , 't' },
   { 118, 125.375               , 124.70666666666666    , 124.03833333333333    , 'b' },
   { 119, 122.97                , 122.95999999999999    , 122.94999999999999    , 'b' },
   { 120, 123                   , 122.85333333333334    , 122.70666666666668    , 'b' },
   { 121, 124.435               , 123.99666666666667    , 123.55833333333334    , 'b' },
   { 122, 123.44                , 123.14666666666666    , 122.85333333333332    , 'b' },
   { 123, 124.42333333333335    , 124.22666666666667    , 124.03                , 't' },
   { 124, 128.89499999999998    , 128.53999999999999    , 128.185               , 't' },
   { 125, 130.55166666666665    , 130.10333333333332    , 129.655               , 't' },
   { 126, 131.79166666666669    , 131.33333333333334    , 130.875               , 't' },
   { 127, 132.345               , 131.89666666666668    , 131.44833333333335    , 'b' },
   { 128, 132.56166666666667    , 132.31333333333333    , 132.065               , 't' },
   { 129, 133.93833333333333    , 133.87666666666667    , 133.815               , 't' },
   { 130, 136.80666666666664    , 136.23333333333332    , 135.66                , 't' },
   { 131, 137.55166666666665    , 137.29333333333332    , 137.035               , 't' },
   { 132, 137.74333333333331    , 137.60666666666665    , 137.47                , 't' },
   { 133, 137.345               , 137.31333333333333    , 137.28166666666667    , 'b' },
   { 134, 136.315               , 136.31333333333333    , 136.31166666666667    , 'b' },
   { 135, 136.44                , 136.37666666666667    , 136.31333333333333    , 'b' },
   { 136, 136.285               , 135.73333333333332    , 135.18166666666664    , 'b' },
   { 137, 129.095               , 128.81333333333333    , 128.53166666666667    , 'b' },
   { 138, 128.76999999999998    , 128.53999999999999    , 128.31                , 't' },
   { 139, 126                   , 125.29000000000001    , 124.58000000000001    , 'b' },
   { 140, 124.55000000000001    , 124.29000000000001    , 124.03                , 't' },
   { 141, 123.935               , 123.62333333333333    , 123.31166666666667    , 'b' },
   { 142, 125.84333333333333    , 125.43666666666667    , 125.03                , 't' },
   { 143, 128.00333333333333    , 127.62666666666667    , 127.25                , 't' },
   { 144, 125.62                , 125.53666666666668    , 125.45333333333335    , 'b' },
   { 145, 125.63666666666666    , 125.58333333333333    , 125.53                , 't' },
   { 146, 123.905               , 123.35333333333334    , 122.80166666666668    , 'b' },
   { 147, 120.655               , 120.22666666666667    , 119.79833333333335    , 'b' },
   { 148, 119.965               , 119.47666666666667    , 118.98833333333334    , 'b' },
   { 149, 122.38666666666666    , 121.58333333333333    , 120.78                , 't' },
   { 150, 124                   , 123.83333333333333    , 123.66666666666666    , 'b' },
   { 151, 122.78                , 122.58333333333333    , 122.38666666666666    , 'b' },
   { 152, 120.72                , 120.25                , 119.78                , 'b' },
   { 153, 122.80000000000001    , 122.29000000000001    , 121.78                , 't' },
   { 154, 122.405               , 121.97666666666667    , 121.54833333333335    , 'b' },
   { 155, 123.33000000000001    , 123.29000000000001    , 123.25                , 't' },
   { 156, 126.97499999999999    , 126.58                , 126.185               , 't' },
   { 157, 128.18666666666667    , 127.87333333333333    , 127.56                , 't' },
   { 158, 126.565               , 125.66666666666667    , 124.76833333333335    , 'b' },
   { 159, 123.06                , 123.02                , 122.97999999999999    , 'b' },
   { 160, 122.715               , 122.39333333333333    , 122.07166666666666    , 'b' },
   { 161, 124.15666666666667    , 123.87333333333333    , 123.59                , 't' },
   { 162, 122.31                , 122.20666666666666    , 122.10333333333332    , 'b' },
   { 163, 122.465               , 122.43333333333334    , 122.40166666666667    , 'b' },
   { 164, 123.965               , 123.62333333333333    , 123.28166666666667    , 'b' },
   { 165, 123.99000000000001    , 123.98                , 123.97                , 't' },
   { 166, 124.155               , 123.83333333333333    , 123.51166666666666    , 'b' },
   { 167, 124.51833333333335    , 124.47666666666667    , 124.435               , 't' },
   { 168, 127.16666666666666    , 127.08333333333333    , 127                   , 't' },
   { 169, 125.74666666666667    , 125.62333333333333    , 125.5                 , 't' },
   { 170, 128.875               , 128.87                , 128.86500000000001    , 'b' },
   { 171, 131.51166666666668    , 131.02333333333334    , 130.535               , 't' },
   { 172, 132.315               , 131.79333333333332    , 131.27166666666665    , 'b' },
   { 173, 134.52166666666665    , 134.29333333333332    , 134.065               , 't' },
   { 174, 136.035               , 135.69                , 135.345               , 'b' },
   { 175, 133.78                , 133.31333333333333    , 132.84666666666666    , 'b' },
   { 176, 133.12333333333333    , 132.93666666666667    , 132.75                , 't' },
   { 177, 133.47                , 132.96000000000001    , 132.45000000000002    , 'b' },
   { 178, 130.97                , 130.64666666666668    , 130.32333333333335    , 'b' },
   { 179, 127.595               , 126.85333333333334    , 126.11166666666668    , 'b' },
   { 180, 129.56666666666666    , 129.00333333333333    , 128.44                , 't' },
   { 181, 127.94                , 127.66666666666667    , 127.39333333333335    , 'b' },
   { 182, 125.81                , 125.60333333333334    , 125.39666666666668    , 'b' },
   { 183, 124.625               , 123.75                , 122.875               , 'b' },
   { 184, 124.24000000000001    , 123.48                , 122.72                , 't' },
   { 185, 124.09                , 123.72666666666667    , 123.36333333333334    , 'b' },
   { 186, 123.40666666666667    , 123.31333333333333    , 123.22                , 't' },
   { 187, 121.405               , 120.95666666666666    , 120.50833333333333    , 'b' },
   { 188, 120.97833333333332    , 120.95666666666666    , 120.935               , 't' },
   { 189, 118.28                , 118.10333333333334    , 117.92666666666668    , 'b' },
   { 190, 119.37166666666667    , 118.87333333333333    , 118.375               , 't' },
   { 191, 121.71833333333333    , 121.43666666666667    , 121.155               , 't' },
   { 192, 120.905               , 120.33333333333333    , 119.76166666666666    , 'b' },
   { 193, 117.125               , 116.87333333333333    , 116.62166666666667    , 'b' },
   { 194, 113.35333333333332    , 113.20666666666666    , 113.06                , 't' },
   { 195, 114.905               , 114.68666666666667    , 114.46833333333333    , 'b' },
   { 196, 112.435               , 111.62333333333333    , 110.81166666666667    , 'b' },
   { 197, 107.935               , 106.97666666666667    , 106.01833333333335    , 'b' },
   { 198, 106.65666666666667    , 106.31333333333333    , 105.97                , 't' },
   { 199, 107.37                , 106.87                , 106.37                , 't' },
   { 200, 106.94833333333332    , 106.89666666666666    , 106.845               , 't' },
   { 201, 107.06999999999999    , 107.02                , 106.97                , 't' },
   { 202, 110.03                , 109.02                , 108.00999999999999    , 'b' },
   { 203, 91                    , 91                    , 91                    , 'e' },
   { 204, 93.813333333333333    , 93.686666666666667    , 93.560000000000002    , 't' },
   { 205, 93.786666666666662    , 93.703333333333333    , 93.620000000000005    , 't' },
   { 206, 95.436666666666667    , 95.373333333333335    , 95.310000000000002    , 't' },
   { 207, 94.185000000000002    , 93.790000000000006    , 93.39500000000001     , 'b' },
   { 208, 94.886666666666656    , 94.833333333333329    , 94.780000000000001    , 't' },
   { 209, 98.041666666666657    , 97.833333333333329    , 97.625                , 't' },
   { 210, 97.590000000000003    , 97.310000000000002    , 97.030000000000001    , 'b' },
   { 211, 95.25                 , 95.103333333333339    , 94.956666666666678    , 'b' },
   { 212, 94.719999999999999    , 94.603333333333339    , 94.486666666666679    , 'b' },
   { 213, 92.219999999999999    , 92                    , 91.780000000000001    , 'b' },
   { 214, 91.564999999999998    , 91.126666666666665    , 90.688333333333333    , 'b' },
   { 215, 93.366666666666674    , 92.793333333333337    , 92.219999999999999    , 't' },
   { 216, 93.810000000000002    , 93.74666666666667     , 93.683333333333337    , 'b' },
   { 217, 96.530000000000001    , 96.060000000000002    , 95.590000000000003    , 't' },
   { 218, 96.185000000000002    , 95.790000000000006    , 95.39500000000001     , 'b' },
   { 219, 95.455000000000013    , 95.040000000000006    , 94.625                , 't' },
   { 220, 95.120000000000005    , 94.766666666666666    , 94.413333333333327    , 'b' },
   { 221, 94.413333333333327    , 94.206666666666663    , 94                    , 't' },
   { 222, 93.748333333333335    , 93.74666666666667     , 93.745000000000005    , 't' },
   { 223, 97.301666666666677    , 96.603333333333339    , 95.905000000000001    , 't' },
   { 224, 103.20833333333334    , 102.47666666666667    , 101.745               , 't' },
   { 225, 107.39333333333335    , 106.91666666666667    , 106.44                , 't' },
   { 226, 107.935               , 107.31                , 106.685               , 'b' },
   { 227, 104.13499999999999    , 103.77                , 103.405               , 't' },
   { 228, 105.06                , 105.04000000000001    , 105.02000000000001    , 'b' },
   { 229, 104.17833333333334    , 104.16666666666667    , 104.155               , 't' },
   { 230, 103.31                , 103.22666666666667    , 103.14333333333335    , 'b' },
   { 231, 103.39500000000001    , 103.37                , 103.345               , 't' },
   { 232, 105.12666666666667    , 104.98333333333333    , 104.84                , 't' },
   { 233, 111.38166666666666    , 110.89333333333333    , 110.405               , 't' },
   { 234, 115.5                 , 115                   , 114.5                 , 't' },
   { 235, 117.315               , 117.08333333333333    , 116.85166666666666    , 'b' },
   { 236, 118.26999999999998    , 118.25999999999999    , 118.25                , 't' },
   { 237, 117.185               , 115.91333333333334    , 114.64166666666668    , 'b' },
   { 238, 109.75                , 109.5                 , 109.25                , 'b' },
   { 239, 109.685               , 109.67                , 109.655               , 't' },
   { 240, 109.00999999999999    , 108.77                , 108.53                , 't' },
   { 241, 106.74000000000001    , 106.48                , 106.22                , 't' },
   { 242, 108.69999999999999    , 108.20999999999999    , 107.72                , 't' },
   { 243, 109.94666666666666    , 109.89333333333333    , 109.84                , 't' },
   { 244, 109.16499999999999    , 109.13                , 109.095               , 't' },
   { 245, 109.77666666666667    , 109.43333333333334    , 109.09                , 't' },
   { 246, 109.155               , 108.77                , 108.38499999999999    , 'b' },
   { 247, 109.315               , 109.08333333333333    , 108.85166666666666    , 'b' },
   { 248, 109.52000000000001    , 109.29000000000001    , 109.06                , 't' },
   { 249, 109.905               , 109.87333333333333    , 109.84166666666667    , 'b' },
   { 250, 109.625               , 109.41666666666667    , 109.20833333333334    , 'b' },
   { 251, 109.53                , 109.27                , 109.00999999999999    , 'b' },
};
#define NB_CORPUS_GOLD ((int)(sizeof(cprCorpusGold)/sizeof(cprCorpusGold[0])))

/* The capture's hash of the pandas outputs of each whole set: Upper, then
 * Middle, then Lower, as little-endian bytes.
 */
#define CPR_CORPUS_HASH 0x9669a60c56e5d240ULL
#define CPR_GD_HASH     0x043fe9863f8cb172ULL
#define CPR_HAND_HASH   0x83a05da736f08815ULL

/* { high, low, close }. P - BC is exact for a bar (low <= close <= high)
 * whose prices share a sign, so (P - BC) + P and 2P - BC are then one double:
 * the bars marked "spellings differ" are the ones that hold TC to the first.
 */
static const double cprHandIn[][3] =
{
   /*  0 */ { 0.10000000000000001, 0.10000000000000001, 0.10000000000000001 }, /* flat bar: (x+x+x)/3 is not x */
   /*  1 */ { 12      , 10      , 11       }, /* 2C == H+L: the three lines are one double */
   /*  2 */ { 12      , 10      , 12       }, /* close at the high: TC above BC */
   /*  3 */ { 12      , 10      , 10       }, /* close at the low: TC below BC */
   /*  4 */ { 0       , 0       , 0        }, /* zero bar */
   /*  5 */ { -1      , -3      , -1.5     }, /* negative prices, close above the midpoint */
   /*  6 */ { -1      , -3      , -2.75    }, /* negative prices, close below the midpoint */
   /*  7 */ { 3.0000000000000002e+37, 2.8999999999999998e+37, 2.95e+37 }, /* TA_REAL_MAX magnitude */
   /*  8 */ { 1e-300  , 5.0000000000000001e-301, 6e-301   }, /* tiny magnitude */
   /*  9 */ { 111.68000000000001, 110.01000000000001, 111.45   }, /* first bar of gData */
   /* 10 */ { 4.7000000000000002, -5.4800000000000004, 3.0499999999999998 }, /* bar across zero, TC above BC: spellings differ */
   /* 11 */ { 2.7999999999999998, -2.73   , -1.51    }, /* bar across zero, TC below BC: spellings differ */
   /* 12 */ { 52.920000000000002, -97.909999999999997, 49.020000000000003 }, /* bar across zero: spellings differ */
   /* 13 */ { 0.10000000000000001, 0.10000000000000001, 7        }, /* not a bar, close above the high: spellings differ */
   /* 14 */ { 1       , 1       , 1        }, /* never read */
};
#define NB_HAND_IN ((int)(sizeof(cprHandIn)/sizeof(cprHandIn[0])))

static const CprRow cprHandGold[] =
{
   {   1, 0.10000000000000003   , 0.10000000000000002   , 0.10000000000000001   , 't' },
   {   2, 11                    , 11                    , 11                    , 'e' },
   {   3, 11.666666666666668    , 11.333333333333334    , 11                    , 't' },
   {   4, 11                    , 10.666666666666666    , 10.333333333333332    , 'b' },
   {   5, 0                     , 0                     , 0                     , 'e' },
   {   6, -1.6666666666666665   , -1.8333333333333333   , -2                    , 't' },
   {   7, -2                    , -2.25                 , -2.5                  , 'b' },
   {   8, 2.95e+37              , 2.95e+37              , 2.95e+37              , 'e' },
   {   9, 7.5000000000000006e-301, 6.9999999999999998e-301, 6.4999999999999991e-301, 'b' },
   {  10, 111.24833333333333    , 111.04666666666667    , 110.845               , 't' },
   {  11, 1.9033333333333329    , 0.75666666666666649   , -0.39000000000000012  , 't' },
   {  12, 0.03499999999999992   , -0.48000000000000004  , -0.99499999999999988  , 'b' },
   {  13, 25.181666666666672    , 1.3433333333333362    , -22.494999999999997   , 't' },
   {  14, 4.6999999999999993    , 2.3999999999999999    , 0.10000000000000001   , 't' },
};
#define NB_HAND_GOLD ((int)(sizeof(cprHandGold)/sizeof(cprHandGold[0])))

static TA_Real g_up[CPR_GD_NB], g_mid[CPR_GD_NB], g_lo[CPR_GD_NB];
static TA_Real g_ref[CPR_GD_NB];

/* The capture hashes little-endian bytes and codegen_output_hash reads host
 * order, so it is handed the outputs laid out little-endian.
 */
static TA_Real g_le[3][CPR_GD_NB];

static void cpr_le_image( TA_Real *dst, const TA_Real *src, int n )
{
   unsigned long long bits;
   unsigned char b[8];
   int i, j;

   for( i = 0; i < n; i++ )
   {
      memcpy( &bits, &src[i], sizeof(bits) );
      for( j = 0; j < 8; j++ )
         b[j] = (unsigned char)(bits >> (8 * j));
      memcpy( &dst[i], b, sizeof(b) );
   }
}

static unsigned long long cpr_hash( int n )
{
   static const int isInt[3] = { 0, 0, 0 };
   const void *bufs[3];

   cpr_le_image( g_le[0], g_up, n );
   cpr_le_image( g_le[1], g_mid, n );
   cpr_le_image( g_le[2], g_lo, n );
   bufs[0] = g_le[0]; bufs[1] = g_le[1]; bufs[2] = g_le[2];
   return codegen_output_hash( 3, isInt, bufs, n );
}

static int cpr_differs( double a, double b )
{
   return memcmp( &a, &b, sizeof(double) ) != 0;
}

static int cpr_row_differs( int k, const CprRow *row )
{
   return cpr_differs( g_up[k], row->upper ) || cpr_differs( g_mid[k], row->middle )
       || cpr_differs( g_lo[k], row->lower );
}

/* Legs A to D for one bar set. rows is the oracle's row per output, or NULL
 * for a set held by its hash alone.
 */
static ErrorNumber cpr_check_set( const char *tag,
                                  const double *high, const double *low,
                                  const double *close, int n,
                                  unsigned long long expHash, const CprRow *rows )
{
   TA_RetCode retCode;
   TA_Integer begIdx, nbElement;
   unsigned long long h;
   int k, nbTc = 0, nbBc = 0, nbEq = 0;

   retCode = TA_CPR( 0, n - 1, high, low, close, &begIdx, &nbElement, g_up, g_mid, g_lo );
   if( retCode != TA_SUCCESS || begIdx != 1 || nbElement != n - 1 )
   {
      printf( "CPR %s Fail: rc=%d (%d,%d) expected (1,%d)\n",
              tag, (int)retCode, begIdx, nbElement, n - 1 );
      return TA_TESTUTIL_TFRR_BAD_BEGIDX;
   }

   for( k = 0; rows && k < n - 1; k++ )
   {
      if( rows[k].bar != k + 1 || cpr_row_differs( k, &rows[k] ) )
      {
         printf( "CPR %s Fail at bar %d: got (%.17g,%.17g,%.17g) expected pandas' (%.17g,%.17g,%.17g)\n",
                 tag, k + 1, g_up[k], g_mid[k], g_lo[k],
                 rows[k].upper, rows[k].middle, rows[k].lower );
         return TA_TESTUTIL_TFRR_BAD_CALCULATION;
      }
   }

   h = cpr_hash( n - 1 );
   if( h != expHash )
   {
      printf( "CPR %s Fail: output hash 0x%016llx expected 0x%016llx\n", tag, h, expHash );
      return TA_TESTUTIL_TFRR_BAD_CALCULATION;
   }

   retCode = TA_MEDPRICE( 0, n - 1, high, low, &begIdx, &nbElement, g_ref );
   if( retCode != TA_SUCCESS || begIdx != 0 || nbElement != n )
   {
      printf( "CPR %s Fail: MEDPRICE rc=%d (%d,%d)\n", tag, (int)retCode, begIdx, nbElement );
      return TA_TESTUTIL_TFRR_BAD_RETCODE;
   }
   for( k = 0; k < n - 1; k++ )
   {
      int upperIsBC = !cpr_differs( g_up[k], g_ref[k] );
      int lowerIsBC = !cpr_differs( g_lo[k], g_ref[k] );
      char kind = (upperIsBC && lowerIsBC) ? 'e' : lowerIsBC ? 't' : upperIsBC ? 'b' : '?';

      if( kind == '?' || (rows && kind != rows[k].kind) )
      {
         printf( "CPR %s Fail at bar %d: BC %.17g is '%c' of (%.17g,%.17g), expected '%c'\n",
                 tag, k + 1, g_ref[k], kind, g_up[k], g_lo[k], rows ? rows[k].kind : '-' );
         return TA_TESTUTIL_TFRR_BAD_CALCULATION;
      }
      nbTc += (kind == 't');
      nbBc += (kind == 'b');
      nbEq += (kind == 'e');
   }
   if( nbTc == 0 || nbBc == 0 || nbEq == 0 )
   {
      printf( "CPR %s Fail: an arm never occurred (tc=%d bc=%d eq=%d)\n", tag, nbTc, nbBc, nbEq );
      return TA_TESTUTIL_TFRR_BAD_CALCULATION;
   }

   retCode = TA_TYPPRICE( 0, n - 1, high, low, close, &begIdx, &nbElement, g_ref );
   if( retCode != TA_SUCCESS || begIdx != 0 || nbElement != n )
   {
      printf( "CPR %s Fail: TYPPRICE rc=%d (%d,%d)\n", tag, (int)retCode, begIdx, nbElement );
      return TA_TESTUTIL_TFRR_BAD_RETCODE;
   }
   if( memcmp( g_mid, g_ref, (size_t)(n - 1) * sizeof(double) ) != 0 )
   {
      printf( "CPR %s Fail: Middle is not TYPPRICE of the previous bar\n", tag );
      return TA_TESTUTIL_TFRR_BAD_CALCULATION;
   }
   for( k = 0; k < n - 1; k++ )
   {
      if( !(g_lo[k] <= g_mid[k] && g_mid[k] <= g_up[k]) )
      {
         printf( "CPR %s Fail at bar %d: order (%.17g,%.17g,%.17g)\n",
                 tag, k + 1, g_up[k], g_mid[k], g_lo[k] );
         return TA_TESTUTIL_TFRR_BAD_CALCULATION;
      }
   }

   return TA_TEST_PASS;
}

static ErrorNumber test_cpr_corpus( const TA_History *history )
{
   if( (int)history->nbBars != CPR_CORPUS_NB || NB_CORPUS_GOLD != CPR_CORPUS_NB - 1 )
   {
      printf( "CPR Fail: goldens were captured on the %d-bar corpus, got %d\n",
              CPR_CORPUS_NB, (int)history->nbBars );
      return TA_TESTUTIL_TFRR_BAD_PARAM;
   }
   return cpr_check_set( "corpus", history->high, history->low, history->close,
                         CPR_CORPUS_NB, CPR_CORPUS_HASH, cprCorpusGold );
}

/* Hand bars are inputs the --codegen sweep never sends. */
static ErrorNumber test_cpr_hand( void )
{
   double high[NB_HAND_IN], low[NB_HAND_IN], close[NB_HAND_IN];
   ErrorNumber err;
   int k;

   if( NB_HAND_GOLD != NB_HAND_IN - 1 )
      return TA_TESTUTIL_TFRR_BAD_PARAM;
   for( k = 0; k < NB_HAND_IN; k++ )
   {
      high[k]  = cprHandIn[k][0];
      low[k]   = cprHandIn[k][1];
      close[k] = cprHandIn[k][2];
   }

   err = cpr_check_set( "hand", high, low, close, NB_HAND_IN, CPR_HAND_HASH, cprHandGold );
   if( err != TA_TEST_PASS )
      return err;

   if( server_verify_active() )
   {
      err = server_verify( "CPR", 0, NB_HAND_IN - 1, NB_HAND_IN,
                           TA_SUCCESS, 1, NB_HAND_IN - 1,
                           (const TA_Real*[]){ high, low, close, NULL },
                           NULL, 0,
                           (const TA_Real*[]){ g_up, g_mid, g_lo, NULL }, NULL );
      if( err != TA_TEST_PASS )
         return err;
   }

   return TA_TEST_PASS;
}

static ErrorNumber test_cpr_edges( const TA_History *history )
{
   TA_RetCode retCode;
   TA_Integer begIdx, nbElement, fBeg, fNb;
   static TA_Real up[CPR_CORPUS_NB], mid[CPR_CORPUS_NB], lo[CPR_CORPUS_NB];
   int k;

   if( TA_CPR_Lookback() != 1 )
   {
      printf( "CPR Fail: lookback %d expected 1\n", TA_CPR_Lookback() );
      return TA_TESTUTIL_DRT_LOOKBACK_INCORRECT;
   }

   retCode = TA_CPR( 0, 0, history->high, history->low, history->close,
                     &begIdx, &nbElement, up, mid, lo );
   if( retCode != TA_SUCCESS || begIdx != 0 || nbElement != 0 )
   {
      printf( "CPR one-bar Fail: rc=%d (%d,%d) expected (0,0)\n",
              (int)retCode, begIdx, nbElement );
      return TA_TESTUTIL_TFRR_BAD_BEGIDX;
   }

   retCode = TA_CPR( 1, 1, history->high, history->low, history->close,
                     &begIdx, &nbElement, up, mid, lo );
   if( retCode != TA_SUCCESS || begIdx != 1 || nbElement != 1
       || cpr_differs( up[0], cprCorpusGold[0].upper )
       || cpr_differs( mid[0], cprCorpusGold[0].middle )
       || cpr_differs( lo[0], cprCorpusGold[0].lower ) )
   {
      printf( "CPR [1,1] Fail: rc=%d (%d,%d) (%.17g,%.17g,%.17g)\n",
              (int)retCode, begIdx, nbElement, up[0], mid[0], lo[0] );
      return TA_TESTUTIL_TFRR_BAD_CALCULATION;
   }

   retCode = TA_CPR( 0, CPR_CORPUS_NB - 1, history->high, history->low, history->close,
                     &fBeg, &fNb, g_up, g_mid, g_lo );
   if( retCode != TA_SUCCESS )
      return TA_TESTUTIL_TFRR_BAD_RETCODE;
   retCode = TA_CPR( 100, 120, history->high, history->low, history->close,
                     &begIdx, &nbElement, up, mid, lo );
   if( retCode != TA_SUCCESS || begIdx != 100 || nbElement != 21 )
   {
      printf( "CPR sub-range Fail: rc=%d (%d,%d) expected (100,21)\n",
              (int)retCode, begIdx, nbElement );
      return TA_TESTUTIL_TFRR_BAD_BEGIDX;
   }
   for( k = 0; k < nbElement; k++ )
   {
      int f = begIdx + k - fBeg;
      if( cpr_differs( up[k], g_up[f] ) || cpr_differs( mid[k], g_mid[f] )
          || cpr_differs( lo[k], g_lo[f] ) )
      {
         printf( "CPR sub-range Fail at bar %d\n", begIdx + k );
         return TA_TESTUTIL_TFRR_BAD_CALCULATION;
      }
   }

   return TA_TEST_PASS;
}

static ErrorNumber test_cpr_aliasing( const TA_History *history )
{
   TA_RetCode retCode;
   TA_Integer begIdx, nbElement;
   static TA_Real up[CPR_CORPUS_NB], mid[CPR_CORPUS_NB], lo[CPR_CORPUS_NB];
   static TA_Real in[3][CPR_CORPUS_NB], o[3][CPR_CORPUS_NB];
   TA_Real *outs[3];
   const size_t nbBytes = CPR_CORPUS_NB * sizeof(TA_Real);
   int out, inp;

   retCode = TA_CPR( 0, CPR_CORPUS_NB - 1, history->high, history->low, history->close,
                     &begIdx, &nbElement, up, mid, lo );
   if( retCode != TA_SUCCESS )
      return TA_TESTUTIL_TFRR_BAD_RETCODE;

   for( out = 0; out < 3; out++ )
   {
      for( inp = 0; inp < 3; inp++ )
      {
         TA_Integer aBeg, aNb;

         memcpy( in[0], history->high,  nbBytes );
         memcpy( in[1], history->low,   nbBytes );
         memcpy( in[2], history->close, nbBytes );
         outs[0] = o[0]; outs[1] = o[1]; outs[2] = o[2];
         outs[out] = in[inp];

         retCode = TA_CPR( 0, CPR_CORPUS_NB - 1, in[0], in[1], in[2],
                           &aBeg, &aNb, outs[0], outs[1], outs[2] );
         if( retCode != TA_SUCCESS || aBeg != begIdx || aNb != nbElement
             || memcmp( outs[0], up,  (size_t)aNb * sizeof(TA_Real) ) != 0
             || memcmp( outs[1], mid, (size_t)aNb * sizeof(TA_Real) ) != 0
             || memcmp( outs[2], lo,  (size_t)aNb * sizeof(TA_Real) ) != 0 )
         {
            printf( "CPR aliasing Fail [output %d over input %d]: rc=%d (%d,%d)\n",
                    out, inp, (int)retCode, aBeg, aNb );
            return TA_TESTUTIL_TFRR_BAD_CALCULATION;
         }
      }
   }

   retCode = TA_CPR( 0, CPR_CORPUS_NB - 1, history->high, history->low, history->close,
                     &begIdx, &nbElement, o[0], o[0], o[1] );
   if( retCode != TA_BAD_PARAM )
   {
      printf( "CPR aliasing Fail: shared output buffer accepted (rc=%d)\n", (int)retCode );
      return TA_TESTUTIL_TFRR_BAD_RETCODE;
   }

   return TA_TEST_PASS;
}

/**** Global functions definitions.   ****/
ErrorNumber test_func_cpr( TA_History *history )
{
   ErrorNumber err;

   err = test_cpr_corpus( history );
   if( err != TA_TEST_PASS )
      return err;

   err = cpr_check_set( "gData", gDataHigh, gDataLow, gDataClose,
                        CPR_GD_NB, CPR_GD_HASH, NULL );
   if( err != TA_TEST_PASS )
      return err;

   err = test_cpr_hand();
   if( err != TA_TEST_PASS )
      return err;

   err = test_cpr_edges( history );
   if( err != TA_TEST_PASS )
      return err;

   return test_cpr_aliasing( history );
}
