/* TA-LIB Copyright (c) 1999-2027, Mario Fortier
 * SPDX-License-Identifier: BSD-3-Clause
 */

/*********************************************************************
 * This file contains only TA functions starting with the letter 'Q' *
 *********************************************************************/
#include <stddef.h>
#include "ta_abstract.h"
#include "ta_def_ui.h"

/* QSTICK BEGIN */
static const TA_IntegerRange TA_DEF_QSTICK_TimePeriod =
{
   1,
   100000,
   4,
   200,
   1
};

static const TA_OptInputParameterInfo TA_DEF_UI_D_QSTICK_TimePeriod =
{
   TA_OptInput_IntegerRange,
   "optInTimePeriod",
   0,

   "Time Period",
   (const void *)&TA_DEF_QSTICK_TimePeriod,
   10,
   "Time period",

   NULL
};

const TA_OutputParameterInfo TA_DEF_UI_Output_Real_QSTICK_Default =
                               { TA_Output_Real, "outReal", TA_OUT_LINE | TA_OUT_ZERO | TA_OUT_POSITIVE | TA_OUT_NEGATIVE };

static const TA_InputParameterInfo    *TA_QSTICK_Inputs[]    =
{
  &TA_DEF_UI_Input_Price_OC,
  NULL
};

static const TA_OutputParameterInfo   *TA_QSTICK_Outputs[]   =
{
  &TA_DEF_UI_Output_Real_QSTICK_Default,
  NULL
};

static const TA_OptInputParameterInfo *TA_QSTICK_OptInputs[] =
{ &TA_DEF_UI_D_QSTICK_TimePeriod,
  NULL
};

DEF_FUNCTION( QSTICK,
              TA_GroupId_MomentumIndicators,
              "Qstick",
              TA_FUNC_FLG_STREAM
             );
/* QSTICK END */

/****************************************************************************
 * Step 2 - Add your TA function to the table.
 *          Keep in alphabetical order. Must be NULL terminated.
 ****************************************************************************/
const TA_FuncDef *TA_DEF_TableQ[] =
{
   ADD_TO_TABLE(QSTICK),
   NULL
};


/* Do not modify the following line. */
const unsigned int TA_DEF_TableQSize =
              ((sizeof(TA_DEF_TableQ)/sizeof(TA_FuncDef *))-1);

