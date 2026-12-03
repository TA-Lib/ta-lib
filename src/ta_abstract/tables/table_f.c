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
 * This file contains only TA functions starting with the letter 'F' *
 *********************************************************************/
#include <stddef.h>
#include "ta_abstract.h"
#include "ta_def_ui.h"

/* FISHER BEGIN */
static const TA_IntegerRange TA_DEF_FISHER_TimePeriod =
{
   2,
   100000,
   5,
   50,
   1
};

static const TA_OptInputParameterInfo TA_DEF_UI_D_FISHER_TimePeriod =
{
   TA_OptInput_IntegerRange,
   "optInTimePeriod",
   0,

   "Time Period",
   (const void *)&TA_DEF_FISHER_TimePeriod,
   10,
   "Time period",

   NULL
};

const TA_OutputParameterInfo TA_DEF_UI_Output_Real_FISHER_outFisher =
                               { TA_Output_Real, "outFisher", TA_OUT_LINE | TA_OUT_ZERO | TA_OUT_POSITIVE | TA_OUT_NEGATIVE };

const TA_OutputParameterInfo TA_DEF_UI_Output_Real_FISHER_outTrigger =
                               { TA_Output_Real, "outTrigger", TA_OUT_DASH_LINE | TA_OUT_ZERO | TA_OUT_POSITIVE | TA_OUT_NEGATIVE };

static const TA_InputParameterInfo    *TA_FISHER_Inputs[]    =
{
  &TA_DEF_UI_Input_Price_HL,
  NULL
};

static const TA_OutputParameterInfo   *TA_FISHER_Outputs[]   =
{
  &TA_DEF_UI_Output_Real_FISHER_outFisher,
  &TA_DEF_UI_Output_Real_FISHER_outTrigger,
  NULL
};

static const TA_OptInputParameterInfo *TA_FISHER_OptInputs[] =
{ &TA_DEF_UI_D_FISHER_TimePeriod,
  NULL
};

DEF_FUNCTION( FISHER,
              TA_GroupId_MomentumIndicators,
              "Fisher Transform",
              TA_FUNC_FLG_UNST_PER | TA_FUNC_FLG_STREAM | TA_FUNC_FLG_USES_TRANSCENDENTAL
             );
/* FISHER END */

/* FLOOR BEGIN */
const TA_OutputParameterInfo TA_DEF_UI_Output_Real_FLOOR_Default =
                               { TA_Output_Real, "outReal", TA_OUT_LINE | TA_OUT_ZERO | TA_OUT_POSITIVE | TA_OUT_NEGATIVE };

static const TA_InputParameterInfo    *TA_FLOOR_Inputs[]    =
{
  &TA_DEF_UI_Input_Real,
  NULL
};

static const TA_OutputParameterInfo   *TA_FLOOR_Outputs[]   =
{
  &TA_DEF_UI_Output_Real_FLOOR_Default,
  NULL
};

static const TA_OptInputParameterInfo *TA_FLOOR_OptInputs[] =
{ NULL };

DEF_FUNCTION( FLOOR,
              TA_GroupId_MathTransform,
              "Vector Floor",
              TA_FUNC_FLG_STREAM
             );
/* FLOOR END */

/* FOSC BEGIN */
static const TA_IntegerRange TA_DEF_FOSC_TimePeriod =
{
   2,
   100000,
   2,
   200,
   1
};

static const TA_OptInputParameterInfo TA_DEF_UI_D_FOSC_TimePeriod =
{
   TA_OptInput_IntegerRange,
   "optInTimePeriod",
   0,

   "Time Period",
   (const void *)&TA_DEF_FOSC_TimePeriod,
   5,
   "Time period",

   NULL
};

const TA_OutputParameterInfo TA_DEF_UI_Output_Real_FOSC_Default =
                               { TA_Output_Real, "outReal", TA_OUT_LINE | TA_OUT_ZERO | TA_OUT_POSITIVE | TA_OUT_NEGATIVE };

static const TA_InputParameterInfo TA_FOSC_Input0 =
                               { TA_Input_Real, "inReal", 0, TA_IN_POSITIVE };

static const TA_InputParameterInfo    *TA_FOSC_Inputs[]    =
{
  &TA_FOSC_Input0,
  NULL
};

static const TA_OutputParameterInfo   *TA_FOSC_Outputs[]   =
{
  &TA_DEF_UI_Output_Real_FOSC_Default,
  NULL
};

static const TA_OptInputParameterInfo *TA_FOSC_OptInputs[] =
{ &TA_DEF_UI_D_FOSC_TimePeriod,
  NULL
};

DEF_FUNCTION( FOSC,
              TA_GroupId_MomentumIndicators,
              "Forecast Oscillator",
              TA_FUNC_FLG_STREAM | TA_FUNC_FLG_POSITIVE_INPUT
             );
