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

/*********************************************************************
 * This file contains only TA functions starting with the letter 'P' *
 *********************************************************************/
#include <stddef.h>
#include "ta_abstract.h"
#include "ta_def_ui.h"

/* PERCENTB BEGIN */
static const TA_IntegerRange TA_DEF_PERCENTB_TimePeriod =
{
   2,
   10000,
   4,
   200,
   1
};

static const TA_OptInputParameterInfo TA_DEF_UI_D_PERCENTB_TimePeriod =
{
   TA_OptInput_IntegerRange,
   "optInTimePeriod",
   0,

   "Time Period",
   (const void *)&TA_DEF_PERCENTB_TimePeriod,
   20,
   "Time period",

   NULL
};

static const TA_RealRange TA_DEF_PERCENTB_NbDevUp =
{
   TA_REAL_MIN,
   TA_REAL_MAX,
   2,
   -2.0,
   2.0,
   0.2
};

static const TA_OptInputParameterInfo TA_DEF_UI_D_PERCENTB_NbDevUp =
{
   TA_OptInput_RealRange,
   "optInNbDevUp",
   0,

   "Deviations up",
   (const void *)&TA_DEF_PERCENTB_NbDevUp,
   2.0,
   "Deviation multiplier for upper band",

   NULL
};

static const TA_RealRange TA_DEF_PERCENTB_NbDevDn =
{
   TA_REAL_MIN,
   TA_REAL_MAX,
   2,
   -2.0,
   2.0,
   0.2
};

static const TA_OptInputParameterInfo TA_DEF_UI_D_PERCENTB_NbDevDn =
{
   TA_OptInput_RealRange,
   "optInNbDevDn",
   0,

   "Deviations down",
   (const void *)&TA_DEF_PERCENTB_NbDevDn,
   2.0,
   "Deviation multiplier for lower band",

   NULL
};

const TA_OutputParameterInfo TA_DEF_UI_Output_Real_PERCENTB_Default =
                               { TA_Output_Real, "outReal", TA_OUT_LINE | TA_OUT_ZERO | TA_OUT_POSITIVE | TA_OUT_NEGATIVE };

static const TA_InputParameterInfo    *TA_PERCENTB_Inputs[]    =
{
  &TA_DEF_UI_Input_Real,
  NULL
};

static const TA_OutputParameterInfo   *TA_PERCENTB_Outputs[]   =
{
  &TA_DEF_UI_Output_Real_PERCENTB_Default,
  NULL
};

static const TA_OptInputParameterInfo *TA_PERCENTB_OptInputs[] =
{ &TA_DEF_UI_D_PERCENTB_TimePeriod,
  &TA_DEF_UI_D_PERCENTB_NbDevUp,
  &TA_DEF_UI_D_PERCENTB_NbDevDn,
  &TA_DEF_UI_MA_Method,
  NULL
};

DEF_FUNCTION_ATTRIBUTES( PERCENTB,
                         TA_GroupId_VolatilityIndicators,
                         "Bollinger Bands %B",
                         TA_FUNC_FLG_STREAM,
                         "{\"outputs\":{\"outReal\":{\"levels\":[0,1]}}}"
                       );
/* PERCENTB END */

/* PERCENTILE BEGIN */
static const TA_IntegerRange TA_DEF_PERCENTILE_TimePeriod =
{
   2,
   10000,
   4,
   200,
   1
};

static const TA_OptInputParameterInfo TA_DEF_UI_D_PERCENTILE_TimePeriod =
{
   TA_OptInput_IntegerRange,
   "optInTimePeriod",
   0,

   "Time Period",
   (const void *)&TA_DEF_PERCENTILE_TimePeriod,
   100,
   "Number of bars in the window",

   NULL
};

static const TA_RealRange TA_DEF_PERCENTILE_Percentile =
{
   0.0,
   100.0,
   2,
   10.0,
   90.0,
   5.0
};

static const TA_OptInputParameterInfo TA_DEF_UI_D_PERCENTILE_Percentile =
{
   TA_OptInput_RealRange,
   "optInPercentile",
   TA_OPTIN_IS_PERCENT,

   "Percentile",
   (const void *)&TA_DEF_PERCENTILE_Percentile,
   50.0,
   "Percentile to report",

   NULL
};

