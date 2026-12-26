/* TA-LIB Copyright (c) 1999-2027, Mario Fortier
 * SPDX-License-Identifier: BSD-3-Clause
 */

/*********************************************************************
 * This file contains only TA functions starting with the letter 'U' *
 *********************************************************************/
#include <stddef.h>
#include "ta_abstract.h"
#include "ta_def_ui.h"

/* ULCER BEGIN */
static const TA_IntegerRange TA_DEF_ULCER_TimePeriod =
{
   2,
   10000,
   4,
   200,
   1
};

static const TA_OptInputParameterInfo TA_DEF_UI_D_ULCER_TimePeriod =
{
   TA_OptInput_IntegerRange,
   "optInTimePeriod",
   0,

   "Time Period",
   (const void *)&TA_DEF_ULCER_TimePeriod,
   14,
   "Time period",

   NULL
};

const TA_OutputParameterInfo TA_DEF_UI_Output_Real_ULCER_Default =
                               { TA_Output_Real, "outReal", TA_OUT_LINE | TA_OUT_ZERO | TA_OUT_POSITIVE };

static const TA_InputParameterInfo TA_ULCER_Input0 =
                               { TA_Input_Real, "inReal", TA_IN_POSITIVE };

static const TA_InputParameterInfo    *TA_ULCER_Inputs[]    =
{
  &TA_ULCER_Input0,
  NULL
};

static const TA_OutputParameterInfo   *TA_ULCER_Outputs[]   =
{
  &TA_DEF_UI_Output_Real_ULCER_Default,
  NULL
};

static const TA_OptInputParameterInfo *TA_ULCER_OptInputs[] =
{ &TA_DEF_UI_D_ULCER_TimePeriod,
  NULL
};

DEF_FUNCTION( ULCER,
              TA_GroupId_VolatilityIndicators,
              "Ulcer Index",
              TA_FUNC_FLG_STREAM | TA_FUNC_FLG_POSITIVE_INPUT
             );
/* ULCER END */

/* ULCER_ROLL BEGIN */
static const TA_IntegerRange TA_DEF_ULCER_ROLL_TimePeriod =
{
   2,
   10000,
   4,
   200,
   1
};

static const TA_OptInputParameterInfo TA_DEF_UI_D_ULCER_ROLL_TimePeriod =
{
   TA_OptInput_IntegerRange,
   "optInTimePeriod",
   0,

   "Time Period",
   (const void *)&TA_DEF_ULCER_ROLL_TimePeriod,
   14,
   "Time period",

   NULL
};

const TA_OutputParameterInfo TA_DEF_UI_Output_Real_ULCER_ROLL_Default =
                               { TA_Output_Real, "outReal", TA_OUT_LINE | TA_OUT_ZERO | TA_OUT_POSITIVE };

static const TA_InputParameterInfo TA_ULCER_ROLL_Input0 =
                               { TA_Input_Real, "inReal", TA_IN_POSITIVE };

static const TA_InputParameterInfo    *TA_ULCER_ROLL_Inputs[]    =
{
  &TA_ULCER_ROLL_Input0,
  NULL
};

static const TA_OutputParameterInfo   *TA_ULCER_ROLL_Outputs[]   =
{
  &TA_DEF_UI_Output_Real_ULCER_ROLL_Default,
  NULL
};

static const TA_OptInputParameterInfo *TA_ULCER_ROLL_OptInputs[] =
{ &TA_DEF_UI_D_ULCER_ROLL_TimePeriod,
  NULL
};

DEF_FUNCTION( ULCER_ROLL,
              TA_GroupId_VolatilityIndicators,
              "Ulcer Index, rolling high",
              TA_FUNC_FLG_STREAM | TA_FUNC_FLG_POSITIVE_INPUT
             );
/* ULCER_ROLL END */

/* ULTOSC BEGIN */
static const TA_OptInputParameterInfo TA_DEF_UI_D_ULTOSC_TimePeriod1 =
{
   TA_OptInput_IntegerRange,
   "optInTimePeriod1",
   0,

   "First Period",
   (const void *)&TA_DEF_TimePeriod_Positive,
   7,
   "Number of bars for 1st period.",

   NULL
};

static const TA_OptInputParameterInfo TA_DEF_UI_D_ULTOSC_TimePeriod2 =
{
   TA_OptInput_IntegerRange,
   "optInTimePeriod2",
   0,

   "Second Period",
   (const void *)&TA_DEF_TimePeriod_Positive,
   14,
   "Number of bars fro 2nd period",

   NULL
};

static const TA_OptInputParameterInfo TA_DEF_UI_D_ULTOSC_TimePeriod3 =
{
   TA_OptInput_IntegerRange,
   "optInTimePeriod3",
   0,

   "Third Period",
   (const void *)&TA_DEF_TimePeriod_Positive,
   28,
   "Number of bars for 3rd period",

   NULL
};

