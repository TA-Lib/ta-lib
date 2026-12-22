/* TA-LIB Copyright (c) 1999-2027, Mario Fortier
 * SPDX-License-Identifier: BSD-3-Clause
 */

/*********************************************************************
 * This file contains only TA functions starting with the letter 'L' *
 *********************************************************************/
#include <stddef.h>
#include "ta_abstract.h"
#include "ta_def_ui.h"

/* LINEARREG BEGIN */
static const TA_InputParameterInfo    *TA_LINEARREG_Inputs[]    =
{
  &TA_DEF_UI_Input_Real,
  NULL
};

static const TA_OutputParameterInfo   *TA_LINEARREG_Outputs[]   =
{
  &TA_DEF_UI_Output_Real,
  NULL
};

static const TA_OptInputParameterInfo *TA_LINEARREG_OptInputs[] =
{ &TA_DEF_UI_TimePeriod_14_MINIMUM2,
  NULL
};

DEF_FUNCTION( LINEARREG,
              TA_GroupId_Statistic,
              "Linear Regression",
              TA_FUNC_FLG_OVERLAP | TA_FUNC_FLG_STREAM
             );
/* LINEARREG END */

/* LINEARREG_ANGLE BEGIN */
const TA_OutputParameterInfo TA_DEF_UI_Output_Real_LINEARREG_ANGLE_Default =
                               { TA_Output_Real, "outReal", TA_OUT_LINE | TA_OUT_ZERO | TA_OUT_POSITIVE | TA_OUT_NEGATIVE };

static const TA_InputParameterInfo    *TA_LINEARREG_ANGLE_Inputs[]    =
{
  &TA_DEF_UI_Input_Real,
  NULL
};

static const TA_OutputParameterInfo   *TA_LINEARREG_ANGLE_Outputs[]   =
{
  &TA_DEF_UI_Output_Real_LINEARREG_ANGLE_Default,
  NULL
};

static const TA_OptInputParameterInfo *TA_LINEARREG_ANGLE_OptInputs[] =
{ &TA_DEF_UI_TimePeriod_14_MINIMUM2,
  NULL
};

DEF_FUNCTION( LINEARREG_ANGLE,
              TA_GroupId_Statistic,
              "Linear Regression Angle",
              TA_FUNC_FLG_STREAM | TA_FUNC_FLG_USES_TRANSCENDENTAL
             );
/* LINEARREG_ANGLE END */

/* LINEARREG_INTERCEPT BEGIN */
static const TA_InputParameterInfo    *TA_LINEARREG_INTERCEPT_Inputs[]    =
{
  &TA_DEF_UI_Input_Real,
  NULL
};

static const TA_OutputParameterInfo   *TA_LINEARREG_INTERCEPT_Outputs[]   =
{
  &TA_DEF_UI_Output_Real,
  NULL
};

static const TA_OptInputParameterInfo *TA_LINEARREG_INTERCEPT_OptInputs[] =
{ &TA_DEF_UI_TimePeriod_14_MINIMUM2,
  NULL
};

DEF_FUNCTION( LINEARREG_INTERCEPT,
              TA_GroupId_Statistic,
              "Linear Regression Intercept",
              TA_FUNC_FLG_OVERLAP | TA_FUNC_FLG_STREAM
             );
/* LINEARREG_INTERCEPT END */

/* LINEARREG_SLOPE BEGIN */
const TA_OutputParameterInfo TA_DEF_UI_Output_Real_LINEARREG_SLOPE_Default =
                               { TA_Output_Real, "outReal", TA_OUT_LINE | TA_OUT_ZERO | TA_OUT_POSITIVE | TA_OUT_NEGATIVE };

static const TA_InputParameterInfo    *TA_LINEARREG_SLOPE_Inputs[]    =
{
  &TA_DEF_UI_Input_Real,
  NULL
};

static const TA_OutputParameterInfo   *TA_LINEARREG_SLOPE_Outputs[]   =
{
  &TA_DEF_UI_Output_Real_LINEARREG_SLOPE_Default,
  NULL
};

static const TA_OptInputParameterInfo *TA_LINEARREG_SLOPE_OptInputs[] =
{ &TA_DEF_UI_TimePeriod_14_MINIMUM2,
  NULL
};

DEF_FUNCTION( LINEARREG_SLOPE,
              TA_GroupId_Statistic,
              "Linear Regression Slope",
              TA_FUNC_FLG_STREAM
             );
/* LINEARREG_SLOPE END */

/* LN BEGIN */
const TA_OutputParameterInfo TA_DEF_UI_Output_Real_LN_Default =
                               { TA_Output_Real, "outReal", TA_OUT_LINE | TA_OUT_ZERO | TA_OUT_POSITIVE | TA_OUT_NEGATIVE };