static const TA_InputParameterInfo    *TA_PERCENTILE_Inputs[]    =
{
  &TA_DEF_UI_Input_Real,
  NULL
};

static const TA_OutputParameterInfo   *TA_PERCENTILE_Outputs[]   =
{
  &TA_DEF_UI_Output_Real,
  NULL
};

static const TA_OptInputParameterInfo *TA_PERCENTILE_OptInputs[] =
{ &TA_DEF_UI_D_PERCENTILE_TimePeriod,
  &TA_DEF_UI_D_PERCENTILE_Percentile,
  NULL
};

DEF_FUNCTION( PERCENTILE,
              TA_GroupId_Statistic,
              "Percentile (nearest rank)",
              TA_FUNC_FLG_OVERLAP | TA_FUNC_FLG_STREAM
             );
/* PERCENTILE END */

/* PERCENTRANK BEGIN */
static const TA_IntegerRange TA_DEF_PERCENTRANK_TimePeriod =
{
   2,
   10000,
   20,
   200,
   20
};

static const TA_OptInputParameterInfo TA_DEF_UI_D_PERCENTRANK_TimePeriod =
{
   TA_OptInput_IntegerRange,
   "optInTimePeriod",
   0,

   "Time Period",
   (const void *)&TA_DEF_PERCENTRANK_TimePeriod,
   100,
   "Time period",

   NULL
};

const TA_OutputParameterInfo TA_DEF_UI_Output_Real_PERCENTRANK_Default =
                               { TA_Output_Real, "outReal", TA_OUT_LINE | TA_OUT_ZERO | TA_OUT_POSITIVE };

static const TA_InputParameterInfo    *TA_PERCENTRANK_Inputs[]    =
{
  &TA_DEF_UI_Input_Real,
  NULL
};

static const TA_OutputParameterInfo   *TA_PERCENTRANK_Outputs[]   =
{
  &TA_DEF_UI_Output_Real_PERCENTRANK_Default,
  NULL
};

static const TA_OptInputParameterInfo *TA_PERCENTRANK_OptInputs[] =
{ &TA_DEF_UI_D_PERCENTRANK_TimePeriod,
  NULL
};

DEF_FUNCTION( PERCENTRANK,
              TA_GroupId_Statistic,
              "Percent Rank",
              TA_FUNC_FLG_STREAM
             );
/* PERCENTRANK END */

/* PLUS_DI BEGIN */
const TA_OutputParameterInfo TA_DEF_UI_Output_Real_PLUS_DI_Default =
                               { TA_Output_Real, "outReal", TA_OUT_LINE | TA_OUT_ZERO | TA_OUT_POSITIVE };

static const TA_InputParameterInfo    *TA_PLUS_DI_Inputs[]    =
{
  &TA_DEF_UI_Input_Price_HLC,
  NULL
};

static const TA_OutputParameterInfo   *TA_PLUS_DI_Outputs[]   =
{
  &TA_DEF_UI_Output_Real_PLUS_DI_Default,
  NULL
};

static const TA_OptInputParameterInfo *TA_PLUS_DI_OptInputs[] =
{ &TA_DEF_UI_TimePeriod_14,
  NULL
};

DEF_FUNCTION( PLUS_DI,
              TA_GroupId_MomentumIndicators,
              "Plus Directional Indicator",
              TA_FUNC_FLG_UNST_PER | TA_FUNC_FLG_STREAM
             );
/* PLUS_DI END */

/* PLUS_DM BEGIN */
const TA_OutputParameterInfo TA_DEF_UI_Output_Real_PLUS_DM_Default =
                               { TA_Output_Real, "outReal", TA_OUT_LINE | TA_OUT_ZERO | TA_OUT_POSITIVE };

static const TA_InputParameterInfo    *TA_PLUS_DM_Inputs[]    =
{
  &TA_DEF_UI_Input_Price_HL,
  NULL
};