/* FOSC END */

/* FRACTAL BEGIN */
static const TA_IntegerRange TA_DEF_FRACTAL_LeftBars =
{
   1,
   100000,
   1,
   10,
   1
};

static const TA_OptInputParameterInfo TA_DEF_UI_D_FRACTAL_LeftBars =
{
   TA_OptInput_IntegerRange,
   "optInLeftBars",
   0,

   "Left Bars",
   (const void *)&TA_DEF_FRACTAL_LeftBars,
   2,
   "Number of bars required to be lower/higher before the pivot",

   NULL
};

static const TA_IntegerRange TA_DEF_FRACTAL_RightBars =
{
   1,
   100000,
   1,
   10,
   1
};

static const TA_OptInputParameterInfo TA_DEF_UI_D_FRACTAL_RightBars =
{
   TA_OptInput_IntegerRange,
   "optInRightBars",
   0,

   "Right Bars",
   (const void *)&TA_DEF_FRACTAL_RightBars,
   2,
   "Number of bars required to be lower/higher after the pivot",

   NULL
};

const TA_OutputParameterInfo TA_DEF_UI_Output_Integer_FRACTAL_outSwingHigh =
                               { TA_Output_Integer, "outSwingHigh", TA_OUT_DISPLAY_SHIFT | TA_OUT_PATTERN_BOOL | TA_OUT_ZERO | TA_OUT_POSITIVE };

const TA_OutputParameterInfo TA_DEF_UI_Output_Integer_FRACTAL_outSwingLow =
                               { TA_Output_Integer, "outSwingLow", TA_OUT_DISPLAY_SHIFT | TA_OUT_PATTERN_BOOL | TA_OUT_ZERO | TA_OUT_POSITIVE };

static const TA_InputParameterInfo    *TA_FRACTAL_Inputs[]    =
{
  &TA_DEF_UI_Input_Price_HL,
  NULL
};

static const TA_OutputParameterInfo   *TA_FRACTAL_Outputs[]   =
{
  &TA_DEF_UI_Output_Integer_FRACTAL_outSwingHigh,
  &TA_DEF_UI_Output_Integer_FRACTAL_outSwingLow,
  NULL
};

static const TA_OptInputParameterInfo *TA_FRACTAL_OptInputs[] =
{ &TA_DEF_UI_D_FRACTAL_LeftBars,
  &TA_DEF_UI_D_FRACTAL_RightBars,
  NULL
};

DEF_FUNCTION( FRACTAL,
              TA_GroupId_MomentumIndicators,
              "Williams Fractal",
              TA_FUNC_FLG_STREAM | TA_FUNC_FLG_DISPLAY_SHIFT
             );
/* FRACTAL END */

/* FRAMA BEGIN */
static const TA_IntegerRange TA_DEF_FRAMA_TimePeriod =
{
   2,
   100000,
   4,
   200,
   2
};

static const TA_OptInputParameterInfo TA_DEF_UI_D_FRAMA_TimePeriod =
{
   TA_OptInput_IntegerRange,
   "optInTimePeriod",
   0,

   "Time Period",
   (const void *)&TA_DEF_FRAMA_TimePeriod,
   16,
   "Number of bars, even; the window is split into two halves of optInTimePeriod/2 bars",

   NULL
};

static const TA_InputParameterInfo    *TA_FRAMA_Inputs[]    =
{
  &TA_DEF_UI_Input_Price_HL,
  NULL
};

static const TA_OutputParameterInfo   *TA_FRAMA_Outputs[]   =
{
  &TA_DEF_UI_Output_Real,
  NULL
};

static const TA_OptInputParameterInfo *TA_FRAMA_OptInputs[] =
{ &TA_DEF_UI_D_FRAMA_TimePeriod,
  NULL
};

DEF_FUNCTION( FRAMA,
              TA_GroupId_OverlapStudies,
              "Fractal Adaptive Moving Average",
              TA_FUNC_FLG_OVERLAP | TA_FUNC_FLG_UNST_PER | TA_FUNC_FLG_STREAM | TA_FUNC_FLG_USES_TRANSCENDENTAL
             );
/* FRAMA END */

/****************************************************************************
 * Step 2 - Add your TA function to the table.
 *          Keep in alphabetical order. Must be NULL terminated.
 ****************************************************************************/
const TA_FuncDef *TA_DEF_TableF[] =
{
   ADD_TO_TABLE(FISHER),
   ADD_TO_TABLE(FLOOR),
   ADD_TO_TABLE(FOSC),
   ADD_TO_TABLE(FRACTAL),
   ADD_TO_TABLE(FRAMA),
   NULL
};


/* Do not modify the following line. */
const unsigned int TA_DEF_TableFSize =
              ((sizeof(TA_DEF_TableF)/sizeof(TA_FuncDef *))-1);

