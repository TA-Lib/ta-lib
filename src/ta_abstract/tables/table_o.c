/* TA-LIB Copyright (c) 1999-2027, Mario Fortier
 * SPDX-License-Identifier: BSD-3-Clause
 */

/*********************************************************************
 * This file contains only TA functions starting with the letter 'O' *
 *********************************************************************/
#include <stddef.h>
#include "ta_abstract.h"
#include "ta_def_ui.h"

/* OBV BEGIN */
const TA_OutputParameterInfo TA_DEF_UI_Output_Real_OBV_Default =
                               { TA_Output_Real, "outReal", TA_OUT_LINE | TA_OUT_ZERO | TA_OUT_POSITIVE | TA_OUT_NEGATIVE };

static const TA_InputParameterInfo    *TA_OBV_Inputs[]    =
{
  &TA_DEF_UI_Input_Real,
  &TA_DEF_UI_Input_Price_V,
  NULL
};

static const TA_OutputParameterInfo   *TA_OBV_Outputs[]   =
{
  &TA_DEF_UI_Output_Real_OBV_Default,
  NULL
};

static const TA_OptInputParameterInfo *TA_OBV_OptInputs[] =
{ NULL };

DEF_FUNCTION( OBV,
              TA_GroupId_VolumeIndicators,
              "On Balance Volume",
              TA_FUNC_FLG_STREAM | TA_FUNC_FLG_PATH_DEP
             );
/* OBV END */

/****************************************************************************
 * Step 2 - Add your TA function to the table.
 *          Keep in alphabetical order. Must be NULL terminated.
 ****************************************************************************/
const TA_FuncDef *TA_DEF_TableO[] =
{
   ADD_TO_TABLE(OBV),
   NULL
};


/* Do not modify the following line. */
const unsigned int TA_DEF_TableOSize =
              ((sizeof(TA_DEF_TableO)/sizeof(TA_FuncDef *))-1);

