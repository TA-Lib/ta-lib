/* TA-LIB Copyright (c) 1999-2027, Mario Fortier
 * SPDX-License-Identifier: BSD-3-Clause
 */

/*********************************************************************
 * This file contains only TA functions starting with the letter 'R' *
 *********************************************************************/
#include <stddef.h>
#include "ta_abstract.h"
#include "ta_def_ui.h"

/* RMA BEGIN */
static const TA_InputParameterInfo    *TA_RMA_Inputs[]    =
{
  &TA_DEF_UI_Input_Real,
  NULL
};

static const TA_OutputParameterInfo   *TA_RMA_Outputs[]   =
{
  &TA_DEF_UI_Output_Real,
  NULL
};

static const TA_OptInputParameterInfo *TA_RMA_OptInputs[] =
{ &TA_DEF_UI_TimePeriod_30,
  NULL
};

DEF_FUNCTION( RMA,
              TA_GroupId_OverlapStudies,
              "Wilder's Smoothed Moving Average",
              TA_FUNC_FLG_OVERLAP | TA_FUNC_FLG_UNST_PER | TA_FUNC_FLG_STREAM | TA_FUNC_FLG_PERIOD1_IDENTITY
             );
/* RMA END */

/* ROC BEGIN */
const TA_OutputParameterInfo TA_DEF_UI_Output_Real_ROC_Default =
                               { TA_Output_Real, "outReal", TA_OUT_LINE | TA_OUT_ZERO | TA_OUT_POSITIVE | TA_OUT_NEGATIVE };

static const TA_InputParameterInfo TA_ROC_Input0 =
                               { TA_Input_Real, "inReal", TA_IN_POSITIVE };

static const TA_InputParameterInfo    *TA_ROC_Inputs[]    =
{
  &TA_ROC_Input0,
  NULL
};

static const TA_OutputParameterInfo   *TA_ROC_Outputs[]   =
{
  &TA_DEF_UI_Output_Real_ROC_Default,
  NULL
};

static const TA_OptInputParameterInfo *TA_ROC_OptInputs[] =
{ &TA_DEF_UI_TimePeriod_10,
  NULL
};

DEF_FUNCTION( ROC,
              TA_GroupId_MomentumIndicators,
              "Rate of change : ((price/prevPrice)-1)*100",
              TA_FUNC_FLG_STREAM | TA_FUNC_FLG_POSITIVE_INPUT
             );
/* ROC END */

/* ROCP BEGIN */
const TA_OutputParameterInfo TA_DEF_UI_Output_Real_ROCP_Default =
                               { TA_Output_Real, "outReal", TA_OUT_LINE | TA_OUT_ZERO | TA_OUT_POSITIVE | TA_OUT_NEGATIVE };

static const TA_InputParameterInfo TA_ROCP_Input0 =
                               { TA_Input_Real, "inReal", TA_IN_POSITIVE };

static const TA_InputParameterInfo    *TA_ROCP_Inputs[]    =
{
  &TA_ROCP_Input0,
  NULL
};

static const TA_OutputParameterInfo   *TA_ROCP_Outputs[]   =
{
  &TA_DEF_UI_Output_Real_ROCP_Default,
  NULL
};

static const TA_OptInputParameterInfo *TA_ROCP_OptInputs[] =
{ &TA_DEF_UI_TimePeriod_10,
  NULL
};

DEF_FUNCTION( ROCP,
              TA_GroupId_MomentumIndicators,
              "Rate of change Percentage: (price-prevPrice)/prevPrice",
              TA_FUNC_FLG_STREAM | TA_FUNC_FLG_POSITIVE_INPUT
             );
/* ROCP END */

/* ROCR BEGIN */
const TA_OutputParameterInfo TA_DEF_UI_Output_Real_ROCR_Default =
                               { TA_Output_Real, "outReal", TA_OUT_LINE | TA_OUT_POSITIVE };

static const TA_InputParameterInfo TA_ROCR_Input0 =
                               { TA_Input_Real, "inReal", TA_IN_POSITIVE };

static const TA_InputParameterInfo    *TA_ROCR_Inputs[]    =
{
  &TA_ROCR_Input0,
  NULL
};

static const TA_OutputParameterInfo   *TA_ROCR_Outputs[]   =
{
  &TA_DEF_UI_Output_Real_ROCR_Default,
  NULL
};

static const TA_OptInputParameterInfo *TA_ROCR_OptInputs[] =
{ &TA_DEF_UI_TimePeriod_10,
  NULL
};

