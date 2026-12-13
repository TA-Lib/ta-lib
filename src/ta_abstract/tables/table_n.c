/* TA-LIB Copyright (c) 1999-2027, Mario Fortier
 * SPDX-License-Identifier: BSD-3-Clause
 */

/*********************************************************************
 * This file contains only TA functions starting with the letter 'N' *
 *********************************************************************/
#include <stddef.h>
#include "ta_abstract.h"
#include "ta_def_ui.h"

/* NATR BEGIN */
const TA_OutputParameterInfo TA_DEF_UI_Output_Real_NATR_Default =
                               { TA_Output_Real, "outReal", TA_OUT_LINE | TA_OUT_ZERO | TA_OUT_POSITIVE };

static const TA_InputParameterInfo TA_NATR_Input0 =
                               { TA_Input_Price, "inPriceHLC", TA_IN_PRICE_HIGH | TA_IN_PRICE_LOW | TA_IN_PRICE_CLOSE | TA_IN_POSITIVE };

static const TA_InputParameterInfo    *TA_NATR_Inputs[]    =
{
  &TA_NATR_Input0,
  NULL
};

static const TA_OutputParameterInfo   *TA_NATR_Outputs[]   =
{
  &TA_DEF_UI_Output_Real_NATR_Default,
  NULL
};

static const TA_OptInputParameterInfo *TA_NATR_OptInputs[] =
{ &TA_DEF_UI_TimePeriod_14,
  NULL
};

DEF_FUNCTION( NATR,
              TA_GroupId_VolatilityIndicators,
              "Normalized Average True Range",
              TA_FUNC_FLG_UNST_PER | TA_FUNC_FLG_STREAM | TA_FUNC_FLG_POSITIVE_INPUT
             );
/* NATR END */

/* NVI BEGIN */
const TA_OutputParameterInfo TA_DEF_UI_Output_Real_NVI_Default =
                               { TA_Output_Real, "outReal", TA_OUT_LINE | TA_OUT_ZERO | TA_OUT_POSITIVE };

static const TA_InputParameterInfo TA_NVI_Input0 =
                               { TA_Input_Price, "inPriceCV", TA_IN_PRICE_CLOSE | TA_IN_PRICE_VOLUME | TA_IN_POSITIVE };

static const TA_InputParameterInfo    *TA_NVI_Inputs[]    =
{
  &TA_NVI_Input0,
  NULL
};

static const TA_OutputParameterInfo   *TA_NVI_Outputs[]   =
{
  &TA_DEF_UI_Output_Real_NVI_Default,
  NULL
};

static const TA_OptInputParameterInfo *TA_NVI_OptInputs[] =
{ NULL };

DEF_FUNCTION( NVI,
              TA_GroupId_VolumeIndicators,
              "Negative Volume Index",
              TA_FUNC_FLG_STREAM | TA_FUNC_FLG_PATH_DEP | TA_FUNC_FLG_POSITIVE_INPUT
             );
/* NVI END */

/****************************************************************************
 * Step 2 - Add your TA function to the table.
 *          Keep in alphabetical order. Must be NULL terminated.
 ****************************************************************************/
const TA_FuncDef *TA_DEF_TableN[] =
{
   ADD_TO_TABLE(NATR),
   ADD_TO_TABLE(NVI),
   NULL
};


/* Do not modify the following line. */
const unsigned int TA_DEF_TableNSize =
              ((sizeof(TA_DEF_TableN)/sizeof(TA_FuncDef *))-1);