static const TA_OutputParameterInfo   *TA_PLUS_DM_Outputs[]   =
{
  &TA_DEF_UI_Output_Real_PLUS_DM_Default,
  NULL
};

static const TA_OptInputParameterInfo *TA_PLUS_DM_OptInputs[] =
{ &TA_DEF_UI_TimePeriod_14,
  NULL
};

DEF_FUNCTION( PLUS_DM,
              TA_GroupId_MomentumIndicators,
              "Plus Directional Movement",
              TA_FUNC_FLG_UNST_PER | TA_FUNC_FLG_STREAM
             );
/* PLUS_DM END */

/* PPO BEGIN */
static const TA_IntegerRange TA_DEF_PPO_FastPeriod =
{
   2,
   10000,
   4,
   200,
   1
};

static const TA_OptInputParameterInfo TA_DEF_UI_D_PPO_FastPeriod =
{
   TA_OptInput_IntegerRange,
   "optInFastPeriod",
   0,

   "Fast Period",
   (const void *)&TA_DEF_PPO_FastPeriod,
   12,
   "Period of the fast MA",

   NULL
};

static const TA_IntegerRange TA_DEF_PPO_SlowPeriod =
{
   2,
   10000,
   4,
   200,
   1
};

static const TA_OptInputParameterInfo TA_DEF_UI_D_PPO_SlowPeriod =
{
   TA_OptInput_IntegerRange,
   "optInSlowPeriod",
   0,

   "Slow Period",
   (const void *)&TA_DEF_PPO_SlowPeriod,
   26,
   "Period of the slow MA",

   NULL
};

const TA_OptInputParameterInfo TA_DEF_UI_D_PPO_MAType =
{
   TA_OptInput_IntegerList,
   "optInMAType",
   0,

   "MA Type",
   (const void *)&TA_MA_TypeList,
   1,
   "Type of Moving Average",

   NULL
};

const TA_OutputParameterInfo TA_DEF_UI_Output_Real_PPO_Default =
                               { TA_Output_Real, "outReal", TA_OUT_LINE | TA_OUT_ZERO | TA_OUT_POSITIVE | TA_OUT_NEGATIVE };

static const TA_InputParameterInfo TA_PPO_Input0 =
                               { TA_Input_Real, "inReal", 0, TA_IN_POSITIVE };

static const TA_InputParameterInfo    *TA_PPO_Inputs[]    =
{
  &TA_PPO_Input0,
  NULL
};

static const TA_OutputParameterInfo   *TA_PPO_Outputs[]   =
{
  &TA_DEF_UI_Output_Real_PPO_Default,
  NULL
};

static const TA_OptInputParameterInfo *TA_PPO_OptInputs[] =
{ &TA_DEF_UI_D_PPO_FastPeriod,
  &TA_DEF_UI_D_PPO_SlowPeriod,
  &TA_DEF_UI_D_PPO_MAType,
  NULL
};

DEF_FUNCTION( PPO,
              TA_GroupId_MomentumIndicators,
              "Percentage Price Oscillator",
              TA_FUNC_FLG_STREAM | TA_FUNC_FLG_POSITIVE_INPUT
             );
/* PPO END */

/* PSO BEGIN */
static const TA_OptInputParameterInfo TA_DEF_UI_D_PSO_FastK_Period =
{
   TA_OptInput_IntegerRange,
   "optInFastK_Period",
   0,

   "Fast-K Period",
   (const void *)&TA_DEF_TimePeriod_Positive,
   8,
   "Time period for building the Fast-K line",

   NULL
};

static const TA_OptInputParameterInfo TA_DEF_UI_D_PSO_EMAPeriod =
{
   TA_OptInput_IntegerRange,
   "optInEMAPeriod",
   0,

   "EMA Period",
   (const void *)&TA_DEF_TimePeriod_Positive,
   5,
   "Period of each of the two smoothing passes",

   NULL
};

const TA_OutputParameterInfo TA_DEF_UI_Output_Real_PSO_Default =
                               { TA_Output_Real, "outReal", TA_OUT_LINE | TA_OUT_ZERO | TA_OUT_POSITIVE | TA_OUT_NEGATIVE };