DEF_FUNCTION( ROCR,
              TA_GroupId_MomentumIndicators,
              "Rate of change ratio: (price/prevPrice)",
              TA_FUNC_FLG_STREAM | TA_FUNC_FLG_POSITIVE_INPUT
             );
/* ROCR END */

/* ROCR100 BEGIN */
const TA_OutputParameterInfo TA_DEF_UI_Output_Real_ROCR100_Default =
                               { TA_Output_Real, "outReal", TA_OUT_LINE | TA_OUT_POSITIVE };

static const TA_InputParameterInfo TA_ROCR100_Input0 =
                               { TA_Input_Real, "inReal", TA_IN_POSITIVE };

static const TA_InputParameterInfo    *TA_ROCR100_Inputs[]    =
{
  &TA_ROCR100_Input0,
  NULL
};

static const TA_OutputParameterInfo   *TA_ROCR100_Outputs[]   =
{
  &TA_DEF_UI_Output_Real_ROCR100_Default,
  NULL
};

static const TA_OptInputParameterInfo *TA_ROCR100_OptInputs[] =
{ &TA_DEF_UI_TimePeriod_10,
  NULL
};

DEF_FUNCTION( ROCR100,
              TA_GroupId_MomentumIndicators,
              "Rate of change ratio 100 scale: (price/prevPrice)*100",
              TA_FUNC_FLG_STREAM | TA_FUNC_FLG_POSITIVE_INPUT
             );
/* ROCR100 END */

/* ROGERSSATCHELL BEGIN */
static const TA_IntegerRange TA_DEF_ROGERSSATCHELL_TimePeriod =
{
   1,
   100000,
   2,
   200,
   1
};

static const TA_OptInputParameterInfo TA_DEF_UI_D_ROGERSSATCHELL_TimePeriod =
{
   TA_OptInput_IntegerRange,
   "optInTimePeriod",
   0,

   "Time Period",
   (const void *)&TA_DEF_ROGERSSATCHELL_TimePeriod,
   10,
   "Number of bars in the window",

   NULL
};

static const TA_RealRange TA_DEF_ROGERSSATCHELL_Annualization =
{
   0.0,
   TA_REAL_MAX,
   2,
   1.0,
   365.0,
   1.0
};

static const TA_OptInputParameterInfo TA_DEF_UI_D_ROGERSSATCHELL_Annualization =
{
   TA_OptInput_RealRange,
   "optInAnnualization",
   0,

   "Annualization",
   (const void *)&TA_DEF_ROGERSSATCHELL_Annualization,
   252.0,
   "Periods per year; 1 leaves the per-bar figure",

   NULL
};

const TA_OutputParameterInfo TA_DEF_UI_Output_Real_ROGERSSATCHELL_Default =
                               { TA_Output_Real, "outReal", TA_OUT_LINE | TA_OUT_ZERO | TA_OUT_POSITIVE };

static const TA_InputParameterInfo TA_ROGERSSATCHELL_Input0 =
                               { TA_Input_Price, "inPriceOHLC", TA_IN_PRICE_OPEN | TA_IN_PRICE_HIGH | TA_IN_PRICE_LOW | TA_IN_PRICE_CLOSE | TA_IN_POSITIVE };

static const TA_InputParameterInfo    *TA_ROGERSSATCHELL_Inputs[]    =
{
  &TA_ROGERSSATCHELL_Input0,
  NULL
};

static const TA_OutputParameterInfo   *TA_ROGERSSATCHELL_Outputs[]   =
{
  &TA_DEF_UI_Output_Real_ROGERSSATCHELL_Default,
  NULL
};

static const TA_OptInputParameterInfo *TA_ROGERSSATCHELL_OptInputs[] =
{ &TA_DEF_UI_D_ROGERSSATCHELL_TimePeriod,
  &TA_DEF_UI_D_ROGERSSATCHELL_Annualization,
  NULL
};

DEF_FUNCTION( ROGERSSATCHELL,
              TA_GroupId_VolatilityIndicators,
              "Rogers-Satchell Volatility",
              TA_FUNC_FLG_STREAM | TA_FUNC_FLG_USES_TRANSCENDENTAL | TA_FUNC_FLG_POSITIVE_INPUT
             );
/* ROGERSSATCHELL END */

/* ROOFING BEGIN */
static const TA_IntegerRange TA_DEF_ROOFING_LPPeriod =
{
   2,
   10000,
   5,
   50,
   1
};