static const TA_InputParameterInfo TA_LN_Input0 =
                               { TA_Input_Real, "inReal", TA_IN_POSITIVE };

static const TA_InputParameterInfo    *TA_LN_Inputs[]    =
{
  &TA_LN_Input0,
  NULL
};

static const TA_OutputParameterInfo   *TA_LN_Outputs[]   =
{
  &TA_DEF_UI_Output_Real_LN_Default,
  NULL
};

static const TA_OptInputParameterInfo *TA_LN_OptInputs[] =
{ NULL };

DEF_FUNCTION( LN,
              TA_GroupId_MathTransform,
              "Vector Log Natural",
              TA_FUNC_FLG_STREAM | TA_FUNC_FLG_NAN_INF_OUT | TA_FUNC_FLG_USES_TRANSCENDENTAL | TA_FUNC_FLG_POSITIVE_INPUT
             );
/* LN END */

/* LOG10 BEGIN */
const TA_OutputParameterInfo TA_DEF_UI_Output_Real_LOG10_Default =
                               { TA_Output_Real, "outReal", TA_OUT_LINE | TA_OUT_ZERO | TA_OUT_POSITIVE | TA_OUT_NEGATIVE };

static const TA_InputParameterInfo TA_LOG10_Input0 =
                               { TA_Input_Real, "inReal", TA_IN_POSITIVE };

static const TA_InputParameterInfo    *TA_LOG10_Inputs[]    =
{
  &TA_LOG10_Input0,
  NULL
};

static const TA_OutputParameterInfo   *TA_LOG10_Outputs[]   =
{
  &TA_DEF_UI_Output_Real_LOG10_Default,
  NULL
};

static const TA_OptInputParameterInfo *TA_LOG10_OptInputs[] =
{ NULL };

DEF_FUNCTION( LOG10,
              TA_GroupId_MathTransform,
              "Vector Log10",
              TA_FUNC_FLG_STREAM | TA_FUNC_FLG_NAN_INF_OUT | TA_FUNC_FLG_USES_TRANSCENDENTAL | TA_FUNC_FLG_POSITIVE_INPUT
             );
/* LOG10 END */

/* LRSI BEGIN */
static const TA_RealRange TA_DEF_LRSI_Gamma =
{
   0.0,
   0.99,
   2,
   0.2,
   0.8,
   0.05
};

static const TA_OptInputParameterInfo TA_DEF_UI_D_LRSI_Gamma =
{
   TA_OptInput_RealRange,
   "optInGamma",
   0,

   "Gamma",
   (const void *)&TA_DEF_LRSI_Gamma,
   0.5,
   "Damping factor",

   NULL
};

const TA_OutputParameterInfo TA_DEF_UI_Output_Real_LRSI_Default =
                               { TA_Output_Real, "outReal", TA_OUT_LINE | TA_OUT_ZERO | TA_OUT_POSITIVE };

static const TA_InputParameterInfo    *TA_LRSI_Inputs[]    =
{
  &TA_DEF_UI_Input_Real,
  NULL
};

static const TA_OutputParameterInfo   *TA_LRSI_Outputs[]   =
{
  &TA_DEF_UI_Output_Real_LRSI_Default,
  NULL
};

static const TA_OptInputParameterInfo *TA_LRSI_OptInputs[] =
{ &TA_DEF_UI_D_LRSI_Gamma,
  NULL
};

DEF_FUNCTION_ATTRIBUTES( LRSI,
                         TA_GroupId_MomentumIndicators,
                         "Ehlers Laguerre RSI",
                         TA_FUNC_FLG_UNST_PER | TA_FUNC_FLG_STREAM,
                         "{\"outputs\":{\"outReal\":{\"levels\":[0.2,0.8]}}}"
                       );
/* LRSI END */

/****************************************************************************
 * Step 2 - Add your TA function to the table.
 *          Keep in alphabetical order. Must be NULL terminated.
 ****************************************************************************/
const TA_FuncDef *TA_DEF_TableL[] =
{
   ADD_TO_TABLE(LINEARREG),
   ADD_TO_TABLE(LINEARREG_ANGLE),
   ADD_TO_TABLE(LINEARREG_INTERCEPT),
   ADD_TO_TABLE(LINEARREG_SLOPE),
   ADD_TO_TABLE(LN),
   ADD_TO_TABLE(LOG10),
   ADD_TO_TABLE(LRSI),
   NULL
};


/* Do not modify the following line. */
const unsigned int TA_DEF_TableLSize =
              ((sizeof(TA_DEF_TableL)/sizeof(TA_FuncDef *))-1);