const TA_OutputParameterInfo TA_DEF_UI_Output_Real_ULTOSC_Default =
                               { TA_Output_Real, "outReal", TA_OUT_LINE | TA_OUT_ZERO | TA_OUT_POSITIVE };

static const TA_InputParameterInfo    *TA_ULTOSC_Inputs[]    =
{
  &TA_DEF_UI_Input_Price_HLC,
  NULL
};

static const TA_OutputParameterInfo   *TA_ULTOSC_Outputs[]   =
{
  &TA_DEF_UI_Output_Real_ULTOSC_Default,
  NULL
};

static const TA_OptInputParameterInfo *TA_ULTOSC_OptInputs[] =
{ &TA_DEF_UI_D_ULTOSC_TimePeriod1,
  &TA_DEF_UI_D_ULTOSC_TimePeriod2,
  &TA_DEF_UI_D_ULTOSC_TimePeriod3,
  NULL
};

DEF_FUNCTION_ATTRIBUTES( ULTOSC,
                         TA_GroupId_MomentumIndicators,
                         "Ultimate Oscillator",
                         TA_FUNC_FLG_STREAM,
                         "{\"outputs\":{\"outReal\":{\"levels\":[30,70]}}}"
                       );
/* ULTOSC END */

/* UNIOSC BEGIN */
static const TA_IntegerRange TA_DEF_UNIOSC_TimePeriod =
{
   2,
   2000,
   5,
   200,
   1
};

static const TA_OptInputParameterInfo TA_DEF_UI_D_UNIOSC_TimePeriod =
{
   TA_OptInput_IntegerRange,
   "optInTimePeriod",
   0,

   "Time Period",
   (const void *)&TA_DEF_UNIOSC_TimePeriod,
   20,
   "Band edge",

   NULL
};

const TA_OutputParameterInfo TA_DEF_UI_Output_Real_UNIOSC_Default =
                               { TA_Output_Real, "outReal", TA_OUT_LINE | TA_OUT_ZERO | TA_OUT_POSITIVE | TA_OUT_NEGATIVE };

static const TA_InputParameterInfo    *TA_UNIOSC_Inputs[]    =
{
  &TA_DEF_UI_Input_Real,
  NULL
};

static const TA_OutputParameterInfo   *TA_UNIOSC_Outputs[]   =
{
  &TA_DEF_UI_Output_Real_UNIOSC_Default,
  NULL
};

static const TA_OptInputParameterInfo *TA_UNIOSC_OptInputs[] =
{ &TA_DEF_UI_D_UNIOSC_TimePeriod,
  NULL
};

DEF_FUNCTION( UNIOSC,
              TA_GroupId_MomentumIndicators,
              "Ehlers Universal Oscillator",
              TA_FUNC_FLG_UNST_PER | TA_FUNC_FLG_STREAM | TA_FUNC_FLG_USES_TRANSCENDENTAL
             );
/* UNIOSC END */

/* USF BEGIN */
static const TA_IntegerRange TA_DEF_USF_TimePeriod =
{
   1,
   10000,
   5,
   200,
   1
};

static const TA_OptInputParameterInfo TA_DEF_UI_D_USF_TimePeriod =
{
   TA_OptInput_IntegerRange,
   "optInTimePeriod",
   0,

   "Time Period",
   (const void *)&TA_DEF_USF_TimePeriod,
   20,
   "Critical period",

   NULL
};

static const TA_InputParameterInfo    *TA_USF_Inputs[]    =
{
  &TA_DEF_UI_Input_Real,
  NULL
};

static const TA_OutputParameterInfo   *TA_USF_Outputs[]   =
{
  &TA_DEF_UI_Output_Real,
  NULL
};

static const TA_OptInputParameterInfo *TA_USF_OptInputs[] =
{ &TA_DEF_UI_D_USF_TimePeriod,
  NULL
};

DEF_FUNCTION( USF,
              TA_GroupId_OverlapStudies,
              "Ehlers Ultimate Smoother",
              TA_FUNC_FLG_OVERLAP | TA_FUNC_FLG_UNST_PER | TA_FUNC_FLG_STREAM | TA_FUNC_FLG_PERIOD1_IDENTITY | TA_FUNC_FLG_USES_TRANSCENDENTAL
             );
/* USF END */

/****************************************************************************
 * Step 2 - Add your TA function to the table.
 *          Keep in alphabetical order. Must be NULL terminated.
 ****************************************************************************/
const TA_FuncDef *TA_DEF_TableU[] =
{
   ADD_TO_TABLE(ULCER),
   ADD_TO_TABLE(ULCER_ROLL),
   ADD_TO_TABLE(ULTOSC),
   ADD_TO_TABLE(UNIOSC),
   ADD_TO_TABLE(USF),
   NULL
};


/* Do not modify the following line. */
const unsigned int TA_DEF_TableUSize =
              ((sizeof(TA_DEF_TableU)/sizeof(TA_FuncDef *))-1);