static const TA_InputParameterInfo    *TA_PSO_Inputs[]    =
{
  &TA_DEF_UI_Input_Price_HLC,
  NULL
};

static const TA_OutputParameterInfo   *TA_PSO_Outputs[]   =
{
  &TA_DEF_UI_Output_Real_PSO_Default,
  NULL
};

static const TA_OptInputParameterInfo *TA_PSO_OptInputs[] =
{ &TA_DEF_UI_D_PSO_FastK_Period,
  &TA_DEF_UI_D_PSO_EMAPeriod,
  NULL
};

DEF_FUNCTION_ATTRIBUTES( PSO,
                         TA_GroupId_MomentumIndicators,
                         "Premier Stochastic Oscillator",
                         TA_FUNC_FLG_STREAM | TA_FUNC_FLG_USES_TRANSCENDENTAL,
                         "{\"outputs\":{\"outReal\":{\"levels\":[-0.9,-0.2,0.2,0.9]}}}"
                       );
/* PSO END */

/* PSY BEGIN */
static const TA_OptInputParameterInfo TA_DEF_UI_D_PSY_TimePeriod =
{
   TA_OptInput_IntegerRange,
   "optInTimePeriod",
   0,

   "Time Period",
   (const void *)&TA_DEF_TimePeriod_Positive,
   12,
   "Time period",

   NULL
};

const TA_OutputParameterInfo TA_DEF_UI_Output_Real_PSY_Default =
                               { TA_Output_Real, "outReal", TA_OUT_LINE | TA_OUT_ZERO | TA_OUT_POSITIVE };

static const TA_InputParameterInfo    *TA_PSY_Inputs[]    =
{
  &TA_DEF_UI_Input_Real,
  NULL
};

static const TA_OutputParameterInfo   *TA_PSY_Outputs[]   =
{
  &TA_DEF_UI_Output_Real_PSY_Default,
  NULL
};

static const TA_OptInputParameterInfo *TA_PSY_OptInputs[] =
{ &TA_DEF_UI_D_PSY_TimePeriod,
  NULL
};

DEF_FUNCTION_ATTRIBUTES( PSY,
                         TA_GroupId_MomentumIndicators,
                         "Psychological Line",
                         TA_FUNC_FLG_STREAM,
                         "{\"outputs\":{\"outReal\":{\"levels\":[25,75]}}}"
                       );
/* PSY END */

/* PVI BEGIN */
const TA_OutputParameterInfo TA_DEF_UI_Output_Real_PVI_Default =
                               { TA_Output_Real, "outReal", TA_OUT_LINE | TA_OUT_ZERO | TA_OUT_POSITIVE };

static const TA_InputParameterInfo TA_PVI_Input0 =
                               { TA_Input_Price, "inPriceCV", TA_IN_PRICE_CLOSE | TA_IN_PRICE_VOLUME, TA_IN_POSITIVE };

static const TA_InputParameterInfo    *TA_PVI_Inputs[]    =
{
  &TA_PVI_Input0,
  NULL
};

static const TA_OutputParameterInfo   *TA_PVI_Outputs[]   =
{
  &TA_DEF_UI_Output_Real_PVI_Default,
  NULL
};

static const TA_OptInputParameterInfo *TA_PVI_OptInputs[] =
{ NULL };

DEF_FUNCTION( PVI,
              TA_GroupId_VolumeIndicators,
              "Positive Volume Index",
              TA_FUNC_FLG_STREAM | TA_FUNC_FLG_PATH_DEP | TA_FUNC_FLG_POSITIVE_INPUT
             );
/* PVI END */

/* PVO BEGIN */
static const TA_IntegerRange TA_DEF_PVO_FastPeriod =
{
   2,
   10000,
   4,
   200,
   1
};

static const TA_OptInputParameterInfo TA_DEF_UI_D_PVO_FastPeriod =
{
   TA_OptInput_IntegerRange,
   "optInFastPeriod",
   0,

   "Fast Period",
   (const void *)&TA_DEF_PVO_FastPeriod,
   12,
   "Period of the fast MA",

   NULL
};