static const TA_OptInputParameterInfo TA_DEF_UI_D_ROOFING_LPPeriod =
{
   TA_OptInput_IntegerRange,
   "optInLPPeriod",
   0,

   "Low-Pass Period",
   (const void *)&TA_DEF_ROOFING_LPPeriod,
   10,
   "SuperSmoother critical period",

   NULL
};

static const TA_IntegerRange TA_DEF_ROOFING_HPPeriod =
{
   3,
   10000,
   20,
   250,
   1
};

static const TA_OptInputParameterInfo TA_DEF_UI_D_ROOFING_HPPeriod =
{
   TA_OptInput_IntegerRange,
   "optInHPPeriod",
   0,

   "High-Pass Period",
   (const void *)&TA_DEF_ROOFING_HPPeriod,
   48,
   "High-pass critical period",

   NULL
};

const TA_OutputParameterInfo TA_DEF_UI_Output_Real_ROOFING_Default =
                               { TA_Output_Real, "outReal", TA_OUT_LINE | TA_OUT_ZERO | TA_OUT_POSITIVE | TA_OUT_NEGATIVE };

static const TA_InputParameterInfo    *TA_ROOFING_Inputs[]    =
{
  &TA_DEF_UI_Input_Real,
  NULL
};

static const TA_OutputParameterInfo   *TA_ROOFING_Outputs[]   =
{
  &TA_DEF_UI_Output_Real_ROOFING_Default,
  NULL
};

static const TA_OptInputParameterInfo *TA_ROOFING_OptInputs[] =
{ &TA_DEF_UI_D_ROOFING_LPPeriod,
  &TA_DEF_UI_D_ROOFING_HPPeriod,
  NULL
};

DEF_FUNCTION( ROOFING,
              TA_GroupId_CycleIndicators,
              "Ehlers Roofing Filter",
              TA_FUNC_FLG_UNST_PER | TA_FUNC_FLG_STREAM | TA_FUNC_FLG_USES_TRANSCENDENTAL
             );
/* ROOFING END */

/* RSI BEGIN */
const TA_OutputParameterInfo TA_DEF_UI_Output_Real_RSI_Default =
                               { TA_Output_Real, "outReal", TA_OUT_LINE | TA_OUT_ZERO | TA_OUT_POSITIVE };

static const TA_InputParameterInfo    *TA_RSI_Inputs[]    =
{
  &TA_DEF_UI_Input_Real,
  NULL
};

static const TA_OutputParameterInfo   *TA_RSI_Outputs[]   =
{
  &TA_DEF_UI_Output_Real_RSI_Default,
  NULL
};

static const TA_OptInputParameterInfo *TA_RSI_OptInputs[] =
{ &TA_DEF_UI_TimePeriod_14_MINIMUM2,
  NULL
};

DEF_FUNCTION_ATTRIBUTES( RSI,
                         TA_GroupId_MomentumIndicators,
                         "Relative Strength Index",
                         TA_FUNC_FLG_UNST_PER | TA_FUNC_FLG_STREAM,
                         "{\"outputs\":{\"outReal\":{\"levels\":[30,70]}}}"
                       );
/* RSI END */

/* RVI BEGIN */
static const TA_IntegerRange TA_DEF_RVI_TimePeriod =
{
   1,
   100000,
   4,
   200,
   1
};

static const TA_OptInputParameterInfo TA_DEF_UI_D_RVI_TimePeriod =
{
   TA_OptInput_IntegerRange,
   "optInTimePeriod",
   0,

   "Time Period",
   (const void *)&TA_DEF_RVI_TimePeriod,
   14,
   "Time period of the Wilder smoothing applied to both legs",

   NULL
};

static const TA_OptInputParameterInfo TA_DEF_UI_D_RVI_StdDevPeriod =
{
   TA_OptInput_IntegerRange,
   "optInStdDevPeriod",
   0,

   "StdDev Period",
   (const void *)&TA_DEF_TimePeriod_Positive_Minimum2,
   10,
   "Time period of the standard deviation",

   NULL
};

const TA_OutputParameterInfo TA_DEF_UI_Output_Real_RVI_Default =
                               { TA_Output_Real, "outReal", TA_OUT_LINE | TA_OUT_ZERO | TA_OUT_POSITIVE };

static const TA_InputParameterInfo    *TA_RVI_Inputs[]    =
{
  &TA_DEF_UI_Input_Real,
  NULL
};

static const TA_OutputParameterInfo   *TA_RVI_Outputs[]   =
{
  &TA_DEF_UI_Output_Real_RVI_Default,
  NULL
};

static const TA_OptInputParameterInfo *TA_RVI_OptInputs[] =
{ &TA_DEF_UI_D_RVI_TimePeriod,
  &TA_DEF_UI_D_RVI_StdDevPeriod,
  NULL
};