static const TA_IntegerRange TA_DEF_PVO_SlowPeriod =
{
   2,
   10000,
   4,
   200,
   1
};

static const TA_OptInputParameterInfo TA_DEF_UI_D_PVO_SlowPeriod =
{
   TA_OptInput_IntegerRange,
   "optInSlowPeriod",
   0,

   "Slow Period",
   (const void *)&TA_DEF_PVO_SlowPeriod,
   26,
   "Period of the slow MA",

   NULL
};

const TA_OptInputParameterInfo TA_DEF_UI_D_PVO_MAType =
{
   TA_OptInput_IntegerList,
   "optInMAType",
   0,

   "MA Type",
   (const void *)&TA_MA_TypeList,
   1,
   "Type of Moving Average",

   NULL
};

const TA_OutputParameterInfo TA_DEF_UI_Output_Real_PVO_Default =
                               { TA_Output_Real, "outReal", TA_OUT_LINE | TA_OUT_ZERO | TA_OUT_POSITIVE | TA_OUT_NEGATIVE };

static const TA_InputParameterInfo    *TA_PVO_Inputs[]    =
{
  &TA_DEF_UI_Input_Price_V,
  NULL
};

static const TA_OutputParameterInfo   *TA_PVO_Outputs[]   =
{
  &TA_DEF_UI_Output_Real_PVO_Default,
  NULL
};

static const TA_OptInputParameterInfo *TA_PVO_OptInputs[] =
{ &TA_DEF_UI_D_PVO_FastPeriod,
  &TA_DEF_UI_D_PVO_SlowPeriod,
  &TA_DEF_UI_D_PVO_MAType,
  NULL
};

DEF_FUNCTION( PVO,
              TA_GroupId_VolumeIndicators,
              "Percentage Volume Oscillator",
              TA_FUNC_FLG_STREAM
             );
/* PVO END */

/* PVT BEGIN */
const TA_OutputParameterInfo TA_DEF_UI_Output_Real_PVT_Default =
                               { TA_Output_Real, "outReal", TA_OUT_LINE | TA_OUT_ZERO | TA_OUT_POSITIVE | TA_OUT_NEGATIVE };

static const TA_InputParameterInfo TA_PVT_Input0 =
                               { TA_Input_Price, "inPriceCV", TA_IN_PRICE_CLOSE | TA_IN_PRICE_VOLUME, TA_IN_POSITIVE };

static const TA_InputParameterInfo    *TA_PVT_Inputs[]    =
{
  &TA_PVT_Input0,
  NULL
};

static const TA_OutputParameterInfo   *TA_PVT_Outputs[]   =
{
  &TA_DEF_UI_Output_Real_PVT_Default,
  NULL
};

static const TA_OptInputParameterInfo *TA_PVT_OptInputs[] =
{ NULL };

DEF_FUNCTION( PVT,
              TA_GroupId_VolumeIndicators,
              "Price Volume Trend",
              TA_FUNC_FLG_STREAM | TA_FUNC_FLG_PATH_DEP | TA_FUNC_FLG_POSITIVE_INPUT
             );
/* PVT END */

/****************************************************************************
 * Step 2 - Add your TA function to the table.
 *          Keep in alphabetical order. Must be NULL terminated.
 ****************************************************************************/
const TA_FuncDef *TA_DEF_TableP[] =
{
   ADD_TO_TABLE(PERCENTB),
   ADD_TO_TABLE(PERCENTILE),
   ADD_TO_TABLE(PERCENTRANK),
   ADD_TO_TABLE(PLUS_DI),
   ADD_TO_TABLE(PLUS_DM),
   ADD_TO_TABLE(PPO),
   ADD_TO_TABLE(PSO),
   ADD_TO_TABLE(PSY),
   ADD_TO_TABLE(PVI),
   ADD_TO_TABLE(PVO),
   ADD_TO_TABLE(PVT),
   NULL
};


/* Do not modify the following line. */
const unsigned int TA_DEF_TablePSize =
              ((sizeof(TA_DEF_TableP)/sizeof(TA_FuncDef *))-1);