DEF_FUNCTION( RVI,
              TA_GroupId_VolatilityIndicators,
              "Relative Volatility Index",
              TA_FUNC_FLG_UNST_PER | TA_FUNC_FLG_STREAM
             );
/* RVI END */

/* RVIR BEGIN */
static const TA_IntegerRange TA_DEF_RVIR_TimePeriod =
{
   1,
   100000,
   4,
   200,
   1
};

static const TA_OptInputParameterInfo TA_DEF_UI_D_RVIR_TimePeriod =
{
   TA_OptInput_IntegerRange,
   "optInTimePeriod",
   0,

   "Time Period",
   (const void *)&TA_DEF_RVIR_TimePeriod,
   14,
   "Time period of the Wilder smoothing applied to both indices",

   NULL
};

static const TA_OptInputParameterInfo TA_DEF_UI_D_RVIR_StdDevPeriod =
{
   TA_OptInput_IntegerRange,
   "optInStdDevPeriod",
   0,

   "StdDev Period",
   (const void *)&TA_DEF_TimePeriod_Positive_Minimum2,
   10,
   "Time period of the standard deviation",

   NULL
};

const TA_OutputParameterInfo TA_DEF_UI_Output_Real_RVIR_Default =
                               { TA_Output_Real, "outReal", TA_OUT_LINE | TA_OUT_ZERO | TA_OUT_POSITIVE };

static const TA_InputParameterInfo    *TA_RVIR_Inputs[]    =
{
  &TA_DEF_UI_Input_Price_HL,
  NULL
};

static const TA_OutputParameterInfo   *TA_RVIR_Outputs[]   =
{
  &TA_DEF_UI_Output_Real_RVIR_Default,
  NULL
};

static const TA_OptInputParameterInfo *TA_RVIR_OptInputs[] =
{ &TA_DEF_UI_D_RVIR_TimePeriod,
  &TA_DEF_UI_D_RVIR_StdDevPeriod,
  NULL
};

DEF_FUNCTION( RVIR,
              TA_GroupId_VolatilityIndicators,
              "Relative Volatility Index, refined high/low form",
              TA_FUNC_FLG_STREAM
             );
/* RVIR END */

/* RVOL BEGIN */
static const TA_OptInputParameterInfo TA_DEF_UI_D_RVOL_TimePeriod =
{
   TA_OptInput_IntegerRange,
   "optInTimePeriod",
   0,

   "Time Period",
   (const void *)&TA_DEF_TimePeriod_Positive,
   20,
   "Time period",

   NULL
};

const TA_OutputParameterInfo TA_DEF_UI_Output_Real_RVOL_Default =
                               { TA_Output_Real, "outReal", TA_OUT_LINE | TA_OUT_ZERO | TA_OUT_POSITIVE };

static const TA_InputParameterInfo    *TA_RVOL_Inputs[]    =
{
  &TA_DEF_UI_Input_Price_V,
  NULL
};

static const TA_OutputParameterInfo   *TA_RVOL_Outputs[]   =
{
  &TA_DEF_UI_Output_Real_RVOL_Default,
  NULL
};

static const TA_OptInputParameterInfo *TA_RVOL_OptInputs[] =
{ &TA_DEF_UI_D_RVOL_TimePeriod,
  NULL
};

DEF_FUNCTION( RVOL,
              TA_GroupId_VolumeIndicators,
              "Relative Volume",
              TA_FUNC_FLG_STREAM | TA_FUNC_FLG_NAN_INF_OUT
             );
/* RVOL END */

/****************************************************************************
 * Step 2 - Add your TA function to the table.
 *          Keep in alphabetical order. Must be NULL terminated.
 ****************************************************************************/
const TA_FuncDef *TA_DEF_TableR[] =
{
   ADD_TO_TABLE(RMA),
   ADD_TO_TABLE(ROC),
   ADD_TO_TABLE(ROCP),
   ADD_TO_TABLE(ROCR),
   ADD_TO_TABLE(ROCR100),
   ADD_TO_TABLE(ROGERSSATCHELL),
   ADD_TO_TABLE(ROOFING),
   ADD_TO_TABLE(RSI),
   ADD_TO_TABLE(RVI),
   ADD_TO_TABLE(RVIR),
   ADD_TO_TABLE(RVOL),
   NULL
};


/* Do not modify the following line. */
const unsigned int TA_DEF_TableRSize =
              ((sizeof(TA_DEF_TableR)/sizeof(TA_FuncDef *))-1);

